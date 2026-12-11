export type AgentMode = 'Agent' | 'Plan' | 'Design';

/** 会话权限自由度档位（与 sema-core 的 PermissionLevel 对齐）：
 *  Ask=每次都询问；AutoEdit=项目内编辑自动放行；AutoRun=安全动作自动放行；
 *  Bypass=放行所有工具调用、跳过全部安全检查（危险） */
export type PermissionLevel = 'Ask' | 'AutoEdit' | 'AutoRun' | 'Bypass';

export interface VscodeApi {
    postMessage(message: any): void;
    getState(): any;
    setState(state: any): void;
}

declare global {
    interface Window {
        acquireVsCodeApi(): VscodeApi;
        hljs?: any;
    }
}

export interface TokenInfo {
    useTokens: number;          // 当前会话已使用的token数
    maxTokens: number;          // 模型最大token限制
    promptTokens: number;       // 模型最大token限制
}


export interface FileItem {
    path: string;
    isDirectory: boolean;
    isOpen?: boolean; // 是否为已打开的文件
}

/**
 * 文件变更条目：宿主从 core 的会话基线查询拿到整表后下发，不再由工具块自行上报。
 * 基线 = 本会话首次受控写入该文件之前的原始内容；右侧 = 查询时磁盘内容。
 */
export interface FileChange {
    /** 绝对路径 */
    filePath: string;
    /** 展示路径：项目内相对、项目外绝对 */
    displayPath: string;
    /** 相对会话基线的状态 */
    state: 'modified' | 'added' | 'deleted' | 'unchanged' | 'unknown';
    /** 能否做文本比较；非 'ok' 时没有增删行 */
    status: 'ok' | 'binary' | 'tooLarge' | 'baselineUnavailable' | 'currentUnreadable';
    /** 基线侧文件是否存在（新建文件为 false） */
    baselineExists: boolean;
    additions?: number;
    removals?: number;
    /** 1-based 首个变更行，仅用于滚动定位 */
    line?: number;
    /** 文本零增删但字节变了（编码 / 换行形式变化） */
    rawChanged?: boolean;
}

export interface AppProps {
    vscode: VscodeApi;
}

/** tab 栏中的会话元信息 */
export interface SessionMeta {
    id: string;
    title: string;
    processing: boolean;
    /** 是否有待处理的权限/表单弹窗（等待用户响应） */
    waiting: boolean;
    /** 是否为 claw 远程会话（tab 用紫色标识） */
    isClaw?: boolean;
}

export interface SelectedFile {
    path: string;
    name: string;
    isDirectory: boolean;
    startLine?: number;
    endLine?: number;
}

// 发送给 sema-core 的图片附件（= core 的 InputImageAttachment）
export interface ImageAttachment {
    type: 'image';
    data: string;        // 纯 base64（无 data:...;base64, 前缀）
    media_type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
    /** 原图落盘的绝对路径：core input:processing 回吐时带上，气泡放大预览据此提供「打开文件」；发送时不带 */
    path?: string;
}

// 输入框中 @文件 的高亮区间。start/length 基于纯文本字符偏移。
export interface InputMention {
    start: number;
    length: number;
    path: string;
    isDirectory?: boolean;
    startLine?: number;
    endLine?: number;
}

export interface InputHistoryItem {
    text: string;
    files: SelectedFile[];
    mentions: InputMention[];
    ts: number;
}

export interface TodoItem {
    id: string;
    title: string;
    status: 'pending' | 'in_progress' | 'completed';
    progressText: string;
}

export interface FileReferenceInfo {
    type: 'file' | 'dir';
    name: string;
    content: string;
}

// 用户输入来源（与 sema-core InputSource 镜像）：cron=定时任务自动发送，goal=长期目标自动续轮
export type InputSource = 'user' | 'cron' | 'goal';

// ─── 长期目标 /goal（与 sema-core types/goal 镜像，前端独立定义） ─────────────────
export type GoalStatus = 'running' | 'paused' | 'completed' | 'blocked';

export interface GoalState {
    text: string;
    status: GoalStatus;
    round: number;
    maxRounds: number;
    idleRounds: number;
    summary?: string;
    createdAt: number;
    updatedAt: number;
}

/** 与目标相关的用户输入标记：/goal <文本>（set / update）与自动续轮（round） */
export interface GoalInputMark {
    action: 'set' | 'update' | 'round';
    round: number;
    maxRounds: number;
}

// ─── 运行中后台任务（输入框上方状态条） ──────────────────────────────────────────
export type BgTaskType = 'RunShell' | 'SubAgent' | 'MCPTool';

export interface BgTaskItem {
    taskId: string;
    filepath: string;
    command?: string;
    type: BgTaskType;
    agentType?: string;
    startTime: number;
}

export interface Message {
    id: string;
    /** fork 句柄（== 后端 input:processing 的 inputId）；仅本会话内由用户输入创建的消息才有 */
    uuid?: string;
    type: 'user' | 'assistant' | 'tool' | 'system' | 'permission_request' | 'askForm';
    content: any;
    toolName?: string;
    toolArgs?: any;
    reasoning?: string;  // 用于存储思考过程（thinking）
    attachments?: ImageAttachment[];  // 用户消息携带的图片（来自 core input:processing 回吐）
    /** 超长粘贴转存的附件文件（宿主从 input 的粘贴模板解析；path 绝对路径，preview 单行预览） */
    pastes?: { path: string; preview: string }[];
    source?: InputSource;             // 输入来源；'cron' 等非 user 来源在气泡上方显示标签
    goal?: GoalInputMark;             // 长期目标标记；设定 / 更新加标签，自动续轮不渲染气泡只留标签行
    /** 运行中的轮内注入：在 core 历史里不是独立消息，不能作为回退 / 分支锚点；气泡不吸顶 */
    injected?: boolean;
}

// ─── Fork / 撤销（与 sema-core types/fork 镜像，前端独立定义） ──────────────────
export type ForkFileEffect = 'modify' | 'recreate' | 'delete';

export interface ForkFileChange {
    filePath: string;       // 绝对路径
    displayPath: string;    // 相对工作目录的展示路径
    effect: ForkFileEffect;
    additions: number;
    removals: number;
    binary?: boolean;       // 二进制文件：不展示增删行
}

export interface ForkPreview {
    messageUuid: string;
    canRestoreFiles: boolean;   // false → 无快照锚点，仅可撤销对话
    files: ForkFileChange[];
}

export type ForkResult =
    | { ok: true; sessionId: string; restoredFiles: string[] }
    | { ok: false; error: string };

// Diff Hunk 类型（来自 diff 库）
export interface DiffHunk {
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: string[];
}

// 新的 Diff Content 格式
export interface DiffContent {
    type: 'diff' | 'new';  
    patch: DiffHunk[];
    diffText: string;
}

// generate_image 工具结果：生成的图片落盘路径（宿主侧按 resolveImagePath 读成 data URI 再展示）
export interface GeneratedImageItem {
    filePath: string;
    mediaType: string;
    bytes?: number;
}

export interface GeneratedImagesContent {
    model?: string;
    prompt?: string;
    images: GeneratedImageItem[];
}

export interface ToolContent {
    toolId?: string;
    toolName: string;
    title: string;
    summary?: string;
    content: string | DiffContent | GeneratedImagesContent;  // 字符串（旧格式）/ DiffContent（编辑）/ GeneratedImagesContent（生图）
    completed?: boolean;  // false 表示流式中间态，undefined/true 表示完成
    interrupted?: boolean;  // 执行途中被用户中断、以部分/空结果正常结束（core 在 complete 事件上透传）
}
