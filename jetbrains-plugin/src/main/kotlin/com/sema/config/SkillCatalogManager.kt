package com.sema.config

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.google.gson.reflect.TypeToken
import com.intellij.ide.util.PropertiesComponent
import com.intellij.openapi.components.Service
import com.intellij.openapi.diagnostic.logger
import semacore.SemaCore
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicInteger

/**
 * Skill 市场（JB 版）：1:1 移植 VSCode 端 src/managers/SkillCatalogManager.ts。
 *   - 资源由 build.gradle.kts 的 syncSkillAssets 从主工程 resources/skills 同步到插件资源 assets/skills，
 *     jar 内无法列目录，另由 genSkillIndex 生成 assets/skills-index.json（全部文件相对路径）
 *   - 本地目录形式 <id>/（含 SKILL.md，可选 card.json）：安装 = 按清单逐个拷贝
 *   - 远程配置形式 <id>.json（card + source）：安装 = 复用 GitHubFetch 从 GitHub 拉取目标子目录
 *   - 安装目标：用户级 ~/.sema/skills/<id> 或项目级 <project>/.sema/skills/<id>；同名目录存在即视为已安装
 *   - card.defaultInstall 的技能首次打开工具窗口时自动装到用户级，已处理 id 持久化（用户卸载后不再重装）；
 *     升级后首次打开按插件资源覆盖用户级已有目录（见 syncDefaultSkills，由 BuiltinResourcesSync 调度）
 */
@Service(Service.Level.APP)
class SkillCatalogManager {
    private val log = logger<SkillCatalogManager>()
    private val gson = Gson()
    private val props = PropertiesComponent.getInstance()

    companion object {
        private const val ASSETS_DIR = "assets/skills"
        private const val INDEX_PATH = "assets/skills-index.json"
        private const val DEFAULT_SKILLS_INSTALLED_KEY = "sema.defaultSkillsInstalled"
        private const val MAX_TARBALL_BYTES = 100 * 1024 * 1024

        fun instance(): SkillCatalogManager =
            com.intellij.openapi.application.ApplicationManager.getApplication().getService(SkillCatalogManager::class.java)
    }

    private data class Card(
        val name: String? = null,
        val description: String? = null,
        val category: String? = null,
        val order: Double? = null,
        val defaultInstall: Boolean? = null,
    )

    /** files：本地目录形式下目录内全部文件的相对路径 */
    private data class SkillRes(
        val id: String,
        val card: Card,
        val skillName: String,
        val files: List<String>? = null,
        val source: GitHubSource? = null,
        val strategy: GitHubFetchStrategy = GitHubFetchStrategy.TARBALL,
    )

    // 资源随插件打包不可变，扫描一次即可
    private val resources: List<SkillRes> by lazy { scan() }

    private fun readResource(path: String): ByteArray? =
        SkillCatalogManager::class.java.classLoader.getResourceAsStream(path)?.use { it.readBytes() }

    private fun readResourceText(path: String): String? = readResource(path)?.toString(Charsets.UTF_8)

    private fun parseJson(text: String?): JsonObject? =
        text?.let { runCatching { gson.fromJson(it, JsonObject::class.java) }.getOrNull() }

    private fun JsonObject.optStr(key: String): String? =
        get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun parseCard(obj: JsonObject?): Card {
        if (obj == null) return Card()
        return Card(
            name = obj.optStr("name"),
            description = obj.optStr("description"),
            category = obj.optStr("category"),
            order = obj.get("order")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asDouble,
            defaultInstall = obj.get("defaultInstall")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean,
        )
    }

