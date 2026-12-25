package com.sema.config

import com.google.gson.Gson
import com.google.gson.JsonObject
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLEncoder
import java.net.UnknownHostException
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.ThreadLocalRandom
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.GZIPInputStream
import java.util.zip.InflaterInputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipFile

/** GitHub 仓库远程目录来源 */
data class GitHubSource(val repo: String, val ref: String, val path: String)

enum class GitHubFetchStrategy {
    TARBALL,
    TREE_FIRST,
}

data class FetchGitHubDirOptions(
    /** 拉取策略：TARBALL 直走压缩包；TREE_FIRST 优先 git sparse-checkout / Trees API + raw，限流或截断回退压缩包 */
    val strategy: GitHubFetchStrategy,
    /**
     * 文件筛选/校验回调：接收相对于 source.path 的文件路径列表（POSIX 分隔符），返回需要落盘的子集。
     * 省略时拉取 source.path 下全部文件；若校验不通过可直接抛错。
     */
    val selectFiles: ((List<String>) -> List<String>)? = null,
    /** tarball 大小上限（默认 150MB） */
    val maxTarballBytes: Int = GitHubFetch.DEFAULT_TARBALL_MAX_BYTES,
    /** 单文件/Tree API 响应大小上限（默认 10MB） */
    val maxFileBytes: Int = GitHubFetch.DEFAULT_FILE_MAX_BYTES,
    /** raw 并发下载数（默认 24） */
    val concurrency: Int = GitHubFetch.DEFAULT_CONCURRENCY,
    /** git sparse-checkout 过滤规则（相对于仓库根）；省略时拉取 /<source.path>/ */
    val sparsePatterns: List<String>? = null,
    /** TREE_FIRST 模式下本机有 git 时是否优先走 git sparse-checkout（默认 true） */
    val preferGit: Boolean = true,
)

class HttpStatusException(val statusCode: Int, url: String) : Exception("HTTP $statusCode ($url)")

/**
 * GitHub 仓库远程目录拉取公共模块（JB 版，1:1 对齐 VSCode src/utils/githubFetch.ts 与 sema-core/webui githubFetch.ts）：
 *   - 统一来源解析（repo / ref / path 校验与 URL 构造）
 *   - 支持 TARBALL（优先 codeload tar.gz + 系统 tar，tar 不可用或执行失败时自动降级 codeload zip + 进程内 ZipFile 解压）
 *     与 TREE_FIRST（git blobless sparse-checkout -> Trees API + raw -> tarball 回退）
 *   - 仅负责把目标普通文件（拒绝符号链接）安全落盘到调用方指定的临时 staging 目录，不介入上层的安装状态、冲突与落盘策略。
 */
object GitHubFetch {
    const val DEFAULT_FILE_MAX_BYTES = 10 * 1024 * 1024
    const val DEFAULT_TARBALL_MAX_BYTES = 150 * 1024 * 1024
    const val DEFAULT_CONCURRENCY = 24

    private const val REQUEST_TIMEOUT_MS = 30_000
    private const val TARBALL_TIMEOUT_MS = 60_000
    private const val TARBALL_MAX_TOTAL_MS = 300_000L
    private const val GIT_FETCH_TIMEOUT_MS = 45_000L
    private const val GIT_CHECKOUT_TIMEOUT_MS = 60_000L
    private const val TAR_CMD_TIMEOUT_MS = 60_000L
    private const val MAX_REDIRECTS = 5
    private const val RAW_FILE_RETRIES = 3
    private const val TREE_API_RETRIES = 2
    private const val TARBALL_RETRIES = 1
    private const val TREE_CACHE_TTL_MS = 5 * 60 * 1000L
    private const val TREE_CACHE_MAX_ENTRIES = 20

    private const val TIMEOUT_ERROR_MSG = "Download timed out, check your network and retry"
    private const val TOO_LARGE_ERROR_MSG = "Package too large"

    private val gson = Gson()

    /** 进行中的压缩包下载（tar.gz / zip）：同仓库同 ref 同格式的并行安装共享一次下载 */
    private val inflightArchives = ConcurrentHashMap<String, CompletableFuture<ByteArray>>()
    /** 进行中与短时缓存的 Trees API 响应：同仓库同 ref（如主包 + 依赖包）避免重复拉取 */
    private val inflightTrees = ConcurrentHashMap<String, CompletableFuture<JsonObject?>>()
    private data class TreeCacheEntry(val data: JsonObject, val expiresAt: Long)
    private val treeCacheLock = Any()
    private val treeCache = LinkedHashMap<String, TreeCacheEntry>()

