import React, { useState, useRef, useEffect, useMemo, useCallback, forwardRef, useImperativeHandle, useContext } from 'react';
import { VscodeApi, TokenInfo, AgentMode, PermissionLevel, ImageAttachment, SelectedFile, FileItem } from '../../types';
import Tooltip from '../ui/Tooltip';
import ProviderLogo, { parseProviderKey, stripProviderSuffix } from '../../../common/ProviderLogo';
import ImageThumbnail from '../ImageThumbnail';
import ImagePreviewModal from '../ImagePreviewModal';
import { usePendingImages } from './hooks/usePendingImages';
import { usePendingPastes } from './hooks/usePendingPastes';
import PasteChip from './components/PasteChip';
import { isLongPaste, PasteAttachment } from '../../../common/paste';
import {
    FileRefChip,
    RefSegment,
    formatFileRef,
    refPaths,
    refStatPath,
    splitFileRefs
} from '../../utils/fileRefDisplay';
import { primePathExists, usePathExists } from '../../utils/usePathExists';
import { SkillLabel, matchSkillPrefix } from '../../utils/skillDisplay';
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
import { useModelMenu } from './hooks/useModelMenu';
import { useShortcutPanel } from './hooks/useShortcutPanel';
import { useAgentModeMenu } from './hooks/useAgentModeMenu';
import { usePermissionLevelMenu } from './hooks/usePermissionLevelMenu';
import { useReviewPicker } from './hooks/useReviewPicker';
import { useVoiceInput } from './hooks/useVoiceInput';

import { RefEditor, EditorSegment, RefEditorHandle } from './components/RefEditor';
import TokenProgress from './components/TokenProgress';
import VoiceWaveform from './components/VoiceWaveform';
import FilePicker from './components/FilePicker';
import ModelMenu from './components/ModelMenu';
import ShortcutPanel from './components/ShortcutPanel';
import ReviewPicker from './components/ReviewPicker';
import AgentModeMenu from './components/AgentModeMenu';
import PermissionLevelMenu from './components/PermissionLevelMenu';

import { setCustomCommands, setSkills, setAgents, getFilteredShortcutCommands, resolveCommandDisplay } from './utils/commandUtils';
import { isAtBoundary } from './utils/boundary';
import { ShortcutCommand } from '../../../../utils/command';
import { REVIEW_COMMAND } from '../../../../utils/review';
import { useT } from '../../../common/i18n/react';
import { SessionContext } from '../../SessionContext';

const isJbHost = () => !!(window as any).__SEMA_JB__;

