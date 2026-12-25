import { useContext, useEffect, useRef, useState } from 'react';
import { VscodeApi } from '../../../types';
import { SessionActiveContext, SessionContext } from '../../../SessionContext';
import type { RefEditorHandle } from '../components/RefEditor';
import type { EditorSnapshot } from './useEditorHistory';

export type VoiceStatus = 'idle' | 'preparing' | 'listening' | 'stopping';

interface VoiceSession {
    /** 语音文本替换起点（原选区 start） */
    start: number;
    prefix: string;
    suffix: string;
    /** 开始听写前的原始快照，供「取消听写」时仅删除本次听写内容并还原 */
    initialText: string;
    initialCaret: number;
    inserted: string;
    lastText: string;
    lastCaret: number;
}

interface UseVoiceInputOptions {
    vscode: VscodeApi;
    /** 宿主与客户端均支持时才启用；不支持时不注册任何语音相关监听 */
    enabled: boolean;
    disabled: boolean;
    editorRef: React.RefObject<RefEditorHandle | null>;
    onApplyText: (text: string, caret: number, scrollToBottom: boolean) => void;
    commitHistory: (snap: EditorSnapshot | null, kind: 'type' | 'op') => void;
}

/**
 * macOS 语音输入（系统 Speech 框架，经宿主辅助进程流式转写）。
 * 按 SessionContext 隔离多 Tab 事件，并在切 Tab、禁用、卸载或用户手动编辑时自动收尾。
 * 纯文本驱动：直接按 prefix + text + suffix 更新文本与光标，芯片由编辑器自动派生。
 */