    private val gitCheckLock = Any()
    @Volatile
    private var gitAvailable: Boolean? = null
    private val tarCheckLock = Any()
    @Volatile
    private var tarAvailable: Boolean? = null

    fun parseStrategy(raw: String?, default: GitHubFetchStrategy): GitHubFetchStrategy = when (raw) {
        "tarball" -> GitHubFetchStrategy.TARBALL
        "tree-first" -> GitHubFetchStrategy.TREE_FIRST
        else -> default
    }

    fun encodeSegment(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    fun encodePathSegments(relPath: String): String = relPath.split('/').joinToString("/") { encodeSegment(it) }

    /** 校验并规范化 GitHub 远程来源（杜绝路径穿越）；ref 缺省时使用 defaultRef */
    fun parseGitHubSource(v: JsonObject?, defaultRef: String = "HEAD"): GitHubSource? {
        if (v == null) return null
        val repo = v.optStr("repo") ?: return null
        if (!Regex("^[\\w.-]+/[\\w.-]+$").matches(repo)) return null
        val refEl = v.get("ref")
        val ref = if (refEl == null || refEl.isJsonNull || (refEl.isJsonPrimitive && refEl.asString == "")) {
            defaultRef
        } else {
            v.optStr("ref") ?: return null
        }
        if (!Regex("^[\\w./-]+$").matches(ref)) return null
        val rawPath = v.optStr("path") ?: return null
        if (rawPath.isEmpty() || rawPath.contains("..")) return null
        val normalized = rawPath.trim('/')
        if (normalized.isEmpty()) return null
        return GitHubSource(repo, ref, normalized)
    }

    /** 构造 GitHub 仓库子目录浏览链接 */
    fun githubTreeUrl(source: GitHubSource): String =
        "https://github.com/${source.repo}/tree/${encodePathSegments(source.ref)}/${encodePathSegments(source.path)}"

    private fun JsonObject.optStr(key: String): String? =
        get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun isSafeRelFile(relFile: String): Boolean =
        relFile.isNotEmpty() && !relFile.startsWith("/") && !relFile.contains("..") && !relFile.contains("\\")

    /** 检测本机是否安装支持 --filter=blob:none 的 git（>= 2.22） */
    private fun hasGit(): Boolean {
        gitAvailable?.let { return it }
        synchronized(gitCheckLock) {
            gitAvailable?.let { return it }
            val ok = runCatching {
                val out = runProcess(listOf("git", "--version"), cwd = null, timeoutMs = 3_000L)
                val m = Regex("(\\d+)\\.(\\d+)").find(out) ?: return@runCatching false
                val major = m.groupValues[1].toInt()
                val minor = m.groupValues[2].toInt()
                major > 2 || (major == 2 && minor >= 22)
            }.getOrDefault(false)
            gitAvailable = ok
            return ok
        }
    }

    /** 检测本机 PATH 中是否存在可执行 tar 命令 */
    private fun hasTar(): Boolean {
        tarAvailable?.let { return it }
        synchronized(tarCheckLock) {
            tarAvailable?.let { return it }
            val ok = runCatching {
                runProcess(listOf("tar", "--version"), cwd = null, timeoutMs = 3_000L)
                true
            }.getOrDefault(false)
            tarAvailable = ok
            return ok
        }
    }

    /** 不跟随符号链接地递归删除目录（避免 Kotlin File.deleteRecursively 跟随目录符号链接误删外部文件） */
    private fun deleteRecursivelyNoFollow(root: File) {
        val rootPath = root.toPath()
        if (!Files.exists(rootPath, LinkOption.NOFOLLOW_LINKS)) return
        runCatching {
            Files.walkFileTree(rootPath, object : SimpleFileVisitor<Path>() {
                override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
                    if (!attrs.isSymbolicLink) runCatching { file.toFile().setWritable(true) }
                    runCatching { Files.deleteIfExists(file) }
                    return FileVisitResult.CONTINUE
                }

                override fun visitFileFailed(file: Path, exc: IOException): FileVisitResult {
                    runCatching { Files.deleteIfExists(file) }
                    return FileVisitResult.CONTINUE
                }

                override fun postVisitDirectory(dir: Path, exc: IOException?): FileVisitResult {
                    runCatching { dir.toFile().setWritable(true) }
                    runCatching { Files.deleteIfExists(dir) }
                    return FileVisitResult.CONTINUE
                }
            })
        }
    }

