import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { spawn } from 'child_process';
import * as vscode from 'vscode';

/** 宿主侧语音输入事件，转发给 webview 或用于提示 */
export type VoiceHostEvent =
    | { type: 'state'; runId?: string; state: 'preparing' | 'listening' | 'idle' }
    | { type: 'partial'; runId?: string; text: string }
    | { type: 'level'; runId?: string; value: number }
    | { type: 'final'; runId?: string; text: string }
    | { type: 'error'; runId?: string; code: string; message: string };

type SessionPhase = 'preparing' | 'connecting' | 'listening' | 'stopping' | 'closed';

interface ActiveSession {
    runId?: string;
    phase: SessionPhase;
    server?: net.Server;
    socketPath?: string;
    socket?: net.Socket;
    rl?: readline.Interface;
    pid?: number;
    killTimer?: NodeJS.Timeout;
    connectTimer?: NodeJS.Timeout;
    errorEmitted: boolean;
    done: boolean;
}

const STABLE_APP_NAME = 'SemaCodeVoiceHelper.app';
/** Unix Domain Socket sun_path 在 macOS 上限为 104 字节，留足余量 */
const MAX_UNIX_SOCKET_PATH = 96;
/** VoiceHelper.app 的 LSMinimumSystemVersion / minos 均为 macOS 12.0，对应 Darwin 21 */
const MIN_DARWIN_MAJOR = 21;
/** 重点词提示列表：传递给 macOS Speech 的 contextualStrings，修改后无需重编 Swift */
export const VOICE_CONTEXTUAL_TERMS: readonly string[] = [
    // AI / Sema 核心词
    'Sema',
    'Sema Code',
    'MCP',
    'Agent',
    'Skill',
    'Hook',
    'Subagent',
    'Plan',
    'Prompt',
    'Token',
    'Context',
    'Rule',
    'Memory',
    // Git / 协作高频词
    'Git',
    'Commit',
    'Branch',
    'Merge',
    'Rebase',
    'Diff',
    'GitHub',
    // 编码 / 排障高频词
    'Bug',
    'Debug',
    'Mock',
    'demo',
    'Build',
    'Compile',
    // 技术栈 / 组件
    'VS Code',
    'WebView',
    'Terminal',
    'JSON',
    'Markdown',
    'README',
    'TypeScript',
    'Docker',
];

/**
 * macOS 语音输入：经 LaunchServices（open -n）以独立 App 拉起原生辅助程序，
 * 使其拥有独立的 TCC 权限主体，再用本地 Unix Socket 双向通信。
 * 辅助程序只使用系统 Speech 框架的本机识别模型（requiresOnDeviceRecognition）。
 */
export class MacVoiceInput {
    private active: ActiveSession | null = null;
    private preparedAppPath: string | null = null;

    constructor(
        private readonly extensionPath: string,
        private readonly storageDir: string,
        private readonly emit: (event: VoiceHostEvent) => void
    ) { }

    public isSupported(): boolean {
        // 仅允许本地 macOS 12+ 桌面扩展宿主：排除 Remote-SSH、VS Code Web 及低于 VoiceHelper 最低系统版本的旧 macOS
        return process.platform === 'darwin'
            && parseDarwinMajor() >= MIN_DARWIN_MAJOR
            && !vscode.env.remoteName
            && vscode.env.uiKind === vscode.UIKind.Desktop;
    }

    public async start(runId?: string): Promise<void> {
        if (!this.isSupported()) {
            this.emit({ type: 'error', runId, code: 'unsupported', message: 'Voice input is only supported on local macOS 12+ desktop' });
            return;
        }
        // 新会话开始前直接结束旧会话（旧会话回调用 active 身份比对丢弃）
        if (this.active) {
            this.terminateSession(this.active);
            this.active = null;
        }
        const session: ActiveSession = {
            runId,
            phase: 'preparing',
            errorEmitted: false,
            done: false
        };
        this.active = session;
        this.emit({ type: 'state', runId: session.runId, state: 'preparing' });

        let appPath: string;
        try {
            appPath = this.prepareApp();
        } catch (error) {
            if (this.active === session) {
                this.emitError(session, 'helper_prepare_failed', error instanceof Error ? error.message : String(error));
                this.finishSession(session);
            }
            return;
        }

        const socketPath = buildSocketPath();
        const server = net.createServer((socket) => this.handleConnection(session, socket));
        try {
            await listenServer(server, socketPath);
        } catch (error) {
            try { server.close(); } catch { /* ignore */ }
            try { fs.rmSync(socketPath, { force: true }); } catch { /* ignore */ }
            if (this.active === session) {
                this.emitError(session, 'helper_prepare_failed', error instanceof Error ? error.message : String(error));
                this.finishSession(session);
            }
            return;
        }
        session.server = server;
        session.socketPath = socketPath;
        if (this.active !== session) {
            this.cleanupSession(session);
            return;
        }
        if (session.phase === 'stopping') {
            this.finishSession(session);
            return;
        }
        session.phase = 'connecting';

        session.connectTimer = setTimeout(() => {
            if (this.active !== session || session.socket) return;
            this.emitError(session, 'helper_failed', 'VoiceHelper did not start');
            this.finishSession(session);
        }, 10000);

        try {
            // 必须经 LaunchServices 启动，不能直接 exec 二进制：否则 TCC 把责任进程归到 VS Code，
            // 而 VS Code 的 Info.plist 没有 NSSpeechRecognitionUsageDescription，会直接 SIGABRT
            const args = ['-n', appPath, '--args', '--socket', socketPath];
            if (VOICE_CONTEXTUAL_TERMS.length > 0) {
                args.push('--hints', JSON.stringify(VOICE_CONTEXTUAL_TERMS));
            }
            const launcher = spawn('/usr/bin/open', args, { stdio: 'ignore' });
            launcher.on('error', (error) => {
                if (this.active !== session) return;
                this.emitError(session, 'helper_failed', error.message);
                this.finishSession(session);
            });
            launcher.on('exit', (code) => {
                if (code && code !== 0 && this.active === session && !session.socket) {
                    this.emitError(session, 'helper_failed', `open exited with code ${code}`);
                    this.finishSession(session);
                }
            });
        } catch (error) {
            this.emitError(session, 'helper_failed', error instanceof Error ? error.message : String(error));
            this.finishSession(session);
        }
    }

