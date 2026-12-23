package com.sema.voice

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.util.SystemInfo
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.StandardProtocolFamily
import java.net.UnixDomainSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.Channels
import java.nio.channels.ServerSocketChannel
import java.nio.channels.SocketChannel
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** 宿主侧语音输入事件（与 VSCode MacVoiceInput 的 VoiceHostEvent 契约一致）。 */
sealed class VoiceHostEvent {
    abstract val runId: String?

    data class State(override val runId: String?, val state: String) : VoiceHostEvent()
    data class Partial(override val runId: String?, val text: String) : VoiceHostEvent()
    data class Level(override val runId: String?, val value: Double) : VoiceHostEvent()
    data class Final(override val runId: String?, val text: String) : VoiceHostEvent()
    data class Error(override val runId: String?, val code: String, val message: String) : VoiceHostEvent()
}

/**
 * macOS 语音输入（Application 级单例）：
 * 复用已公证的 VoiceHelper.app，经 LaunchServices（/usr/bin/open -n）以独立 App 拉起，
 * 使其拥有独立的 TCC 权限主体，再通过本地 Unix Domain Socket 双向 NDJSON 通信。
 *
 * 多项目窗口共享同一个单例：新会话开始前自动终止旧会话，避免多窗口抢占麦克风或事件串台。
 */