/** 从光标向前找最近的 @ 触发区：@ 前须为边界，@ 到光标之间不能有边界字符 */
function findAtTrigger(text: string, caret: number): { start: number; end: number; query: string } | null {
    for (let i = caret - 1; i >= 0; i--) {
        const ch = text[i];
        if (isAtBoundary(ch)) return null;
        if (ch === '@') {
            if (!isAtBoundary(i === 0 ? '' : text[i - 1])) return null;
            let end = i + 1;
            while (end < text.length && !isAtBoundary(text[end])) end++;
            return { start: i, end, query: text.slice(i + 1, end) };
        }
    }
    return null;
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
    const sessionId = useContext(SessionContext);
    // 单一真相源：纯文本驱动，@ 文件引用与开头 / 快捷指令芯片全部由 parse() 自动派生
    const [inputValue, setInputValue] = useState<string>('');
    const [selectedCommandIndex, setSelectedCommandIndex] = useState<number>(0);
    const [selectedFileIndex, setSelectedFileIndex] = useState<number>(0);
    const [shortcutCommands, setShortcutCommands] = useState<ShortcutCommand[]>(() => getFilteredShortcutCommands(''));
    const [filePickerQuery, setFilePickerQuery] = useState<string>('');
    const [atStart, setAtStart] = useState<number | null>(null);
    const [previewSrc, setPreviewSrc] = useState<string | null>(null);
    // 合成期间 inputValue 不同步（仍为空），用 state 驱动渲染层隐藏预测幽灵文本，避免压在拼音上
    const [composing, setComposing] = useState(false);

    const pendingImages = usePendingImages();
    const pendingPastes = usePendingPastes(vscode);

    const editorRef = useRef<RefEditorHandle>(null);
    const editorContainerRef = useRef<HTMLDivElement>(null);
    const filePickerRef = useRef<HTMLDivElement>(null);
    const modelMenuRef = useRef<HTMLDivElement>(null);
    const modelButtonRef = useRef<HTMLButtonElement>(null);
    const shortcutPanelRef = useRef<HTMLDivElement>(null);
    const agentModeMenuRef = useRef<HTMLDivElement>(null);
    const agentModeButtonRef = useRef<HTMLButtonElement>(null);
    const permissionLevelMenuRef = useRef<HTMLDivElement>(null);
    const permissionLevelButtonRef = useRef<HTMLButtonElement>(null);
    const scrollAfterVoiceRef = useRef<boolean>(false);

    const inputHistory = useInputHistory();
    const editorHistory = useEditorHistory();
    const fileSelection = useFileSelection(vscode, filePickerRef, editorContainerRef);
    const modelMenu = useModelMenu(vscode, disabled, modelName, modelMenuRef, modelButtonRef);
    const shortcutPanel = useShortcutPanel(disabled, shortcutPanelRef, editorContainerRef);
    const agentModeMenu = useAgentModeMenu(disabled, agentMode, onAgentModeChange, agentModeMenuRef, agentModeButtonRef);
    const permissionLevelMenu = usePermissionLevelMenu(disabled, onPermissionLevelChange, permissionLevelMenuRef, permissionLevelButtonRef);

    // 统一程序化更新文本与光标：先向 RefEditor 预定目标光标，让其 layout effect 重建 DOM 后一次落位
    const applyText = useCallback((nextText: string, caret: number, opts?: { scrollToBottom?: boolean; focus?: boolean }) => {
        const domText = editorRef.current?.getText() ?? inputValue;
        if (nextText === inputValue && domText === nextText) {
            if (opts?.focus !== false) editorRef.current?.setCaret(caret);
            if (opts?.scrollToBottom) editorRef.current?.scrollToBottom();
            return;
        }
        if (opts?.focus !== false) editorRef.current?.setNextCaret(Math.max(0, caret));
        scrollAfterVoiceRef.current = !!opts?.scrollToBottom;
        setInputValue(nextText);
        if (nextText === inputValue && domText !== nextText) {
            editorRef.current?.syncDom();
        }
    }, [inputValue]);

    // 语音流式追加到末尾后滚动到底部
    useEffect(() => {
        if (!scrollAfterVoiceRef.current) return;
        scrollAfterVoiceRef.current = false;
        editorRef.current?.scrollToBottom();
    }, [inputValue]);

    // /review 范围面板：选定后按斜杠命令直接发送
    const reviewPicker = useReviewPicker(
        vscode,
        disabled,
        inputValue,
        editorRef,
        text => sendShortcut(text),
        () => clearEditor(),
        () => reopenShortcutPanelAtReview()
    );

    // 草稿保护：文字、图片、粘贴附件任一非空即算；仅在有/无草稿翻转时同步给宿主，
    // 避免发送或删光后草稿标记残留导致空闲会话无法被自动回收。
    const lastDraftReportedRef = useRef<boolean>(false);
    const hasDraft = inputValue.trim().length > 0
        || pendingImages.images.length > 0
        || pendingPastes.pastes.length > 0;
    useEffect(() => {
        if (hasDraft === lastDraftReportedRef.current) return;
        lastDraftReportedRef.current = hasDraft;
        vscode.postMessage({ type: 'sessionDraftState', hasDraft });
    }, [hasDraft, vscode]);

    // ─── 芯片派生（纯文本 → EditorSegment[]） ────────────────────────────────

    // 正在输入的 @ 选择器片段保持明文以便编辑 query；其余确认存在的引用一律显示为芯片
    const typingAt = fileSelection.showFilePicker ? atStart : null;
    // 命令面板开着（正在敲命令名）时保持明文；其余时候开头的已知 `/<name>` 一律是标签
    const typingCmd = shortcutPanel.showShortcutPanel;
    const refKeys = useMemo(() => refPaths(inputValue, typingAt), [inputValue, typingAt]);
    const stat = usePathExists(vscode, refKeys);

    const openRef = useCallback((seg: RefSegment) => {
        if (seg.isDirectory) return;
        vscode.postMessage({ type: 'openFile', filePath: seg.path, line: seg.line || 1, endLine: seg.endLine });
    }, [vscode]);

    const parse = useCallback((text: string): EditorSegment[] => {
        const segs: EditorSegment[] = [];
        let body = text;
        const sk = typingCmd ? null : matchSkillPrefix(text, false, resolveCommandDisplay);
        if (sk) {
            segs.push({
                type: 'token',
                raw: `/${sk.name}`,
                className: 'skill-mention',
                node: <SkillLabel display={sk.display} inertLabel />,
            });
            body = text.slice(sk.name.length + 1);
        }
        const offset = text.length - body.length;
        for (const s of splitFileRefs(body, typingAt === null ? null : typingAt - offset)) {
            if (s.type === 'text') {
                segs.push(s);
                continue;
            }
            const st = stat(refStatPath(s.path));
            if (!st?.exists) {
                segs.push({ type: 'text', text: s.raw });
                continue;
            }
            const seg = { ...s, isDirectory: st.isDirectory };
            segs.push({
                type: 'token',
                raw: s.raw,
                className: 'file-mention',
                node: <FileRefChip seg={seg} onOpen={seg.isDirectory ? undefined : openRef} inertLabel />,
            });
        }
        return segs;
        // shortcutCommands 变化时（自定义命令/技能/子代理加载完成）重新解析开头斜杠标签
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openRef, stat, typingAt, typingCmd, shortcutCommands]);

    // ─── 语音输入 & 撤销栈 ───────────────────────────────────────────────────

    const commitEditorHistory = (snap: EditorSnapshot | null, kind: 'type' | 'op') => {
        if (snap) editorHistory.commit(snap, kind);
    };

    const voiceEnabled = !!voiceSupported;
    const voice = useVoiceInput({
        vscode,
        enabled: voiceEnabled,
        disabled,
        editorRef,
        onApplyText: (text, caret, scrollToBottom) => {
            applyText(text, caret, { scrollToBottom });
        },
        commitHistory: commitEditorHistory
    });

    // 所有非语音的用户输入/程序化编辑均经此落帧；若仍在听写则先提交听写快照并结束录音
    const commitHistory = (snap: EditorSnapshot | null, kind: 'type' | 'op') => {
        if (!snap) return;
        voice.stopOnManualEdit();
        editorHistory.commit(snap, kind);
    };

    useImperativeHandle(ref, () => ({
        focus: () => { editorRef.current?.focus(); },
        // 回填输入框（如 Fork 后回填原输入）：直接写纯文本，芯片由 parse 自动派生
        setText: (text: string, attachments?: ImageAttachment[], pastes?: PasteAttachment[]) => {
            voice.stopOnManualEdit();
            applyText(text, text.length);
            pendingImages.setFromAttachments(attachments || []);
            void pendingPastes.setFromAttachments(pastes);
            editorRef.current?.focus();
            editorHistory.reset({ text, caret: text.length });
        },
        // 输入撤销回填：输入框为空直接填；已有内容时撤销的文字插在前面并换行
        prependText: (text: string, attachments?: ImageAttachment[], pastes?: PasteAttachment[]) => {
            voice.stopOnManualEdit();
            if (text) {
                const cur = editorRef.current?.getText() ?? inputValue;
                const hasCur = cur.trim() !== '';
                const newText = hasCur ? `${text}\n${cur}` : text;
                applyText(newText, newText.length);
                editorHistory.commit({ text: newText, caret: newText.length }, 'op');
            }
            pendingImages.prependFromAttachments(attachments);
            void pendingPastes.prependFromAttachments(pastes);
            editorRef.current?.focus();
        }
    }));

    // ─── 初始化 & 宿主消息 ───────────────────────────────────────────────────

    useEffect(() => {
        editorHistory.reset({ text: '', caret: 0 });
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

    // ─── 弹层触发判定 ────────────────────────────────────────────────────────

    const closeFilePicker = () => {
        fileSelection.setShowFilePicker(false);
        setSelectedFileIndex(0);
        setAtStart(null);
        setFilePickerQuery('');
    };

    const updatePickers = (text: string, caret: number, resetSelection = true) => {
        const at = disabled ? null : findAtTrigger(text, caret);
        if (at) {
            setAtStart(at.start);
            setFilePickerQuery(at.query);
            if (!fileSelection.showFilePicker) fileSelection.setShowFilePicker(true);
            if (resetSelection) setSelectedFileIndex(0);
        } else if (fileSelection.showFilePicker) {
            closeFilePicker();
        }

        const hasSpaceInCommand = text.startsWith('/') && text.includes(' ');
        if (text.startsWith('/') && !hasSpaceInCommand && !disabled) {
            if (!shortcutPanel.showShortcutPanel) {
                shortcutPanel.setShowShortcutPanel(true);
                if (fileSelection.showFilePicker) closeFilePicker();
            }
            if (resetSelection) setSelectedCommandIndex(0);
        } else if (shortcutPanel.showShortcutPanel) {
            shortcutPanel.setShowShortcutPanel(false);
            setSelectedCommandIndex(0);
        }
    };

    // 光标移动/点击时，仅在已有弹层打开的情况下同步校验，避免把已成型的芯片误打回明文；
    // 弹层自身消费的按键（↑↓/Enter/Tab/Esc）直接跳过，避免重置当前高亮项
    const syncPickersOnCaretMove = (e?: React.KeyboardEvent | React.MouseEvent) => {
        if (!fileSelection.showFilePicker && !shortcutPanel.showShortcutPanel) return;
        if (e && 'key' in e && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Enter' || e.key === 'Tab' || e.key === 'Escape')) {
            return;
        }
        const caret = editorRef.current?.getCaret() ?? inputValue.length;
        updatePickers(inputValue, caret, false);
    };

    const handleEditorChange = (text: string, caret: number, deleting: boolean, kind: 'type' | 'op' = 'type') => {
        voice.stopOnManualEdit();
        setInputValue(text);
        reviewPicker.onTextChange();
        if (inputHistory.historyIndex !== -1) inputHistory.exitNavigation();
        // 删除操作只更新已打开的弹层、不新开：避免删掉芯片后的空格把芯片打回明文
        if (!(deleting && !fileSelection.showFilePicker && !shortcutPanel.showShortcutPanel)) {
            updatePickers(text, caret);
        }
        commitHistory({ text, caret }, kind);
    };

    // 撤销/重做：直接回填纯文本与光标，芯片自动派生；关闭已打开的弹层，绝不在撤销时自动弹新面板
    const applySnapshot = (snap: EditorSnapshot) => {
        voice.stopOnManualEdit();
        closeFilePicker();
        shortcutPanel.setShowShortcutPanel(false);
        reviewPicker.onTextChange();
        applyText(snap.text, snap.caret);
    };

    // ─── 粘贴与插入（全部为纯文本区间替换） ─────────────────────────────────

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

    const replaceRangeWithText = (currentText: string, start: number, end: number, textToInsert: string) => {
        const newText = currentText.substring(0, start) + textToInsert + currentText.substring(end);
        const newCaret = start + textToInsert.length;
        if (inputHistory.historyIndex !== -1) inputHistory.exitNavigation();
        applyText(newText, newCaret);
        reviewPicker.onTextChange();
        updatePickers(newText, newCaret);
        commitHistory({ text: newText, caret: newCaret }, 'op');
    };

    const insertFileRefsBatch = (
        baseText: string,
        selRange: { start: number; end: number },
        items: Array<{ path: string; isDirectory?: boolean; startLine?: number; endLine?: number }>
    ) => {
        if (items.length === 0) return;
        let text = baseText;
        let caret = selRange.end;
        items.forEach((m, i) => {
            if (m.isDirectory !== undefined) {
                primePathExists(refStatPath(m.path), { exists: true, isDirectory: m.isDirectory });
            }
            const start = i === 0 ? selRange.start : caret;
            const end = i === 0 ? selRange.end : caret;
            const before = text.substring(0, start);
            const after = text.substring(end);
            const needSpaceBefore = before.length > 0 && !before.endsWith(' ') && !before.endsWith('\n');
            const needSpaceAfter = !after.startsWith(' ');
            const refText = formatFileRef(m.path, m.startLine, m.endLine);
            const insertion = (needSpaceBefore ? ' ' : '') + refText + (needSpaceAfter ? ' ' : '');
            text = before + insertion + after;
            caret = start + (needSpaceBefore ? 1 : 0) + refText.length + 1;
        });
        if (inputHistory.historyIndex !== -1) inputHistory.exitNavigation();
        applyText(text, caret);
        reviewPicker.onTextChange();
        if (fileSelection.showFilePicker) closeFilePicker();
        commitHistory({ text, caret }, 'op');
    };

    const handlePaste: React.ClipboardEventHandler<HTMLDivElement> = async (e) => {
        voice.stopOnManualEdit();
        // 先记下选区区间：await 之后 DOM 选区可能丢失
        const selRange = editorRef.current?.getSelection() ?? { start: inputValue.length, end: inputValue.length };

        const imageFiles: File[] = [];
        for (const item of Array.from(e.clipboardData.items)) {
            if (item.kind === 'file' && item.type.startsWith('image/')) {
                const f = item.getAsFile();
                if (f) imageFiles.push(f);
            }
        }

        const pastedText = getClipboardPlainText(e.clipboardData);
        // 剪贴板里是"复制的文件"（Finder / Explorer / VSCode 文件树）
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
                setTimeout(() => {
                    window.removeEventListener('message', onResult);
                    resolve([]);
                }, 2500);
            });
            if (paths.length > 0) {
                insertFileRefsBatch(inputValue, selRange, paths.map(p => ({ path: p })));
            } else if (imageFiles.length > 0) {
                pendingImages.addFiles(imageFiles);
            }
            return;
        }

        if (!pastedText) return;
        e.preventDefault();

        // 短文本或 ≤3 行：纯文本插入（替换选区）；超长文本继续走反查 / 转附件
        if (!isLongPaste(pastedText) && (pastedText.trim().length < 10 || pastedText.split('\n').length <= 3)) {
            replaceRangeWithText(inputValue, selRange.start, selRange.end, pastedText);
            return;
        }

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
            insertFileRefsBatch(currentText, selRange, [{
                path: foundFile.path,
                isDirectory: false,
                startLine: foundFile.startLine,
                endLine: foundFile.endLine
            }]);
            return;
        }

        // 超长文本（≥3000 字或 ≥100 行）：落盘为附件文件，输入框显示为粘贴芯片
        if (isLongPaste(pastedText)) {
            const ok = await pendingPastes.add(pastedText);
            if (ok) return;
        }
        replaceRangeWithText(currentText, selRange.start, selRange.end, pastedText);
    };

    // 「在文本框中显示」：把粘贴内容展开回光标处，再移除芯片。
    // 头尾若紧邻非空白字符（如 @文件 / /命令 芯片），自动补空格避免与芯片粘连导致高亮失效
    const showPasteInInput = (id: string) => {
        const target = pendingPastes.pastes.find(p => p.id === id);
        if (!target) return;
        const r = editorRef.current?.getSelection() ?? { start: inputValue.length, end: inputValue.length };
        const before = inputValue.substring(0, r.start);
        const after = inputValue.substring(r.end);
        const needSpaceBefore = before.length > 0 && !/\s$/.test(before) && !/^\s/.test(target.text);
        const needSpaceAfter = after.length > 0 && !/^\s/.test(after) && !/\s$/.test(target.text);
        const insertion = (needSpaceBefore ? ' ' : '') + target.text + (needSpaceAfter ? ' ' : '');
        replaceRangeWithText(inputValue, r.start, r.end, insertion);
        pendingPastes.remove(id);
    };

    // ─── @ 文件选择 / 宿主右键添加 / 斜杠命令补全 ──────────────────────────

    const handleFileSelect = (fileItem: FileItem) => {
        if (atStart === null || inputValue[atStart] !== '@') return;
        let queryEnd = atStart + 1;
        while (queryEnd < inputValue.length && !isAtBoundary(inputValue[queryEnd])) queryEnd++;
        const before = inputValue.substring(0, atStart);
        const after = inputValue.substring(queryEnd);
        const needSpaceAfter = after.length === 0 || (!after.startsWith(' ') && !after.startsWith('\n'));
        const refText = formatFileRef(fileItem.path);
        const insertion = refText + (needSpaceAfter ? ' ' : '');
        const newText = before + insertion + after;
        const newCaret = atStart + refText.length + 1;

        primePathExists(refStatPath(fileItem.path), { exists: true, isDirectory: !!fileItem.isDirectory });
        closeFilePicker();
        applyText(newText, newCaret);
        voice.stopOnManualEdit();
        editorHistory.commitCompletion(
            { text: before + after, caret: atStart },
            { text: newText, caret: newCaret },
            '@',
            before,
            after
        );
    };

    // 宿主右键「添加到聊天」：把文件以 @引用 形式追加到输入框末尾
    useEffect(() => {
        const handler = (event: MessageEvent) => {
            const msg = event.data;
            if (msg?.type !== 'insertFileMentions' || !Array.isArray(msg.files)) return;
            // 多会话常驻挂载：只响应投给本会话的消息
            if (msg.sessionId && msg.sessionId !== sessionId) return;
            if (disabled) return;
            const items = (msg.files as { path: string; isDirectory?: boolean }[]).filter(f => typeof f.path === 'string' && f.path);
            if (items.length === 0) return;

            const existingPaths = new Set(refPaths(inputValue));
            let newText = inputValue;
            for (const item of items) {
                const key = refStatPath(item.path);
                if (existingPaths.has(key)) continue;
                existingPaths.add(key);
                if (item.isDirectory !== undefined) {
                    primePathExists(key, { exists: true, isDirectory: item.isDirectory });
                }
                if (newText.length > 0 && !newText.endsWith(' ') && !newText.endsWith('\n')) newText += ' ';
                newText += formatFileRef(item.path) + ' ';
            }
            if (newText === inputValue) {
                editorRef.current?.focus();
                return;
            }
            if (inputHistory.historyIndex !== -1) inputHistory.exitNavigation();
            closeFilePicker();
            shortcutPanel.setShowShortcutPanel(false);
            reviewPicker.onTextChange();
            applyText(newText, newText.length);
            commitHistory({ text: newText, caret: newText.length }, 'op');
        };
        window.addEventListener('message', handler);
        return () => window.removeEventListener('message', handler);
    }, [inputValue, disabled, applyText, sessionId]);

    const completeShortcut = (text: string) => {
        // /review 不进输入框：清掉已敲的 `/rev…`，直接弹范围面板，选定即发送
        if (text === REVIEW_COMMAND) {
            clearEditor();
            shortcutPanel.setShowShortcutPanel(false);
            editorRef.current?.focus();
            reviewPicker.open();
            return;
        }
        const newValue = `/${text} `;
        shortcutPanel.setShowShortcutPanel(false);
        applyText(newValue, newValue.length);
        voice.stopOnManualEdit();
        editorHistory.commitCompletion(
            { text: '', caret: 0 },
            { text: newValue, caret: newValue.length },
            '/',
            '',
            ''
        );
    };

    // 审查范围面板返回上一步：输入框回到 `/`，斜杠命令面板重新打开并停在「审查」
    const reopenShortcutPanelAtReview = () => {
        applyText('/', 1);
        commitHistory({ text: '/', caret: 1 }, 'op');
        shortcutPanel.setShowShortcutPanel(true);
        setSelectedCommandIndex(Math.max(0, getFilteredShortcutCommands('').findIndex(c => c.text === REVIEW_COMMAND)));
    };

    // ─── 发送 / 历史 / 预测 ──────────────────────────────────────────────────

    const isReviewInput = (text: string) => new RegExp(`^/${REVIEW_COMMAND}(\\s|$)`).test(text.trim());

    const recordHistory = (text: string) => {
        inputHistory.resetNavigation();
        if (isReviewInput(text)) return;
        const saved = inputHistory.addToHistory(text);
        if (saved) {
            vscode.postMessage({ type: 'saveInputHistory', item: { text: saved, files: [], mentions: [], ts: Date.now() } });
        }
    };

    const sendShortcut = (text: string) => {
        if (disabled) return;
        const fullText = `/${text}`;
        recordHistory(fullText);
        onSend(fullText, [], [], []);
        clearEditor();
        shortcutPanel.setShowShortcutPanel(false);
    };

    const clearEditor = () => {
        voice.stopOnManualEdit();
        applyText('', 0, { focus: false });
        closeFilePicker();
        shortcutPanel.setShowShortcutPanel(false);
        editorHistory.reset({ text: '', caret: 0 });
    };

    const handleSend = (overrideText?: string) => {
        const text = overrideText ?? inputValue;
        const trimmed = text.trim();
        const attachments = pendingImages.toAttachments();
        const pastes = pendingPastes.toAttachments();
        // 纯图片 / 纯粘贴附件无文字也允许发送（core 接受 text 为空）
        if ((!trimmed && attachments.length === 0 && pastes.length === 0) || disabled) return;

        // 发送时结束仍在进行的语音输入，避免后续识别结果写回已清空的输入框
        voice.stopAndCommit(true);

        recordHistory(text);
        // 含空格路径已在输入框内按 @"path" 格式编码，无需再由宿主通过 files 二次拼接
        onSend(trimmed, [], attachments, pastes);
        clearEditor();
        pendingImages.clear();
        pendingPastes.clear();
    };

    const handleStop = () => onStop();

    // 输入预测幽灵文本：仅在输入框完全为空（无文字、无附件）且可输入时展示，与 placeholder 互斥
    const showPrediction = !!prediction && inputValue === '' && !composing && pendingImages.images.length === 0 && pendingPastes.pastes.length === 0 && !disabled;

    const acceptPrediction = () => {
        if (!prediction) return;
        applyText(prediction, prediction.length);
        commitHistory({ text: prediction, caret: prediction.length }, 'op');
    };

    const handleButtonClick = () => {
        if (canSend && isGenerating) handleSend();
        else if (isGenerating) handleStop();
        else handleSend();
    };

    const restoreFromHistory = (direction: 'up' | 'down') => {
        const raw = inputHistory.navigateHistory(direction, inputValue);
        // 历史里存的是 trim 过的文本：整条只有 `/<命令或技能名>` 时补一个尾随空格
        const sk = matchSkillPrefix(raw, false, resolveCommandDisplay);
        const text = sk && raw.length === sk.prefixLen && !/\s$/.test(raw) ? raw + ' ' : raw;
        applyText(text, text.length);
        commitHistory({ text, caret: text.length }, 'op');
    };

    // ─── 键盘快捷键 ──────────────────────────────────────────────────────────

    // JCEF 下 compositionend 可能不触发导致内部 composing 卡死：以原生按键事件实时合成态为准
    const isEventComposing = (e: React.KeyboardEvent): boolean =>
        isJbHost()
            ? (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
            : (!!editorRef.current?.isComposing() || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229);

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        // 撤销 / 重做：自建栈，纯文本回填 + 芯片自动派生
        if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
            if (isEventComposing(e)) return;
            e.preventDefault();
            e.stopPropagation();
            voice.stopOnManualEdit();
            const snap = editorHistory.undo();
            if (snap) applySnapshot(snap);
            return;
        }
        if (
            ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'z' || e.key === 'Z')) ||
            (e.ctrlKey && !e.metaKey && (e.key === 'y' || e.key === 'Y'))
        ) {
            if (isEventComposing(e)) return;
            e.preventDefault();
            e.stopPropagation();
            voice.stopOnManualEdit();
            const snap = editorHistory.redo();
            if (snap) applySnapshot(snap);
            return;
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
                if (e.key === 'Enter' && isEventComposing(e)) return;
                e.preventDefault();
                if (files.length > 0) {
                    const safeIndex = Math.min(selectedFileIndex, files.length - 1);
                    const target = files[safeIndex];
                    if (target) handleFileSelect(target);
                }
                return;
            } else if (e.key === 'Escape') {
                e.preventDefault();
                closeFilePicker();
                return;
            }
        }

        // /review 范围面板
        if (reviewPicker.handleKeyDown(e, isEventComposing(e))) return;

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
                    || (e.key === 'ArrowRight' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey
                        && !isEventComposing(e)
                        && editorRef.current?.getCaret() === inputValue.length)) {
                    e.preventDefault();
                    if (filteredCommands.length > 0) {
                        const safeIndex = Math.min(selectedCommandIndex, filteredCommands.length - 1);
                        const sel = filteredCommands[safeIndex];
                        if (sel) completeShortcut(sel.text);
                    }
                    return;
                } else if (e.key === 'Enter' && !e.shiftKey) {
                    if (isEventComposing(e)) return;
                    e.preventDefault();
                    if (filteredCommands.length > 0) {
                        const safeIndex = Math.min(selectedCommandIndex, filteredCommands.length - 1);
                        const sel = filteredCommands[safeIndex];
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

        // Option+Shift+Space：快捷触发或停止语音输入
        if (voiceEnabled && !disabled && e.altKey && e.shiftKey && e.code === 'Space' && !e.metaKey && !e.ctrlKey) {
            e.preventDefault();
            e.stopPropagation();
            if (e.repeat) return;
            if (voice.isActive) voice.stop();
            else voice.start();
            return;
        }

        // 语音输入中按 Escape 优先停止录音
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

        // Tab 采纳输入预测
        if (e.key === 'Tab' && showPrediction) {
            e.preventDefault();
            acceptPrediction();
            return;
        }

        // 未命中任何面板/预测时拦截 Tab，避免焦点静默跳到底部工具栏按钮
        if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            return;
        }

        // Ctrl+W：删除前一个词（按中文习惯切词）
        if ((e.key === 'w' || e.key === 'W') && e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            const caret = editorRef.current?.getCaret() ?? 0;
            if (caret === 0) return;

            const isCJK = (ch: string): boolean => {
                if (!ch) return false;
                const code = ch.charCodeAt(0);
                return (code >= 0x3400 && code <= 0x9FFF) ||
                    (code >= 0x3040 && code <= 0x30FF) ||
                    (code >= 0xAC00 && code <= 0xD7AF) ||
                    (code >= 0xF900 && code <= 0xFAFF);
            };

            let start = caret;
            while (start > 0 && /\s/.test(inputValue[start - 1])) start--;
            if (start > 0) {
                const prev = inputValue[start - 1];
                if (isAtBoundary(prev)) {
                    start--;
                } else if (isCJK(prev)) {
                    const MAX_CJK = 8;
                    let count = 0;
                    while (start > 0 && isCJK(inputValue[start - 1]) && count < MAX_CJK) {
                        start--;
                        count++;
                    }
                } else {
                    while (
                        start > 0 &&
                        !isCJK(inputValue[start - 1]) &&
                        !isAtBoundary(inputValue[start - 1])
                    ) start--;
                }
            }
            if (start === caret) return;

            const newText = inputValue.substring(0, start) + inputValue.substring(caret);
            if (inputHistory.historyIndex !== -1) inputHistory.exitNavigation();
            applyText(newText, start);
            commitHistory({ text: newText, caret: start }, 'op');
            // webview 偶发抢焦点：下一帧再夺回一次
            requestAnimationFrame(() => {
                const el = editorRef.current?.getElement();
                if (el && document.activeElement !== el) {
                    editorRef.current?.setCaret(start);
                }
            });
            return;
        }

        // Ctrl+U：删除从光标到当前行行首的内容
        if ((e.key === 'u' || e.key === 'U') && e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            const caret = editorRef.current?.getCaret() ?? 0;
            if (caret === 0) return;
            const lineStart = inputValue.lastIndexOf('\n', caret - 1) + 1;
            const deleteFrom = lineStart === caret ? caret - 1 : lineStart;
            const newText = inputValue.substring(0, deleteFrom) + inputValue.substring(caret);
            if (inputHistory.historyIndex !== -1) inputHistory.exitNavigation();
            applyText(newText, deleteFrom);
            commitHistory({ text: newText, caret: deleteFrom }, 'op');
            return;
        }

        if (e.key === 'Enter') {
            if (isEventComposing(e)) return;
            // Shift+Enter：不拦截，交给 RefEditor 统一走 insertText('\n') 软换行
            if (e.shiftKey) return;
            e.preventDefault();
            // JCEF 漏发 compositionend 后按回车恢复时，本帧 closure 里的 inputValue 可能滞后于已上屏 DOM 文本
            const liveText = isJbHost() ? (editorRef.current?.getText() ?? inputValue) : inputValue;
            const liveCanSend = (liveText.trim().length > 0 || pendingImages.images.length > 0 || pendingPastes.pastes.length > 0) && !disabled;
            if (liveCanSend && isGenerating) handleSend(liveText);
            else if (isGenerating) handleStop();
            else handleSend(liveText);
            return;
        }

        if (e.key === 'ArrowUp') {
            const caret = editorRef.current?.getCaret() ?? 0;
            const isOnFirstLine = !inputValue.substring(0, caret).includes('\n');
            if (isOnFirstLine && inputHistory.inputHistory.length > 0) {
                e.preventDefault();
                restoreFromHistory('up');
            }
        } else if (e.key === 'ArrowDown') {
            const caret = editorRef.current?.getCaret() ?? 0;
            const isOnLastLine = !inputValue.substring(caret).includes('\n');
            if (isOnLastLine && inputHistory.historyIndex !== -1) {
                e.preventDefault();
                restoreFromHistory('down');
            }
        }
    };

    const canSend = (inputValue.trim().length > 0 || pendingImages.images.length > 0 || pendingPastes.pastes.length > 0) && !disabled;

    const filteredAvailableFiles = useMemo(() => {
        const q = filePickerQuery.trim();
        if (q) return fileSelection.availableFiles;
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

                <div ref={editorContainerRef} className="input-textarea-container">
                    <RefEditor
                        ref={editorRef}
                        value={inputValue}
                        parse={parse}
                        disabled={disabled}
                        placeholder={showPrediction ? '' : placeholder}
                        className="input-textarea input-editable"
                        onChange={handleEditorChange}
                        onKeyDown={handleKeyDown}
                        onKeyUp={syncPickersOnCaretMove}
                        onClick={syncPickersOnCaretMove}
                        onPaste={handlePaste}
                        onCompositionStart={() => voice.stopOnManualEdit()}
                        onComposingChange={setComposing}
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