    public stop(runId?: string): void {
        const session = this.active;
        if (!session || session.phase === 'closed') return;
        if (runId && session.runId && session.runId !== runId) return;
        session.phase = 'stopping';
        if (!session.socket) {
            if (!session.server) {
                // 还在准备阶段：直接取消
                this.finishSession(session);
                return;
            }
            // 已拉起但辅助程序尚未连上：连上后立即发 stop，并兜底超时收尾
            this.armForceStopTimer(session, 2000);
            return;
        }
        this.sendStop(session);
    }

    /** 取消本次听写：立即终止辅助进程并释放资源，不等 final */
    public cancel(runId?: string): void {
        const session = this.active;
        if (!session || session.phase === 'closed') return;
        if (runId && session.runId && session.runId !== runId) return;
        const socket = session.socket;
        if (socket && !socket.destroyed && socket.writable) {
            try { socket.write('cancel\n'); } catch { /* ignore */ }
        }
        this.active = null;
        this.terminateSession(session);
        this.emit({ type: 'state', runId: session.runId, state: 'idle' });
    }

    public dispose(): void {
        const session = this.active;
        this.active = null;
        if (session) this.terminateSession(session);
    }

    private handleConnection(session: ActiveSession, socket: net.Socket): void {
        if (this.active !== session || session.socket) {
            socket.destroy();
            return;
        }
        session.socket = socket;
        if (session.connectTimer) {
            clearTimeout(session.connectTimer);
            session.connectTimer = undefined;
        }
        const rl = readline.createInterface({ input: socket });
        session.rl = rl;
        const onError = (error: Error) => {
            if (this.active !== session) return;
            if (session.phase !== 'stopping') {
                this.emitError(session, 'helper_failed', error.message);
            }
            this.finishSession(session);
        };
        // readline 会把 socket 的 error 转发到 rl，必须挂监听避免抛未捕获异常
        rl.on('error', onError);
        rl.on('line', (line) => {
            if (this.active !== session) return;
            let msg: any;
            try {
                msg = JSON.parse(line);
            } catch {
                return;
            }
            if (!msg || typeof msg !== 'object') return;
            switch (msg.type) {
                case 'pid':
                    if (typeof msg.pid === 'number' && Number.isFinite(msg.pid)) session.pid = msg.pid;
                    break;
                case 'status':
                    if (msg.stage === 'permissions' && session.phase !== 'stopping') {
                        this.emit({ type: 'state', runId: session.runId, state: 'preparing' });
                    }
                    break;
                case 'listening':
                    if (session.phase === 'stopping') {
                        this.sendStop(session);
                    } else {
                        session.phase = 'listening';
                        this.emit({ type: 'state', runId: session.runId, state: 'listening' });
                    }
                    break;
                case 'partial':
                    if (typeof msg.text === 'string') this.emit({ type: 'partial', runId: session.runId, text: msg.text });
                    break;
                case 'level':
                    if (typeof msg.value === 'number' && Number.isFinite(msg.value)) {
                        this.emit({ type: 'level', runId: session.runId, value: Math.max(0, Math.min(1, msg.value)) });
                    }
                    break;
                case 'final':
                    if (typeof msg.text === 'string') this.emit({ type: 'final', runId: session.runId, text: msg.text });
                    break;
                case 'error':
                    this.emitError(session, String(msg.code || 'failed'), String(msg.message || ''));
                    break;
                case 'done':
                    session.done = true;
                    break;
            }
        });
        const onGone = () => {
            if (this.active !== session) return;
            if (!session.done && !session.errorEmitted && session.phase !== 'stopping') {
                this.emitError(session, 'helper_failed', 'VoiceHelper exited unexpectedly');
            }
            this.finishSession(session);
        };
        socket.on('close', onGone);
        socket.on('error', onError);
        if (session.phase === 'stopping') this.sendStop(session);
    }