    /** 不跟随符号链接地逐段校验并解析子目录真实路径，确保落在 baseDir 内部且沿途无符号链接 */
    private fun resolveSafeRootDir(baseDir: File, segments: List<String>): Path? {
        val basePath = baseDir.toPath()
        if (!Files.exists(basePath, LinkOption.NOFOLLOW_LINKS)) return null
        val baseReal = runCatching { basePath.toRealPath() }.getOrNull() ?: return null
        var cur = basePath
        for (seg in segments) {
            cur = cur.resolve(seg)
            val attrs = runCatching {
                Files.readAttributes(cur, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
            }.getOrNull() ?: return null
            if (attrs.isSymbolicLink || !attrs.isDirectory) return null
        }
        val curReal = runCatching { cur.toRealPath() }.getOrNull() ?: return null
        return if (curReal.startsWith(baseReal)) curReal else null
    }

    /** 不跟随符号链接地逐段校验目标文件，确保为 rootReal 内的普通文件 */
    private fun resolveSafeRegularFile(rootReal: Path, relFile: String): Path? {
        if (!isSafeRelFile(relFile)) return null
        val parts = relFile.split('/')
        var cur = rootReal
        for (i in parts.indices) {
            cur = cur.resolve(parts[i])
            val attrs = runCatching {
                Files.readAttributes(cur, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
            }.getOrNull() ?: return null
            if (attrs.isSymbolicLink) return null
            if (i < parts.lastIndex) {
                if (!attrs.isDirectory) return null
            } else if (!attrs.isRegularFile) {
                return null
            }
        }
        val real = runCatching { cur.toRealPath() }.getOrNull() ?: return null
        return if (real.startsWith(rootReal)) real else null
    }

    /** 仅将 srcRootReal 内的普通文件暂存到 destDir，跳过所有符号链接与越界路径 */
    private fun stageRegularFiles(srcRootReal: Path, destDir: File, picked: List<String>): List<String> {
        destDir.mkdirs()
        val staged = mutableListOf<String>()
        for (relFile in picked) {
            val safeSrc = resolveSafeRegularFile(srcRootReal, relFile) ?: continue
            val dst = File(destDir, relFile).toPath()
            dst.parent?.let { Files.createDirectories(it) }
            Files.copy(safeSrc, dst, StandardCopyOption.REPLACE_EXISTING)
            staged.add(relFile)
        }
        return staged
    }

    private fun readU16LE(b: ByteArray, off: Int): Int =
        (b[off].toInt() and 0xFF) or ((b[off + 1].toInt() and 0xFF) shl 8)

    private fun readU32LE(b: ByteArray, off: Int): Long =
        (b[off].toLong() and 0xFFL) or
            ((b[off + 1].toLong() and 0xFFL) shl 8) or
            ((b[off + 2].toLong() and 0xFFL) shl 16) or
            ((b[off + 3].toLong() and 0xFFL) shl 24)

    /** 扫描 ZIP Central Directory，收集 Unix 符号链接条目名（versionMadeBy=UNIX 且 S_IFLNK=0120000） */
    private fun collectZipSymlinks(zipBytes: ByteArray): Set<String> {
        if (zipBytes.size < 22) return emptySet()
        val minOffset = maxOf(0, zipBytes.size - 65557)
        var eocd = -1
        for (i in (zipBytes.size - 22) downTo minOffset) {
            if (readU32LE(zipBytes, i) == 0x06054b50L) {
                eocd = i
                break
            }
        }
        if (eocd < 0) return emptySet()
        val cdSize = readU32LE(zipBytes, eocd + 12)
        val cdOffset = readU32LE(zipBytes, eocd + 16)
        if (cdOffset < 0 || cdSize <= 0 || cdOffset + cdSize > zipBytes.size) return emptySet()

        val symlinks = HashSet<String>()
        var pos = cdOffset.toInt()
        val cdEnd = (cdOffset + cdSize).toInt()
        while (pos + 46 <= cdEnd) {
            if (readU32LE(zipBytes, pos) != 0x02014b50L) break
            val versionMadeBy = readU16LE(zipBytes, pos + 4)
            val nameLen = readU16LE(zipBytes, pos + 28)
            val extraLen = readU16LE(zipBytes, pos + 30)
            val commentLen = readU16LE(zipBytes, pos + 32)
            val externalAttr = readU32LE(zipBytes, pos + 38)
            val nextPos = pos + 46 + nameLen + extraLen + commentLen
            if (nextPos > cdEnd) break
            val madeBy = versionMadeBy ushr 8
            val unixMode = ((externalAttr ushr 16) and 0xF000L).toInt()
            if (madeBy == 3 && unixMode == 0xA000) {
                symlinks.add(String(zipBytes, pos + 46, nameLen, Charsets.UTF_8))
            }
            pos = nextPos
        }
        return symlinks
    }

    private fun runProcess(
        command: List<String>,
        cwd: File?,
        timeoutMs: Long,
        extraEnv: Map<String, String> = emptyMap(),
    ): String {
        val pb = ProcessBuilder(command)
        if (cwd != null) pb.directory(cwd)
        if (extraEnv.isNotEmpty()) pb.environment().putAll(extraEnv)
        val process = pb.start()
        val stdoutBuf = ByteArrayOutputStream()
        val stderrBuf = ByteArrayOutputStream()
        val outThread = Thread {
            runCatching { process.inputStream.copyTo(stdoutBuf) }
        }.apply { isDaemon = true; start() }
        val errThread = Thread {
            runCatching { process.errorStream.copyTo(stderrBuf) }
        }.apply { isDaemon = true; start() }

        val finished = process.waitFor(timeoutMs, TimeUnit.MILLISECONDS)
        if (!finished) {
            process.destroyForcibly()
            process.waitFor(2, TimeUnit.SECONDS)
            throw IllegalStateException("${command.first()} timed out after ${timeoutMs}ms")
        }
        outThread.join(5_000)
        errThread.join(5_000)
        val exitCode = process.exitValue()
        if (exitCode != 0) {
            val errMsg = stderrBuf.toString(Charsets.UTF_8.name()).trim()
            throw IllegalStateException("${command.first()} exited with $exitCode${if (errMsg.isNotEmpty()) ": $errMsg" else ""}")
        }
        return stdoutBuf.toString(Charsets.UTF_8.name())
    }

    private fun isRetryableError(err: Throwable): Boolean {
        if (err is HttpStatusException) {
            return err.statusCode == 429 || err.statusCode >= 500
        }
        if (err.message == TIMEOUT_ERROR_MSG) return true
        if (err is SocketTimeoutException || err is ConnectException || err is UnknownHostException || err is SocketException || err is EOFException) {
            return true
        }
        val msg = err.message ?: ""
        if (Regex("socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN|Connection reset|Unexpected end of file", RegexOption.IGNORE_CASE).containsMatchIn(msg)) {
            return true
        }
        val cause = err.cause
        if (cause != null && cause !== err) return isRetryableError(cause)
        return false
    }

    private fun <T> withRetry(retries: Int, baseDelayMs: Long, fn: () -> T): T {
        var lastErr: Throwable? = null
        for (attempt in 0..retries) {
            try {
                return fn()
            } catch (err: Throwable) {
                lastErr = err
                if (attempt >= retries || !isRetryableError(err)) throw err
                val delay = baseDelayMs * (1L shl attempt) + ThreadLocalRandom.current().nextLong(250L)
                Thread.sleep(delay)
            }
        }
        throw lastErr!!
    }

    private fun readBounded(input: InputStream, maxBytes: Int, totalDeadline: Long?): ByteArray {
        val buf = ByteArrayOutputStream()
        val chunk = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(chunk)
            if (n < 0) break
            if (buf.size() + n > maxBytes) throw IllegalStateException(TOO_LARGE_ERROR_MSG)
            if (totalDeadline != null && System.currentTimeMillis() > totalDeadline) {
                throw IllegalStateException(TIMEOUT_ERROR_MSG)
            }
            buf.write(chunk, 0, n)
        }
        return buf.toByteArray()
    }

    private fun decodeBody(raw: ByteArray, contentEncoding: String?, maxBytes: Int): ByteArray {
        val enc = (contentEncoding ?: "").lowercase().trim()
        return when (enc) {
            "gzip", "x-gzip" -> GZIPInputStream(raw.inputStream()).use { readBounded(it, maxBytes, null) }
            "deflate" -> InflaterInputStream(raw.inputStream()).use { readBounded(it, maxBytes, null) }
            else -> {
                if (raw.size > maxBytes) throw IllegalStateException(TOO_LARGE_ERROR_MSG)
                raw
            }
        }
    }

    private fun httpGetBuffer(
        startUrl: String,
        maxBytes: Int,
        timeoutMs: Int,
        maxTotalMs: Long? = null,
        acceptGzip: Boolean = true,
        redirects: Int = 0,
    ): ByteArray {
        val totalDeadline = if (maxTotalMs != null && maxTotalMs > timeoutMs) {
            System.currentTimeMillis() + maxTotalMs
        } else {
            null
        }
        val conn = (URL(startUrl).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            setRequestProperty("User-Agent", "sema-jetbrains")
            if (acceptGzip) setRequestProperty("Accept-Encoding", "gzip")
        }
        try {
            val code = try {
                conn.responseCode
            } catch (e: SocketTimeoutException) {
                throw IllegalStateException(TIMEOUT_ERROR_MSG, e)
            }
            if (code in 300..399) {
                val location = conn.getHeaderField("Location") ?: throw HttpStatusException(code, startUrl)
                if (redirects >= MAX_REDIRECTS) throw IllegalStateException("Too many redirects")
                val nextUrl = URL(URL(startUrl), location).toString()
                return httpGetBuffer(nextUrl, maxBytes, timeoutMs, maxTotalMs, acceptGzip, redirects + 1)
            }
            if (code != 200) throw HttpStatusException(code, startUrl)
            val raw = try {
                conn.inputStream.use { readBounded(it, maxBytes, totalDeadline) }
            } catch (e: SocketTimeoutException) {
                throw IllegalStateException(TIMEOUT_ERROR_MSG, e)
            }
            return decodeBody(raw, conn.contentEncoding, maxBytes)
        } finally {
            conn.disconnect()
        }
    }

    /** 下载 GitHub 仓库压缩包（tar.gz / zip，codeload 无 API 限流），按格式+repo@ref 去重进行中的请求 */
    private fun downloadArchive(kind: String, source: GitHubSource, maxBytes: Int): ByteArray {
        val key = "$kind:${source.repo}@${source.ref}"
        val mine = CompletableFuture<ByteArray>()
        val task = inflightArchives.putIfAbsent(key, mine) ?: mine
        if (task === mine) {
            try {
                val url = "https://codeload.github.com/${source.repo}/$kind/${encodePathSegments(source.ref)}"
                val bytes = withRetry(TARBALL_RETRIES, 1_000L) {
                    httpGetBuffer(
                        startUrl = url,
                        maxBytes = maxBytes,
                        timeoutMs = TARBALL_TIMEOUT_MS,
                        maxTotalMs = TARBALL_MAX_TOTAL_MS,
                        acceptGzip = false,
                    )
                }
                mine.complete(bytes)
            } catch (e: Throwable) {
                val wrapped = if (e.message == TIMEOUT_ERROR_MSG || e.message == TOO_LARGE_ERROR_MSG) {
                    e
                } else {
                    IllegalStateException("Download failed (${source.repo}): ${e.message ?: e}", e)
                }
                mine.completeExceptionally(wrapped)
            } finally {
                inflightArchives.remove(key)
            }
        }
        try {
            return task.get()
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    /** 从压缩包清单中定位包含目标路径的顶层目录（跳过 pax_global_header 等非目录头） */
    private fun resolveArchiveTop(lines: List<String>, targetPath: String): String? {
        val marker = "/$targetPath/"
        for (line in lines) {
            val idx = line.indexOf(marker)
            if (idx <= 0) continue
            val top = line.substring(0, idx)
            if (!top.contains('/') && top != "." && top != "..") return top
        }
        return null
    }

    /** 进程内解压 codeload zip 包（不依赖系统 tar；跳过目录与符号链接条目，直接落盘普通文件） */
    private fun fetchViaZip(source: GitHubSource, destDir: File, opts: FetchGitHubDirOptions): List<String> {
        val zipBytes = downloadArchive("zip", source, opts.maxTarballBytes)
        val symlinks = collectZipSymlinks(zipBytes)
        val tmpZip = Files.createTempFile("sema-gh-zip-", ".zip")
        try {
            Files.write(tmpZip, zipBytes)
            ZipFile(tmpZip.toFile()).use { zip ->
                val entries = Collections.list(zip.entries())
                val top = resolveArchiveTop(entries.map { it.name }, source.path)
                if (top == null) {
                    opts.selectFiles?.invoke(emptyList())
                    throw IllegalStateException("Directory ${source.path} not found in package (${source.repo})")
                }

                val dirPrefix = "$top/${source.path}/"
                val entryMap = LinkedHashMap<String, ZipEntry>()
                val allRelFiles = mutableListOf<String>()
                for (entry in entries) {
                    if (entry.isDirectory || entry.name in symlinks || !entry.name.startsWith(dirPrefix)) continue
                    val relFile = entry.name.substring(dirPrefix.length)
                    if (isSafeRelFile(relFile) && relFile !in entryMap) {
                        entryMap[relFile] = entry
                        allRelFiles.add(relFile)
                    }
                }

                val picked = (opts.selectFiles?.invoke(allRelFiles) ?: allRelFiles).filter { isSafeRelFile(it) }
                if (picked.isEmpty()) return emptyList()

                destDir.mkdirs()
                val staged = mutableListOf<String>()
                for (relFile in picked) {
                    val entry = entryMap[relFile] ?: continue
                    val dst = File(destDir, relFile)
                    dst.parentFile?.mkdirs()
                    zip.getInputStream(entry).use { input ->
                        dst.outputStream().use { output -> input.copyTo(output) }
                    }
                    staged.add(relFile)
                }
                return staged
            }
        } finally {
            runCatching { Files.deleteIfExists(tmpZip) }
        }
    }

    private fun fetchViaTarball(source: GitHubSource, destDir: File, opts: FetchGitHubDirOptions): List<String> {
        if (!hasTar()) {
            return fetchViaZip(source, destDir, opts)
        }

        val tarball = downloadArchive("tar.gz", source, opts.maxTarballBytes)
        val workDir = Files.createTempDirectory("sema-gh-tar-").toFile()
        var tarFailed = false
        try {
            val tarFile = File(workDir, "src.tar.gz")
            val extractDir = File(workDir, "out").apply { mkdirs() }
            tarFile.writeBytes(tarball)

            val listing = runCatching {
                runProcess(listOf("tar", "-tzf", "src.tar.gz"), cwd = workDir, timeoutMs = TAR_CMD_TIMEOUT_MS)
            }.getOrElse {
                tarFailed = true
                ""
            }

            if (!tarFailed) {
                val lines = listing.split(Regex("\\r?\\n")).filter { it.isNotEmpty() }
                val top = resolveArchiveTop(lines, source.path)
                if (top == null) {
                    opts.selectFiles?.invoke(emptyList())
                    throw IllegalStateException("Directory ${source.path} not found in package (${source.repo})")
                }

                // 只解压目标子路径，避免整包解压在 Windows 上碰到仓库其他位置的符号链接导致失败
                runCatching {
                    runProcess(
                        listOf("tar", "-xzf", "src.tar.gz", "-C", "out", "$top/${source.path}"),
                        cwd = workDir,
                        timeoutMs = TAR_CMD_TIMEOUT_MS,
                    )
                }.onFailure {
                    tarFailed = true
                }

                if (!tarFailed) {
                    val extractedRoot = resolveSafeRootDir(extractDir, listOf(top) + source.path.split('/'))
                    if (extractedRoot == null) {
                        opts.selectFiles?.invoke(emptyList())
                        throw IllegalStateException("Directory ${source.path} not found in package (${source.repo})")
                    }

                    // 仅收集解压根目录内的真实普通文件（拒绝符号链接）
                    val allRelFiles = walkRelFiles(extractedRoot)
                    val picked = (opts.selectFiles?.invoke(allRelFiles) ?: allRelFiles).filter { isSafeRelFile(it) }
                    if (picked.isEmpty()) return emptyList()

                    return stageRegularFiles(extractedRoot, destDir, picked)
                }
            }
        } finally {
            deleteRecursivelyNoFollow(workDir)
        }

        return fetchViaZip(source, destDir, opts)
    }

    /** 递归收集目录下所有普通文件的相对路径（POSIX 分隔符），不跟随且跳过符号链接 */
    private fun walkRelFiles(rootDir: Path, prefix: String = ""): List<String> {
        if (!Files.isDirectory(rootDir, LinkOption.NOFOLLOW_LINKS)) return emptyList()
        val out = mutableListOf<String>()
        Files.newDirectoryStream(rootDir).use { stream ->
            for (child in stream) {
                val attrs = runCatching {
                    Files.readAttributes(child, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
                }.getOrNull() ?: continue
                if (attrs.isSymbolicLink) continue
                val name = child.fileName?.toString() ?: continue
                val rel = if (prefix.isEmpty()) name else "$prefix/$name"
                if (attrs.isDirectory) out.addAll(walkRelFiles(child, rel))
                else if (attrs.isRegularFile && isSafeRelFile(rel)) out.add(rel)
            }
        }
        return out
    }

    /**
     * 本机有 git (>= 2.22) 时走浅克隆 + blobless sparse-checkout：
     * GitHub 服务端仅将匹配 sparsePatterns 的文件打成一个压缩 packfile 流传回，大幅减少小文件 RTT。
     */
    private fun fetchViaGitSparse(source: GitHubSource, destDir: File, opts: FetchGitHubDirOptions): List<String> {
        val workDir = Files.createTempDirectory("sema-gh-git-").toFile()
        try {
            val env = mapOf("GIT_TERMINAL_PROMPT" to "0")
            fun git(args: List<String>, timeoutMs: Long) =
                runProcess(listOf("git") + args, cwd = workDir, timeoutMs = timeoutMs, extraEnv = env)

            git(listOf("init", "-q"), 10_000L)
            git(listOf("remote", "add", "origin", "https://github.com/${source.repo}.git"), 10_000L)
            git(listOf("config", "core.sparseCheckout", "true"), 10_000L)

            val patterns = if (!opts.sparsePatterns.isNullOrEmpty()) opts.sparsePatterns else listOf("/${source.path}/")
            val sparseFile = File(workDir, ".git/info/sparse-checkout")
            sparseFile.parentFile?.mkdirs()
            sparseFile.writeText(patterns.joinToString("\n", postfix = "\n"), Charsets.UTF_8)

            git(listOf("fetch", "-q", "--depth=1", "--filter=blob:none", "origin", source.ref), GIT_FETCH_TIMEOUT_MS)
            git(listOf("checkout", "-q", "FETCH_HEAD"), GIT_CHECKOUT_TIMEOUT_MS)

            val srcRoot = resolveSafeRootDir(workDir, source.path.split('/'))
            val allRelFiles = if (srcRoot != null) walkRelFiles(srcRoot) else emptyList()
            val picked = (opts.selectFiles?.invoke(allRelFiles) ?: allRelFiles).filter { isSafeRelFile(it) }
            if (picked.isEmpty() || srcRoot == null) return emptyList()

            return stageRegularFiles(srcRoot, destDir, picked)
        } finally {
            deleteRecursivelyNoFollow(workDir)
        }
    }

    /** 按 repo@ref 去重并短时缓存 Trees API 响应，同仓库多包（如主包 + 依赖包）避免重复拉取 */
    private fun fetchRepoTree(source: GitHubSource, maxFileBytes: Int): JsonObject? {
        val key = "${source.repo}@${source.ref}"
        synchronized(treeCacheLock) {
            val cached = treeCache[key]
            if (cached != null && cached.expiresAt > System.currentTimeMillis()) return cached.data
        }

        val mine = CompletableFuture<JsonObject?>()
        val task = inflightTrees.putIfAbsent(key, mine) ?: mine
        if (task === mine) {
            try {
                val treeUrl = "https://api.github.com/repos/${source.repo}/git/trees/${encodePathSegments(source.ref)}?recursive=1"
                val data = try {
                    val buf = withRetry(TREE_API_RETRIES, 600L) {
                        httpGetBuffer(treeUrl, maxFileBytes, REQUEST_TIMEOUT_MS)
                    }
                    runCatching { gson.fromJson(buf.toString(Charsets.UTF_8), JsonObject::class.java) }.getOrNull()
                } catch (e: HttpStatusException) {
                    if (e.statusCode == 403 || e.statusCode == 429) null else throw e
                }

                val hasTree = data?.get("tree")?.isJsonArray == true
                val truncated = data?.get("truncated")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean == true
                if (data != null && hasTree && !truncated) {
                    synchronized(treeCacheLock) {
                        if (treeCache.size >= TREE_CACHE_MAX_ENTRIES) {
                            val oldest = treeCache.keys.firstOrNull()
                            if (oldest != null) treeCache.remove(oldest)
                        }
                        treeCache[key] = TreeCacheEntry(data, System.currentTimeMillis() + TREE_CACHE_TTL_MS)
                    }
                }
                mine.complete(data)
            } catch (e: Throwable) {
                mine.completeExceptionally(e)
            } finally {
                inflightTrees.remove(key)
            }
        }
        try {
            return task.get()
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    private fun downloadRawFiles(
        source: GitHubSource,
        picked: List<String>,
        destDir: File,
        maxFileBytes: Int,
        concurrency: Int,
    ) {
        val rawBase = "https://raw.githubusercontent.com/${source.repo}/${encodePathSegments(source.ref)}/${encodePathSegments(source.path)}"
        destDir.mkdirs()

        val workerCount = minOf(concurrency, maxOf(1, picked.size))
        val pool = Executors.newFixedThreadPool(workerCount)
        val idx = AtomicInteger(0)
        val failed = AtomicBoolean(false)
        val firstError = AtomicReference<Throwable?>(null)
        try {
            val futures = (0 until workerCount).map {
                pool.submit {
                    while (!failed.get()) {
                        val i = idx.getAndIncrement()
                        if (i >= picked.size) break
                        val relFile = picked[i]
                        try {
                            val url = "$rawBase/${encodePathSegments(relFile)}"
                            val content = withRetry(RAW_FILE_RETRIES, 500L) {
                                httpGetBuffer(url, maxFileBytes, REQUEST_TIMEOUT_MS)
                            }
                            val outFile = File(destDir, relFile)
                            outFile.parentFile?.mkdirs()
                            outFile.writeBytes(content)
                        } catch (err: Throwable) {
                            if (failed.compareAndSet(false, true)) {
                                firstError.set(err)
                            }
                            return@submit
                        }
                    }
                }
            }
            futures.forEach { runCatching { it.get() } }
        } finally {
            pool.shutdownNow()
        }
        firstError.get()?.let { throw it }
    }

    private fun fetchViaTreeFirst(source: GitHubSource, destDir: File, opts: FetchGitHubDirOptions): List<String> {
        // 本机有 git 时优先走 blobless sparse-checkout（一次 packfile 压缩流，无 API 限流、无数百次 HTTP RTT）
        if (opts.preferGit && hasGit()) {
            val gitResult = runCatching { fetchViaGitSparse(source, destDir, opts) }
            if (gitResult.isSuccess) return gitResult.getOrThrow()
            // git 拉取失败（版本/代理/网络等）无缝回退 Trees API + raw
        }

        val treeData = fetchRepoTree(source, opts.maxFileBytes)
        val tree = treeData?.get("tree")?.takeIf { it.isJsonArray }?.asJsonArray
        val truncated = treeData?.get("truncated")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean == true

        // 403/429 限流或大仓库 tree 截断时自动回退 codeload tarball
        if (tree == null || truncated) {
            return fetchViaTarball(source, destDir, opts)
        }

        val dirPrefix = "${source.path}/"
        val allRelFiles = mutableListOf<String>()
        for (el in tree) {
            val node = el.takeIf { it.isJsonObject }?.asJsonObject ?: continue
            if (node.optStr("type") != "blob") continue
            val fullPath = node.optStr("path") ?: continue
            if (!fullPath.startsWith(dirPrefix)) continue
            val relFile = fullPath.substring(dirPrefix.length)
            if (isSafeRelFile(relFile)) allRelFiles.add(relFile)
        }

        val picked = (opts.selectFiles?.invoke(allRelFiles) ?: allRelFiles).filter { isSafeRelFile(it) }
        if (picked.isEmpty()) return emptyList()

        downloadRawFiles(source, picked, destDir, opts.maxFileBytes, opts.concurrency)
        return picked
    }

    /** 将 GitHub 仓库中 source.path 下的目标文件拉取到 destDir，返回已落盘的相对文件路径列表 */
    fun fetchGitHubDir(source: GitHubSource, destDir: File, opts: FetchGitHubDirOptions): List<String> =
        if (opts.strategy == GitHubFetchStrategy.TREE_FIRST) {
            fetchViaTreeFirst(source, destDir, opts)
        } else {
            fetchViaTarball(source, destDir, opts)
        }
}
