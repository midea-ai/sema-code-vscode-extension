import React, { useState, useRef, useEffect, useMemo, forwardRef, useImperativeHandle } from 'react';
import { VscodeApi, TokenInfo, InputMention, AgentMode, PermissionLevel, ImageAttachment } from '../../types';
import Tooltip from '../ui/Tooltip';
import ProviderLogo, { parseProviderKey, stripProviderSuffix } from '../../../common/ProviderLogo';
import ImageThumbnail from '../ImageThumbnail';
import ImagePreviewModal from '../ImagePreviewModal';
import { usePendingImages } from './hooks/usePendingImages';
import { usePendingPastes } from './hooks/usePendingPastes';
import PasteChip from './components/PasteChip';
import { isLongPaste, PasteAttachment } from '../../../common/paste';
import { FILE_REF_RE } from '../../utils/fileRefDisplay';
import {
    SendIcon,
    StopIcon,
    ChevronDownIcon,
    MicIcon,
    XIcon
} from '../ui/IconButton';

import { useInputHistory } from './hooks/useInputHistory';
import { useEditorHistory, EditorSnapshot } from './hooks/useEditorHistory';
import { useFileSelection } from './hooks/useFileSelection';
import { SelectedFile, FileItem } from '../../types';
import { useModelMenu } from './hooks/useModelMenu';
import { useShortcutPanel } from './hooks/useShortcutPanel';
import { useAgentModeMenu } from './hooks/useAgentModeMenu';
import { usePermissionLevelMenu } from './hooks/usePermissionLevelMenu';
import { useReviewPicker } from './hooks/useReviewPicker';
import { useVoiceInput } from './hooks/useVoiceInput';

import TokenProgress from './components/TokenProgress';
import VoiceWaveform from './components/VoiceWaveform';
import FilePicker from './components/FilePicker';
import ModelMenu from './components/ModelMenu';
import ShortcutPanel from './components/ShortcutPanel';
import ReviewPicker from './components/ReviewPicker';
import AgentModeMenu from './components/AgentModeMenu';
import PermissionLevelMenu from './components/PermissionLevelMenu';

import { setCustomCommands, setSkills, setAgents, getFilteredShortcutCommands } from './utils/commandUtils';
import { isAtBoundary } from './utils/boundary';
import {
    MENTION_CLASS,
    getMentionsFromDom,
    scanAndUnwrapStaleMentions,
    renderEditorContent
} from './utils/mentionDom';
import { matchSkillPrefix } from '../../utils/skillDisplay';
import {
    getEditorText,
    getCaretOffset,
    getSelectionOffsets,
    setCaretOffset,
    insertNodeAtOffset
} from './utils/editorDom';
import { ShortcutCommand } from '../../../../utils/command';
import { REVIEW_COMMAND } from '../../../../utils/review';
import { useT } from '../../../common/i18n/react';

// 从纯文本里按 `@路径[:a-b]` 正则重建 mention（回填用）。只认裸路径形式：带引号的 `@"a b.ts"` 其
// mention 逻辑文本（@ + path）与字面量长度不一致，无法与偏移模型对齐，保持为普通文本。
function mentionsFromText(text: string): InputMention[] {
    const out: InputMention[] = [];
    for (const m of text.matchAll(FILE_REF_RE)) {
        if (m[1] !== undefined || m.index === undefined) continue;
        const body = m[2]!;
        const lm = body.match(/^(.+):(\d+)(?:-(\d+))?$/);
        const path = lm ? lm[1] : body;
        const startLine = lm ? Number(lm[2]) : undefined;
        const endLine = lm ? (lm[3] ? Number(lm[3]) : startLine) : undefined;
        out.push({ start: m.index, length: m[0].length, path, startLine, endLine });
    }
    return out;
}

// ─── 组件 ───────────────────────────────────────────────────────────────────

export interface InputBoxHandle {
    focus: () => void;
    setText: (text: string, attachments?: ImageAttachment[], pastes?: PasteAttachment[]) => void;
    /** 输入撤销回填：不覆盖输入框里已有的内容，撤销的输入排在前面 */
    prependText: (text: string, attachments?: ImageAttachment[], pastes?: PasteAttachment[]) => void;
}

interface InputBoxProps {
    vscode: VscodeApi;
    disabled: boolean;
    placeholder: string;
    isGenerating: boolean;
    showBashPermission: boolean;
    onSend: (text: string, files: SelectedFile[], attachments: ImageAttachment[], pastes: PasteAttachment[]) => void;
    onStop: () => void;
    tokenInfo: TokenInfo;
    modelName: string;
    availableModels: string[];
    agentMode: AgentMode;
    /** 已有消息的 Design 会话锁定模式，菜单只留 Design */
    agentModeLocked?: boolean;
    onAgentModeChange: (mode: AgentMode) => void;
    permissionLevel: PermissionLevel;
    onPermissionLevelChange: (level: PermissionLevel) => void;
    /** 用户输入预测（core input:predict）；输入框为空时以幽灵文本提示，Tab 采纳 */
    prediction?: string;
    /** 宿主是否支持语音输入（由 envInfo 下发） */
    voiceSupported?: boolean;
}