    /** SKILL.md frontmatter 兜底解析：card.json 缺失时取 name/description 当展示文案 */
    private fun parseFrontmatter(text: String?): Card {
        if (text == null) return Card()
        val m = Regex("^---\\r?\\n([\\s\\S]*?)\\r?\\n---").find(text) ?: return Card()
        val lines = m.groupValues[1].split(Regex("\\r?\\n"))
        fun pick(key: String): String? {
            val idx = lines.indexOfFirst { it.startsWith("$key:") }
            if (idx == -1) return null
            val inline = lines[idx].substring(key.length + 1).trim()
            // 块标量：|（保留换行）或 >（折叠为空格），兼容 |- >- |+ >+ 变体
            if (Regex("^[|>][+-]?$").matches(inline)) {
                val block = mutableListOf<String>()
                for (i in idx + 1 until lines.size) {
                    if (lines[i].isBlank()) { block.add(""); continue }
                    if (!lines[i][0].isWhitespace()) break
                    block.add(lines[i].trim())
                }
                while (block.isNotEmpty() && block.last().isEmpty()) block.removeAt(block.size - 1)
                return block.joinToString(if (inline[0] == '>') " " else "\n").ifEmpty { null }
            }
            return inline.replace(Regex("^[\"']|[\"']$"), "").ifEmpty { null }
        }
        return Card(name = pick("name"), description = pick("description"))
    }

    /** 扫描内置资源。id 取子目录名 / 文件名（无路径分隔符），install/uninstall 按 id 在扫描结果中找回，天然白名单 */
    private fun scan(): List<SkillRes> {
        val index: List<String> = readResourceText(INDEX_PATH)?.let {
            runCatching { gson.fromJson<List<String>>(it, object : TypeToken<List<String>>() {}.type) }.getOrNull()
        } ?: return emptyList()
        val out = mutableListOf<SkillRes>()
        // 本地目录形式：按首段目录名分组
        index.filter { it.contains('/') }.groupBy { it.substringBefore('/') }.forEach { (id, paths) ->
            val files = paths.map { it.substringAfter('/') }
            if ("SKILL.md" !in files) return@forEach
            val fm = parseFrontmatter(readResourceText("$ASSETS_DIR/$id/SKILL.md"))
            val card = parseJson(readResourceText("$ASSETS_DIR/$id/card.json"))?.let { parseCard(it) } ?: fm
            out.add(SkillRes(id, card, fm.name ?: id, files = files))
        }
        // 远程配置形式：顶层 <id>.json
        index.filter { !it.contains('/') && it.endsWith(".json") }.forEach { name ->
            val conf = parseJson(readResourceText("$ASSETS_DIR/$name")) ?: return@forEach
            val source = GitHubFetch.parseGitHubSource(conf.get("source")?.takeIf { it.isJsonObject }?.asJsonObject, "HEAD") ?: return@forEach
            val skillName = conf.optStr("skillName")?.trim()?.ifEmpty { null } ?: source.path.substringAfterLast('/')
            val strategy = GitHubFetch.parseStrategy(conf.optStr("strategy"), GitHubFetchStrategy.TARBALL)
            out.add(SkillRes(name.removeSuffix(".json"), parseCard(conf.getAsJsonObject("card")), skillName, source = source, strategy = strategy))
        }
        // 组内展示顺序：card.order 小的在前（缺省排最后），同序按 id 字母序
        return out.sortedWith(compareBy<SkillRes> { it.card.order ?: Double.POSITIVE_INFINITY }.thenBy { it.id })
    }

    private fun find(id: String): SkillRes =
        resources.find { it.id == id } ?: throw IllegalStateException("Skill resource not found: $id")

    fun skillDir(scope: String, id: String, projectRoot: String?): File {
        if (scope == "project") {
            if (projectRoot.isNullOrEmpty()) throw IllegalStateException("No workspace folder is open")
            return File(projectRoot, ".sema/skills/$id")
        }
        return File(SemaCore.getSemaRootDir(), "skills/$id")
    }

    fun listCatalog(projectRoot: String?): List<Map<String, Any?>> = resources.map { r ->
        linkedMapOf(
            "id" to r.id,
            "name" to (r.card.name ?: r.id),
            "description" to (r.card.description ?: ""),
            "category" to r.card.category,
            "skillName" to r.skillName,
            "repo" to r.source?.repo,
            "repoUrl" to r.source?.let { GitHubFetch.githubTreeUrl(it) },
            "installedUser" to skillDir("user", r.id, null).exists(),
            "installedProject" to (!projectRoot.isNullOrEmpty() && skillDir("project", r.id, projectRoot).exists()),
        )
    }

