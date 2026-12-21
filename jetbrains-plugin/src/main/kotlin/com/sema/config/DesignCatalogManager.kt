package com.sema.config

import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.google.gson.JsonObject
import com.google.gson.reflect.TypeToken
import com.intellij.openapi.components.Service
import semacore.SemaCore
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.file.Files
import java.util.concurrent.Executors
import java.util.zip.ZipInputStream

/**
 * Design 市场（JB 版，仓库包维度）：1:1 移植 VSCode 端 src/managers/DesignCatalogManager.ts。
 *   - 资源由 build.gradle.kts 的 syncDesignAssets 从主工程 resources/designs 同步到插件资源 assets/designs，
 *     jar 内无法列目录，另由 genDesignIndex 生成 assets/designs-index.json（全部文件相对路径）
 *   - 每个 JSON 对应一个 GitHub 仓库资源集合卡片（kind=system 取 DESIGN.md，kind=skill 取含 SKILL.md 的整目录）
 *   - 精准拉取：优先 GitHub Git Trees API 筛目标子目录，再并发走 raw.githubusercontent.com 只下载所需文件；
 *     Trees API 403/429 限流时回退 codeload zip 并只解压匹配文件
 *   - 安装记录落 ~/.sema/designs/.hub-installed.json（记录每个包实际写入的 <subId> 列表），
 *     跨包/用户自建同名目录默认跳过不覆盖；卸载时仅删除本包拥有的目录
 */
@Service(Service.Level.APP)
class DesignCatalogManager {
    private val gson = Gson()
    private val gsonPretty = GsonBuilder().setPrettyPrinting().create()

    companion object {
        private const val ASSETS_DIR = "assets/designs"
        private const val INDEX_PATH = "assets/designs-index.json"
        private const val FILE_MAX_BYTES = 10 * 1024 * 1024
        private const val ZIP_MAX_BYTES = 150 * 1024 * 1024
        private const val REQUEST_TIMEOUT_MS = 30_000
        private const val ZIP_TIMEOUT_MS = 60_000
        private const val DOWNLOAD_CONCURRENCY = 12
        private const val MAX_REDIRECTS = 5

        fun instance(): DesignCatalogManager =
            com.intellij.openapi.application.ApplicationManager.getApplication().getService(DesignCatalogManager::class.java)
    }

    private data class Card(
        val name: String? = null,
        val subtitle: String? = null,
        val description: String? = null,
        val order: Double? = null,
    )

    private data class RemoteSource(val repo: String, val ref: String, val path: String)

    private data class DesignPack(
        val id: String,
        val kind: String,
        val card: Card,
        val requires: List<String> = emptyList(),
        val source: RemoteSource,
    )

    private data class InstalledPackRecord(
        val kind: String = "",
        val repo: String = "",
        val ref: String = "",
        val items: List<String> = emptyList(),
        val installedAt: Long = 0,
    )

    private class HttpStatusException(val statusCode: Int, url: String) : Exception("HTTP $statusCode ($url)")

    private fun readResource(path: String): ByteArray? =
        DesignCatalogManager::class.java.classLoader.getResourceAsStream(path)?.use { it.readBytes() }

    private fun readResourceText(path: String): String? = readResource(path)?.toString(Charsets.UTF_8)

    private fun parseJson(text: String?): JsonObject? =
        text?.let { runCatching { gson.fromJson(it, JsonObject::class.java) }.getOrNull() }

    private fun JsonObject.optStr(key: String): String? =
        get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun parseCard(obj: JsonObject?): Card {
        if (obj == null) return Card()
        return Card(
            name = obj.optStr("name"),
            subtitle = obj.optStr("subtitle"),
            description = obj.optStr("description"),
            order = obj.get("order")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asDouble,
        )
    }

    private fun parseRemoteSource(v: JsonObject?): RemoteSource? {
        if (v == null) return null
        val repo = v.optStr("repo") ?: return null
        if (!Regex("^[\\w.-]+/[\\w.-]+$").matches(repo)) return null
        val refEl = v.get("ref")
        val ref = if (refEl == null || refEl.isJsonNull || (refEl.isJsonPrimitive && refEl.asString == "")) "main"
                  else v.optStr("ref") ?: return null
        if (!Regex("^[\\w./-]+$").matches(ref)) return null
        val path = v.optStr("path") ?: return null
        if (path.isEmpty() || path.contains("..")) return null
        val normalized = path.trim('/')
        if (normalized.isEmpty()) return null
        return RemoteSource(repo, ref, normalized)
    }

