package com.sema.bridge

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.sema.config.BuiltinResourcesSync
import com.sema.config.DesignCatalogManager
import com.sema.config.SemaBundle
import com.sema.config.SemaConfigVirtualFile
import com.sema.config.SessionHistoryManager
import com.sema.config.SkillCatalogManager
import com.sema.config.SystemConfigManager
import com.sema.editor.EditorOps
import com.sema.sidecar.SidecarService
import com.sema.voice.MacVoiceInput
import com.sema.voice.VoiceHostEvent
import semacore.SemaCore
import semacore.transport.BridgeConnection
import semacore.transport.SemaEvent
import java.util.UUID

/**
 * 哑转发桥：连接单个 JCEF 面板与共享 sidecar。
 * - channel=grpc  → 转发给 sidecar（sema-core 透明镜像，桥不解释内容）；仅 init 会合并本地持久化配置做 seed
 * - channel=editor → 本地编辑器操作（VFS / diff / 打开文件），或 systemConfig 本地持久化（请求/应答）
 *
 * 协议逻辑全在 webview JS（复用 semaSessionWrapper / config-controller），这里只搬运。
 * 每个面板一个 MessageBridge → 一条独立 gRPC 连接（Conn）。
 */
/** 面板类型：让桥区分自己承载的是哪个 webview（当前仅用于配置页的就绪信号）。 */
enum class PanelKind { CHAT, CONFIG, HISTORY, OTHER }

/** 使用统计的产品标识：init 传给 core 即启用采集；配置页读取时按同名常量过滤（config-controller.ts USAGE_PRODUCT，两处须一致）。 */
private const val USAGE_PRODUCT = "sema-code-jetbrains"

