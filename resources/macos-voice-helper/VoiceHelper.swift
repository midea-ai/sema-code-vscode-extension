import Foundation
import AVFoundation
import Speech
import Darwin

// macOS 内置语音识别辅助进程：
// 由宿主经 LaunchServices 以独立 App 启动（使 TCC 能读取本 App 的权限用途描述），
// 通过 --socket 指定的 Unix Socket 以 NDJSON 输出事件，并接收 stop 指令：
//   {"type":"pid","pid":123}
//   {"type":"status","stage":"permissions"}
//   {"type":"listening"}
//   {"type":"partial","text":"..."}   // 实时结果，整体文本覆盖前一次
//   {"type":"level","value":0.42}     // 当前音量（0~1），约 30fps
//   {"type":"final","text":"..."}     // 结束时的最终文本
//   {"type":"error","code":"...","message":"..."}
//   {"type":"done"}

var outputFd: Int32 = -1
var session: VoiceSession? = nil
var stopRequested = false
var signalSources: [DispatchSourceSignal] = []
var socketSource: DispatchSourceRead? = nil
var localeId = "zh-CN"

func emit(_ payload: [String: Any]) {
    guard outputFd >= 0,
          let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
          let line = String(data: data, encoding: .utf8) else { return }
    let bytes = Array((line + "\n").utf8)
    bytes.withUnsafeBufferPointer { buffer in
        guard let base = buffer.baseAddress else { return }
        var offset = 0
        while offset < buffer.count {
            let written = write(outputFd, base.advanced(by: offset), buffer.count - offset)
            if written < 0 {
                if errno == EINTR { continue }
                break
            }
            if written == 0 { break }
            offset += written
        }
    }
}

func fail(_ code: String, _ message: String) -> Never {
    emit(["type": "error", "code": code, "message": message])
    emit(["type": "done"])
    exit(1)
}

/// 拼接分段转写文本：西文词尾与词首之间自动补空格，中文等 CJK 直接拼接
func joinSegments(_ base: String, _ segment: String) -> String {
    if base.isEmpty { return segment }
    if segment.isEmpty { return base }
    guard let last = base.unicodeScalars.last, let first = segment.unicodeScalars.first else {
        return base + segment
    }
    let lastNeedsSpace = (last.isASCII && (CharacterSet.alphanumerics.contains(last) || ".,!?;:)".unicodeScalars.contains(last)))
    let firstIsAsciiWord = (first.isASCII && CharacterSet.alphanumerics.contains(first))
    return (lastNeedsSpace && firstIsAsciiWord) ? (base + " " + segment) : (base + segment)
}

/// 判断是否为「系统未开启听写/Siri」导致的识别拒绝（兼容中英文系统本地化文案与错误码）
func isDictationDisabledError(_ error: Error) -> Bool {
    let nsError = error as NSError
    let lower = error.localizedDescription.lowercased()
    if lower.contains("dictation") && lower.contains("disabled") { return true }
    if lower.contains("听写") && (lower.contains("停用") || lower.contains("关闭") || lower.contains("未启用")) { return true }
    // kAFAssistantErrorDomain: 1101/1107 常见于听写/Siri 被关闭
    if nsError.domain == "kAFAssistantErrorDomain" && (nsError.code == 1101 || nsError.code == 1107) {
        return !isDictationSystemEnabled()
    }
    return false
}

final class VoiceSession {
    private let recognizer: SFSpeechRecognizer
    private let audioEngine = AVAudioEngine()
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var generation = 0
    private var committedText = ""
    private var partialText = ""
    private var lastEmitted = ""
    private var stopping = false
    private var finished = false
    private var restartCount = 0
    private var lastErrorAt: Date?
    private var stopTimer: DispatchWorkItem?
    private var restartTimer: DispatchWorkItem?
    private var rebindTimer: DispatchWorkItem?
    private var tapInstalled = false
    private var pendingError: [String: Any]?
    private var configObserver: NSObjectProtocol?
    /// 音量上报节流（仅音频采集线程读写）
    private var lastLevelAt: CFAbsoluteTime = 0
    /// 最近约 1.5 秒的 RMS 样本（仅音频采集线程读写），取最小值作为环境底噪
    private var recentRms: [Float] = []

    init(recognizer: SFSpeechRecognizer) {
        self.recognizer = recognizer
    }

    func start() {
        do {
            try startAudio()
            observeAudioConfigChanges()
            emit(["type": "listening"])
        } catch {
            fail("audio_start_failed", error.localizedDescription)
        }
    }

