/**
 * 纯文本驱动的输入框编辑器（contentEditable）：
 * 把文本里的特定片段（@ 文件引用、开头的斜杠命令/技能）通过 parse() 派生为不可编辑的内联原子标签。
 * 对外只暴露「全文 + 全文坐标光标」：value 始终是发给 core 的完整文本，getCaret/getSelection/setCaret
 * 均按全文偏移计算，上层 InputBox（弹层触发、粘贴、撤销栈、语音听写、历史回填）无需维护 mentions 数组或手操 DOM。
 *
 * 同步策略：
 * - 普通键入时 DOM 是实时真相源（onInput 序列化上报，不重建节点，避免打断 IME）；
 * - 外部改值（补全 / 粘贴 / 语音 / 翻历史 / 撤销重做 / 清空）或芯片集合变化时，按 parse() 重建子节点并恢复光标；
 * - 芯片内容通过 React createPortal 挂载到手工创建的 span 中，contentEditable 容器本身不交给 React 管理子节点。
 */
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type EditorSegment =
    | { type: 'text'; text: string }
    | { type: 'token'; raw: string; node: React.ReactNode; className?: string };

export interface RefEditorHandle {
    focus(): void;
    /** 光标在全文中的偏移；编辑器没有焦点时返回文本末尾 */
    getCaret(): number;
    /** 当前选区在全文中的起止偏移；编辑器没有焦点时返回末尾折叠选区 */
    getSelection(): { start: number; end: number };
    /** 直接从 DOM 序列化当前全文（避免输入法合成中状态滞后） */
    getText(): string;
    setCaret(pos: number): void;
    /** 预定下一次 value 变化重建 DOM 时的目标光标，在 useLayoutEffect 里一次落位，避免先落旧偏移再二次重设 */
    setNextCaret(pos: number): void;
    /** 强制按当前 value 同步 DOM（用于 JCEF 恢复同步后立刻清空等 value 未变但 DOM 仍滞后的场景） */
    syncDom(): void;
    scrollToBottom(): void;
    /** 供外部点击外部关闭弹层时判断点击是否落在编辑器内 */
    getElement(): HTMLDivElement | null;
    /** 当前是否处于输入法合成态 */
    isComposing(): boolean;
}

interface RefEditorProps {
    value: string;
    /** 把全文切成普通段 / 标签段；标签段的 raw 是序列化回全文时的字面量 */
    parse: (text: string) => EditorSegment[];
    disabled?: boolean;
    placeholder?: string;
    className?: string;
    /** deleting：本次变化是删除（原生 delete* inputType、整块删标签或剪切），上层据此不新开弹层；
     *  kind：历史记录合并类型，普通键入为 'type'，剪切/全选删/整块删标签/换行/粘贴等结构性操作为 'op' */
    onChange: (text: string, caret: number, deleting: boolean, kind?: 'type' | 'op') => void;
    onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
    onKeyUp?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
    onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
    onBlur?: (e: React.FocusEvent<HTMLDivElement>) => void;
    onPaste?: (e: React.ClipboardEvent<HTMLDivElement>) => void;
    onCompositionStart?: () => void;
    onComposingChange?: (composing: boolean) => void;
}

/** DOM → 全文：文本节点原样（nbsp 还原为空格），[data-raw] 取字面量，<br> 为换行（末尾占位的 data-tail 除外），块级子元素前补换行 */
function serialize(node: Node): string {
    let out = '';
    node.childNodes.forEach((n, i) => {
        if (n.nodeType === Node.TEXT_NODE) {
            out += (n.textContent || '').replace(/\u00A0/g, ' ');
            return;
        }
        if (n.nodeType !== Node.ELEMENT_NODE) return;
        const el = n as HTMLElement;
        if (el.dataset.raw !== undefined) {
            out += el.dataset.raw;
            return;
        }
        if (el.tagName === 'BR') {
            if (el.dataset.tail === undefined) out += '\n';
            return;
        }
        if (i > 0 && /^(DIV|P)$/.test(el.tagName)) out += '\n';
        out += serialize(el);
    });
    return out;
}

const tokenElsOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll<HTMLElement>('[data-raw]'));
const tokensOf = (root: HTMLElement) =>
    tokenElsOf(root).map(el => el.dataset.raw!);