class MessageBridge(
    private val project: Project,
    private val pushToWeb: (String) -> Unit,
    private val panel: PanelKind = PanelKind.OTHER,
) {
    private val log = logger<MessageBridge>()
    /** 配置页首帧入站即上报就绪，让缓冲的深链 navigateTo flush（只标记一次）。 */
    private var configReadyMarked = false
    private val gson = Gson()
    private val sidecar = project.getService(SidecarService::class.java)
    private val editorOps = EditorOps(project, pushToWeb)
    private val sysConfig = ApplicationManager.getApplication().getService(SystemConfigManager::class.java)
    private val history = project.getService(SessionHistoryManager::class.java)
    private val bus = project.getService(SemaPanelBus::class.java)
    private val voiceInput = MacVoiceInput.instance()
    @Volatile
    private var activeVoice: Pair<String?, String?>? = null
    // 构造即注册连接并异步引导 sidecar：就绪前命令由 SDK 连接缓冲，避免 web 的命令早于进程就绪时被丢弃。
    private val conn: BridgeConnection = sidecar.connect { ev -> pushGrpcEvent(ev) }

    /** 来自 webview 的消息（JSON 字符串）。 */
    fun onWebMessage(json: String) {
        val obj = runCatching { gson.fromJson(json, JsonObject::class.java) }.getOrNull() ?: run {
            log.warn("无法解析 web 消息: $json")
            return
        }
        // OSR 取证上报是宿主注入 JS 发出的，页面 shell 一解析就可能到达，不代表 React 已挂载：
        // 必须在就绪判定之前短路，否则会提前 flush 深链导航到还没接监听的页面上（导航丢失）。
        if (obj.str("channel") == "osrDiag") { log.warn("[sema][osr][page] $json"); return }
        // 配置页收到首条 web 消息 → React 已挂载并接好 message 监听 → 就绪，flush 缓冲的深链导航。
        if (panel == PanelKind.CONFIG && !configReadyMarked) {
            configReadyMarked = true
            bus.setConfigReady()
        }
        when (obj.str("channel")) {
            "grpc" -> {
                val action = obj.str("action")
                // init 时把本地持久化的系统配置（core 子集）+ 禁用工具合并进 payload，
                // 让 sema-core 用持久化配置启动（对齐 VSCode 的 SystemConfigManager → SemaCore 构造）。
                val payload = if (action == "init") mergeInitConfig(obj.str("payload")) else obj.str("payload")
                conn.send(obj.str("id"), action, payload, obj.str("sessionId"))
            }
            "editor" -> {
                when (obj.str("type")) {
                    "systemConfig" -> handleSystemConfig(obj)
                    "browserControl" -> handleBrowserControl(obj)
                    "fileOps" -> handleFileOps(obj)
                    "skillCatalog" -> handleSkillCatalog(obj)
                    "designCatalog" -> handleDesignCatalog(obj)
                    "designDemo" -> handleDesignDemo(obj)
                    "designState" -> handleDesignState(obj)
                    "history" -> handleHistory(obj)
                    "confirm" -> handleConfirm(obj)
                    // 跨面板深链（页面各持独立连接，pushToWeb 只能推自己面板，必须经总线）：
                    "openConfig" -> handleOpenConfig(obj)          // 聊天页 → 配置页定位子页
                    "openAgentDetail" -> handleOpenAgentDetail(obj) // 配置页任务详情 → 聊天页弹子代理详情
                    "notifySessionCreated" -> handleNotifySessionCreated() // 聊天页新会话就绪 → 配置页重拉扩展子页
                    "voiceStart" -> handleVoiceStart(obj)
                    "voiceStop" -> handleVoiceStop(obj)
                    "voiceCancel" -> handleVoiceCancel(obj)
                    else -> editorOps.handle(obj)
                }
            }
            else -> log.warn("未知 channel: $json")
        }
    }

    /** 配置页系统配置的本地读写（channel=editor, type=systemConfig）；带 reqId 回帧供 callEditor resolve。 */
    private fun handleSystemConfig(obj: JsonObject) {
        val reqId = obj.str("reqId")
        val payload = runCatching { gson.fromJson(obj.str("payload"), JsonObject::class.java) }.getOrNull() ?: JsonObject()
        val op = payload.str("op")
        val data: Any = try {
            when (op) {
                "get" -> mapOf(
                    "config" to sysConfig.getConfig(),
                    "platform" to platform(),
                    "welcomeTipDismissedId" to sysConfig.getWelcomeTipDismissedId(),
                )
                "dismissWelcomeTip" -> { sysConfig.setWelcomeTipDismissedId(payload.str("id")); emptyMap<String, Any?>() }
                "save" -> { sysConfig.saveConfig(toMap(payload.get("config"))); emptyMap<String, Any?>() }
                "saveByKey" -> { sysConfig.saveByKey(payload.str("key"), jsonToAny(payload.get("value"))); emptyMap<String, Any?>() }
                "saveDisabledTools" -> {
                    val tools = payload.get("disabledTools")
                    sysConfig.saveDisabledTools(if (tools == null || tools.isJsonNull) null else gson.fromJson(tools, Array<String>::class.java).toList())
                    emptyMap<String, Any?>()
                }
                else -> emptyMap<String, Any?>()
            }
        } catch (e: Exception) {
            replyEditorError(reqId, e.message ?: SemaBundle.message("error.systemConfig"))
            return
        }
        // 配置页改系统配置后，主动把聊天页关心的开关 + 界面语言推给聊天 webview，并把语言推给历史面板
        // （对齐 VSCode setOnSystemConfigChanged → chat.postMessage systemConfigUpdate / history.postLangUpdate；
        //  跨 JCEF 面板只能经总线，配置页那条 gRPC 连接推不到聊天页）。
        if (op == "save" || op == "saveByKey") {
            pushSystemConfigToChat()
        }
        val savedKey = payload.str("key")
        if (op == "save" || (op == "saveByKey" && savedKey == "lang")) {
            pushLangToHistory()
            pushLangToConfig()
        }
        // 聊天页切语言时 lang 与 customRules 分两次 saveByKey 落盘，customRules 落盘后再推一次，配置页才能拿到新默认规则
        if (op == "saveByKey" && savedKey == "customRules") {
            pushLangToConfig()
        }
        replyEditor(reqId, data)
    }

    /** 把聊天页关心的三个系统配置开关 + 界面语言推给聊天 webview（systemConfigUpdate，走 editor message 帧）。
     *  取值口径与聊天 controller.sendSystemConfig 一致，避免两端漂移。 */
    private fun pushSystemConfigToChat() {
        val c = sysConfig.getConfig()
        val uiMsg = linkedMapOf<String, Any?>(
            "type" to "systemConfigUpdate",
            "skipFileEditPermission" to (c["skipFileEditPermission"] == true),
            "thinking" to (c["thinking"] != false),
            "showThinkingText" to (c["showThinkingText"] != false),
            "lang" to sysConfig.lang(),
        )
        val frame = JsonObject().apply {
            addProperty("channel", "editor")
            addProperty("message", gson.toJson(uiMsg))
        }
        bus.pushToChat(gson.toJson(frame))
    }

    /** 界面语言推给已打开的历史面板（langUpdate，走 editor message 帧；对齐 VSCode sessionHistoryWebview.postLangUpdate）。 */
    private fun pushLangToHistory() {
        if (!bus.hasHistory()) return
        val uiMsg = linkedMapOf<String, Any?>("type" to "langUpdate", "lang" to sysConfig.lang())
        val frame = JsonObject().apply {
            addProperty("channel", "editor")
            addProperty("message", gson.toJson(uiMsg))
        }
        bus.pushToHistory(gson.toJson(frame))
    }

    /** 聊天页切换语言后，同步已打开（或正在初始化）的配置 webview；customRules 带当前落盘值，供页面在仍为默认规则时跟着切换。 */
    private fun pushLangToConfig() {
        val uiMsg = linkedMapOf<String, Any?>(
            "command" to "langUpdate",
            "lang" to sysConfig.lang(),
            "customRules" to sysConfig.getConfig()["customRules"],
        )
        bus.pushToConfig(editorFrame(uiMsg))
    }

    /** 破坏性操作确认弹窗（channel=editor, type=confirm；带 reqId 回帧供 callEditor resolve）。对齐 VSCode configWebview.confirm 的 modal 警告。 */
    /**
     * 浏览器控制的宿主侧准备（webview 无 fs，拷目录 / 读模板下沉到 Kotlin，见 BuiltinResourcesSync；其余 skill 刷新 / MCP 增删走 gRPC）：
     * op=prepare → 开启开关：用户级 chrome-use skill 目录缺失时从插件资源拷贝；回传 mcp.json 模板的 chrome 项（config-controller）。
     * op=syncUpgrade → 聊天页 core 就绪：升级后首次且开关开着时重拷已有的 chrome-use 目录，回传 sync=true 与模板，网页侧继续重写 MCP。
     * op=markSynced → 网页侧 MCP 重写成功：落内置资源版本号。
     */
    private fun handleBrowserControl(obj: JsonObject) {
        val reqId = obj.str("reqId")
        val payload = runCatching { gson.fromJson(obj.str("payload"), JsonObject::class.java) }.getOrNull() ?: JsonObject()
        val sync = BuiltinResourcesSync.instance()
        try {
            when (payload.str("op")) {
                "prepare" -> {
                    if (!java.io.File(sync.userBrowserSkillDir, "SKILL.md").exists()) sync.copyBrowserSkill()
                    replyEditor(reqId, mapOf("mcp" to toMap(sync.browserMcpTemplate())))
                }
                "syncUpgrade" -> {
                    val need = sync.prepareUpgradeSync()
                    replyEditor(reqId, if (need) mapOf("sync" to true, "mcp" to toMap(sync.browserMcpTemplate())) else mapOf("sync" to false))
                }
                "markSynced" -> { sync.markSynced(); replyEditor(reqId, mapOf("ok" to true)) }
                else -> replyEditorError(reqId, "未知 browserControl op: ${payload.str("op")}")
            }
        } catch (e: Exception) {
            replyEditorError(reqId, e.message ?: e.toString())
        }
    }

    /**
     * 配置页「导入」的通用文件操作（channel=editor, type=fileOps）：webview 无 fs，读三家配置、拷 skill / Agent / Command / 规则文件、
     * 合并写 hooks.json 都下沉到这里；只有 MCP 写入走 RemoteCore 公开 API。
     * 路径一律绝对路径（由 roots 给出 home / project 后在 webview 拼接），读写都直走 java.io.File 不经 VFS。
     * 大文件读取 / 目录递归拷贝可能较慢，放到池线程执行，避免占住 JCEF 查询线程拖住同面板其他 editor 请求。
     */
    private fun handleFileOps(obj: JsonObject) {
        val reqId = obj.str("reqId")
        val payload = runCatching { gson.fromJson(obj.str("payload"), JsonObject::class.java) }.getOrNull() ?: JsonObject()
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                val data: Any = when (val op = payload.str("op")) {
                    "roots" -> mapOf(
                        "home" to System.getProperty("user.home"),
                        "semaRoot" to SemaCore.getSemaRootDir(),
                        "project" to (project.basePath ?: ""),
                        "sep" to java.io.File.separator,
                        "voiceSupported" to voiceInput.isSupported(),
                    )
                    "exists" -> mapOf("exists" to java.io.File(payload.str("path")).exists())
                    "readFile" -> mapOf("content" to java.io.File(payload.str("path")).readText(Charsets.UTF_8))
                    "readDir" -> {
                        val dir = java.io.File(payload.str("path"))
                        val entries = if (dir.isDirectory) (dir.listFiles() ?: emptyArray()).map {
                            mapOf("name" to it.name, "isDir" to it.isDirectory)
                        } else emptyList()
                        mapOf("entries" to entries)
                    }
                    "writeFile" -> {
                        val f = java.io.File(payload.str("path"))
                        f.parentFile?.mkdirs()
                        f.writeText(payload.str("content"), Charsets.UTF_8)
                        refreshVfs(f)
                        emptyMap<String, Any?>()
                    }
                    "copyDir" -> {
                        val src = java.io.File(payload.str("src"))
                        val dst = java.io.File(payload.str("dst"))
                        if (!src.isDirectory) throw IllegalStateException("源目录不存在: ${src.path}")
                        dst.parentFile?.mkdirs()
                        src.copyRecursively(dst, overwrite = false)
                        refreshVfs(dst)
                        emptyMap<String, Any?>()
                    }
                    else -> throw IllegalStateException("未知 fileOps op: $op")
                }
                replyEditor(reqId, data)
            } catch (e: Exception) {
                replyEditorError(reqId, e.message ?: e.toString())
            }
        }
    }

    /**
     * Skill 市场（channel=editor, type=skillCatalog）：目录扫描与安装 / 卸载下沉到 SkillCatalogManager，
     * 确认弹窗与 core 刷新由 config-controller 编排（对齐 VSCode configWebview 的 installCatalogSkill）。
     * 远程安装要下载 zip，放池线程执行。
     */
    private fun handleSkillCatalog(obj: JsonObject) {
        val reqId = obj.str("reqId")
        val payload = runCatching { gson.fromJson(obj.str("payload"), JsonObject::class.java) }.getOrNull() ?: JsonObject()
        val catalog = SkillCatalogManager.instance()
        val root = project.basePath
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                val data: Any = when (val op = payload.str("op")) {
                    "list" -> mapOf("catalog" to catalog.listCatalog(root))
                    "install" -> {
                        val scope = payload.str("scope")
                        val ok = catalog.install(payload.str("id"), scope, payload.get("overwrite")?.asBoolean == true, root)
                        if (ok) refreshVfs(catalog.skillDir(scope, payload.str("id"), root))
                        mapOf("needConfirm" to !ok)
                    }
                    "uninstall" -> mapOf("skillName" to catalog.uninstall(payload.str("id"), root))
                    else -> throw IllegalStateException("未知 skillCatalog op: $op")
                }
                replyEditor(reqId, data)
            } catch (e: Exception) {
                replyEditorError(reqId, e.message ?: e.toString())
            }
        }
    }

    /**
     * Design 市场（channel=editor, type=designCatalog）：目录扫描与安装 / 卸载下沉到 DesignCatalogManager，
     * 确认弹窗与 core 刷新由 config-controller 编排（对齐 VSCode configWebview 的 installDesignCatalogItem）。
     * 安装要联网下载，放池线程执行。
     */
    private fun handleDesignCatalog(obj: JsonObject) {
        val reqId = obj.str("reqId")
        val payload = runCatching { gson.fromJson(obj.str("payload"), JsonObject::class.java) }.getOrNull() ?: JsonObject()
        val catalog = DesignCatalogManager.instance()
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                val data: Any = when (val op = payload.str("op")) {
                    "list" -> mapOf("catalog" to catalog.listCatalog())
                    "install" -> {
                        val r = catalog.install(payload.str("id"), payload.get("overwrite")?.asBoolean == true)
                        if (r["needConfirm"] != true) refreshVfs(catalog.designsRootDir())
                        r
                    }
                    "uninstall" -> {
                        val kind = catalog.uninstall(payload.str("id"))
                        refreshVfs(catalog.designsRootDir())
                        mapOf("kind" to kind)
                    }
                    else -> throw IllegalStateException("未知 designCatalog op: $op")
                }
                replyEditor(reqId, data)
            } catch (e: Exception) {
                replyEditorError(reqId, e.message ?: e.toString())
            }
        }
    }

    /** 外部写盘后让 IDE 的 VFS 感知（异步，不阻塞回帧）；写在项目目录之外时无害。 */
    private fun refreshVfs(file: java.io.File) {
        runCatching { LocalFileSystem.getInstance().refreshIoFiles(listOf(file), true, true, null) }
    }

    private fun handleConfirm(obj: JsonObject) {
        val reqId = obj.str("reqId")
        val payload = runCatching { gson.fromJson(obj.str("payload"), JsonObject::class.java) }.getOrNull() ?: JsonObject()
        val message = payload.str("message")
        // 按钮文案按当前界面语言取值（webview 未传 confirmLabel 时的缺省，以及取消按钮）
        val confirmLabel = payload.str("confirmLabel").ifEmpty { SemaBundle.message("dialog.ok") }
        val cancelLabel = SemaBundle.message("dialog.cancel")
        ApplicationManager.getApplication().invokeLater {
            val ok = com.intellij.openapi.ui.Messages.showYesNoDialog(
                project, message, "Sema Code", confirmLabel, cancelLabel,
                com.intellij.openapi.ui.Messages.getWarningIcon(),
            ) == com.intellij.openapi.ui.Messages.YES
            replyEditor(reqId, mapOf("confirmed" to ok))
        }
    }

    /**
     * 配置页设计技能卡片「Demo」（channel=editor, type=designDemo）：
     * 项目 .sema/design 存在时先弹窗确认（旧设计页面不再保留）再删除；随后激活聊天 ToolWindow，
     * 经总线向聊天页下发 createSession（mode=Design + prompt，由聊天 controller 建会话并自动发送）。
     */
    private fun handleDesignDemo(obj: JsonObject) {
        val reqId = obj.str("reqId")
        val payload = runCatching { gson.fromJson(obj.str("payload"), JsonObject::class.java) }.getOrNull() ?: JsonObject()
        val prompt = payload.str("prompt")
        if (prompt.isEmpty()) {
            replyEditorError(reqId, "empty prompt")
            return
        }
        val confirmMessage = payload.str("confirmMessage")
        val confirmLabel = payload.str("confirmLabel").ifEmpty { SemaBundle.message("dialog.ok") }
        if (bus.runningDesignSession) {
            val blockedMessage = payload.str("blockedMessage")
            if (blockedMessage.isNotEmpty()) {
                ApplicationManager.getApplication().invokeLater {
                    com.intellij.openapi.ui.Messages.showWarningDialog(project, blockedMessage, "Sema Code")
                }
            }
            replyEditor(reqId, mapOf("blocked" to true))
            return
        }
        val root = project.basePath ?: System.getProperty("user.home")
        val designDir = java.io.File(root, ".sema/design")

        fun proceed() {
            ApplicationManager.getApplication().executeOnPooledThread {
                try {
                    if (designDir.exists()) {
                        if (!designDir.deleteRecursively()) throw IllegalStateException("Failed to delete ${designDir.path}")
                        refreshVfs(designDir)
                    }
                    ApplicationManager.getApplication().invokeLater {
                        com.intellij.openapi.wm.ToolWindowManager.getInstance(project).getToolWindow("Sema Code")?.activate(null)
                    }
                    val uiMsg = JsonObject().apply {
                        addProperty("type", "createSession")
                        addProperty("mode", "Design")
                        addProperty("prompt", prompt)
                    }
                    val frame = JsonObject().apply {
                        addProperty("channel", "host")
                        addProperty("message", uiMsg.toString())
                    }
                    bus.pushToChat(frame.toString())
                    replyEditor(reqId, mapOf("cancelled" to false))
                } catch (e: Exception) {
                    replyEditorError(reqId, e.message ?: e.toString())
                }
            }
        }

        if (designDir.exists()) {
            ApplicationManager.getApplication().invokeLater {
                val ok = com.intellij.openapi.ui.Messages.showYesNoDialog(
                    project, confirmMessage, "Sema Code", confirmLabel, SemaBundle.message("dialog.cancel"),
                    com.intellij.openapi.ui.Messages.getWarningIcon(),
                ) == com.intellij.openapi.ui.Messages.YES
                if (ok) proceed() else replyEditor(reqId, mapOf("cancelled" to true))
            }
        } else {
            proceed()
        }
    }

    /** 聊天 controller 上报是否有运行中的 Design 会话（即发即忘，无 reqId）。 */
    private fun handleDesignState(obj: JsonObject) {
        bus.runningDesignSession = obj.get("running")?.takeIf { !it.isJsonNull }?.asBoolean == true
    }

    /**
     * 聊天页深链打开配置子页（对齐 VSCode openConfig → configWebview.show → navigateTo）。
     * 打开/聚焦配置 tab（复用 SemaConfigVirtualFile，等价 VSCode panel.reveal），再把 navigateTo
     * 经总线推给配置 webview——配置页那条 gRPC 连接推不到，只能走 SemaPanelBus。空 page 默认模型配置。
     */
    private fun handleOpenConfig(obj: JsonObject) {
        val page = obj.str("page").ifEmpty { "models" } // 对齐 VSCode 的 page || 'models'
        val taskId = obj.str("taskId")
        ApplicationManager.getApplication().invokeLater {
            FileEditorManager.getInstance(project).openFile(SemaConfigVirtualFile.get(project), true)
        }
        val uiMsg = linkedMapOf<String, Any?>("command" to "navigateTo", "page" to page)
        if (taskId.isNotEmpty()) uiMsg["taskId"] = taskId
        bus.pushToConfig(editorFrame(uiMsg))
    }

    /**
     * 新会话就绪 → 通知配置页重拉扩展子页（对齐 VSCode handleSessionReady → notifySessionCreated）。
     * session:ready 是会话级事件，只到聊天页那条 gRPC 连接，配置页收不到，故经总线转一手。
     * 用 IfReady：配置页没开时这信号没有意义，缓冲下来只会在下次打开时 flush 出一串重复拉取。
     */
    private fun handleNotifySessionCreated() {
        bus.pushToConfigIfReady(editorFrame(mapOf("command" to "sessionCreated")))
    }

    /**
     * 配置页任务面板「任务详情」→ 聊天页弹子代理详情（对齐 VSCode openAgentDetail → 聊天页 openAgentDetail 弹窗）。
     * 跨面板走总线推聊天 webview；任务归属会话非当前活跃时先切会话（React 按 sessionId 渲染对应消息列表，
     * 弹窗才能命中），并激活聊天 ToolWindow 让其可见。
     */
    private fun handleOpenAgentDetail(obj: JsonObject) {
        val taskId = obj.str("taskId")
        if (taskId.isEmpty()) return
        val sessionId = obj.str("sessionId")
        if (sessionId.isNotEmpty() && sessionId != bus.activeId) {
            bus.pushToChat(editorFrame(linkedMapOf("type" to "switchToSession", "sessionId" to sessionId)))
        }
        val detail = linkedMapOf<String, Any?>("type" to "openAgentDetail", "taskId" to taskId)
        if (sessionId.isNotEmpty()) detail["sessionId"] = sessionId
        bus.pushToChat(editorFrame(detail))
        ApplicationManager.getApplication().invokeLater {
            com.intellij.openapi.wm.ToolWindowManager.getInstance(project).getToolWindow("Sema Code")?.activate(null)
        }
    }

    /** 包一条 UI 消息为 editor message 帧（transport 会以 window.message 灌给 React App）。 */
    private fun editorFrame(uiMsg: Map<String, Any?>): String {
        val frame = JsonObject().apply {
            addProperty("channel", "editor")
            addProperty("message", gson.toJson(uiMsg))
        }
        return gson.toJson(frame)
    }

    /**
     * 会话历史本地读写（channel=editor, type=history）。
     * - reportState（无 reqId，即发即忘）：聊天 controller 上报打开/活跃会话 → 更新徽标源并刷新历史面板。
     * - list / save / delete（带 reqId 应答）：历史面板 / 聊天存档流。
     * - load（即发即忘）：读会话 → 经总线推给聊天 webview 重放，并聚焦聊天 ToolWindow。
     */
    private fun handleHistory(obj: JsonObject) {
        val reqId = obj.str("reqId")
        val payload = runCatching { gson.fromJson(obj.str("payload"), JsonObject::class.java) }.getOrNull() ?: JsonObject()
        val op = payload.str("op")

        if (op == "reportState") {
            val openIds = payload.get("openIds")
                ?.takeIf { it.isJsonArray }
                ?.let { gson.fromJson(it, Array<String>::class.java).toList() } ?: emptyList()
            val activeId = payload.get("activeId")?.takeIf { !it.isJsonNull }?.asString
            bus.setOpenState(openIds, activeId)
            pushHistoryList()
            return
        }

        val data: Any = try {
            when (op) {
                "list" -> history.list(bus.openIds, bus.activeId)
                "save" -> { history.save(payload.getAsJsonObject("session")); emptyMap<String, Any?>() }
                "delete" -> {
                    val id = payload.str("sessionId")
                    if (bus.openIds.contains(id)) {
                        // 对齐 VSCode：拒删已打开会话并提示（VSCode 为 showWarningMessage 提示条，JB 用模态提示替代）
                        val msg = SemaBundle.message("history.cannotDeleteOpen")
                        ApplicationManager.getApplication().invokeLater {
                            com.intellij.openapi.ui.Messages.showWarningDialog(project, msg, "Sema Code")
                        }
                        throw IllegalStateException(msg)
                    }
                    history.delete(id); emptyMap<String, Any?>()
                }
                "load" -> { handleHistoryLoad(payload.str("sessionId")); emptyMap<String, Any?>() }
                else -> emptyMap<String, Any?>()
            }
        } catch (e: Exception) {
            if (reqId.isNotEmpty()) replyEditorError(reqId, e.message ?: SemaBundle.message("error.history"))
            return
        }
        // 增删后主动刷新已打开的历史面板
        if (op == "save" || op == "delete") pushHistoryList()
        if (reqId.isNotEmpty()) replyEditor(reqId, data)
    }

    /** 读会话 → 推给聊天 webview 重放（走 host 通路），并聚焦聊天 ToolWindow。 */
    private fun handleHistoryLoad(sessionId: String) {
        val session = history.get(sessionId) ?: return
        val uiMsg = JsonObject().apply {
            addProperty("type", "loadHistorySession")
            add("session", session)
        }
        val frame = JsonObject().apply {
            addProperty("channel", "host")
            addProperty("message", gson.toJson(uiMsg))
        }
        bus.pushToChat(gson.toJson(frame))
        ApplicationManager.getApplication().invokeLater {
            com.intellij.openapi.wm.ToolWindowManager.getInstance(project).getToolWindow("Sema Code")?.activate(null)
        }
    }

    /** 会话历史变化时，主动把最新列表推给已打开的历史面板（updateSessions，走 editor message 帧）。 */
    private fun pushHistoryList() {
        if (!bus.hasHistory()) return
        val uiMsg = LinkedHashMap<String, Any?>(history.list(bus.openIds, bus.activeId))
        uiMsg["type"] = "updateSessions"
        val frame = JsonObject().apply {
            addProperty("channel", "editor")
            addProperty("message", gson.toJson(uiMsg))
        }
        bus.pushToHistory(gson.toJson(frame))
    }

    private fun mergeInitConfig(payloadJson: String): String {
        val payload = runCatching { gson.fromJson(payloadJson, JsonObject::class.java) }.getOrNull() ?: JsonObject()
        val merged = LinkedHashMap<String, Any?>(sysConfig.coreSubset())
        merged["disabledTools"] = sysConfig.getDisabledTools()
        // 启用使用统计采集（对齐 VSCode semaProcessWrapper 构造 SemaCore 时的 usageProduct）
        merged["usageProduct"] = USAGE_PRODUCT
        // 输入撤销固定开启、不出配置项（对齐 VSCode semaProcessWrapper）；事件处理在共享的 SemaSessionWrapper。
        // 只放 init：旧版 core 的 updateCoreConfig 遇到不认识的键会抛错
        merged["enableInputRetract"] = true
        // webview 传入的 init 覆盖项优先级更高（当前为空对象，预留）
        for ((k, v) in payload.entrySet()) merged[k] = jsonToAny(v)
        return gson.toJson(merged)
    }

    private fun pushGrpcEvent(ev: SemaEvent) {
        val frame = JsonObject().apply {
            addProperty("channel", "grpc")
            addProperty("event", ev.event())
            addProperty("data", ev.data())
            addProperty("cmdId", ev.cmdId())
            addProperty("sessionId", ev.sessionId())
        }
        pushToWeb(gson.toJson(frame))
    }

    private fun replyEditor(reqId: String, data: Any) {
        val frame = JsonObject().apply {
            addProperty("channel", "editor")
            addProperty("reqId", reqId)
            addProperty("data", gson.toJson(data))
        }
        pushToWeb(gson.toJson(frame))
    }

    private fun replyEditorError(reqId: String, message: String) {
        val frame = JsonObject().apply {
            addProperty("channel", "editor")
            addProperty("reqId", reqId)
            addProperty("error", message)
        }
        pushToWeb(gson.toJson(frame))
    }

    // ─── macOS 语音输入（复用已公证 VoiceHelper.app，对齐 VSCode chatWebview）──

    private fun handleVoiceStart(obj: JsonObject) {
        val sid = obj.str("sessionId").ifEmpty { null }
        val runId = obj.str("runId").ifEmpty { UUID.randomUUID().toString() }
        if (!voiceInput.isSupported()) {
            pushToWeb(editorFrame(linkedMapOf(
                "type" to "voiceState",
                "sessionId" to sid,
                "runId" to runId,
                "state" to "idle",
            )))
            return
        }
        activeVoice = sid to runId
        voiceInput.start(this, runId) { ev -> handleVoiceEvent(ev) }
    }

    private fun handleVoiceStop(obj: JsonObject) {
        val sid = obj.str("sessionId").ifEmpty { null }
        val runId = obj.str("runId").ifEmpty { null }
        val cur = activeVoice
        if (runId != null && cur?.second != null && runId != cur.second) return
        if (sid == null || cur?.first == null || sid == cur.first) {
            voiceInput.stop(this, runId)
        }
    }

    private fun handleVoiceCancel(obj: JsonObject) {
        val sid = obj.str("sessionId").ifEmpty { null }
        val runId = obj.str("runId").ifEmpty { null }
        val cur = activeVoice
        if (runId != null && cur?.second != null && runId != cur.second) return
        if (sid == null || cur?.first == null || sid == cur.first) {
            voiceInput.cancel(this, runId)
        }
    }

    /** 面板隐藏或关闭时停止归属本面板的语音采集，防止后台静默收音。 */
    fun stopVoice() {
        voiceInput.stopForOwner(this)
    }

    private fun handleVoiceEvent(event: VoiceHostEvent) {
        val cur = activeVoice
        val runId = event.runId ?: cur?.second
        val sessionId = cur?.first
        when (event) {
            is VoiceHostEvent.State -> {
                pushToWeb(editorFrame(linkedMapOf(
                    "type" to "voiceState",
                    "sessionId" to sessionId,
                    "runId" to runId,
                    "state" to event.state,
                )))
                if (event.state == "idle" && (runId == null || cur?.second == runId)) {
                    activeVoice = null
                }
            }
            is VoiceHostEvent.Partial -> {
                pushToWeb(editorFrame(linkedMapOf(
                    "type" to "voicePartial",
                    "sessionId" to sessionId,
                    "runId" to runId,
                    "text" to event.text,
                )))
            }
            is VoiceHostEvent.Level -> {
                pushToWeb(editorFrame(linkedMapOf(
                    "type" to "voiceLevel",
                    "sessionId" to sessionId,
                    "runId" to runId,
                    "value" to event.value,
                )))
            }
            is VoiceHostEvent.Final -> {
                pushToWeb(editorFrame(linkedMapOf(
                    "type" to "voiceFinal",
                    "sessionId" to sessionId,
                    "runId" to runId,
                    "text" to event.text,
                )))
            }
            is VoiceHostEvent.Error -> {
                val message = voiceErrorMessage(event.code, event.message)
                pushToWeb(editorFrame(linkedMapOf(
                    "type" to "voiceError",
                    "sessionId" to sessionId,
                    "runId" to runId,
                    "code" to event.code,
                    "message" to message,
                )))
                showVoiceWarning(message, voiceSettingsUrl(event.code))
            }
        }
    }

    private fun voiceSettingsUrl(code: String): String? = when (code) {
        "dictation_disabled", "on_device_unavailable" -> "x-apple.systempreferences:com.apple.Keyboard-Settings.extension"
        "mic_denied" -> "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        "speech_denied" -> "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"
        else -> null
    }

    private fun voiceErrorMessage(code: String, detail: String): String = when (code) {
        "unsupported" -> "Voice input is only supported on macOS 12+"
        "mic_denied" -> SemaBundle.message("voice.micDenied")
        "speech_denied" -> SemaBundle.message("voice.speechDenied")
        "on_device_unavailable" -> SemaBundle.message("voice.onDeviceUnavailable")
        "locale_unavailable" -> SemaBundle.message("voice.localeUnavailable")
        "dictation_disabled" -> SemaBundle.message("voice.dictationDisabled")
        "helper_prepare_failed" -> "Failed to prepare voice helper: ${detail.ifEmpty { "Unknown error" }}"
        else -> "Voice recognition failed: ${detail.ifEmpty { code }}"
    }

    private fun showVoiceWarning(message: String, settingsUrl: String?) {
        ApplicationManager.getApplication().invokeLater {
            val notification = NotificationGroupManager.getInstance()
                .getNotificationGroup("Sema Code")
                .createNotification("Sema Code", message, NotificationType.WARNING)
            if (settingsUrl != null) {
                notification.addAction(NotificationAction.createSimpleExpiring(SemaBundle.message("voice.openSettings")) {
                    runCatching { ProcessBuilder("/usr/bin/open", settingsUrl).start() }
                        .onFailure { log.warn("[sema][voice] 打开系统设置失败: $settingsUrl", it) }
                })
            }
            notification.notify(project)
        }
    }

    fun dispose() {
        stopVoice()
        activeVoice = null
        sidecar.disconnect(conn)
    }

    private fun platform(): String {
        val os = System.getProperty("os.name").lowercase()
        return when {
            os.contains("mac") || os.contains("darwin") -> "darwin"
            os.contains("win") -> "win32"
            else -> "linux"
        }
    }

    private fun toMap(el: com.google.gson.JsonElement?): Map<String, Any?> {
        if (el == null || !el.isJsonObject) return emptyMap()
        val out = LinkedHashMap<String, Any?>()
        for ((k, v) in el.asJsonObject.entrySet()) out[k] = jsonToAny(v)
        return out
    }

    private fun jsonToAny(el: com.google.gson.JsonElement?): Any? {
        if (el == null || el.isJsonNull) return null
        if (el.isJsonPrimitive) {
            val p = el.asJsonPrimitive
            return when {
                p.isBoolean -> p.asBoolean
                p.isNumber -> { val d = p.asDouble; if (d == d.toLong().toDouble()) d.toLong() else d }
                else -> p.asString
            }
        }
        if (el.isJsonArray) return el.asJsonArray.map { jsonToAny(it) }
        if (el.isJsonObject) return toMap(el)
        return null
    }

    private fun JsonObject.str(key: String): String = get(key)?.takeIf { !it.isJsonNull }?.asString ?: ""
}