    private func startAudio() throws {
        guard recognizer.isAvailable else {
            throw NSError(domain: "VoiceHelper", code: 1, userInfo: [NSLocalizedDescriptionKey: "Speech recognizer is not available"])
        }
        let input = audioEngine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw NSError(domain: "VoiceHelper", code: 2, userInfo: [NSLocalizedDescriptionKey: "No audio input device"])
        }
        if task == nil {
            startTask()
        }
        installInputTap(on: input, format: format)
        audioEngine.prepare()
        try audioEngine.start()
    }

    private func installInputTap(on input: AVAudioInputNode, format: AVAudioFormat) {
        if tapInstalled {
            input.removeTap(onBus: 0)
            tapInstalled = false
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self = self else { return }
            self.lock.lock()
            let current = self.request
            self.lock.unlock()
            current?.append(buffer)
            self.emitAudioLevel(from: buffer)
        }
        tapInstalled = true
    }

    /// 以约 30fps 上报当前音量（0~1），供输入框声波展示；写 socket 统一回主线程，避免与文本事件交错
    private func emitAudioLevel(from buffer: AVAudioPCMBuffer) {
        let now = CFAbsoluteTimeGetCurrent()
        if now - lastLevelAt < 0.03 { return }
        lastLevelAt = now
        let level = computeLevel(from: buffer)
        DispatchQueue.main.async {
            emit(["type": "level", "value": Double(level)])
        }
    }

    private func computeLevel(from buffer: AVAudioPCMBuffer) -> Float {
        let frames = Int(buffer.frameLength)
        guard frames > 0 else { return 0 }
        var rms: Float = 0
        if let channel = buffer.floatChannelData?[0] {
            var sum: Float = 0
            for i in 0..<frames {
                let sample = channel[i]
                sum += sample * sample
            }
            rms = sqrt(sum / Float(frames))
        } else if let channel = buffer.int16ChannelData?[0] {
            var sum: Float = 0
            for i in 0..<frames {
                let sample = Float(channel[i]) / 32768
                sum += sample * sample
            }
            rms = sqrt(sum / Float(frames))
        }
        // 自适应底噪：取最近 1.5 秒 RMS 的最小值，人声间隙会不断把底噪拉回真实水平
        recentRms.append(rms)
        if recentRms.count > 45 { recentRms.removeFirst() }
        let noiseFloor = recentRms.min() ?? rms
        // 明显高于底噪才视为有声：杂音压在圆点，人声按超出门限的幅度拉开长短对比（增益留出顶部余量，避免齐顶）
        let threshold = noiseFloor * 1.6 + 0.006
        if rms <= threshold { return 0 }
        return min(1, sqrt(rms - threshold) * 3.0)
    }

    /// 监听蓝牙耳机连入/切换输入源导致的采样率变化，防抖后自动重绑输入节点
    private func observeAudioConfigChanges() {
        configObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: audioEngine,
            queue: .main
        ) { [weak self] _ in
            guard let self = self, !self.stopping, !self.finished else { return }
            self.scheduleAudioRebind(attempt: 0, delay: 0.15)
        }
    }

    private func scheduleAudioRebind(attempt: Int, delay: TimeInterval) {
        rebindTimer?.cancel()
        restartTimer?.cancel()
        restartTimer = nil
        stopAudioInput()
        commitPartial()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, !self.stopping, !self.finished else { return }
            self.rebindTimer = nil
            self.rebindAudioAfterConfigChange(attempt: attempt)
        }
        rebindTimer = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func rebindAudioAfterConfigChange(attempt: Int) {
        stopAudioInput()
        audioEngine.reset()
        // 旧 tap 已停止，此时清空底噪基线无并发竞争，避免新旧麦克风底噪差异导致波形失真
        recentRms.removeAll()
        lastLevelAt = 0
        do {
            let input = audioEngine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else {
                if attempt < 1 {
                    scheduleAudioRebind(attempt: attempt + 1, delay: 0.3)
                    return
                }
                pendingError = ["type": "error", "code": "audio_start_failed", "message": "Audio input device unavailable"]
                finish(withError: true)
                return
            }
            // 先切到新的识别任务再开启新采样率输入，避免新格式帧写入旧 request
            restartTask()
            installInputTap(on: input, format: format)
            audioEngine.prepare()
            try audioEngine.start()
        } catch {
            if attempt < 1 {
                scheduleAudioRebind(attempt: attempt + 1, delay: 0.3)
                return
            }
            pendingError = ["type": "error", "code": "audio_start_failed", "message": error.localizedDescription]
            finish(withError: true)
        }
    }

    private func startTask() {
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        // 只用 macOS 内置（本机）识别模型，不把音频发到 Apple 服务器
        req.requiresOnDeviceRecognition = true
        req.taskHint = .dictation
        if #available(macOS 13.0, *) {
            req.addsPunctuation = true
        }
        lock.lock()
        request = req
        generation += 1
        let gen = generation
        lock.unlock()
        let newTask = recognizer.recognitionTask(with: req) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.lock.lock()
                let isCurrent = self.generation == gen
                self.lock.unlock()
                if !isCurrent { return }
                self.handle(result: result, error: error)
            }
        }
        lock.lock()
        task = newTask
        lock.unlock()
    }

    private func commitPartial() {
        if !partialText.isEmpty {
            committedText = joinSegments(committedText, partialText)
            partialText = ""
        }
    }

    private func handle(result: SFSpeechRecognitionResult?, error: Error?) {
        if finished { return }
        if let result = result {
            restartCount = 0
            lastErrorAt = nil
            let text = result.bestTranscription.formattedString
            // 静音超时/取消瞬间 Speech 可能回调空串，避免覆盖已识别的半句话
            if !text.isEmpty {
                partialText = text
            }
            if result.isFinal {
                commitPartial()
                emitText(final: false)
                if stopping {
                    finish()
                } else {
                    restartTask()
                }
            } else {
                emitText(final: false)
            }
            return
        }
        guard let error = error else { return }
        if stopping {
            finish()
            return
        }
        let description = error.localizedDescription
        if isDictationDisabledError(error) {
            pendingError = ["type": "error", "code": "dictation_disabled", "message": description]
            finish(withError: true)
            return
        }
        // 静音/超时等可恢复错误：保留已有 partialText，自动重启识别任务继续监听；
        // 若 2 秒内连续失败超过 3 次，判定为不可恢复错误并退出
        commitPartial()
        let now = Date()
        if let prev = lastErrorAt, now.timeIntervalSince(prev) < 2.0 {
            restartCount += 1
        } else {
            restartCount = 1
        }
        lastErrorAt = now
        if restartCount > 3 {
            pendingError = ["type": "error", "code": "recognition_failed", "message": description]
            finish(withError: true)
            return
        }
        restartTimer?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, !self.stopping, !self.finished else { return }
            self.restartTimer = nil
            self.restartTask()
        }
        restartTimer = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: work)
    }

    private func restartTask() {
        if stopping || finished { return }
        restartTimer?.cancel()
        restartTimer = nil
        commitPartial()
        lock.lock()
        let oldTask = task
        let oldRequest = request
        task = nil
        request = nil
        lock.unlock()
        oldRequest?.endAudio()
        oldTask?.cancel()
        startTask()
    }

    private func emitText(final: Bool) {
        let text = joinSegments(committedText, partialText)
        if !final && text == lastEmitted { return }
        lastEmitted = text
        emit(["type": final ? "final" : "partial", "text": text])
    }

    func stop() {
        if finished || stopping { return }
        stopping = true
        rebindTimer?.cancel()
        rebindTimer = nil
        restartTimer?.cancel()
        restartTimer = nil
        stopAudioInput()
        lock.lock()
        let current = request
        let hasTask = task != nil
        lock.unlock()
        if current == nil || !hasTask {
            finish()
            return
        }
        current?.endAudio()
        // 等系统给出 final 结果；超时则用已有文本收尾
        let work = DispatchWorkItem { [weak self] in
            self?.finish()
        }
        stopTimer = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
    }

    func abortImmediately() -> Never {
        finished = true
        stopTimer?.cancel()
        rebindTimer?.cancel()
        restartTimer?.cancel()
        stopAudioInput()
        if let obs = configObserver {
            NotificationCenter.default.removeObserver(obs)
            configObserver = nil
        }
        lock.lock()
        let currentTask = task
        let currentRequest = request
        task = nil
        request = nil
        lock.unlock()
        currentRequest?.endAudio()
        currentTask?.cancel()
        exit(0)
    }

    private func stopAudioInput() {
        if audioEngine.isRunning {
            audioEngine.stop()
        }
        if tapInstalled {
            audioEngine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
    }

    private func finish(withError: Bool = false) {
        if finished { return }
        finished = true
        stopTimer?.cancel()
        stopTimer = nil
        rebindTimer?.cancel()
        rebindTimer = nil
        restartTimer?.cancel()
        restartTimer = nil
        if let obs = configObserver {
            NotificationCenter.default.removeObserver(obs)
            configObserver = nil
        }
        stopAudioInput()
        emitText(final: true)
        if let error = pendingError {
            emit(error)
            pendingError = nil
        }
        lock.lock()
        let currentTask = task
        task = nil
        request = nil
        lock.unlock()
        currentTask?.cancel()
        emit(["type": "done"])
        exit(withError ? 1 : 0)
    }
}