    /** 拉取远程技能：先在临时目录下载解压校验，成功后才替换目标目录（失败不留半截） */
    private fun fetchRemoteSkill(r: SkillRes, dest: File) {
        val source = r.source!!
        val tmp = Files.createTempDirectory("sema-skill-").toFile()
        try {
            val stageDir = File(tmp, "stage")
            GitHubFetch.fetchGitHubDir(
                source,
                stageDir,
                FetchGitHubDirOptions(
                    strategy = r.strategy,
                    maxTarballBytes = MAX_TARBALL_BYTES,
                    selectFiles = { relFiles ->
                        if ("SKILL.md" !in relFiles) {
                            throw IllegalStateException("${source.path}/SKILL.md not found in package")
                        }
                        relFiles
                    },
                ),
            )
            dest.deleteRecursively()
            dest.parentFile?.mkdirs()
            stageDir.copyRecursively(dest, overwrite = true)
        } finally {
            tmp.deleteRecursively()
        }
    }

    /** 安装；同名已存在且未确认覆盖时返回 false（需确认），由调用方二次确认后带 overwrite 重发 */
    fun install(id: String, scope: String, overwrite: Boolean, projectRoot: String?): Boolean {
        val r = find(id)
        val dest = skillDir(scope, r.id, projectRoot)
        if (dest.exists() && !overwrite) return false
        if (r.files != null) {
            dest.deleteRecursively()
            for (rel in r.files) {
                val bytes = readResource("$ASSETS_DIR/${r.id}/$rel") ?: throw IllegalStateException("Missing plugin resource: $ASSETS_DIR/${r.id}/$rel")
                val f = File(dest, rel)
                f.parentFile.mkdirs()
                f.writeBytes(bytes)
            }
        } else {
            fetchRemoteSkill(r, dest)
        }
        return true
    }

    /** 卸载：删掉用户级与项目级（若有）的同名目录；返回 skillName 供调用方清理禁用残留 */
    fun uninstall(id: String, projectRoot: String?): String {
        val r = find(id)
        skillDir("user", r.id, null).deleteRecursively()
        if (!projectRoot.isNullOrEmpty()) skillDir("project", r.id, projectRoot).deleteRecursively()
        return r.skillName
    }

    /**
     * 默认安装 / 升级同步（由 BuiltinResourcesSync 在池线程调用，对齐 VSCode SkillCatalogManager.syncDefaultSkills）：card.defaultInstall 的技能。
     *   - 未处理过的 id：用户级没有同名目录就装（有则视为已处理，不覆盖）；下载失败的不计入，下次启动重试。
     *   - upgraded（升级后首次打开）：用户级已有目录的一律按插件资源覆盖（用户卸载过的不重装）。
     * 处理完的新 id 持久化（用户之后卸载也不再重装）；返回失败个数，升级同步有失败则调用方不落版本号。
     */
    fun syncDefaultSkills(upgraded: Boolean): Int {
        val handled: List<String> = props.getValue(DEFAULT_SKILLS_INSTALLED_KEY)?.let {
            runCatching { gson.fromJson<List<String>>(it, object : TypeToken<List<String>>() {}.type) }.getOrNull()
        } ?: emptyList()
        val all = resources.filter { it.card.defaultInstall == true }
        val failed = AtomicInteger(0)
        val done = all.map { r ->
            CompletableFuture.supplyAsync {
                val exists = skillDir("user", r.id, null).exists()
                val isNew = r.id !in handled
                try {
                    if (isNew && !exists) install(r.id, "user", false, null)
                    else if (upgraded && exists) install(r.id, "user", true, null)
                    if (isNew) r.id else null
                } catch (e: Exception) {
                    failed.incrementAndGet()
                    log.warn("[skill-catalog] default skill ${r.id} ${if (exists) "upgrade" else "install"} failed: ${e.message}")
                    null
                }
            }
        }.mapNotNull { it.join() }
        if (done.isNotEmpty()) props.setValue(DEFAULT_SKILLS_INSTALLED_KEY, gson.toJson((handled + done).distinct()))
        return failed.get()
    }
}