/** 仅在末尾需要占位换行（空框、以 \n 结尾、或末尾直接是不可编辑芯片）时保留 <br data-tail>；
 *  普通文本结尾时移除它，避免多出底部空行或 Ctrl+A 多选一行。 */
function syncTail(root: HTMLElement, text: string) {
    const last = root.lastChild as HTMLElement | null;
    const hasTail = !!(last && last.nodeType === Node.ELEMENT_NODE && last.tagName === 'BR' && last.dataset.tail !== undefined);
    const prevNonTail = hasTail ? last!.previousSibling : root.lastChild;
    const endsWithToken = !!(
        prevNonTail &&
        prevNonTail.nodeType === Node.ELEMENT_NODE &&
        (prevNonTail as HTMLElement).dataset.raw !== undefined
    );
    const needTail = text === '' || text.endsWith('\n') || endsWithToken;
    if (needTail) {
        if (!hasTail) {
            const br = document.createElement('br');
            br.dataset.tail = '';
            root.appendChild(br);
        }
    } else if (hasTail) {
        last!.remove();
    }
}

/** JCEF 下 compositionend 可能不触发，以原生事件的实时合成态兜底 */
const isJbHost = () => !!(window as any).__SEMA_JB__;
const eventIsComposing = (e: any): boolean =>
    !!e?.nativeEvent && (e.nativeEvent.isComposing === true || e.nativeEvent.keyCode === 229);

interface PortalSlot { key: number; el: HTMLElement }
let slotSeq = 0;

/** 供 Kotlin 侧 JcefImeFix 在取消 IME 合成（如 macOS 拼音按 Esc）时广播清理 */
const jbImeCancelListeners = new Set<() => void>();
function registerJbImeCancel(fn: () => void): () => void {
    const win = window as any;
    if (!win.__semaJbImeCancel) {
        win.__semaJbImeCancel = () => {
            jbImeCancelListeners.forEach(cb => cb());
        };
    }
    jbImeCancelListeners.add(fn);
    return () => { jbImeCancelListeners.delete(fn); };
}