const InputBox = forwardRef<InputBoxHandle, InputBoxProps>(({
    vscode,
    disabled,
    placeholder,
    isGenerating,
    showBashPermission,
    onSend,
    onStop,
    tokenInfo,
    modelName,
    availableModels,
    agentMode,
    agentModeLocked,
    onAgentModeChange,
    permissionLevel,
    onPermissionLevelChange,
    prediction,
    voiceSupported = false
}, ref) => {
    const t = useT();
    const [inputValue, setInputValue] = useState<string>('');
    const [mentions, setMentions] = useState<InputMention[]>([]);
    const [selectedCommandIndex, setSelectedCommandIndex] = useState<number>(0);
    const [selectedFileIndex, setSelectedFileIndex] = useState<number>(0);
    const [shortcutCommands, setShortcutCommands] = useState<ShortcutCommand[]>(() => getFilteredShortcutCommands(''));
    const [filePickerQuery, setFilePickerQuery] = useState<string>('');
    const [previewSrc, setPreviewSrc] = useState<string | null>(null);

    const pendingImages = usePendingImages();
    const pendingPastes = usePendingPastes(vscode);

    const inputBoxRef = useRef<HTMLDivElement>(null);
    const filePickerRef = useRef<HTMLDivElement>(null);
    const modelMenuRef = useRef<HTMLDivElement>(null);
    const modelButtonRef = useRef<HTMLButtonElement>(null);
    const shortcutPanelRef = useRef<HTMLDivElement>(null);
    const agentModeMenuRef = useRef<HTMLDivElement>(null);
    const agentModeButtonRef = useRef<HTMLButtonElement>(null);
    const permissionLevelMenuRef = useRef<HTMLDivElement>(null);
    const permissionLevelButtonRef = useRef<HTMLButtonElement>(null);
    const composingRef = useRef<boolean>(false);
    // 合成期间 inputValue 不同步（仍为空），用 state 驱动渲染层隐藏预测幽灵文本，避免压在拼音上
    const [composing, setComposing] = useState(false);
    const atPositionRef = useRef<number>(-1);

    const inputHistory = useInputHistory();
    const editorHistory = useEditorHistory();
    const fileSelection = useFileSelection(vscode, filePickerRef, inputBoxRef);
    const modelMenu = useModelMenu(vscode, disabled, modelName, modelMenuRef, modelButtonRef);
    const shortcutPanel = useShortcutPanel(disabled, shortcutPanelRef, inputBoxRef);
    const agentModeMenu = useAgentModeMenu(disabled, agentMode, onAgentModeChange, agentModeMenuRef, agentModeButtonRef);
    const permissionLevelMenu = usePermissionLevelMenu(disabled, onPermissionLevelChange, permissionLevelMenuRef, permissionLevelButtonRef);
    // /review 范围面板：选定后按斜杠命令直接发送
    const reviewPicker = useReviewPicker(vscode, disabled, inputValue, inputBoxRef, text => sendShortcut(text), () => clearEditor(), () => reopenShortcutPanelAtReview());

    // 草稿保护：文字、图片、粘贴附件、@文件芯片任一非空即算，每个会话只上报一次。
    // 不能只看输入事件 —— 粘贴、选文件、fork/撤销回填都是程序化写 DOM，不触发 onInput。
    // 宿主据此不再把该会话当作「打开后没有变化」的会话自动回收。
    const draftReportedRef = useRef<boolean>(false);
    const hasDraft = inputValue.length > 0
        || pendingImages.images.length > 0
        || pendingPastes.pastes.length > 0
        || fileSelection.selectedFiles.length > 0;
    useEffect(() => {
        if (!hasDraft || draftReportedRef.current) return;
        draftReportedRef.current = true;
        vscode.postMessage({ type: 'sessionDraftActivity' });
    }, [hasDraft, vscode]);

    useImperativeHandle(ref, () => ({
        focus: () => { inputBoxRef.current?.focus(); },
        // 回填输入框（如 Fork 后回填原输入），复用 completeShortcut/restoreFromHistory 的写入模式。
        // 文本里的 `@路径` 按正则重建 mention（不做存在性校验），让回填内容也显示为芯片
        setText: (text: string, attachments?: ImageAttachment[], pastes?: PasteAttachment[]) => {
            voice.stopOnManualEdit();
            const el = inputBoxRef.current;
            if (!el) return;
            const ms = mentionsFromText(text);
            renderEditorContent(el, text, ms);
            setInputValue(text);
            setMentions(ms);
            fileSelection.setSelectedFiles([]);
            // Fork 回填时一并恢复图片与长文粘贴附件
            pendingImages.setFromAttachments(attachments || []);
            void pendingPastes.setFromAttachments(pastes);
            setCaretOffset(el, text.length);
            el.focus();
            editorHistory.reset({ text, mentions: ms, caret: text.length });
        },
        // 输入撤销回填：输入框为空直接填；已有内容时撤销的文字插在前面并换行，图片与粘贴排在已有之前。
        // 已有内容连同它的 mention 原样保留；落一帧撤销历史，Ctrl+Z 可退回回填前
        prependText: (text: string, attachments?: ImageAttachment[], pastes?: PasteAttachment[]) => {
            voice.stopOnManualEdit();
            const el = inputBoxRef.current;
            if (!el) return;
            if (text) {
                const cur = getEditorText(el);
                const hasCur = cur.trim() !== '';
                const newText = hasCur ? `${text}\n${cur}` : text;
                const shift = text.length + 1;
                const ms = [
                    ...mentionsFromText(text),
                    ...(hasCur ? getMentionsFromDom(el).map(m => ({ ...m, start: m.start + shift })) : [])
                ];
                renderEditorContent(el, newText, ms);
                setInputValue(newText);
                setMentions(ms);
                setCaretOffset(el, newText.length);
                editorHistory.commit({ text: newText, mentions: ms, caret: newText.length }, 'op');
            }
            pendingImages.prependFromAttachments(attachments);
            void pendingPastes.prependFromAttachments(pastes);
            el.focus();
        }
    }));

    // 启动时主动向扩展请求项目级输入历史
    useEffect(() => {
        // 撤销栈基线：空编辑器
        editorHistory.reset({ text: '', mentions: [], caret: 0 });
        vscode.postMessage({ type: 'requestInputHistory' });
        const handler = (event: MessageEvent) => {
            if (event.data?.type === 'inputHistoryLoaded' && Array.isArray(event.data.items)) {
                inputHistory.initializeHistory(event.data.items);
            }
        };
        window.addEventListener('message', handler);
        return () => window.removeEventListener('message', handler);
    }, []);

    useEffect(() => {
        if (shortcutPanel.showShortcutPanel) {
            vscode.postMessage({ type: 'requestCommands' });
            vscode.postMessage({ type: 'requestSkills' });
            vscode.postMessage({ type: 'requestAgents' });
        }
    }, [shortcutPanel.showShortcutPanel]);

    useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            if (event.data.type === 'customCommandsLoaded' && Array.isArray(event.data.commands)) {
                setCustomCommands(event.data.commands);
                setShortcutCommands(getFilteredShortcutCommands(''));
            } else if (event.data.type === 'skillsLoaded' && Array.isArray(event.data.skills)) {
                setSkills(event.data.skills);
                setShortcutCommands(getFilteredShortcutCommands(''));
            } else if (event.data.type === 'agentsLoaded' && Array.isArray(event.data.agents)) {
                setAgents(event.data.agents);
                setShortcutCommands(getFilteredShortcutCommands(''));
            }
        };
        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, []);

    useEffect(() => {
        if (!fileSelection.showFilePicker) return;
        const q = filePickerQuery.trim();
        if (!q) {
            fileSelection.requestWorkspaceFiles();
            return;
        }
        const timer = setTimeout(() => {
            fileSelection.searchWorkspaceFiles(q);
        }, 200);
        return () => clearTimeout(timer);
    }, [filePickerQuery, fileSelection.showFilePicker]);

    // 从 DOM 重新读取文本/mentions，并触发 @ 触发区与 / 命令检测。
    // 返回算出的快照，供调用方决定是否落入撤销栈（本函数自身不 commit）。
    const syncFromDom = (caretOverride?: number | null): EditorSnapshot | null => {
        const el = inputBoxRef.current;
        if (!el) return null;
        let caret = caretOverride !== undefined ? caretOverride : getCaretOffset(el);
        const mutated = scanAndUnwrapStaleMentions(el);
        if (mutated && caret !== null) setCaretOffset(el, caret);
        let text = getEditorText(el);
        let ms = getMentionsFromDom(el);
        // 删光后 Chromium 残留孤立 <br>（序列化为 "\n"），当成空处理，否则预测与占位符不显示
        if (text === '\n' && ms.length === 0) {
            el.innerHTML = '';
            text = '';
            ms = [];
            caret = 0;
        }
        setInputValue(text);
        setMentions(ms);
        const cursorPos = caret ?? text.length;

        // @ 触发：从光标向前找最近的 @，遇到边界字符则中断
        let atPos = -1;
        for (let i = cursorPos - 1; i >= 0; i--) {
            const ch = text[i];
            if (isAtBoundary(ch)) break;
            if (ch === '@') {
                // 排除已在 mention 内部的 @
                const inMention = ms.some(m => i >= m.start && i < m.start + m.length);
                if (inMention) break;
                const charBeforeAt = i === 0 ? '' : text[i - 1];
                if (isAtBoundary(charBeforeAt)) atPos = i;
                break;
            }
        }

        if (atPos >= 0 && !disabled) {
            let endPos = atPos + 1;
            while (endPos < text.length && !isAtBoundary(text[endPos])) endPos++;
            const query = text.substring(atPos + 1, endPos);
            atPositionRef.current = atPos;
            setFilePickerQuery(query);
            if (!fileSelection.showFilePicker) fileSelection.setShowFilePicker(true);
            setSelectedFileIndex(0);
        } else if (fileSelection.showFilePicker) {
            fileSelection.setShowFilePicker(false);
            setSelectedFileIndex(0);
            atPositionRef.current = -1;
            setFilePickerQuery('');
        }

        const hasSpaceInCommand = text.startsWith('/') && text.includes(' ');
        if (text.startsWith('/') && !hasSpaceInCommand) {
            if (!shortcutPanel.showShortcutPanel && !disabled) {
                shortcutPanel.setShowShortcutPanel(true);
                fileSelection.setShowFilePicker(false);
            }
            setSelectedCommandIndex(0);
        } else {
            if (shortcutPanel.showShortcutPanel) {
                shortcutPanel.setShowShortcutPanel(false);
                setSelectedCommandIndex(0);
            }
        }

        // /review 面板打开期间输入框有改动：关闭面板
        reviewPicker.onTextChange();

        if (inputHistory.historyIndex !== -1) inputHistory.exitNavigation();

        return { text, mentions: ms, caret: cursorPos };
    };

    // 直接向撤销栈写入一帧（供 useVoiceInput 提交听写结果用，避免触发 stopOnManualEdit 递归）
    const commitEditorHistory = (snap: EditorSnapshot | null, kind: 'type' | 'op') => {
        if (snap) editorHistory.commit(snap, kind);
    };

    // 是否运行在 JetBrains JCEF 中（由 jb-index.tsx 在入口置位；VSCode 下恒为 undefined）。
    // 下面所有 IME/输入相关的 JB 兜底逻辑都用它隔离，确保 VSCode 走与改动前逐字节等价的老路径。
    const IS_JB = !!(window as any).__SEMA_JB__;
    const voiceEnabled = !!voiceSupported;

    const voice = useVoiceInput({
        vscode,
        enabled: voiceEnabled,
        disabled,
        inputBoxRef,
        setInputValue,
        setMentions,
        commitHistory: commitEditorHistory
    });

    // 把一帧快照落入撤销栈；所有非语音的用户输入/程序化编辑均经此落帧，
    // 若此时仍在听写则先提交听写快照并结束录音，防止旧语音快照覆盖此次改动或一次撤销抹掉整段听写。
    const commitHistory = (snap: EditorSnapshot | null, kind: 'type' | 'op') => {
        if (!snap) return;
        voice.stopOnManualEdit();
        editorHistory.commit(snap, kind);
    };

    // 撤销/重做：整帧重建 DOM + 回填 React 状态，保证两者一致
    const applySnapshot = (snap: EditorSnapshot) => {
        voice.stopOnManualEdit();
        const el = inputBoxRef.current; if (!el) return;
        renderEditorContent(el, snap.text, snap.mentions);
        setInputValue(snap.text);
        setMentions(snap.mentions);
        setCaretOffset(el, snap.caret);
        el.focus();
        // 刷新 @/命令面板等派生状态；此路径不再 commit，不污染撤销栈
        syncFromDom(snap.caret);
    };

    // JCEF 下 compositionend 可能不触发，会让 composingRef 卡死（回车变换行、发送读到空内容）。
    // 统一以原生事件的实时合成态为准：InputEvent/KeyboardEvent 的 isComposing，或 IME 处理中的 keyCode 229。
    const eventIsComposing = (e: any): boolean =>
        !!e?.nativeEvent && (e.nativeEvent.isComposing === true || e.nativeEvent.keyCode === 229);

    const handleEditorInput: React.FormEventHandler<HTMLDivElement> = (e) => {
        voice.stopOnManualEdit();
        if (!IS_JB) {
            // VSCode：保持改动前的原始逻辑，零变化。
            if (composingRef.current) return;
            commitHistory(syncFromDom(), 'type');
            return;
        }
        // 以下仅 JB（JCEF）走：
        if (eventIsComposing(e)) { composingRef.current = true; return; }
        const wasComposing = composingRef.current;
        composingRef.current = false; // 兜底复位：即使 compositionend 缺失也能恢复
        const snap = syncFromDom();
        // JCEF：一次输入法合成刚结束时，CEF 可能残留合成态下划线，用模型重渲染 DOM 清掉。
        if (wasComposing && snap) {
            const el = inputBoxRef.current;
            if (el) {
                renderEditorContent(el, snap.text, snap.mentions);
                setCaretOffset(el, snap.caret);
            }
        }
        commitHistory(snap, 'type');
    };

    const handleCompositionEnd = () => {
        composingRef.current = false;
        setComposing(false);
        // 输入法合成结束后再扫描 mention，避免拼音中间态误清
        commitHistory(syncFromDom(), 'type');
    };

    const handleCompositionStart = () => {
        voice.stopOnManualEdit();
        composingRef.current = true;
        setComposing(true);
    };

    const getClipboardPlainText = (clipboardData: DataTransfer): string => {
        const plainText = clipboardData.getData('text/plain');
        if (plainText) return plainText;

        const html = clipboardData.getData('text/html');
        if (html) {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            return doc.body?.textContent || '';
        }

        return '';
    };

    const handlePaste: React.ClipboardEventHandler<HTMLDivElement> = async (e) => {
        voice.stopOnManualEdit();
        // 先记下选区区间：粘贴要用「新内容替换选中内容」，而 preventDefault 接管后浏览器
        // 不会自己删选区；且后续分支里有 await（读系统剪贴板 / 后端搜索），await 之后 DOM
        // 选区已丢失，所以必须在任何异步操作前把区间存下来。
        const selRange = (() => {
            const el = inputBoxRef.current;
            const r = el ? getSelectionOffsets(el) : null;
            return r ?? { start: inputValue.length, end: inputValue.length };
        })();

        // 剪贴板里的图片 blob（截图、或复制的图片文件都会有）
        const imageFiles: File[] = [];
        for (const item of Array.from(e.clipboardData.items)) {
            if (item.kind === 'file' && item.type.startsWith('image/')) {
                const f = item.getAsFile();
                if (f) imageFiles.push(f);
            }
        }

        const pastedText = getClipboardPlainText(e.clipboardData);
        // 剪贴板里是"复制的文件"（Finder / Explorer / VSCode 文件树）—— webview 沙箱拿不到 File.path，
        // 交给扩展端读系统剪贴板：拿到路径就插 @mention（含图片文件，core 自带解析）；
        // 拿不到路径 = 无文件路径的图片数据（如未保存的截图），退化为图片附件。
        // 注：Linux 不做文件路径检测（系统无自带剪贴板 CLI），但图片会经 imageFiles 兜底正常粘成图片块。
        if (!pastedText && e.clipboardData.files && e.clipboardData.files.length > 0) {
            e.preventDefault();
            vscode.postMessage({ type: 'requestClipboardFiles' });
            const paths = await new Promise<string[]>((resolve) => {
                const onResult = (event: MessageEvent) => {
                    if (event.data?.type === 'clipboardFilesResult') {
                        window.removeEventListener('message', onResult);
                        resolve(Array.isArray(event.data.paths) ? event.data.paths : []);
                    }
                };
                window.addEventListener('message', onResult);
                // 必须 > 扩展端 readClipboardFiles 的 exec 超时（1500ms），否则
                // Windows PowerShell 冷启动慢时 webview 会先超时拿到 []，
                // 把"复制的图片文件"误判成截图塞进 base64 附件
                setTimeout(() => {
                    window.removeEventListener('message', onResult);
                    resolve([]);
                }, 2500);
            });
            if (paths.length > 0) {
                insertMentionsBatchAtCaret(paths.map(p => ({ path: p })), selRange);
            } else if (imageFiles.length > 0) {
                // 无文件路径的图片数据（如未保存的截图）→ 作为图片附件
                pendingImages.addFiles(imageFiles);
            }
            return;
        }

        if (!pastedText) return;
        e.preventDefault();

        const el = inputBoxRef.current;
        if (!el) return;

        // 短文本或 ≤3 行：纯文本插入（替换选区）；超长文本（哪怕只有几行）继续走反查 / 转附件
        if (!isLongPaste(pastedText) && (pastedText.trim().length < 10 || pastedText.split('\n').length <= 3)) {
            insertPlainTextAtCaretAt(inputValue, selRange.start, selRange.end, pastedText);
            return;
        }

        // 触发后端搜索
        const currentText = inputValue;

        vscode.postMessage({ type: 'searchContentInFiles', content: pastedText.trim() });

        const foundFile = await new Promise<{ path: string; startLine: number; endLine: number } | null>((resolve) => {
            const onResult = (event: MessageEvent) => {
                if (event.data?.type === 'contentSearchResult') {
                    window.removeEventListener('message', onResult);
                    resolve(event.data.result || null);
                }
            };
            window.addEventListener('message', onResult);
            setTimeout(() => {
                window.removeEventListener('message', onResult);
                resolve(null);
            }, 800);
        });

        if (foundFile) {
            insertMentionAtCaret(currentText, selRange.start, selRange.end, {
                path: foundFile.path,
                startLine: foundFile.startLine,
                endLine: foundFile.endLine
            });
            return;
        }

        // 超长文本（≥3000 字或 ≥100 行）：粘贴那一刻就由宿主落盘为附件文件，输入框显示为粘贴芯片；
        // 落盘失败退回原样粘贴。选区内容在此场景下不替换（芯片不占正文位置）
        if (isLongPaste(pastedText)) {
            const ok = await pendingPastes.add(pastedText);
            if (ok) return;
        }
        insertPlainTextAtCaretAt(currentText, selRange.start, selRange.end, pastedText);
    };

    // 「在文本框中显示」：把粘贴内容展开回光标处，再移除芯片（转存文件是否删除见 usePendingPastes.remove）
    const showPasteInInput = (id: string) => {
        const target = pendingPastes.pastes.find(p => p.id === id);
        const el = inputBoxRef.current;
        if (!target || !el) return;
        const r = getSelectionOffsets(el) ?? { start: inputValue.length, end: inputValue.length };
        insertPlainTextAtCaretAt(inputValue, r.start, r.end, target.text);
        pendingPastes.remove(id);
    };

    // 复制/剪切：原生行为拿到的是芯片可见文本（basename），改为按逻辑文本写剪贴板，回贴仍是 `@路径`
    const handleCopy = (e: React.ClipboardEvent<HTMLDivElement>, cut: boolean) => {
        const el = inputBoxRef.current; if (!el) return;
        const r = getSelectionOffsets(el);
        if (!r || r.start === r.end) return;
        e.preventDefault();
        e.clipboardData.setData('text/plain', inputValue.slice(r.start, r.end));
        if (cut) insertPlainTextAtCaretAt(inputValue, r.start, r.end, '');
    };

    // 点击 mention 芯片打开文件（事件委托：整帧重建时 span 会被重建，不挂单个监听）
    const handleEditorClick = (e: React.MouseEvent<HTMLDivElement>) => {
        const span = (e.target as Element | null)?.closest?.('.' + MENTION_CLASS) as HTMLElement | null;
        if (!span || !inputBoxRef.current?.contains(span)) return;
        if (span.dataset.isDir === '1') return;
        const path = span.dataset.path;
        if (!path) return;
        const line = span.dataset.lineStart ? Number(span.dataset.lineStart) : undefined;
        const endLine = span.dataset.lineEnd ? Number(span.dataset.lineEnd) : undefined;
        vscode.postMessage({ type: 'openFile', filePath: path, line: line || 1, endLine });
    };

    // 用纯文本替换 [start, end) 区间（选区）后插入；无选区时 start === end 退化为单点插入
    const insertPlainTextAtCaretAt = (currentText: string, start: number, end: number, textToInsert: string) => {
        const el = inputBoxRef.current; if (!el) return;
        const newText = currentText.substring(0, start) + textToInsert + currentText.substring(end);
        const delta = textToInsert.length - (end - start);
        const newMentions: InputMention[] = mentions
            // 删除与选区相交的 mention（被替换掉的部分），其余在 end 之后的按 delta 平移
            .filter(m => !(m.start + m.length > start && m.start < end))
            .map(m => m.start >= end ? { ...m, start: m.start + delta } : m);
        renderEditorContent(el, newText, newMentions);
        setInputValue(newText);
        setMentions(newMentions);
        const newCaret = start + textToInsert.length;
        setCaretOffset(el, newCaret);
        el.focus();
        // 粘贴是「合成事件」，不会触发 onInput → 必须手动跑一遍 syncFromDom，
        // 否则 @ 后粘贴的查询词无法被检测到、FilePicker 仍停留在空 query 状态
        commitHistory(syncFromDom(newCaret), 'op');
    };

    // 纯函数：基于 (text, [start,end), mentions) 计算「替换选区后插入一个 mention」的新状态，便于循环累计。
    // 无选区时 start === end，退化为单点插入。
    const computeMentionInsertion = (
        currentText: string,
        start: number,
        end: number,
        curMentions: InputMention[],
        m: { path: string; isDirectory?: boolean; startLine?: number; endLine?: number }
    ): { text: string; mentions: InputMention[]; caret: number } => {
        const before = currentText.substring(0, start);
        const after = currentText.substring(end);
        const needSpaceBefore = before.length > 0 && !before.endsWith(' ') && !before.endsWith('\n');
        // \n 不再视为"已经有分隔"——否则删空后残留 <br> 时会渲染成 <span/><br>，光标视觉上挤到高亮末尾
        const needSpaceAfter = !after.startsWith(' ');
        const mentionText = '@' + m.path + (m.startLine !== undefined ? `:${m.startLine}-${m.endLine ?? m.startLine}` : '');
        const prefix = needSpaceBefore ? ' ' : '';
        const suffix = needSpaceAfter ? ' ' : '';
        const insertion = prefix + mentionText + suffix;
        const newText = before + insertion + after;
        const mentionStart = start + prefix.length;

        const delta = insertion.length - (end - start);
        const shifted: InputMention[] = curMentions
            // 删除与选区相交的 mention，其余在 end 之后的按 delta 平移
            .filter(om => !(om.start + om.length > start && om.start < end))
            .map(om => om.start >= end ? { ...om, start: om.start + delta } : om);
        const newMentions: InputMention[] = [
            ...shifted,
            {
                start: mentionStart,
                length: mentionText.length,
                path: m.path,
                isDirectory: m.isDirectory,
                startLine: m.startLine,
                endLine: m.endLine
            }
        ].sort((a, b) => a.start - b.start);

        return {
            text: newText,
            mentions: newMentions,
            // 同 handleFileSelect：跨过 mention 后的 1 个字符，确保落在高亮外
            caret: mentionStart + mentionText.length + 1
        };
    };

    // 用一个 mention 替换 [start,end) 区间（粘贴匹配 / 文件选择共用）
    const insertMentionAtCaret = (
        currentText: string,
        start: number,
        end: number,
        m: { path: string; isDirectory?: boolean; startLine?: number; endLine?: number }
    ) => {
        const el = inputBoxRef.current; if (!el) return;
        const r = computeMentionInsertion(currentText, start, end, mentions, m);
        renderEditorContent(el, r.text, r.mentions);
        setInputValue(r.text);
        setMentions(r.mentions);
        setCaretOffset(el, r.caret);
        el.focus();
        commitHistory({ text: r.text, mentions: r.mentions, caret: r.caret }, 'op');
    };

    // 依次插入多个 mention（多文件粘贴/拖拽）；首个替换选区，其余顺着光标续插。
    // selRange 由调用方在 await 前捕获；未传时回退到读取当前 DOM 选区。
    const insertMentionsBatchAtCaret = (
        items: Array<{ path: string; isDirectory?: boolean; startLine?: number; endLine?: number }>,
        selRange?: { start: number; end: number }
    ) => {
        const el = inputBoxRef.current; if (!el || items.length === 0) return;
        let text = inputValue;
        const range = selRange ?? getSelectionOffsets(el) ?? { start: text.length, end: text.length };
        let curMentions = mentions;
        let caret = range.end;
        items.forEach((m, i) => {
            // 首个 mention 替换整段选区，之后每个都在上一个落点续插（此时无选区）
            const start = i === 0 ? range.start : caret;
            const end = i === 0 ? range.end : caret;
            const r = computeMentionInsertion(text, start, end, curMentions, m);
            text = r.text; caret = r.caret; curMentions = r.mentions;
        });
        renderEditorContent(el, text, curMentions);
        setInputValue(text);
        setMentions(curMentions);
        setCaretOffset(el, caret);
        el.focus();
        commitHistory({ text, mentions: curMentions, caret }, 'op');
    };

    const handleFileSelect = (fileItem: FileItem) => {
        const atPos = atPositionRef.current;
        const el = inputBoxRef.current;
        if (atPos < 0 || !el || inputValue[atPos] !== '@') return;

        // 用 @ 起点 + 过滤词末尾构造一段「待替换区间」
        let queryEnd = atPos + 1;
        while (queryEnd < inputValue.length && !isAtBoundary(inputValue[queryEnd])) queryEnd++;
        const before = inputValue.substring(0, atPos);
        const after = inputValue.substring(queryEnd);
        const needSpaceAfter = after.length === 0 || (!after.startsWith(' ') && !after.startsWith('\n'));
        const mentionText = '@' + fileItem.path;
        const suffix = needSpaceAfter ? ' ' : '';
        const insertion = mentionText + suffix;
        const newText = before + insertion + after;

        const replacedLen = queryEnd - atPos;
        const delta = insertion.length - replacedLen;
        const shifted: InputMention[] = mentions
            .filter(m => !(m.start + m.length > atPos && m.start < queryEnd))
            .map(m => m.start >= queryEnd ? { ...m, start: m.start + delta } : m);
        const newMentions: InputMention[] = [
            ...shifted,
            {
                start: atPos,
                length: mentionText.length,
                path: fileItem.path,
                isDirectory: fileItem.isDirectory
            }
        ].sort((a, b) => a.start - b.start);

        renderEditorContent(el, newText, newMentions);
        setInputValue(newText);
        setMentions(newMentions);
        // 光标统一落到 mention 后再过一格：要么我们补的空格之后，要么 after 已有空白之后，
        // 避免 setCaretOffset 把光标递归放进 mention span 末尾
        setCaretOffset(el, atPos + mentionText.length + 1);
        el.focus();
        commitHistory({ text: newText, mentions: newMentions, caret: atPos + mentionText.length + 1 }, 'op');

        fileSelection.setShowFilePicker(false);
        setSelectedFileIndex(0);
        atPositionRef.current = -1;
        setFilePickerQuery('');
    };

    // 宿主右键「添加到聊天」：把文件以 mention 形式追加到输入框末尾，效果与 @ 面板选中一致
    useEffect(() => {
        const handler = (event: MessageEvent) => {
            const msg = event.data;
            if (msg?.type !== 'insertFileMentions' || !Array.isArray(msg.files)) return;
            if (disabled) return;
            const el = inputBoxRef.current; if (!el) return;
            const items = (msg.files as { path: string; isDirectory?: boolean }[]).filter(f => typeof f.path === 'string' && f.path);
            if (items.length === 0) return;

            let newText = inputValue;
            const newMentions: InputMention[] = [...mentions];
            for (const item of items) {
                // 已存在同一路径的 mention 则跳过，避免重复插入
                if (newMentions.some(m => m.path === item.path)) continue;
                if (newText.length > 0 && !newText.endsWith(' ') && !newText.endsWith('\n')) newText += ' ';
                const mentionText = '@' + item.path;
                newMentions.push({ start: newText.length, length: mentionText.length, path: item.path, isDirectory: !!item.isDirectory });
                newText += mentionText + ' ';
            }
            if (newText === inputValue) { el.focus(); return; }

            renderEditorContent(el, newText, newMentions);
            setInputValue(newText);
            setMentions(newMentions);
            setCaretOffset(el, newText.length);
            el.focus();
            commitHistory({ text: newText, mentions: newMentions, caret: newText.length }, 'op');
        };
        window.addEventListener('message', handler);
        return () => window.removeEventListener('message', handler);
    }, [inputValue, mentions, disabled]);

    const completeShortcut = (text: string) => {
        const el = inputBoxRef.current; if (!el) return;
        // /review 不进输入框：清掉已敲的 `/rev…`，直接弹范围面板，选定即发送
        if (text === REVIEW_COMMAND) {
            clearEditor();
            shortcutPanel.setShowShortcutPanel(false);
            el.focus();
            reviewPicker.open();
            return;
        }
        const newValue = `/${text} `;
        renderEditorContent(el, newValue, []);
        setInputValue(newValue);
        setMentions([]);
        shortcutPanel.setShowShortcutPanel(false);
        setCaretOffset(el, newValue.length);
        el.focus();
        commitHistory({ text: newValue, mentions: [], caret: newValue.length }, 'op');
    };

    // 审查范围面板返回上一步：输入框回到 `/`，斜杠命令面板重新打开并停在「审查」
    const reopenShortcutPanelAtReview = () => {
        const el = inputBoxRef.current; if (!el) return;
        renderEditorContent(el, '/', []);
        setInputValue('/');
        setMentions([]);
        setCaretOffset(el, 1);
        el.focus();
        commitHistory({ text: '/', mentions: [], caret: 1 }, 'op');
        shortcutPanel.setShowShortcutPanel(true);
        setSelectedCommandIndex(Math.max(0, getFilteredShortcutCommands('').findIndex(c => c.text === REVIEW_COMMAND)));
    };

    // /review 不进输入历史：范围是当时选的，翻历史重发没有意义
    const isReviewInput = (text: string) => new RegExp(`^/${REVIEW_COMMAND}(\\s|$)`).test(text.trim());

    const recordHistory = (text: string, files: SelectedFile[], ms: InputMention[]) => {
        inputHistory.resetNavigation();
        if (isReviewInput(text)) return;
        const item = inputHistory.addToHistory(text, files, ms);
        if (item) vscode.postMessage({ type: 'saveInputHistory', item: { ...item, ts: Date.now() } });
    };

    const sendShortcut = (text: string) => {
        if (disabled) return;
        const fullText = `/${text}`;
        recordHistory(fullText, [], []);
        onSend(fullText, [], [], []);
        clearEditor();
        fileSelection.setSelectedFiles([]);
        shortcutPanel.setShowShortcutPanel(false);
    };

    const clearEditor = () => {
        voice.stopOnManualEdit();
        const el = inputBoxRef.current;
        if (el) el.innerHTML = '';
        setInputValue('');
        setMentions([]);
        // 发送/清空后重设基线：撤销不会把已发送内容拉回来
        editorHistory.reset({ text: '', mentions: [], caret: 0 });
    };

    // mentions 是「@文件」在编辑器里的真实状态：发送时从它派生文件列表，
    // 避免历史的 selectedFiles 残留导致重复拼接（删掉 mention 后旧文件还在 selectedFiles）
    const filesFromMentions = (ms: InputMention[]): SelectedFile[] =>
        ms.map(m => ({
            path: m.path,
            name: m.path.split('/').pop() || m.path,
            isDirectory: !!m.isDirectory,
            startLine: m.startLine,
            endLine: m.endLine
        }));

    const handleSend = () => {
        const text = inputValue;
        const trimmed = text.trim();
        const attachments = pendingImages.toAttachments();
        const pastes = pendingPastes.toAttachments();
        // 纯图片 / 纯粘贴附件无文字也允许发送（core 接受 text 为空）
        if ((!trimmed && attachments.length === 0 && pastes.length === 0) || disabled) return;

        // 发送时结束仍在进行的语音输入，避免后续识别结果写回已清空的输入框
        voice.stopAndCommit(true);

        const files = filesFromMentions(mentions);
        // 图片/粘贴附件不进输入历史（base64 太大；粘贴文件会被退场清理）
        recordHistory(text, files, mentions);

        onSend(trimmed, files, attachments, pastes);
        clearEditor();
        fileSelection.setSelectedFiles([]);
        pendingImages.clear();
        pendingPastes.clear();
    };

    const handleStop = () => onStop();

    // 输入预测幽灵文本：仅在输入框完全为空（无文字、无附件）且可输入时展示，与 placeholder 互斥
    const showPrediction = !!prediction && inputValue === '' && !composing && pendingImages.images.length === 0 && pendingPastes.pastes.length === 0 && !disabled;

    // 采纳预测：整帧写入编辑器（同 setText 模式），采纳后 inputValue 非空、幽灵自动消失
    const acceptPrediction = () => {
        const el = inputBoxRef.current;
        if (!el || !prediction) return;
        renderEditorContent(el, prediction, []);
        setInputValue(prediction);
        setMentions([]);
        setCaretOffset(el, prediction.length);
        el.focus();
        commitHistory({ text: prediction, mentions: [], caret: prediction.length }, 'op');
    };

    const handleButtonClick = () => {
        if (canSend && isGenerating) handleSend();
        else if (isGenerating) handleStop();
        else handleSend();
    };

    const restoreFromHistory = (direction: 'up' | 'down') => {
        const el = inputBoxRef.current; if (!el) return;
        const item = inputHistory.navigateHistory(direction, inputValue, fileSelection.selectedFiles, mentions);
        // 历史里存的是 trim 过的文本：整条只有 `/<命令或技能名>`（如直发的 /compact）时补一个尾随空格，否则编辑器不会把它换成标签（标签要求名后跟空格，与 webui 一致）
        const sk = matchSkillPrefix(item.text);
        const text = sk && item.text.length === sk.prefixLen && !/\s$/.test(item.text) ? item.text + ' ' : item.text;
        renderEditorContent(el, text, item.mentions);
        setInputValue(text);
        setMentions(item.mentions);
        fileSelection.setSelectedFiles(item.files);
        setCaretOffset(el, text.length);
        el.focus();
        commitHistory({ text, mentions: item.mentions, caret: text.length }, 'op');
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        // 撤销 / 重做：走自建栈，整帧重建，避免原生 contentEditable undo 破坏 mention 状态。
        // 三端键位：Undo = Cmd/Ctrl+Z；Redo = Cmd+Shift+Z(mac) 或 Ctrl+Y(win/linux)。
        // stopPropagation 同 Ctrl+W：阻止事件外泄触发 VSCode 宿主自带的撤销。
        if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
            if (composingRef.current) return;
            e.preventDefault();
            e.stopPropagation();
            // 听写中直接撤销：先提交当前已识别文本并结束录音，使本次撤销能精准退回听写前状态
            voice.stopOnManualEdit();
            const snap = editorHistory.undo();
            if (snap) applySnapshot(snap);
            return;
        }
        if (
            ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'z' || e.key === 'Z')) ||
            (e.ctrlKey && !e.metaKey && (e.key === 'y' || e.key === 'Y'))
        ) {
            if (composingRef.current) return;
            e.preventDefault();
            e.stopPropagation();
            voice.stopOnManualEdit();
            const snap = editorHistory.redo();
            if (snap) applySnapshot(snap);
            return;
        }

        if (e.key === 'Backspace' || e.key === 'Delete') {
            const root = inputBoxRef.current;
            const sel = window.getSelection();
            if (root && sel && sel.rangeCount > 0) {
                if (!sel.isCollapsed) {
                    // Ctrl+A 全选 + Backspace/Delete：手动清空，绕开浏览器留空 mention span 外壳的 bug
                    const r = getSelectionOffsets(root);
                    if (inputValue && r && r.start === 0 && r.end === inputValue.length) {
                        e.preventDefault();
                        root.innerHTML = '';
                        root.focus();
                        commitHistory(syncFromDom(0), 'op');
                        return;
                    }
                } else {
                    // 光标紧贴 mention 标签：按模型整块删除，不依赖 Chromium 对不可编辑节点的删除行为
                    // （标签在行首 / <br> 后时原生删除不稳定）
                    const caret = getCaretOffset(root);
                    // 开头的技能标签（raw = `/<name>`，不在 mentions 里）：同样按模型整块删除
                    const sk = matchSkillPrefix(inputValue, true);
                    const skLen = sk ? sk.name.length + 1 : 0;
                    const skillTarget: InputMention | undefined = sk && caret !== null && (e.key === 'Backspace' ? caret === skLen : caret === 0)
                        ? { start: 0, length: skLen, path: '' } : undefined;
                    const target = skillTarget ?? (caret === null ? undefined : mentions.find(m =>
                        e.key === 'Backspace' ? m.start + m.length === caret : m.start === caret));
                    if (target) {
                        e.preventDefault();
                        const newText = inputValue.substring(0, target.start) + inputValue.substring(target.start + target.length);
                        const newMentions: InputMention[] = mentions
                            .filter(m => m !== target)
                            .map(m => m.start >= target.start + target.length ? { ...m, start: m.start - target.length } : m);
                        renderEditorContent(root, newText, newMentions);
                        setInputValue(newText);
                        setMentions(newMentions);
                        setCaretOffset(root, target.start);
                        commitHistory({ text: newText, mentions: newMentions, caret: target.start }, 'op');
                        return;
                    }
                }
            }
        }

        // 文件选择器优先
        if (fileSelection.showFilePicker) {
            const files = filteredAvailableFiles;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (files.length > 0) setSelectedFileIndex(prev => prev < files.length - 1 ? prev + 1 : 0);
                return;
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (files.length > 0) setSelectedFileIndex(prev => prev > 0 ? prev - 1 : files.length - 1);
                return;
            } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                // 回车与 Tab 一致：选中文件，不触发发送（输入法合成中的回车放行）
                if (e.key === 'Enter' && (IS_JB ? eventIsComposing(e) : composingRef.current)) return;
                e.preventDefault();
                if (files.length > 0) {
                    const safeIndex = Math.min(selectedFileIndex, files.length - 1);
                    const target = files[safeIndex];
                    if (target) handleFileSelect(target);
                }
                return;
            } else if (e.key === 'Escape') {
                e.preventDefault();
                fileSelection.setShowFilePicker(false);
                setSelectedFileIndex(0);
                atPositionRef.current = -1;
                setFilePickerQuery('');
                return;
            }
        }

        // /review 范围面板
        if (reviewPicker.handleKeyDown(e, IS_JB ? eventIsComposing(e) : composingRef.current)) return;

        // 快捷面板
        if (shortcutPanel.showShortcutPanel) {
            const searchQuery = inputValue.startsWith('/') ? inputValue.slice(1).split(' ')[0] : '';
            try {
                const filteredCommands = getFilteredShortcutCommands(searchQuery);
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    if (filteredCommands.length > 0) {
                        setSelectedCommandIndex(prev => prev < filteredCommands.length - 1 ? prev + 1 : 0);
                    }
                    return;
                } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    if (filteredCommands.length > 0) {
                        setSelectedCommandIndex(prev => prev > 0 ? prev - 1 : filteredCommands.length - 1);
                    }
                    return;
                } else if (e.key === 'Tab'
                    // → 等同 Tab：仅在光标已在末尾、不带修饰键、非输入法选字时，否则照常移动光标 / 扩选
                    || (e.key === 'ArrowRight' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey
                        && !(IS_JB ? eventIsComposing(e) : composingRef.current)
                        && getCaretOffset(e.currentTarget) === inputValue.length)) {
                    e.preventDefault();
                    if (filteredCommands.length > 0) {
                        const safeIndex = Math.min(selectedCommandIndex, filteredCommands.length - 1);
                        const sel = filteredCommands[safeIndex];
                        if (sel) completeShortcut(sel.text);
                    }
                    return;
                } else if (e.key === 'Enter' && !e.shiftKey) {
                    if (IS_JB ? eventIsComposing(e) : composingRef.current) return;
                    e.preventDefault();
                    if (filteredCommands.length > 0) {
                        const safeIndex = Math.min(selectedCommandIndex, filteredCommands.length - 1);
                        const sel = filteredCommands[safeIndex];
                        // 仅 send 标记的内置命令（clear/compact）回车直发；
                        // 自定义命令/技能/子代理回车与 Tab 一致：填入输入框，便于继续输入参数。
                        if (sel) {
                            if (sel.send) sendShortcut(sel.text);
                            else completeShortcut(sel.text);
                        }
                    }
                    return;
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    shortcutPanel.setShowShortcutPanel(false);
                    return;
                }
            } catch (error) {
                console.error('Error in keyboard navigation:', error);
                shortcutPanel.setShowShortcutPanel(false);
            }
        }

        // Option+Shift+Space：快捷触发或停止语音输入（避开 ChatGPT/Codex 占用的 Option+Space 全局热键）
        if (voiceEnabled && !disabled && e.altKey && e.shiftKey && e.code === 'Space' && !e.metaKey && !e.ctrlKey) {
            e.preventDefault();
            e.stopPropagation();
            if (e.repeat) return;
            if (voice.isActive) voice.stop();
            else voice.start();
            return;
        }

        // 语音输入中按 Escape 优先停止录音，避免在生成期间听写下一条消息时误中断正在运行的智能体
        if (voiceEnabled && e.key === 'Escape' && voice.isActive) {
            e.preventDefault();
            voice.stop();
            return;
        }

        if ((e.key === 'c' && e.ctrlKey && (isGenerating || showBashPermission)) ||
            (e.key === 'Escape' && (isGenerating || showBashPermission))) {
            e.preventDefault();
            handleStop();
            return;
        }

        // Tab 采纳输入预测（幽灵文本仅在输入框为空时出现，与文件选择器/快捷面板的 Tab 天然互斥）
        if (e.key === 'Tab' && showPrediction) {
            e.preventDefault();
            acceptPrediction();
            return;
        }

        // 未命中任何面板/预测时拦截 Tab，避免焦点静默跳到底部工具栏按钮（如 Agent 模式按钮）导致后续回车/空格误触菜单
        if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            return;
        }

        // Ctrl+W：删除前一个词（终端 kill-word-backward 行为，按中文习惯切词）
        // VSCode 在 webview 外层也绑了 Ctrl+W（关闭编辑器），需 stopPropagation 阻止事件外泄
        if ((e.key === 'w' || e.key === 'W') && e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            const el = inputBoxRef.current; if (!el) return;
            const caret = getCaretOffset(el) ?? 0;
            if (caret === 0) return;

            // 中日韩字符判定：CJK 统一表意+扩展A、平假名/片假名、韩文、CJK 兼容
            const isCJK = (ch: string): boolean => {
                if (!ch) return false;
                const code = ch.charCodeAt(0);
                return (code >= 0x3400 && code <= 0x9FFF) ||
                    (code >= 0x3040 && code <= 0x30FF) ||
                    (code >= 0xAC00 && code <= 0xD7AF) ||
                    (code >= 0xF900 && code <= 0xFAFF);
            };

            let start = caret;
            // 1) 跳过尾部空白
            while (start > 0 && /\s/.test(inputValue[start - 1])) start--;
            if (start > 0) {
                const prev = inputValue[start - 1];
                if (isAtBoundary(prev)) {
                    // 2a) 单个标点也算一个词
                    start--;
                } else if (isCJK(prev)) {
                    // 2b) 连续 CJK 没有可靠分词，按最大字符数封顶（避免长句一锅端）
                    const MAX_CJK = 8;
                    let count = 0;
                    while (start > 0 && isCJK(inputValue[start - 1]) && count < MAX_CJK) {
                        start--;
                        count++;
                    }
                } else {
                    // 2c) 连续非 CJK 非边界字符（拉丁/数字/路径符号等），遇 CJK 也停下
                    while (
                        start > 0 &&
                        !isCJK(inputValue[start - 1]) &&
                        !isAtBoundary(inputValue[start - 1])
                    ) start--;
                }
            }

            if (start === caret) return;
            const newText = inputValue.substring(0, start) + inputValue.substring(caret);
            const delta = caret - start;
            const newMentions: InputMention[] = mentions
                .filter(m => !(m.start + m.length > start && m.start < caret))
                .map(m => m.start >= caret ? { ...m, start: m.start - delta } : m);
            renderEditorContent(el, newText, newMentions);
            setInputValue(newText);
            setMentions(newMentions);
            el.focus();
            setCaretOffset(el, start);
            commitHistory({ text: newText, mentions: newMentions, caret: start }, 'op');
            // webview 偶发抢焦点：下一帧再夺回一次
            requestAnimationFrame(() => {
                if (document.activeElement !== el) {
                    el.focus();
                    setCaretOffset(el, start);
                }
            });
            return;
        }

        // Ctrl+U：删除从光标到当前行行首的内容（终端 kill-to-beginning 行为）
        // 已在行首时吃掉上一行末尾的 \n，光标落到上一行末尾，便于连按多次跨行删除
        if ((e.key === 'u' || e.key === 'U') && e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            const el = inputBoxRef.current; if (!el) return;
            const caret = getCaretOffset(el) ?? 0;
            if (caret === 0) return;
            const lineStart = inputValue.lastIndexOf('\n', caret - 1) + 1;
            const deleteFrom = lineStart === caret ? caret - 1 : lineStart;
            const newText = inputValue.substring(0, deleteFrom) + inputValue.substring(caret);
            const delta = caret - deleteFrom;
            const newMentions: InputMention[] = mentions
                .filter(m => !(m.start + m.length > deleteFrom && m.start < caret))
                .map(m => m.start >= caret ? { ...m, start: m.start - delta } : m);
            renderEditorContent(el, newText, newMentions);
            setInputValue(newText);
            setMentions(newMentions);
            setCaretOffset(el, deleteFrom);
            el.focus();
            commitHistory({ text: newText, mentions: newMentions, caret: deleteFrom }, 'op');
            return;
        }

        if (e.key === 'Enter') {
            if (IS_JB ? eventIsComposing(e) : composingRef.current) return;
            e.preventDefault();
            if (e.shiftKey) {
                // 软换行：在光标处插入一个 \n 文本节点
                const el = inputBoxRef.current; if (!el) return;
                const caret = getCaretOffset(el) ?? inputValue.length;
                insertNodeAtOffset(el, caret, document.createTextNode('\n'));
                // 末尾的纯 \n 浏览器可能不渲染，补一个零宽空格保证布局
                if (caret === inputValue.length) {
                    insertNodeAtOffset(el, caret + 1, document.createElement('br'));
                }
                setCaretOffset(el, caret + 1);
                commitHistory(syncFromDom(caret + 1), 'op');
                return;
            }
            if (canSend && isGenerating) handleSend();
            else if (isGenerating) handleStop();
            else handleSend();
            return;
        }

        if (e.key === 'ArrowUp') {
            const el = inputBoxRef.current; if (!el) return;
            const caret = getCaretOffset(el) ?? 0;
            const textBeforeCursor = inputValue.substring(0, caret);
            const isOnFirstLine = !textBeforeCursor.includes('\n');
            if (isOnFirstLine && inputHistory.inputHistory.length > 0) {
                e.preventDefault();
                restoreFromHistory('up');
            }
        } else if (e.key === 'ArrowDown') {
            const el = inputBoxRef.current; if (!el) return;
            const caret = getCaretOffset(el) ?? 0;
            const textAfterCursor = inputValue.substring(caret);
            const isOnLastLine = !textAfterCursor.includes('\n');
            if (isOnLastLine && inputHistory.historyIndex !== -1) {
                e.preventDefault();
                restoreFromHistory('down');
            }
        }
    };

    const canSend = (inputValue.trim().length > 0 || pendingImages.images.length > 0 || pendingPastes.pastes.length > 0) && !disabled;

    const filteredAvailableFiles = useMemo(() => {
        const q = filePickerQuery.trim();
        // 有搜索词：按后端相关度顺序展示，不再按"是否打开"重排
        if (q) return fileSelection.availableFiles;
        // 无搜索词：项目内已打开 → 项目内未打开 → 项目外，组内隐藏文件靠后、按路径字母序
        const isOutside = (p: string) =>
            p.startsWith('/') || p.startsWith('~') || /^[a-zA-Z]:[\\/]/.test(p);
        const insideOpen: FileItem[] = [];
        const insideClosed: FileItem[] = [];
        const outside: FileItem[] = [];
        for (const f of fileSelection.availableFiles) {
            if (isOutside(f.path)) outside.push(f);
            else if (f.isOpen) insideOpen.push(f);
            else insideClosed.push(f);
        }
        const sortGroup = (arr: FileItem[]) => {
            arr.sort((a, b) => {
                const an = a.path.split('/').pop() || a.path;
                const bn = b.path.split('/').pop() || b.path;
                const ad = an.startsWith('.') ? 1 : 0;
                const bd = bn.startsWith('.') ? 1 : 0;
                if (ad !== bd) return ad - bd;
                return a.path.localeCompare(b.path);
            });
            return arr;
        };
        return [...sortGroup(insideOpen), ...sortGroup(insideClosed), ...sortGroup(outside)];
    }, [filePickerQuery, fileSelection.availableFiles]);

    return (
        <div className="input-box-container">
            <div className="input-box-wrapper">
                {(pendingImages.images.length > 0 || pendingPastes.pastes.length > 0) && (
                    <div className="input-header">
                        <div className="image-thumb-strip">
                            {pendingPastes.pastes.map(p => (
                                <PasteChip
                                    key={p.id}
                                    preview={p.preview}
                                    onDelete={() => pendingPastes.remove(p.id)}
                                    onShowInInput={() => showPasteInInput(p.id)}
                                />
                            ))}
                            {pendingImages.images.map(img => (
                                <ImageThumbnail
                                    key={img.id}
                                    src={img.previewUrl}
                                    mediaType={img.media_type}
                                    name={img.name}
                                    width={img.width}
                                    height={img.height}
                                    deletable
                                    onOpen={setPreviewSrc}
                                    onDelete={() => pendingImages.remove(img.id)}
                                />
                            ))}
                        </div>
                    </div>
                )}

                <FilePicker
                    show={fileSelection.showFilePicker}
                    availableFiles={filteredAvailableFiles}
                    selectedIndex={selectedFileIndex}
                    onFileSelect={handleFileSelect}
                    filePickerRef={filePickerRef}
                    showDividers={!filePickerQuery.trim()}
                />

                <ShortcutPanel
                    show={shortcutPanel.showShortcutPanel}
                    commands={shortcutCommands}
                    searchQuery={
                        inputValue.startsWith('/')
                            ? inputValue.slice(1).split(' ')[0]
                            : ''
                    }
                    selectedIndex={selectedCommandIndex}
                    onExecuteShortcut={(text: string) => completeShortcut(text)}
                    shortcutPanelRef={shortcutPanelRef}
                />

                <ReviewPicker {...reviewPicker.panelProps} />

                <div className="input-textarea-container">
                    <div
                        ref={inputBoxRef}
                        className="input-textarea input-editable"
                        contentEditable={!disabled}
                        suppressContentEditableWarning
                        data-placeholder={showPrediction ? '' : placeholder}
                        onInput={handleEditorInput}
                        onKeyDown={handleKeyDown}
                        onPaste={handlePaste}
                        onCopy={e => handleCopy(e, false)}
                        onCut={e => handleCopy(e, true)}
                        onClick={handleEditorClick}
                        onCompositionStart={handleCompositionStart}
                        onCompositionEnd={handleCompositionEnd}
                        spellCheck={false}
                    />
                    {showPrediction && (
                        <div className="input-prediction-ghost">
                            <span className="input-prediction-text">{prediction}</span>
                            <span className="input-prediction-hint">{t('chat.input.predictionAccept')}</span>
                        </div>
                    )}
                </div>

                <div className="input-bottom-row">
                {voiceEnabled && voice.isActive ? (
                    <div className="voice-active-bar">
                        <Tooltip content={disabled ? '' : t('chat.input.voiceCancel')}>
                            <button
                                className="voice-cancel-btn"
                                onClick={voice.cancel}
                                onMouseDown={(e) => e.preventDefault()}
                                disabled={disabled}
                                tabIndex={-1}
                                aria-label={t('chat.input.voiceCancel')}
                            >
                                <XIcon size={12} />
                            </button>
                        </Tooltip>
                        {voice.status === 'preparing' ? (
                            <span className="voice-preparing-text">{t('chat.input.voicePreparing')}</span>
                        ) : (
                            <VoiceWaveform />
                        )}
                    </div>
                ) : (
                <div className="bottom-left-container">
                    <div className="agent-mode-container">
                        <Tooltip content={disabled || agentModeMenu.showAgentModeMenu ? '' : t(agentModeLocked ? 'chat.input.agentModeLocked' : 'chat.input.switchAgentMode')}>
                            <button
                                ref={agentModeButtonRef}
                                className={`agent-mode-btn mode-${agentMode.toLowerCase()}${agentModeLocked ? ' agent-mode-locked' : ''}`}
                                onClick={agentModeLocked ? undefined : agentModeMenu.handleToggleAgentModeMenu}
                                disabled={disabled}
                                tabIndex={-1}
                            >
                                <span>{agentMode}</span>
                                {!agentModeLocked && <ChevronDownIcon />}
                            </button>
                        </Tooltip>
                        <AgentModeMenu
                            show={agentModeMenu.showAgentModeMenu && !agentModeLocked}
                            currentMode={agentMode}
                            onModeSelect={agentModeMenu.handleAgentModeSelect}
                            agentModeMenuRef={agentModeMenuRef}
                        />
                    </div>

                    <span className="bottom-separator separator-model">|</span>

                    <div className="model-info-container">
                        <Tooltip content={disabled || modelMenu.showModelMenu ? '' : (modelMenu.isModelLoading ? t('chat.input.loadingModels') : (modelName || t('chat.input.noModel')))}>
                            <button
                                ref={modelButtonRef}
                                className="model-info-btn"
                                onClick={modelMenu.handleToggleModelMenu}
                                disabled={disabled || modelMenu.isModelLoading}
                                tabIndex={-1}
                            >
                                {!modelMenu.isModelLoading && modelMenu.currentModel && (
                                    <ProviderLogo provider={parseProviderKey(modelMenu.currentModel)} className="model-btn-logo" />
                                )}
                                <span className="model-name-text">
                                    {modelMenu.isModelLoading ? t('common.loading') : (modelMenu.currentModel ? stripProviderSuffix(modelMenu.currentModel) : t('chat.input.notSet'))}
                                </span>
                                <ChevronDownIcon />
                            </button>
                        </Tooltip>
                        <ModelMenu
                            show={modelMenu.showModelMenu}
                            availableModels={availableModels}
                            currentModel={modelMenu.currentModel}
                            isModelLoading={modelMenu.isModelLoading}
                            onModelSwitch={modelMenu.handleModelSwitch}
                            onOpenConfig={modelMenu.handleOpenConfig}
                            modelMenuRef={modelMenuRef}
                        />
                    </div>

                    <span className="bottom-separator separator-autoedit">|</span>
                    <div className="permission-level-container">
                        <Tooltip content={disabled || permissionLevelMenu.showPermissionLevelMenu ? '' : t('chat.input.switchPermission')}>
                            <button
                                ref={permissionLevelButtonRef}
                                className={`permission-level-btn level-${permissionLevel.toLowerCase()}`}
                                onClick={permissionLevelMenu.handleTogglePermissionLevelMenu}
                                disabled={disabled}
                                tabIndex={-1}
                            >
                                <span>{permissionLevel}</span>
                                <ChevronDownIcon />
                            </button>
                        </Tooltip>
                        <PermissionLevelMenu
                            show={permissionLevelMenu.showPermissionLevelMenu}
                            currentLevel={permissionLevel}
                            onLevelSelect={permissionLevelMenu.handlePermissionLevelSelect}
                            menuRef={permissionLevelMenuRef}
                        />
                    </div>
                </div>
                )}

                <div className="input-actions">
                    {!(voiceEnabled && voice.isActive) && <TokenProgress tokenInfo={tokenInfo} />}

                    {voiceEnabled && (voice.isActive ? (
                        <Tooltip content={disabled ? '' : (voice.status === 'preparing' ? t('common.loading') : t('chat.input.voiceStop'))}>
                            <button
                                className="voice-stop-btn"
                                onClick={voice.stop}
                                onMouseDown={(e) => e.preventDefault()}
                                disabled={disabled || voice.status === 'stopping'}
                                tabIndex={-1}
                                aria-label={t('chat.input.voiceStop')}
                            >
                                <StopIcon />
                            </button>
                        </Tooltip>
                    ) : (
                        <Tooltip content={disabled ? '' : t('chat.input.voiceStart')}>
                            <button
                                className="voice-btn"
                                onClick={voice.start}
                                onMouseDown={(e) => e.preventDefault()}
                                disabled={disabled}
                                tabIndex={-1}
                                aria-label={t('chat.input.voiceStart')}
                            >
                                <MicIcon />
                            </button>
                        </Tooltip>
                    ))}

                    <Tooltip content={(canSend || isGenerating) ?
                        (canSend ? t('chat.input.send') : t('chat.input.interrupt')) : ''}>
                        <button
                            className={`send-btn ${canSend || isGenerating ? 'active' : ''}`}
                            onClick={handleButtonClick}
                            disabled={!canSend && !isGenerating}
                            tabIndex={-1}
                        >
                            {isGenerating && !canSend ? <StopIcon /> : <SendIcon />}
                        </button>
                    </Tooltip>
                </div>
                </div>
            </div>

            {previewSrc && (
                <ImagePreviewModal src={previewSrc} onClose={() => setPreviewSrc(null)} />
            )}
        </div>
    );
});

export default InputBox;