func boolPref(_ key: String) -> Bool? {
    guard let value = CFPreferencesCopyAppValue(key as CFString, "com.apple.assistant.support" as CFString) else { return nil }
    if let number = value as? NSNumber { return number.boolValue }
    return nil
}

/// 仅当系统偏好明确显示「听写与 Siri 均已关闭」时提前提示；任一项开启或读不到键时放行交给 Speech 框架判定，避免误拦
func isDictationSystemEnabled() -> Bool {
    let dictation = boolPref("Dictation Enabled")
    let siri = boolPref("Assistant Enabled")
    if dictation == false && siri == false { return false }
    return true
}

func readOption(_ name: String) -> String? {
    let args = CommandLine.arguments
    if let idx = args.firstIndex(of: name), idx + 1 < args.count {
        let value = args[idx + 1].trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.isEmpty { return value }
    }
    return nil
}

func connectSocket(_ path: String) -> Int32? {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return nil }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(path.utf8)
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count < maxLen else {
        close(fd)
        return nil
    }
    withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
        ptr.withMemoryRebound(to: CChar.self, capacity: maxLen) { dst in
            for (index, byte) in pathBytes.enumerated() {
                dst[index] = CChar(bitPattern: byte)
            }
            dst[pathBytes.count] = 0
        }
    }
    let rc = withUnsafePointer(to: &addr) { ptr -> Int32 in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
            connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    if rc != 0 {
        close(fd)
        return nil
    }
    return fd
}