export function useVoiceInput({
    vscode,
    enabled,
    disabled,
    editorRef,
    onApplyText,
    commitHistory
}: UseVoiceInputOptions) {
    const sessionId = useContext(SessionContext);
    const active = useContext(SessionActiveContext);
    const [status, setStatus] = useState<VoiceStatus>('idle');
    const statusRef = useRef<VoiceStatus>('idle');
    const sessionRef = useRef<VoiceSession | null>(null);
    /** 单次录音的唯一标识，用于过滤同标签页内上一轮录音迟到的事件 */
    const activeRunIdRef = useRef<string | null>(null);
    const runSeqRef = useRef<number>(0);
    const activeRef = useRef<boolean>(active);
    activeRef.current = active;

    // 始终保持最新回调引用，避免 message 监听器闭包陈旧
    const latestRef = useRef({ vscode, sessionId, onApplyText, commitHistory });
    latestRef.current = { vscode, sessionId, onApplyText, commitHistory };

    const updateStatus = (next: VoiceStatus) => {
        statusRef.current = next;
        setStatus(next);
    };

    const applyVoiceText = (text: string) => {
        const session = sessionRef.current;
        // 空文本一律不写回：避免识别中间态/异常 final 发出空串时清掉输入框已有内容
        if (!session || !text) return;
        const newText = session.prefix + text + session.suffix;
        const caret = session.start + text.length;
        latestRef.current.onApplyText(newText, caret, session.suffix === '');
        session.inserted = text;
        session.lastText = newText;
        session.lastCaret = caret;
    };

    const commitVoiceSession = (focusEditor = true) => {
        const session = sessionRef.current;
        if (!session) return;
        sessionRef.current = null;
        if (session.inserted) {
            latestRef.current.commitHistory(
                { text: session.lastText, caret: session.lastCaret },
                'op'
            );
        }
        if (focusEditor && activeRef.current) {
            editorRef.current?.focus();
        }
    };

    /** 结束语音输入并把已识别内容落入撤销栈（用于发送、禁用、切 Tab、宿主结束/报错） */
    const stopAndCommit = (notifyHost: boolean) => {
        const runId = activeRunIdRef.current;
        if (notifyHost && statusRef.current !== 'idle') {
            latestRef.current.vscode.postMessage({ type: 'voiceStop', runId });
        }
        activeRunIdRef.current = null;
        if (sessionRef.current) {
            if (sessionRef.current.inserted) commitVoiceSession(true);
            else sessionRef.current = null;
        }
        updateStatus('idle');
    };

    /** 用户在录音途中手动编辑/粘贴/撤销/回填/程序化改写时立刻终止当前语音段：
     *  先把最后一次识别出的文本作为独立操作落入撤销栈，避免撤销手改时整段听写一起丢失 */
    const stopOnManualEdit = () => {
        if (statusRef.current === 'idle' && !sessionRef.current) return;
        const runId = activeRunIdRef.current;
        if (statusRef.current !== 'idle') {
            latestRef.current.vscode.postMessage({ type: 'voiceStop', runId });
        }
        activeRunIdRef.current = null;
        commitVoiceSession(false);
        updateStatus('idle');
    };

    const beginSession = () => {
        const editor = editorRef.current;
        if (!editor) return;
        // 直接从编辑器 DOM 序列化当前文本，避免输入法合成中 React 状态滞后导致前缀丢失
        const text = editor.getText();
        const sel = editor.getSelection();
        const start = Math.max(0, Math.min(sel.start, text.length));
        const end = Math.max(start, Math.min(sel.end, text.length));
        sessionRef.current = {
            start,
            prefix: text.slice(0, start),
            suffix: text.slice(end),
            initialText: text,
            initialCaret: start,
            inserted: '',
            lastText: text,
            lastCaret: start
        };
        editor.focus();
    };

    const start = () => {
        if (!enabled || disabled || statusRef.current !== 'idle') return;
        const runId = `${latestRef.current.sessionId || 'voice'}-${Date.now()}-${++runSeqRef.current}`;
        activeRunIdRef.current = runId;
        beginSession();
        updateStatus('preparing');
        latestRef.current.vscode.postMessage({ type: 'voiceStart', runId });
    };

    const stop = () => {
        const cur = statusRef.current;
        if (cur === 'preparing' || cur === 'listening') {
            updateStatus('stopping');
            latestRef.current.vscode.postMessage({ type: 'voiceStop', runId: activeRunIdRef.current });
        }
    };

    /** 取消本次听写：立即停止采集，并仅删除本次听写插入的内容，恢复听写前输入框状态 */
    const cancel = () => {
        if (statusRef.current === 'idle' && !sessionRef.current) return;
        const runId = activeRunIdRef.current;
        if (statusRef.current !== 'idle') {
            latestRef.current.vscode.postMessage({ type: 'voiceCancel', runId });
        }
        activeRunIdRef.current = null;
        const session = sessionRef.current;
        sessionRef.current = null;
        if (session && session.inserted) {
            latestRef.current.onApplyText(session.initialText, session.initialCaret, false);
        }
        updateStatus('idle');
        if (activeRef.current) {
            editorRef.current?.focus();
        }
    };

    useEffect(() => {
        if (!enabled) return;
        const onMessage = (event: MessageEvent) => {
            const msg = event.data;
            if (!msg || typeof msg !== 'object') return;
            if (
                msg.type !== 'voiceState' &&
                msg.type !== 'voicePartial' &&
                msg.type !== 'voiceFinal' &&
                msg.type !== 'voiceError'
            ) {
                return;
            }
            // 多会话常驻挂载时只处理归属本会话的事件，防止非激活 Tab 按钮状态串台
            if (msg.sessionId && latestRef.current.sessionId && msg.sessionId !== latestRef.current.sessionId) {
                return;
            }
            // 忽略已被取代或已提前结束录音的迟到事件，避免覆盖新录音快照或误把 UI 置回空闲
            const currentRunId = activeRunIdRef.current;
            if (!currentRunId || msg.runId !== currentRunId) {
                return;
            }
            if (msg.type === 'voiceState') {
                if (msg.state === 'idle') {
                    stopAndCommit(false);
                } else if (msg.state === 'preparing' || msg.state === 'listening') {
                    if (statusRef.current !== 'stopping' && sessionRef.current) {
                        updateStatus(msg.state);
                    }
                }
            } else if (msg.type === 'voicePartial') {
                if (sessionRef.current && typeof msg.text === 'string') {
                    applyVoiceText(msg.text);
                    if (statusRef.current !== 'stopping') updateStatus('listening');
                }
            } else if (msg.type === 'voiceFinal') {
                if (sessionRef.current) {
                    const finalText = typeof msg.text === 'string' ? msg.text : '';
                    // 空 final 不覆盖已有内容：保留已插入的实时识别文本（也兼容框选未说话直接停止的场景）
                    if (finalText) {
                        applyVoiceText(finalText);
                    }
                    commitVoiceSession(true);
                }
                activeRunIdRef.current = null;
                updateStatus('idle');
            } else if (msg.type === 'voiceError') {
                // 错误提示由宿主弹窗展示；保留已插入的识别文本并落帧
                stopAndCommit(false);
            }
        };
        window.addEventListener('message', onMessage);
        return () => { window.removeEventListener('message', onMessage); };
    }, [enabled]);

    // 禁用或切走当前会话 Tab 时停止录音，避免后台静默收音
    useEffect(() => {
        if (!enabled) return;
        if ((disabled || !active) && statusRef.current !== 'idle') {
            stopAndCommit(true);
        }
    }, [enabled, disabled, active]);

    // 组件卸载时通知宿主释放麦克风
    useEffect(() => () => {
        if (!enabled) return;
        if (statusRef.current !== 'idle') {
            latestRef.current.vscode.postMessage({ type: 'voiceStop', runId: activeRunIdRef.current });
        }
    }, [enabled]);

    return {
        status,
        isActive: status !== 'idle',
        start,
        stop,
        cancel,
        stopAndCommit,
        stopOnManualEdit
    };
}
