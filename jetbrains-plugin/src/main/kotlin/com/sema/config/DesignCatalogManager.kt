package com.sema.config

import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.google.gson.JsonObject
import com.google.gson.reflect.TypeToken
import com.intellij.openapi.components.Service
import semacore.SemaCore
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException

/**
 * Design 市场（JB 版，仓库包维度）：1:1 移植 VSCode 端 src/managers/DesignCatalogManager.ts。
 *   - 资源由 build.gradle.kts 的 syncDesignAssets 从主工程 resources/designs 同步到插件资源 assets/designs，
 *     jar 内无法列目录，另由 genDesignIndex 生成 assets/designs-index.json（全部文件相对路径）
 *   - 每个 JSON 对应一个 GitHub 仓库资源集合卡片（kind=system 取 DESIGN.md，kind=skill 取含 SKILL.md 的整目录）
 *   - 复用 GitHubFetch：默认 TREE_FIRST（优先本机 git blobless sparse-checkout，不可用/失败降级 Trees API + raw，
 *     限流/截断回退 codeload tar.gz），小仓库可在 JSON 中声明 strategy: "tarball" 直接整包下载并只解压目标文件
 *   - 安装记录落 ~/.sema/designs/.hub-installed.json（记录每个包实际写入的 <subId> 列表），
 *     跨包/用户自建同名目录默认跳过不覆盖；卸载时仅删除本包拥有的目录
 */
@Service(Service.Level.APP)
class DesignCatalogManager {
    private val gson = Gson()
    private val gsonPretty = GsonBuilder().setPrettyPrinting().create()
    /** 同一个包并发安装去重，避免重复点击或依赖联动同时写入同一目录与 .hub-installed.json */
    private val inflightPacks = ConcurrentHashMap<String, CompletableFuture<Map<String, Any?>>>()
    /** 并行安装主包与依赖包时串行化落盘与 .hub-installed.json 读写，防止状态互相覆盖 */
    private val stateLock = Any()

    companion object {
        private const val ASSETS_DIR = "assets/designs"
        private const val INDEX_PATH = "assets/designs-index.json"

        fun instance(): DesignCatalogManager =
            com.intellij.openapi.application.ApplicationManager.getApplication().getService(DesignCatalogManager::class.java)
    }

    private data class Card(
        val name: String? = null,
        val subtitle: String? = null,
        val description: String? = null,
        val order: Double? = null,
    )

    private data class DesignPack(
        val id: String,
        val kind: String,
        val card: Card,
        val requires: List<String> = emptyList(),
        val strategy: GitHubFetchStrategy = GitHubFetchStrategy.TREE_FIRST,
        val source: GitHubSource,
    )