func requestGracefulStop() {
    stopRequested = true
    if let active = session {
        active.stop()
    } else {
        exit(0)
    }
}

func abortNow() -> Never {
    if let active = session {
        active.abortImmediately()
    }
    exit(0)
}

func watchSocket(_ fd: Int32) {
    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
    source.setEventHandler {
        var buffer = [UInt8](repeating: 0, count: 256)
        let count = read(fd, &buffer, buffer.count)
        if count < 0 {
            if errno == EINTR || errno == EAGAIN { return }
            abortNow()
        }
        if count == 0 {
            // 宿主断开连接（关闭/崩溃/强切会话）：无需再等 1.5s，立即清理退出
            abortNow()
        }
        let text = String(decoding: buffer[0..<count], as: UTF8.self)
        if text.contains("stop") {
            requestGracefulStop()
        }
    }
    source.resume()
    socketSource = source
}

func installSignalHandlers() {
    // SIGTERM / SIGINT 视为强制终止，立即释放麦克风并退出；优雅收尾统一走 socket "stop"
    for sig in [SIGTERM, SIGINT] {
        signal(sig, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
        source.setEventHandler { abortNow() }
        source.resume()
        signalSources.append(source)
    }
}

func startRecognitionSession() {
    if stopRequested { exit(0) }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else {
        fail("locale_unavailable", "Unsupported locale: \(localeId)")
    }
    guard recognizer.supportsOnDeviceRecognition else {
        fail("on_device_unavailable", "On-device speech recognition is unavailable for locale: \(localeId)")
    }
    let newSession = VoiceSession(recognizer: recognizer)
    session = newSession
    if stopRequested {
        newSession.stop()
        return
    }
    newSession.start()
}

signal(SIGPIPE, SIG_IGN)

localeId = readOption("--locale") ?? "zh-CN"
guard let socketPath = readOption("--socket"), let fd = connectSocket(socketPath) else {
    exit(1)
}
outputFd = fd
watchSocket(fd)
emit(["type": "pid", "pid": getpid()])

if !isDictationSystemEnabled() {
    fail("dictation_disabled", "Siri and Dictation are disabled")
}

installSignalHandlers()
emit(["type": "status", "stage": "permissions"])

// 串行请求权限（先麦克风再语音识别），避免首次使用时两个系统权限弹窗叠在一起
AVCaptureDevice.requestAccess(for: .audio) { micGranted in
    DispatchQueue.main.async {
        if stopRequested { exit(0) }
        guard micGranted else {
            fail("mic_denied", "Microphone access denied")
        }
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                if stopRequested { exit(0) }
                guard status == .authorized else {
                    fail("speech_denied", "Speech recognition authorization status: \(status.rawValue)")
                }
                startRecognitionSession()
            }
        }
    }
}

RunLoop.main.run()