class MacVoiceInput : Disposable {
    private val log = logger<MacVoiceInput>()
    private val gson = Gson()
    private val lock = Any()
    private val scheduler = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "sema-voice-timer").apply { isDaemon = true }
    }

    @Volatile
    private var active: ActiveSession? = null

    @Volatile
    private var preparedAppPath: String? = null

    private enum class SessionPhase { PREPARING, CONNECTING, LISTENING, STOPPING, CLOSED }

    private class ActiveSession(
        val owner: Any,
        val runId: String?,
        val emit: (VoiceHostEvent) -> Unit,
    ) {
        @Volatile var phase: SessionPhase = SessionPhase.PREPARING
        @Volatile var server: ServerSocketChannel? = null
        @Volatile var socketPath: Path? = null
        @Volatile var socket: SocketChannel? = null
        @Volatile var pid: Long? = null
        @Volatile var killTimer: ScheduledFuture<*>? = null
        @Volatile var connectTimer: ScheduledFuture<*>? = null
        @Volatile var errorEmitted: Boolean = false
        @Volatile var done: Boolean = false
    }

    companion object {
        private const val STABLE_APP_NAME = "SemaCodeVoiceHelper.app"
        private const val RESOURCE_PREFIX = "/assets/macos-voice-helper"
        private const val INDEX_RESOURCE = "$RESOURCE_PREFIX/voice-helper-index.json"
        /** Unix Domain Socket sun_path 在 macOS 上限为 104 字节，留足余量 */
        private const val MAX_UNIX_SOCKET_PATH = 96
        /** VoiceHelper.app 的 LSMinimumSystemVersion / minos 为 macOS 12.0 */
        private const val MIN_MACOS_MAJOR = 12
        private val random = SecureRandom()

        /** 重点词提示列表：传递给 macOS Speech 的 contextualStrings，修改后无需重编 Swift */
        val VOICE_CONTEXTUAL_TERMS: List<String> = listOf(
            // AI / Sema 核心词
            "Sema", "Sema Code", "MCP", "Agent", "Skill", "Hook", "Subagent",
            "Plan", "Prompt", "Token", "Context", "Rule", "Memory",
            // Git / 协作高频词
            "Git", "Commit", "Branch", "Merge", "Rebase", "Diff", "GitHub",
            // 编码 / 排障高频词
            "Bug", "Debug", "Mock", "demo", "Build", "Compile",
            // 技术栈 / 组件
            "JetBrains", "IntelliJ", "WebView", "Terminal", "JSON", "Markdown",
            "README", "TypeScript", "Kotlin", "Java", "Docker",
        )

        fun instance(): MacVoiceInput =
            ApplicationManager.getApplication().getService(MacVoiceInput::class.java)
    }

    /** 仅允许本地 macOS 12+ 桌面宿主：排除非 macOS、低于 macOS 12 及无头/远程后端。 */
    fun isSupported(): Boolean {
        if (!SystemInfo.isMac) return false
        if (parseMacOsMajor() < MIN_MACOS_MAJOR) return false
        if (ApplicationManager.getApplication().isHeadlessEnvironment) return false
        if (java.awt.GraphicsEnvironment.isHeadless()) return false
        // JetBrains Remote Development 后端运行在无本地音频权限的远端主机
        if (System.getProperty("idea.is.internal.remote") == "true") return false
        return true
    }

    fun start(owner: Any, runId: String?, emit: (VoiceHostEvent) -> Unit) {
        if (!isSupported()) {
            emit(VoiceHostEvent.Error(runId, "unsupported", "Voice input is only supported on local macOS 12+ desktop"))
            return
        }
        val prev: ActiveSession?
        val session = ActiveSession(owner, runId, emit)
        synchronized(lock) {
            prev = active
            active = session
        }
        if (prev != null) {
            terminateSession(prev)
            // 若旧会话属于其他窗口/实例，通知其复位到空闲，防止按钮卡住
            if (prev.owner !== owner) {
                safeEmit(prev, VoiceHostEvent.State(prev.runId, "idle"))
            }
        }
        safeEmit(session, VoiceHostEvent.State(session.runId, "preparing"))

        ApplicationManager.getApplication().executeOnPooledThread {
            startAsync(session)
        }
    }

    fun stop(owner: Any, runId: String? = null) {
        val session: ActiveSession
        synchronized(lock) {
            val cur = active ?: return
            if (cur.owner !== owner || cur.phase == SessionPhase.CLOSED) return
            if (!runId.isNullOrEmpty() && !cur.runId.isNullOrEmpty() && cur.runId != runId) return
            cur.phase = SessionPhase.STOPPING
            session = cur
        }
        if (session.socket == null) {
            if (session.server == null) {
                finishSession(session)
                return
            }
            armForceStopTimer(session, 2000)
            return
        }
        sendStop(session)
    }

    /** 取消本次听写：立即终止辅助进程并释放资源，不等 final。 */
    fun cancel(owner: Any, runId: String? = null) {
        val session: ActiveSession
        synchronized(lock) {
            val cur = active ?: return
            if (cur.owner !== owner || cur.phase == SessionPhase.CLOSED) return
            if (!runId.isNullOrEmpty() && !cur.runId.isNullOrEmpty() && cur.runId != runId) return
            active = null
            session = cur
        }
        writeCommand(session.socket, "cancel\n")
        terminateSession(session)
        safeEmit(session, VoiceHostEvent.State(session.runId, "idle"))
    }

    /** 面板隐藏或销毁时仅停止归属该面板的活动录音。 */
    fun stopForOwner(owner: Any) {
        stop(owner, null)
    }

    override fun dispose() {
        val cur: ActiveSession?
        synchronized(lock) {
            cur = active
            active = null
        }
        if (cur != null) terminateSession(cur)
        runCatching { scheduler.shutdownNow() }
    }

    // ─── 内部实现 ────────────────────────────────────────────────────────────

    private fun startAsync(session: ActiveSession) {
        val appPath = try {
            prepareApp()
        } catch (e: Exception) {
            if (isActive(session)) {
                emitError(session, "helper_prepare_failed", e.message ?: e.toString())
                finishSession(session)
            }
            return
        }

        val socketPath = buildSocketPath()
        val server = try {
            Files.deleteIfExists(socketPath)
            ServerSocketChannel.open(StandardProtocolFamily.UNIX).apply {
                bind(UnixDomainSocketAddress.of(socketPath))
            }
        } catch (e: Exception) {
            runCatching { Files.deleteIfExists(socketPath) }
            if (isActive(session)) {
                emitError(session, "helper_prepare_failed", e.message ?: e.toString())
                finishSession(session)
            }
            return
        }

        synchronized(lock) {
            if (active !== session) {
                runCatching { server.close() }
                runCatching { Files.deleteIfExists(socketPath) }
                return
            }
            session.server = server
            session.socketPath = socketPath
            if (session.phase == SessionPhase.STOPPING) {
                // 在准备期间已被用户停止
                ApplicationManager.getApplication().executeOnPooledThread { finishSession(session) }
                return
            }
            session.phase = SessionPhase.CONNECTING
        }

        session.connectTimer = scheduler.schedule({
            if (isActive(session) && session.socket == null) {
                emitError(session, "helper_failed", "VoiceHelper did not start")
                finishSession(session)
            }
        }, 10, TimeUnit.SECONDS)

        // 启动独立 accept + 读循环线程
        ApplicationManager.getApplication().executeOnPooledThread {
            acceptAndReadLoop(session, server)
        }

        // 必须经 LaunchServices 启动，不能直接 exec 二进制：否则 TCC 会把责任进程归到 IDE，
        // 而 IDE 的 Info.plist 没有 NSSpeechRecognitionUsageDescription，会直接 SIGABRT
        try {
            val cmd = mutableListOf("/usr/bin/open", "-n", appPath, "--args", "--socket", socketPath.toString())
            if (VOICE_CONTEXTUAL_TERMS.isNotEmpty()) {
                cmd.add("--hints")
                cmd.add(gson.toJson(VOICE_CONTEXTUAL_TERMS))
            }
            val proc = ProcessBuilder(cmd)
                .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .redirectError(ProcessBuilder.Redirect.DISCARD)
                .start()
            val code = proc.waitFor()
            if (code != 0 && isActive(session) && session.socket == null) {
                emitError(session, "helper_failed", "open exited with code $code")
                finishSession(session)
            }
        } catch (e: Exception) {
            if (isActive(session)) {
                emitError(session, "helper_failed", e.message ?: e.toString())
                finishSession(session)
            }
        }
    }

    private fun acceptAndReadLoop(session: ActiveSession, server: ServerSocketChannel) {
        val socket: SocketChannel = try {
            server.accept()
        } catch (e: Exception) {
            // 正常取消/停止关闭 server 时会抛 AsynchronousCloseException / ClosedChannelException，忽略
            if (isActive(session) && session.phase != SessionPhase.STOPPING && session.phase != SessionPhase.CLOSED) {
                emitError(session, "helper_failed", e.message ?: "VoiceHelper connection failed")
                finishSession(session)
            }
            return
        }

        synchronized(lock) {
            if (active !== session || session.socket != null) {
                runCatching { socket.close() }
                return
            }
            session.socket = socket
            session.connectTimer?.cancel(false)
            session.connectTimer = null
        }

        if (session.phase == SessionPhase.STOPPING) {
            sendStop(session)
        }

        try {
            BufferedReader(InputStreamReader(Channels.newInputStream(socket), StandardCharsets.UTF_8)).use { reader ->
                while (isActive(session)) {
                    val line = reader.readLine() ?: break
                    handleHelperLine(session, line)
                }
            }
        } catch (e: Exception) {
            if (isActive(session) && session.phase != SessionPhase.STOPPING && session.phase != SessionPhase.CLOSED) {
                emitError(session, "helper_failed", e.message ?: "VoiceHelper read error")
            }
        } finally {
            if (isActive(session)) {
                if (!session.done && !session.errorEmitted && session.phase != SessionPhase.STOPPING) {
                    emitError(session, "helper_failed", "VoiceHelper exited unexpectedly")
                }
                finishSession(session)
            }
        }
    }

    private fun handleHelperLine(session: ActiveSession, line: String) {
        if (!isActive(session)) return
        val msg = runCatching { gson.fromJson(line, JsonObject::class.java) }.getOrNull() ?: return
        val type = msg.get("type")?.takeIf { !it.isJsonNull }?.asString ?: return
        when (type) {
            "pid" -> {
                val p = msg.get("pid")?.takeIf { !it.isJsonNull }?.asLong
                if (p != null && p > 0) session.pid = p
            }
            "status" -> {
                val stage = msg.get("stage")?.takeIf { !it.isJsonNull }?.asString
                if (stage == "permissions" && session.phase != SessionPhase.STOPPING) {
                    safeEmit(session, VoiceHostEvent.State(session.runId, "preparing"))
                }
            }
            "listening" -> {
                if (session.phase == SessionPhase.STOPPING) {
                    sendStop(session)
                } else {
                    session.phase = SessionPhase.LISTENING
                    safeEmit(session, VoiceHostEvent.State(session.runId, "listening"))
                }
            }
            "partial" -> {
                val text = msg.get("text")?.takeIf { !it.isJsonNull }?.asString ?: return
                safeEmit(session, VoiceHostEvent.Partial(session.runId, text))
            }
            "level" -> {
                val v = msg.get("value")?.takeIf { !it.isJsonNull }?.asDouble ?: return
                if (v.isFinite()) {
                    safeEmit(session, VoiceHostEvent.Level(session.runId, v.coerceIn(0.0, 1.0)))
                }
            }
            "final" -> {
                val text = msg.get("text")?.takeIf { !it.isJsonNull }?.asString ?: return
                safeEmit(session, VoiceHostEvent.Final(session.runId, text))
            }
            "error" -> {
                val code = msg.get("code")?.takeIf { !it.isJsonNull }?.asString ?: "failed"
                val detail = msg.get("message")?.takeIf { !it.isJsonNull }?.asString ?: ""
                emitError(session, code, detail)
            }
            "done" -> {
                session.done = true
            }
        }
    }

    private fun sendStop(session: ActiveSession) {
        writeCommand(session.socket, "stop\n")
        armForceStopTimer(session, 3000)
    }

    private fun writeCommand(socket: SocketChannel?, cmd: String) {
        if (socket == null || !socket.isOpen) return
        runCatching {
            val buf = ByteBuffer.wrap(cmd.toByteArray(StandardCharsets.UTF_8))
            while (buf.hasRemaining()) {
                socket.write(buf)
            }
        }
    }

    private fun armForceStopTimer(session: ActiveSession, delayMs: Long) {
        synchronized(lock) {
            if (session.killTimer != null || session.phase == SessionPhase.CLOSED) return
            session.killTimer = scheduler.schedule({
                if (isActive(session)) {
                    killHelperProcess(session, force = true)
                    finishSession(session)
                }
            }, delayMs, TimeUnit.MILLISECONDS)
        }
    }

    private fun killHelperProcess(session: ActiveSession, force: Boolean) {
        val pid = session.pid ?: return
        runCatching {
            ProcessHandle.of(pid).ifPresent { ph ->
                if (force) ph.destroyForcibly() else ph.destroy()
            }
        }
    }

    private fun terminateSession(session: ActiveSession) {
        session.phase = SessionPhase.CLOSED
        killHelperProcess(session, force = false)
        cleanupSession(session)
    }

    private fun cleanupSession(session: ActiveSession) {
        session.phase = SessionPhase.CLOSED
        session.killTimer?.cancel(false)
        session.killTimer = null
        session.connectTimer?.cancel(false)
        session.connectTimer = null
        runCatching { session.socket?.close() }
        session.socket = null
        runCatching { session.server?.close() }
        session.server = null
        session.socketPath?.let { p -> runCatching { Files.deleteIfExists(p) } }
        session.socketPath = null
    }

    private fun finishSession(session: ActiveSession) {
        synchronized(lock) {
            if (active !== session) return
            active = null
        }
        cleanupSession(session)
        safeEmit(session, VoiceHostEvent.State(session.runId, "idle"))
    }

    private fun emitError(session: ActiveSession, code: String, message: String) {
        session.errorEmitted = true
        safeEmit(session, VoiceHostEvent.Error(session.runId, code, message))
    }

    private fun safeEmit(session: ActiveSession, event: VoiceHostEvent) {
        runCatching { session.emit(event) }
            .onFailure { log.warn("[sema][voice] emit 事件失败: type=${event::class.simpleName}, runId=${event.runId}", it) }
    }

    private fun isActive(session: ActiveSession): Boolean = synchronized(lock) { active === session }

    /**
     * 将内置已公证的 VoiceHelper.app 原样字节释放到固定持久化目录（PathManager.getSystemPath()/sema/voice-helper/）：
     * - 插件升级路径变化后，只要二进制/签名内容未变即可复用既有 TCC 授权；
     * - version.txt 放在 .app 同级父目录，绝不向 .app 内部写入任何额外文件，确保代码签名与 stapled 公证票据完好无损。
     */
    @Synchronized
    private fun prepareApp(): String {
        val cached = preparedAppPath
        if (cached != null && File(cached, "Contents/MacOS/VoiceHelper").isFile) {
            return cached
        }
        val manifestStream = javaClass.getResourceAsStream(INDEX_RESOURCE)
            ?: throw IllegalStateException("VoiceHelper manifest is missing from plugin resources")
        val relPaths = manifestStream.use {
            gson.fromJson(InputStreamReader(it, StandardCharsets.UTF_8), Array<String>::class.java)?.toList()
        } ?: emptyList()
        if (relPaths.isEmpty()) {
            throw IllegalStateException("VoiceHelper.app is missing from plugin resources")
        }

        // 读取全部资源字节并计算内容指纹（约 356 KB，内存开销极小）
        val digest = MessageDigest.getInstance("SHA-1")
        val payloads = LinkedHashMap<String, ByteArray>(relPaths.size)
        for (rel in relPaths) {
            val resPath = "$RESOURCE_PREFIX/VoiceHelper.app/$rel"
            val bytes = javaClass.getResourceAsStream(resPath)?.use { it.readBytes() }
                ?: throw IllegalStateException("Missing VoiceHelper resource: $rel")
            digest.update(rel.toByteArray(StandardCharsets.UTF_8))
            digest.update(bytes)
            payloads[rel] = bytes
        }
        val hash = digest.digest().joinToString("") { "%02x".format(it) }.take(16)

        val targetDir = File(PathManager.getSystemPath(), "sema/voice-helper")
        val targetApp = File(targetDir, STABLE_APP_NAME)
        val targetBin = File(targetApp, "Contents/MacOS/VoiceHelper")
        val marker = File(targetDir, "version.txt")

        val currentMarker = runCatching { marker.readText(StandardCharsets.UTF_8).trim() }.getOrDefault("")
        if (!targetBin.isFile || currentMarker != hash) {
            targetDir.mkdirs()
            if (targetApp.exists()) targetApp.deleteRecursively()
            for ((rel, bytes) in payloads) {
                val out = File(targetApp, rel)
                out.parentFile?.mkdirs()
                out.writeBytes(bytes)
            }
            // 仅恢复可执行权限（0755），不修改任何字节，不影响签名与公证
            targetBin.setExecutable(true, false)
            marker.writeText(hash, StandardCharsets.UTF_8)
        }
        preparedAppPath = targetApp.absolutePath
        return targetApp.absolutePath
    }

    private fun buildSocketPath(): Path {
        val pid = ProcessHandle.current().pid()
        val rand = ByteArray(3).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it) }
        val fileName = "sema-v-$pid-${System.currentTimeMillis().toString(36)}-$rand.sock"
        val tmpDir = System.getProperty("java.io.tmpdir") ?: "/tmp"
        val candidate = File(tmpDir, fileName).path
        val chosen = if (candidate.toByteArray(StandardCharsets.UTF_8).size <= MAX_UNIX_SOCKET_PATH) {
            candidate
        } else {
            "/tmp/$fileName"
        }
        return Path.of(chosen)
    }

    private fun parseMacOsMajor(): Int {
        val ver = SystemInfo.OS_VERSION
        val first = ver.split('.').firstOrNull() ?: return 0
        return first.toIntOrNull() ?: 0
    }
}