    private data class InstalledPackRecord(
        val kind: String = "",
        val repo: String = "",
        val ref: String = "",
        val items: List<String> = emptyList(),
        val installedAt: Long = 0,
    )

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
            val source = GitHubFetch.parseGitHubSource(conf.get("source")?.takeIf { it.isJsonObject }?.asJsonObject, "main") ?: return@forEach
            val requires = conf.get("requires")?.takeIf { it.isJsonArray }?.asJsonArray
                ?.mapNotNull { el -> el.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString }
                ?: emptyList()
            val strategy = GitHubFetch.parseStrategy(conf.optStr("strategy"), GitHubFetchStrategy.TREE_FIRST)
            out.add(DesignPack(name.removeSuffix(".json"), kind, parseCard(conf.get("card")?.takeIf { it.isJsonObject }?.asJsonObject), requires, strategy, source))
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
                "repoUrl" to GitHubFetch.githubTreeUrl(pack.source),
                "installed" to existing.isNotEmpty(),
                "installedCount" to existing.size,
                "requires" to pack.requires.map { nameOf[it] ?: it },
                "requiresIds" to pack.requires,
            )
        }
    }

    /** 从 source.path 下的相对路径集合中筛选出目标子项：{ subId -> 相对路径列表 }（仅保留含入口文件的子项） */
    private fun selectSubItems(relFiles: List<String>, kind: String): Map<String, List<String>> {
        val bySub = LinkedHashMap<String, MutableList<String>>()
        val hasEntry = HashSet<String>()
        val entryFile = entryFileOf(kind)

        for (fullRel in relFiles) {
            val slash = fullRel.indexOf('/')
            if (slash == -1) continue
            val subId = fullRel.substring(0, slash)
            val relFile = fullRel.substring(slash + 1)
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

    /** 按包策略拉取（默认 TREE_FIRST，小仓库可在 JSON 中声明 strategy: "tarball" 一次下完） */
    private fun stagePackToTemp(pack: DesignPack, tmpDir: File): List<String> {
        var subIds: List<String> = emptyList()
        val sparsePatterns = if (pack.kind == "system") {
            listOf("/${pack.source.path}/*/DESIGN.md")
        } else {
            listOf("/${pack.source.path}/")
        }
        GitHubFetch.fetchGitHubDir(
            pack.source,
            tmpDir,
            FetchGitHubDirOptions(
                strategy = pack.strategy,
                sparsePatterns = sparsePatterns,
                selectFiles = { relFiles ->
                    val selected = selectSubItems(relFiles, pack.kind)
                    if (selected.isEmpty()) {
                        throw IllegalStateException("No valid ${entryFileOf(pack.kind)} found under ${pack.source.repo}/${pack.source.path}")
                    }
                    subIds = selected.keys.sorted()
                    selected.flatMap { (subId, files) -> files.map { "$subId/$it" } }
                },
            ),
        )
        return subIds
    }

    /** 安装单个仓库包（按 pack.id 去重并发安装）；若本包已安装且未确认覆盖则返回 needConfirm。跨包/用户自建同名目录默认跳过不覆盖。 */
    private fun installPack(pack: DesignPack, overwrite: Boolean): Map<String, Any?> {
        val mine = CompletableFuture<Map<String, Any?>>()
        val task = inflightPacks.putIfAbsent(pack.id, mine) ?: mine
        if (task === mine) {
            try {
                mine.complete(installPackImpl(pack, overwrite))
            } catch (e: Throwable) {
                mine.completeExceptionally(e)
            } finally {
                inflightPacks.remove(pack.id)
            }
        }
        try {
            return task.get()
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    private fun installPackImpl(pack: DesignPack, overwrite: Boolean): Map<String, Any?> {
        val initialState = synchronized(stateLock) { readState() }
        if (existingItemsOf(pack, initialState).isNotEmpty() && !overwrite) return mapOf("needConfirm" to true)

        val tmpDir = Files.createTempDirectory("sema-design-pack-").toFile()
        try {
            val stagedSubIds = stagePackToTemp(pack, tmpDir)

            // 异步下载结束后加锁读取并更新最新状态，避免主包与依赖包并行安装时互相覆盖 .hub-installed.json
            return synchronized(stateLock) {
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
                    if (eligible.isNotEmpty() && !hasFresh) return@synchronized mapOf("needConfirm" to true)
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
                mapOf("installedCount" to nextOwned.size)
            }
        } finally {
            tmpDir.deleteRecursively()
        }
    }

    /**
     * 安装仓库包；若本包已安装且未确认覆盖则返回 needConfirm。
     * 主包与未安装的依赖包并行拉取（同仓共享 Trees API 缓存，缩短联动安装耗时），目标目录被占用时跳过不覆盖。
     */
    fun install(id: String, overwrite: Boolean): Map<String, Any?> {
        val packs = scan()
        val pack = packs.find { it.id == id } ?: throw IllegalStateException("Design pack not found: $id")

        val initialState = synchronized(stateLock) { readState() }
        if (existingItemsOf(pack, initialState).isNotEmpty() && !overwrite) return mapOf("needConfirm" to true)

        val deps = resolveRequires(pack, packs)
            .mapNotNull { depId -> packs.find { it.id == depId } }
            .filter { dep -> existingItemsOf(dep, initialState).isEmpty() }

        val mainFuture = CompletableFuture.supplyAsync { installPack(pack, overwrite) }
        val depFutures = deps.map { dep -> CompletableFuture.supplyAsync { installPack(dep, false) } }

        val main = try {
            mainFuture.join()
        } catch (e: CompletionException) {
            throw e.cause ?: e
        }
        val depResults = depFutures.map { f ->
            try {
                f.join()
            } catch (e: CompletionException) {
                throw e.cause ?: e
            }
        }
        if (main["needConfirm"] == true) return main

        val installedKinds = mutableListOf(pack.kind)
        depResults.forEachIndexed { i, r ->
            if (r["needConfirm"] != true && deps[i].kind !in installedKinds) {
                installedKinds.add(deps[i].kind)
            }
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
        synchronized(stateLock) {
            val state = readState()
            val owned = existingItemsOf(pack, state)
            val destRoot = kindRootDir(pack.kind)
            for (subId in owned) File(destRoot, subId).deleteRecursively()
            state.remove(pack.id)
            writeState(state)
        }
        return pack.kind
    }
}