    private sendStop(session: ActiveSession): void {
        const socket = session.socket;
        if (socket && !socket.destroyed && socket.writable) {
            try { socket.write('stop\n'); } catch { /* 连接已断开时忽略，后续由 close 事件收尾 */ }
        }
        // 等 helper 吐出 final 后正常退出；超时则强杀并立即收尾，防止前端按钮卡死
        this.armForceStopTimer(session, 3000);
    }

    private armForceStopTimer(session: ActiveSession, delayMs: number): void {
        if (session.killTimer) return;
        session.killTimer = setTimeout(() => {
            if (this.active !== session) return;
            this.killHelperProcess(session, 'SIGKILL');
            this.finishSession(session);
        }, delayMs);
    }

    private killHelperProcess(session: ActiveSession, signal: NodeJS.Signals): void {
        if (!session.pid) return;
        try { process.kill(session.pid, signal); } catch { /* ignore */ }
    }

    private terminateSession(session: ActiveSession): void {
        session.phase = 'closed';
        this.killHelperProcess(session, 'SIGTERM');
        this.cleanupSession(session);
    }

    private cleanupSession(session: ActiveSession): void {
        session.phase = 'closed';
        if (session.killTimer) {
            clearTimeout(session.killTimer);
            session.killTimer = undefined;
        }
        if (session.connectTimer) {
            clearTimeout(session.connectTimer);
            session.connectTimer = undefined;
        }
        if (session.rl) {
            session.rl.removeAllListeners();
            try { session.rl.close(); } catch { /* ignore */ }
            session.rl = undefined;
        }
        if (session.socket) {
            session.socket.removeAllListeners();
            try { session.socket.destroy(); } catch { /* ignore */ }
            session.socket = undefined;
        }
        if (session.server) {
            try { session.server.close(); } catch { /* ignore */ }
            session.server = undefined;
        }
        if (session.socketPath) {
            try { fs.rmSync(session.socketPath, { force: true }); } catch { /* ignore */ }
            session.socketPath = undefined;
        }
    }

    private finishSession(session: ActiveSession): void {
        if (this.active !== session) return;
        this.active = null;
        this.cleanupSession(session);
        this.emit({ type: 'state', runId: session.runId, state: 'idle' });
    }

    private emitError(session: ActiveSession, code: string, message: string): void {
        session.errorEmitted = true;
        this.emit({ type: 'error', runId: session.runId, code, message });
    }

    private prepareApp(): string {
        if (this.preparedAppPath && fs.existsSync(path.join(this.preparedAppPath, 'Contents', 'MacOS', 'VoiceHelper'))) {
            return this.preparedAppPath;
        }
        const bundledApp = path.join(this.extensionPath, 'resources', 'macos-voice-helper', 'VoiceHelper.app');
        const bundledBin = path.join(bundledApp, 'Contents', 'MacOS', 'VoiceHelper');
        const bundledPlist = path.join(bundledApp, 'Contents', 'Info.plist');
        if (!fs.existsSync(bundledBin)) {
            throw new Error('VoiceHelper.app is missing from extension resources');
        }

        // 复制到 globalStorage 固定路径：扩展升级路径变化后，若二进制未变可复用既有 TCC 授权
        const targetDir = path.join(this.storageDir, 'voice-helper');
        const targetApp = path.join(targetDir, STABLE_APP_NAME);
        const targetBin = path.join(targetApp, 'Contents', 'MacOS', 'VoiceHelper');
        const marker = path.join(targetDir, 'version.txt');

        const hash = fingerprint([bundledBin, bundledPlist]);
        if (!fs.existsSync(targetBin) || safeRead(marker) !== hash) {
            fs.mkdirSync(targetDir, { recursive: true });
            fs.rmSync(targetApp, { recursive: true, force: true });
            fs.cpSync(bundledApp, targetApp, { recursive: true });
            fs.chmodSync(targetBin, 0o755);
            fs.writeFileSync(marker, hash);
        }
        this.preparedAppPath = targetApp;
        return targetApp;
    }
}

function parseDarwinMajor(release: string = os.release()): number {
    const first = release.split('.')[0];
    if (!first || !/^\d+$/.test(first)) return 0;
    return Number(first);
}

function buildSocketPath(): string {
    const fileName = `sema-v-${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.sock`;
    const userTmp = path.join(os.tmpdir(), fileName);
    return Buffer.byteLength(userTmp) <= MAX_UNIX_SOCKET_PATH ? userTmp : `/tmp/${fileName}`;
}

function listenServer(server: net.Server, socketPath: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
            server.removeListener('listening', onListening);
            reject(error);
        };
        const onListening = () => {
            server.removeListener('error', onError);
            resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(socketPath);
    });
}

function safeRead(filePath: string): string {
    try {
        return fs.readFileSync(filePath, 'utf8');
    } catch {
        return '';
    }
}

function fingerprint(files: string[]): string {
    const hash = crypto.createHash('sha1');
    for (const file of files) {
        hash.update(path.basename(file));
        try {
            hash.update(fs.readFileSync(file));
        } catch { /* 缺失文件按空内容处理，仍参与哈希 */ }
    }
    return hash.digest('hex').slice(0, 16);
}