export const RefEditor = forwardRef<RefEditorHandle, RefEditorProps>(function RefEditor(
    {
        value,
        parse,
        disabled,
        placeholder,
        className,
        onChange,
        onKeyDown,
        onKeyUp,
        onClick,
        onBlur,
        onPaste,
        onCompositionStart,
        onComposingChange,
    },
    ref,
) {
    const root = useRef<HTMLDivElement>(null);
    const [slots, setSlots] = useState<PortalSlot[]>([]);
    const slotsRef = useRef<PortalSlot[]>([]);
    const composing = useRef(false);
    // 合成期间 value 尚未同步（仍为空），用 state 及时撤掉 data-empty，避免占位符压在拼音下
    const [isComposing, setIsComposing] = useState(false);
    // JCEF 取消 IME 合成等场景下 value 未变但 DOM 残留脏节点时，递增触发 useLayoutEffect 重建
    const [rebuildTick, setRebuildTick] = useState(0);
    // 整块删标签 / 剪切 / 全选删除 / 外部改值后强制指定重建后的光标偏移
    const forcedCaret = useRef<number | null>(null);
    // JCEF 合成结束时强制清理一次文本节点的合成下划线标记
    const forceRebuild = useRef(false);
    // 记录进入 IME 合成前的光标位置，取消合成时准确回到原位
    const caretAtCompositionStart = useRef<number | null>(null);
    // 重建含芯片 DOM 后，等 createPortal 挂载完再在同帧 layout effect 里落位光标
    const postSlotCaret = useRef<{ pos: number; focus: boolean } | null>(null);

    const updateComposing = useCallback((next: boolean) => {
        if (composing.current === next) return;
        composing.current = next;
        // 仅在空框（需隐藏占位符/预测幽灵）或复位时同步 React state，
        // 避免输入框已有 @芯片 时在 compositionstart 期间触发额外重渲染打断 JCEF 输入法
        if (!next || value === '') {
            setIsComposing(next);
            onComposingChange?.(next);
        }
    }, [onComposingChange, value]);

    const getCaret = useCallback((): number => {
        const el = root.current;
        const sel = window.getSelection();
        if (!el || !sel || sel.rangeCount === 0 || document.activeElement !== el) return value.length;
        const r = sel.getRangeAt(0);
        if (!el.contains(r.startContainer)) return value.length;
        const pre = document.createRange();
        pre.setStart(el, 0);
        pre.setEnd(r.startContainer, r.startOffset);
        return serialize(pre.cloneContents()).length;
    }, [value.length]);

    const getSelection = useCallback((): { start: number; end: number } => {
        const el = root.current;
        const len = el ? serialize(el).length : value.length;
        const sel = window.getSelection();
        if (!el || !sel || sel.rangeCount === 0 || document.activeElement !== el) return { start: len, end: len };
        const r = sel.getRangeAt(0);
        if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return { start: len, end: len };
        const preStart = document.createRange();
        preStart.setStart(el, 0);
        preStart.setEnd(r.startContainer, r.startOffset);
        const start = serialize(preStart.cloneContents()).length;
        if (r.collapsed) return { start, end: start };
        const preEnd = document.createRange();
        preEnd.setStart(el, 0);
        preEnd.setEnd(r.endContainer, r.endOffset);
        const end = serialize(preEnd.cloneContents()).length;
        return start <= end ? { start, end } : { start: end, end: start };
    }, [value.length]);

    const getText = useCallback((): string => {
        const el = root.current;
        return el ? serialize(el) : value;
    }, [value]);

    const setCaret = useCallback((pos: number) => {
        const el = root.current;
        if (!el) return;
        const range = document.createRange();
        let count = 0;
        let placed = false;
        // 重建后的子节点只有 文本 / 标签 span / <br> 三种；浏览器偶发包裹的 div 走末尾兜底
        for (const n of Array.from(el.childNodes)) {
            if (n.nodeType === Node.TEXT_NODE) {
                const len = n.textContent!.length;
                if (pos <= count + len) {
                    range.setStart(n, pos - count);
                    placed = true;
                    break;
                }
                count += len;
            } else if (n.nodeType === Node.ELEMENT_NODE) {
                const e = n as HTMLElement;
                if (e.dataset.tail !== undefined) break;
                const len = e.dataset.raw !== undefined ? e.dataset.raw.length : e.tagName === 'BR' ? 1 : 0;
                if (pos <= count) {
                    const prev = e.previousSibling;
                    if (prev && prev.nodeType === Node.TEXT_NODE) {
                        range.setStart(prev, prev.textContent!.length);
                    } else {
                        range.setStartBefore(e);
                    }
                    placed = true;
                    break;
                }
                if (pos <= count + len) {
                    const next = e.nextSibling;
                    if (next && next.nodeType === Node.TEXT_NODE) {
                        range.setStart(next, 0);
                    } else {
                        range.setStartAfter(e);
                    }
                    placed = true;
                    break;
                }
                count += len;
            }
        }
        if (!placed) {
            const tail = el.lastChild as HTMLElement | null;
            if (tail && tail.nodeType === Node.ELEMENT_NODE && tail.dataset.tail !== undefined) {
                range.setStartBefore(tail);
            } else {
                range.setStart(el, el.childNodes.length);
            }
        }
        range.collapse(true);
        const sel = window.getSelection();
        if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
        }
    }, []);

    useImperativeHandle(ref, () => ({
        focus: () => root.current?.focus(),
        getCaret,
        getSelection,
        getText,
        setCaret: (pos: number) => {
            const el = root.current;
            if (!el) return;
            if (document.activeElement !== el) el.focus();
            setCaret(pos);
        },
        setNextCaret: (pos: number) => {
            forcedCaret.current = pos;
        },
        syncDom: () => {
            setRebuildTick(n => n + 1);
        },
        scrollToBottom: () => { if (root.current) root.current.scrollTop = root.current.scrollHeight; },
        getElement: () => root.current,
        isComposing: () => composing.current,
    }), [getCaret, getSelection, getText, setCaret]);

    // 外部改值 / 标签集合变化 → 重建；普通键入产生的同文本不重建。IME 组合期间不动 DOM
    useLayoutEffect(() => {
        const el = root.current;
        if (!el || composing.current) return;
        const segs = parse(value);
        const wantTokens = segs.filter(s => s.type === 'token').map(s => (s as { raw: string }).raw);
        const needForce = forceRebuild.current;
        forceRebuild.current = false;
        const domTokenEls = tokenElsOf(el);
        const domTokens = domTokenEls.map(node => node.dataset.raw!);
        const slotsMatch =
            slotsRef.current.length === domTokenEls.length &&
            domTokenEls.every((node, i) => slotsRef.current[i].el === node);
        const same =
            serialize(el) === value &&
            wantTokens.join('\0') === domTokens.join('\0') &&
            slotsMatch;
        const forced = forcedCaret.current;
        forcedCaret.current = null;
        const focused = document.activeElement === el;
        if (same && !needForce) {
            syncTail(el, value);
            if (forced !== null) {
                if (!focused) el.focus();
                setCaret(Math.min(forced, value.length));
            }
            return;
        }
        const caret = forced !== null ? Math.min(forced, value.length) : focused ? Math.min(getCaret(), value.length) : null;
        // JCEF 合成正常上屏后，内容与芯片集合均未变：仅原地替换文本节点以剥离残留合成下划线，
        // 不销毁已有芯片、不重挂 Portal、也不触发 blur/focus 扰动原生 IME 状态
        if (same && needForce) {
            for (const child of Array.from(el.childNodes)) {
                if (child.nodeType === Node.TEXT_NODE) {
                    el.replaceChild(document.createTextNode(child.textContent || ''), child);
                }
            }
            syncTail(el, value);
            if (caret !== null) {
                if ((focused || forced !== null) && document.activeElement !== el) el.focus();
                setCaret(caret);
            }
            return;
        }
        el.replaceChildren();
        const next: PortalSlot[] = [];
        for (const s of segs) {
            if (s.type === 'text') {
                el.appendChild(document.createTextNode(s.text));
                continue;
            }
            const span = document.createElement('span');
            span.contentEditable = 'false';
            span.draggable = false;
            span.dataset.raw = s.raw;
            span.className = s.className || 'ref-token';
            el.appendChild(span);
            next.push({ key: ++slotSeq, el: span });
        }
        syncTail(el, value);
        slotsRef.current = next;
        setSlots(next);
        if (caret !== null) {
            if (next.length > 0) {
                postSlotCaret.current = { pos: caret, focus: focused || forced !== null };
            } else {
                if ((focused || forced !== null) && document.activeElement !== el) el.focus();
                setCaret(caret);
            }
        }
    }, [value, parse, getCaret, setCaret, rebuildTick]);

    // 芯片 Portal 挂载完毕后再在同帧绘制前落位光标，保证选区与布局一次到位
    useLayoutEffect(() => {
        const pending = postSlotCaret.current;
        if (!pending) return;
        postSlotCaret.current = null;
        const el = root.current;
        if (!el) return;
        if (pending.focus && document.activeElement !== el) el.focus();
        setCaret(pending.pos);
    }, [slots, setCaret]);

    const emit = (deleting = false, fromCompositionEnd = false) => {
        const el = root.current;
        if (!el) return;
        let text = serialize(el);
        // Chromium 在 IME 按 Esc 取消拼写或删光单行内容后，常残留孤立 <br>（被序列化为 "\n"），
        // 导致出现 2 行空白且占位符不恢复；仅在原本不含换行时归一化为空串
        if (
            text === '\n' &&
            (deleting || fromCompositionEnd) &&
            !value.includes('\n') &&
            tokensOf(el).length === 0
        ) {
            el.replaceChildren();
            syncTail(el, '');
            setCaret(0);
            text = '';
        }
        const kind: 'type' | 'op' = deleting && value.length - text.length > 1 ? 'op' : 'type';
        onChange(text, text === '' ? 0 : getCaret(), deleting, kind);
    };

    /**
     * 折叠光标按 Backspace / Delete 时，拦截两类 Chromium 原生行为不可靠的场景：
     * 1. 光标紧贴标签（Backspace 在标签后 / Delete 在标签前）：整块删掉该标签的 raw 字面量；
     * 2. 删掉夹在两个标签之间唯一的单个字符（如两芯片间的空格）：绕开 Chromium 删空两
     *    contentEditable=false 节点间文本时自动塞 <br>/<div> 导致凭空换行的怪癖。
     */
    const deleteTarget = (key: string): { start: number; end: number } | null => {
        const sel = window.getSelection();
        if (!sel || !sel.isCollapsed) return null;
        const caret = getCaret();
        const segs = parse(value);
        let pos = 0;
        for (let i = 0; i < segs.length; i++) {
            const s = segs[i];
            const len = s.type === 'text' ? s.text.length : s.raw.length;
            if (s.type === 'token' && (key === 'Backspace' ? pos + len === caret : pos === caret)) {
                return { start: pos, end: pos + len };
            }
            if (
                s.type === 'text' &&
                len === 1 &&
                segs[i - 1]?.type === 'token' &&
                segs[i + 1]?.type === 'token' &&
                (key === 'Backspace' ? pos + 1 === caret : pos === caret)
            ) {
                return { start: pos, end: pos + 1 };
            }
            pos += len;
        }
        return null;
    };

    /** JCEF 下取消 IME 合成（Esc / compositionend 空串 / deleteCompositionText / 宿主取消通知）时，
     *  按当前 value 重建 DOM 剥离残留的预编辑拼音及下划线，并把光标恢复到合成前位置（不调用 blur 避免焦点与 IME 失步） */
    const abortJbComposition = useCallback(() => {
        const el = root.current;
        if (!el) return;
        const caretBefore = Math.min(caretAtCompositionStart.current ?? getCaret(), value.length);
        caretAtCompositionStart.current = null;
        updateComposing(false);
        forcedCaret.current = caretBefore;
        forceRebuild.current = true;
        setRebuildTick(n => n + 1);
    }, [getCaret, updateComposing, value.length]);

    useEffect(() => {
        if (!isJbHost()) return;
        return registerJbImeCancel(() => {
            const el = root.current;
            if (!el) return;
            if (!composing.current && document.activeElement !== el) return;
            if (!composing.current && serialize(el) === value) return;
            abortJbComposition();
        });
    }, [abortJbComposition, value]);

    const handleInput = (e: React.FormEvent<HTMLDivElement>) => {
        const ie = e.nativeEvent as InputEvent;
        const inputType = ie.inputType || '';
        const deleting = inputType.startsWith('delete');
        if (!isJbHost()) {
            if (composing.current) return;
            emit(deleting);
            return;
        }
        // JetBrains JCEF 兜底：以原生事件实时合成态为准，避免 compositionend 缺失导致卡死
        if (eventIsComposing(e)) {
            updateComposing(true);
            return;
        }
        const wasComposing = composing.current;
        if (wasComposing && inputType === 'deleteCompositionText') {
            abortJbComposition();
            return;
        }
        if (wasComposing) {
            caretAtCompositionStart.current = null;
            updateComposing(false);
            forceRebuild.current = true;
            if (root.current && serialize(root.current) === value) setRebuildTick(n => n + 1);
        }
        emit(deleting, wasComposing);
    };

    const cancelJbComposition = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!isJbHost()) return false;
        if (e.key !== 'Escape' && e.code !== 'Escape') return false;
        if (!composing.current && !eventIsComposing(e)) return false;
        setTimeout(() => abortJbComposition(), 0);
        return true;
    };

    /** 按纯文本模型在当前选区插入换行：绕开 Chromium execCommand('insertText', '\n') 自动补裸 <br> 导致底部多出空行的问题 */
    const insertNewline = () => {
        const { start, end } = getSelection();
        const cur = getText();
        const next = cur.slice(0, start) + '\n' + cur.slice(end);
        const caret = start + 1;
        forcedCaret.current = caret;
        onChange(next, caret, false, 'op');
        if (caret === next.length) {
            requestAnimationFrame(() => {
                if (root.current) root.current.scrollTop = root.current.scrollHeight;
            });
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        // JCEF 兜底：若此前漏发 compositionend 导致 composing 卡在 true，但当前非 Escape 的原生按键已非合成态，
        // 先复位合成态并同步已上屏的 DOM 文本，再交由上层处理（如 Enter 发送 / Cmd+Z 撤销）
        if (
            isJbHost() &&
            composing.current &&
            e.key !== 'Escape' &&
            e.code !== 'Escape' &&
            !eventIsComposing(e)
        ) {
            caretAtCompositionStart.current = null;
            updateComposing(false);
            if (root.current && serialize(root.current) !== value) {
                emit(false, true);
            }
        }
        onKeyDown?.(e);
        if (e.defaultPrevented) return;
        if (cancelJbComposition(e)) return;
        if (isJbHost() ? eventIsComposing(e) : (composing.current || e.nativeEvent.isComposing)) {
            return;
        }
        // 换行统一按纯文本模型插入 \n，避免浏览器默认 insertParagraph 包 div 或 execCommand 额外塞裸 <br>
        if (e.key === 'Enter') {
            e.preventDefault();
            insertNewline();
            return;
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed) {
                // Ctrl+A 全选删除：走纯文本模型清空，绕开 Chromium 留下空标签外壳的 bug
                const r = getSelection();
                if (value && r.start === 0 && r.end === value.length) {
                    e.preventDefault();
                    forcedCaret.current = 0;
                    onChange('', 0, true, 'op');
                    return;
                }
                return;
            }
            // 光标紧贴标签或删除两标签间唯一的单个字符：按全文模型删除，避免 Chromium 原生删节点/塞 <br>
            const target = deleteTarget(e.key);
            if (!target) return;
            e.preventDefault();
            forcedCaret.current = target.start;
            onChange(value.slice(0, target.start) + value.slice(target.end), target.start, true, 'op');
        }
    };

    // 复制/剪切：按全文逻辑文本写入剪贴板，使芯片复制出来仍是 `@path` / `/skill`
    const handleCopyOrCut = (e: React.ClipboardEvent<HTMLDivElement>, cut: boolean) => {
        const { start, end } = getSelection();
        if (start === end) return;
        const cur = getText();
        e.preventDefault();
        e.clipboardData.setData('text/plain', cur.slice(start, end));
        if (cut) {
            forcedCaret.current = start;
            onChange(cur.slice(0, start) + cur.slice(end), start, true, 'op');
        }
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
        onPaste?.(e);
        if (e.defaultPrevented) return;
        e.preventDefault();
        const text = e.clipboardData.getData('text/plain');
        if (!text) return;
        const { start, end } = getSelection();
        const cur = getText();
        const next = cur.slice(0, start) + text + cur.slice(end);
        const caret = start + text.length;
        forcedCaret.current = caret;
        onChange(next, caret, false, 'op');
    };

    // 标签内容按当前 parse 结果与 slot 顺序对应（重建后二者一致）
    const tokens = parse(value).filter(s => s.type === 'token') as Extract<EditorSegment, { type: 'token' }>[];

    return (
        <>
            <div
                ref={root}
                contentEditable={!disabled}
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                aria-disabled={disabled || undefined}
                data-placeholder={placeholder}
                data-empty={value === '' && !isComposing ? '' : undefined}
                className={className}
                spellCheck={false}
                onInput={handleInput}
                onCompositionStart={() => {
                    caretAtCompositionStart.current = getCaret();
                    updateComposing(true);
                    onCompositionStart?.();
                }}
                onCompositionEnd={e => {
                    if (isJbHost()) {
                        if (!e.data) {
                            abortJbComposition();
                            return;
                        }
                        const wasComposing = composing.current;
                        caretAtCompositionStart.current = null;
                        updateComposing(false);
                        if (wasComposing) {
                            forceRebuild.current = true;
                            if (root.current && serialize(root.current) === value) {
                                setRebuildTick(n => n + 1);
                            }
                        }
                        emit(false, true);
                        return;
                    }
                    caretAtCompositionStart.current = null;
                    updateComposing(false);
                    emit(false, true);
                }}
                onBeforeInput={e => {
                    const ie = e.nativeEvent as InputEvent;
                    if (ie.inputType === 'insertParagraph' || ie.inputType === 'insertLineBreak') {
                        e.preventDefault();
                        insertNewline();
                    }
                }}
                onKeyDown={handleKeyDown}
                onKeyUp={e => {
                    cancelJbComposition(e);
                    onKeyUp?.(e);
                }}
                onClick={onClick}
                onBlur={onBlur}
                onPaste={handlePaste}
                onCopy={e => handleCopyOrCut(e, false)}
                onCut={e => handleCopyOrCut(e, true)}
            />
            {slots.map((s, i) => (tokens[i] ? createPortal(tokens[i].node, s.el, String(s.key)) : null))}
        </>
    );
});