    private fun encodeSegment(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    private fun encodePathSegments(relPath: String): String = relPath.split('/').joinToString("/") { encodeSegment(it) }

    private fun entryFileOf(kind: String): String = if (kind == "system") "DESIGN.md" else "SKILL.md"

    private fun isValidSubId(id: String): Boolean =
        Regex("^[a-zA-Z0-9._-]+$").matches(id) && id != "." && id != ".." && !id.startsWith("_")

    /** 扫描内置资源（assets/designs 下的 json），每个文件对应一张市场卡片 */
    private fun scan(): List<DesignPack> {
        val index: List<String> = readResourceText(INDEX_PATH)?.let {
            runCatching { gson.fromJson<List<String>>(it, object : TypeToken<List<String>>() {}.type) }.getOrNull()
        } ?: return emptyList()
        val out = mutableListOf<DesignPack>()
        index.filter { !it.contains('/') && it.endsWith(".json") }.forEach { name ->
            val conf = parseJson(readResourceText("$ASSETS_DIR/$name")) ?: return@forEach
            val kind = conf.optStr("kind")?.takeIf { it == "system" || it == "skill" } ?: return@forEach
            val source = parseRemoteSource(conf.get("source")?.takeIf { it.isJsonObject }?.asJsonObject) ?: return@forEach
            val requires = conf.get("requires")?.takeIf { it.isJsonArray }?.asJsonArray
                ?.mapNotNull { el -> el.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString }
                ?: emptyList()
            out.add(DesignPack(name.removeSuffix(".json"), kind, parseCard(conf.get("card")?.takeIf { it.isJsonObject }?.asJsonObject), requires, source))
        }
        // requires 仅保留指向已声明资源包且非自身的 id，避免无效依赖
        val ids = out.map { it.id }.toSet()
        return out
            .map { p -> p.copy(requires = p.requires.filter { it != p.id && it in ids }) }
            .sortedWith(compareBy<DesignPack> { it.card.order ?: Double.POSITIVE_INFINITY }.thenBy { it.id })
    }

    /** 收集 pack 的依赖包 id（传递闭包，已去重且不含自身） */
    private fun resolveRequires(pack: DesignPack, packs: List<DesignPack>): List<String> {
        val byId = packs.associateBy { it.id }
        val seen = LinkedHashSet<String>()
        val queue = ArrayDeque(pack.requires)
        while (queue.isNotEmpty()) {
            val id = queue.removeFirst()
            if (id == pack.id || id in seen) continue
            val dep = byId[id] ?: continue
            seen.add(id)
            queue.addAll(dep.requires)
        }
        return seen.toList()
    }

    private fun find(id: String): DesignPack =
        scan().find { it.id == id } ?: throw IllegalStateException("Design pack not found: $id")

    fun designsRootDir(): File = File(SemaCore.getSemaRootDir(), "designs")

    fun kindRootDir(kind: String): File =
        File(designsRootDir(), if (kind == "system") "design-systems" else "skills")

    private fun stateFile(): File = File(designsRootDir(), ".hub-installed.json")

    private fun readState(): MutableMap<String, InstalledPackRecord> {
        val text = runCatching { stateFile().takeIf { it.isFile }?.readText(Charsets.UTF_8) }.getOrNull()
            ?: return mutableMapOf()
        return runCatching {
            gson.fromJson<Map<String, InstalledPackRecord>>(text, object : TypeToken<Map<String, InstalledPackRecord>>() {}.type)
                ?.toMutableMap()
        }.getOrNull() ?: mutableMapOf()
    }

    private fun writeState(state: Map<String, InstalledPackRecord>) {
        val file = stateFile()
        file.parentFile?.mkdirs()
        file.writeText(gsonPretty.toJson(state), Charsets.UTF_8)
    }

    /** 统计该包记录里仍存在于磁盘上的目录 */
    private fun existingItemsOf(pack: DesignPack, state: Map<String, InstalledPackRecord>): List<String> {
        val rec = state[pack.id] ?: return emptyList()
        val base = kindRootDir(pack.kind)
        val entryFile = entryFileOf(pack.kind)
        return rec.items.filter { isValidSubId(it) && File(base, "$it/$entryFile").exists() }
    }

    fun listCatalog(): List<Map<String, Any?>> {
        val state = readState()
        val packs = scan()
        val nameOf = packs.associate { it.id to (it.card.name ?: it.id) }
        return packs.map { pack ->
            val existing = existingItemsOf(pack, state)
            linkedMapOf(
                "id" to pack.id,
                "kind" to pack.kind,
                "name" to (pack.card.name ?: pack.id),
                "subtitle" to pack.card.subtitle,
                "description" to (pack.card.description ?: ""),
                "repo" to pack.source.repo,
                "subPath" to pack.source.path,
                "repoUrl" to "https://github.com/${pack.source.repo}/tree/${encodePathSegments(pack.source.ref)}/${encodePathSegments(pack.source.path)}",
                "installed" to existing.isNotEmpty(),
                "installedCount" to existing.size,
                "requires" to pack.requires.map { nameOf[it] ?: it },
                "requiresIds" to pack.requires,
            )
        }
    }

    private fun httpGet(startUrl: String, maxBytes: Int, timeoutMs: Int, redirects: Int = 0): ByteArray {
        val deadline = System.currentTimeMillis() + timeoutMs
        val conn = (URL(startUrl).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            setRequestProperty("User-Agent", "sema-jetbrains")
        }
        try {
            val code = try { conn.responseCode } catch (e: Exception) {
                throw IllegalStateException("Download timed out, check your network and retry")
            }
            if (code in 300..399) {
                val location = conn.getHeaderField("Location") ?: throw HttpStatusException(code, startUrl)
                if (redirects >= MAX_REDIRECTS) throw IllegalStateException("Too many redirects")
                return httpGet(URL(URL(startUrl), location).toString(), maxBytes, timeoutMs, redirects + 1)
            }
            if (code != 200) throw HttpStatusException(code, startUrl)
            val buf = ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val chunk = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(chunk)
                    if (n < 0) break
                    if (buf.size() + n > maxBytes) throw IllegalStateException("Package too large")
                    if (System.currentTimeMillis() > deadline) throw IllegalStateException("Download timed out, check your network and retry")
                    buf.write(chunk, 0, n)
                }
            }
            return buf.toByteArray()
        } finally {
            conn.disconnect()
        }
    }

    /** 从仓库路径集合中筛选出目标子项：{ subId -> 相对路径列表 }（仅保留含入口文件的子项） */
    private fun selectSubItems(allPaths: List<String>, rootPath: String, kind: String): Map<String, List<String>> {
        val prefix = "$rootPath/"
        val bySub = LinkedHashMap<String, MutableList<String>>()
        val hasEntry = HashSet<String>()
        val entryFile = entryFileOf(kind)

        for (fullPath in allPaths) {
            if (!fullPath.startsWith(prefix)) continue
            val rest = fullPath.substring(prefix.length)
            val slash = rest.indexOf('/')
            if (slash == -1) continue
            val subId = rest.substring(0, slash)
            val relFile = rest.substring(slash + 1)
            if (!isValidSubId(subId) || relFile.isEmpty() || relFile.contains("..") || relFile.contains("\\")) continue

            if (kind == "system") {
                if (relFile == entryFile) {
                    bySub[subId] = mutableListOf(relFile)
                    hasEntry.add(subId)
                }
            } else {
                bySub.getOrPut(subId) { mutableListOf() }.add(relFile)
                if (relFile == entryFile) hasEntry.add(subId)
            }
        }

        val result = LinkedHashMap<String, List<String>>()
        for (key in bySub.keys.sorted()) {
            if (key in hasEntry) result[key] = bySub[key]!!.toList()
        }
        return result
    }

    /** 优先 Trees API + raw 精准拉取；若遇 GitHub API 403/429 限流，回退 codeload zip 只解压目标文件 */
    private fun stagePackToTemp(pack: DesignPack, tmpDir: File): List<String> {
        val source = pack.source
        val treeUrl = "https://api.github.com/repos/${source.repo}/git/trees/${encodePathSegments(source.ref)}?recursive=1"

        var treeData: JsonObject? = null
        try {
            val text = httpGet(treeUrl, FILE_MAX_BYTES, REQUEST_TIMEOUT_MS).toString(Charsets.UTF_8)
            treeData = runCatching { gson.fromJson(text, JsonObject::class.java) }.getOrNull()
        } catch (e: HttpStatusException) {
            if (e.statusCode != 403 && e.statusCode != 429) throw e
        }

        val tree = treeData?.get("tree")?.takeIf { it.isJsonArray }?.asJsonArray
        if (tree != null) {
            val blobPaths = tree.mapNotNull { el ->
                val o = el.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
                if (o.optStr("type") != "blob") return@mapNotNull null
                o.optStr("path")
            }
            val selected = selectSubItems(blobPaths, source.path, pack.kind)
            if (selected.isEmpty()) throw IllegalStateException("No valid ${entryFileOf(pack.kind)} found under ${source.repo}/${source.path}")

            val jobs = selected.flatMap { (subId, relFiles) -> relFiles.map { subId to it } }
            val rawBase = "https://raw.githubusercontent.com/${source.repo}/${encodePathSegments(source.ref)}/${encodePathSegments(source.path)}"
            val pool = Executors.newFixedThreadPool(minOf(DOWNLOAD_CONCURRENCY, maxOf(1, jobs.size)))
            try {
                val futures = jobs.map { (subId, relFile) ->
                    pool.submit {
                        val content = httpGet("$rawBase/${encodeSegment(subId)}/${encodePathSegments(relFile)}", FILE_MAX_BYTES, REQUEST_TIMEOUT_MS)
                        val out = File(tmpDir, "$subId/$relFile")
                        out.parentFile?.mkdirs()
                        out.writeBytes(content)
                    }
                }
                futures.forEach { it.get() }
            } catch (e: java.util.concurrent.ExecutionException) {
                throw e.cause ?: e
            } finally {
                pool.shutdownNow()
            }
            return selected.keys.sorted()
        }

        // Fallback：GitHub API 限流时走 codeload zip（无 API 限流），但仍只落盘匹配的最小文件集合
        val zipBytes = httpGet("https://codeload.github.com/${source.repo}/zip/${encodePathSegments(source.ref)}", ZIP_MAX_BYTES, ZIP_TIMEOUT_MS)
        val names = mutableListOf<String>()
        ZipInputStream(zipBytes.inputStream()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                if (!entry.isDirectory) names.add(entry.name)
            }
        }
        val top = names.firstOrNull()?.substringBefore('/') ?: throw IllegalStateException("Empty archive from ${source.repo}")
        val topPrefix = "$top/"
        val allPaths = names.filter { it.startsWith(topPrefix) }.map { it.substring(topPrefix.length) }
        val selected = selectSubItems(allPaths, source.path, pack.kind)
        if (selected.isEmpty()) throw IllegalStateException("No valid ${entryFileOf(pack.kind)} found under ${source.repo}/${source.path}")

        val wanted = HashSet<String>()
        for ((subId, relFiles) in selected) for (relFile in relFiles) wanted.add("${source.path}/$subId/$relFile")
        ZipInputStream(zipBytes.inputStream()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                if (entry.isDirectory || !entry.name.startsWith(topPrefix)) continue
                val repoPath = entry.name.substring(topPrefix.length)
                if (repoPath !in wanted) continue
                val afterRoot = repoPath.substringAfter("${source.path}/")
                val subId = afterRoot.substringBefore('/')
                val relFile = afterRoot.substringAfter('/')
                val out = File(tmpDir, "$subId/$relFile")
                out.parentFile?.mkdirs()
                out.outputStream().use { zip.copyTo(it) }
            }
        }
        return selected.keys.sorted()
    }

    /** 安装单个仓库包；若本包已安装且未确认覆盖则返回 needConfirm。跨包/用户自建同名目录默认跳过不覆盖。 */
    private fun installPack(pack: DesignPack, overwrite: Boolean): Map<String, Any?> {
        val initialState = readState()
        if (existingItemsOf(pack, initialState).isNotEmpty() && !overwrite) return mapOf("needConfirm" to true)

        val tmpDir = Files.createTempDirectory("sema-design-pack-").toFile()
        try {
            val stagedSubIds = stagePackToTemp(pack, tmpDir)

            // 异步下载结束后重新读取最新状态，避免并发安装多个仓库包时用旧 state 互相覆盖 .hub-installed.json
            val latestState = readState()
            val prevOwned = existingItemsOf(pack, latestState).toSet()
            val otherOwned = HashSet<String>()
            for ((otherId, rec) in latestState) {
                if (otherId == pack.id || rec.kind != pack.kind) continue
                otherOwned.addAll(rec.items)
            }

            val destRoot = kindRootDir(pack.kind)
            destRoot.mkdirs()

            // 若非覆盖安装且本包全部非他包项都已在磁盘存在（例如记录文件曾丢失），提示确认覆盖以恢复归属
            if (!overwrite && prevOwned.isEmpty()) {
                val eligible = stagedSubIds.filter { it !in otherOwned }
                val hasFresh = eligible.any { !File(destRoot, it).exists() }
                if (eligible.isNotEmpty() && !hasFresh) return mapOf("needConfirm" to true)
            }

            val nextOwned = mutableListOf<String>()
            for (subId in stagedSubIds) {
                if (subId in otherOwned) continue
                val dest = File(destRoot, subId)
                // 首次安装时，若同名目录已被用户自建占用则跳过；显式确认覆盖或本包原本拥有的则替换
                if (dest.exists() && subId !in prevOwned && !overwrite) continue
                dest.deleteRecursively()
                File(tmpDir, subId).copyRecursively(dest, overwrite = true)
                nextOwned.add(subId)
            }

            if (nextOwned.isEmpty()) {
                throw IllegalStateException("All ${stagedSubIds.size} items from ${pack.source.repo}/${pack.source.path} already exist in other installed packs")
            }

            // 覆盖重装时，若上游已移除某些旧子项，一并清理
            for (oldId in prevOwned) {
                if (oldId !in nextOwned) File(destRoot, oldId).deleteRecursively()
            }

            latestState[pack.id] = InstalledPackRecord(
                kind = pack.kind,
                repo = pack.source.repo,
                ref = pack.source.ref,
                items = nextOwned,
                installedAt = System.currentTimeMillis(),
            )
            writeState(latestState)
            return mapOf("installedCount" to nextOwned.size)
        } finally {
            tmpDir.deleteRecursively()
        }
    }

    /**
     * 安装仓库包；若本包已安装且未确认覆盖则返回 needConfirm。
     * 安装成功后自动安装 requires 声明的依赖包：已安装则跳过，目标目录被占用时跳过不覆盖。
     */
    fun install(id: String, overwrite: Boolean): Map<String, Any?> {
        val packs = scan()
        val pack = packs.find { it.id == id } ?: throw IllegalStateException("Design pack not found: $id")

        val main = installPack(pack, overwrite)
        if (main["needConfirm"] == true) return main

        val installedKinds = mutableListOf(pack.kind)
        for (depId in resolveRequires(pack, packs)) {
            val dep = packs.find { it.id == depId } ?: continue
            if (existingItemsOf(dep, readState()).isNotEmpty()) continue
            val r = installPack(dep, false)
            if (r["needConfirm"] != true && dep.kind !in installedKinds) installedKinds.add(dep.kind)
        }
        return mapOf(
            "kind" to pack.kind,
            "installedCount" to main["installedCount"],
            "installedKinds" to installedKinds,
        )
    }

    /** 卸载：仅删除本包记录拥有的子目录，不影响其他仓库或用户自建目录 */
    fun uninstall(id: String): String {
        val pack = find(id)
        val state = readState()
        val owned = existingItemsOf(pack, state)
        val destRoot = kindRootDir(pack.kind)
        for (subId in owned) File(destRoot, subId).deleteRecursively()
        state.remove(pack.id)
        writeState(state)
        return pack.kind
    }
}
