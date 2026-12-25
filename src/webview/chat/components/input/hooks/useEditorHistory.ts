import { useRef } from 'react';

/** 编辑器的一帧完整有效状态：RefEditor 纯文本驱动，只需 text + caret 即可无损恢复 */
export interface EditorSnapshot {
    text: string;
    caret: number;
}

// 连续打字合并进同一帧的时间窗；超过则视为新的一段，落独立帧
const COALESCE_MS = 500;
// 撤销栈上限，超出丢最旧，避免长会话内存无界
const MAX_STACK = 200;

/**
 * 自建撤销/重做栈（指针式单栈）。
 *
 * 为什么不用浏览器原生 contentEditable undo：RefEditor 会在外部改值或芯片变化时重建 DOM，
 * 会打断 Chromium 原生撤销栈。这里把全部有效状态收敛成 { text, caret }，撤销时回填纯文本与光标，
 * 芯片自动派生，跨平台行为一致。
 */
export function useEditorHistory() {
    const stackRef = useRef<EditorSnapshot[]>([]);
    // 当前所见帧在 stack 中的下标
    const indexRef = useRef<number>(-1);
    const lastKindRef = useRef<'type' | 'op' | null>(null);
    const lastTimeRef = useRef<number>(0);

    const clone = (snap: EditorSnapshot): EditorSnapshot => ({
        text: snap.text,
        caret: snap.caret
    });

    // 设基线：挂载 / 发送清空 / setText 回填时调用，清空整段历史
    const reset = (snap: EditorSnapshot) => {
        stackRef.current = [clone(snap)];
        indexRef.current = 0;
        lastKindRef.current = null;
        lastTimeRef.current = 0;
    };

    const commit = (snap: EditorSnapshot, kind: 'type' | 'op') => {
        const now = Date.now();
        const idx = indexRef.current;
        // 与栈顶内容一致则跳过，避免无变化的重复落帧
        const top = idx >= 0 ? stackRef.current[idx] : null;
        if (top && top.text === snap.text && top.caret === snap.caret) {
            lastTimeRef.current = now;
            return;
        }

        const canMerge =
            kind === 'type' &&
            lastKindRef.current === 'type' &&
            now - lastTimeRef.current < COALESCE_MS &&
            idx === stackRef.current.length - 1; // 不在 redo 分支中间

        if (canMerge) {
            stackRef.current[idx] = clone(snap); // 替换栈顶，合并连续打字
        } else {
            // 截断 redo 分支后 push 新帧
            const kept = stackRef.current.slice(0, idx + 1);
            kept.push(clone(snap));
            // 超上限丢最旧
            const overflow = kept.length - MAX_STACK;
            stackRef.current = overflow > 0 ? kept.slice(overflow) : kept;
            indexRef.current = stackRef.current.length - 1;
        }
        lastKindRef.current = kind;
        lastTimeRef.current = now;
    };

    /**
     * 补全提交（@ 选文件 / / 选命令）：把触发补全过程中产生的 `@query` / `/cmd` 中间打字帧折叠掉，
     * 保留补全前的基线文本 baseSnap（若与栈顶不同），再压入补全结果 nextSnap。
     * 这样按一次 Cmd/Ctrl+Z 会直接撤掉整个刚插入的芯片，不会残留半截 `@` 或 `/`。
     */
    const commitCompletion = (
        baseSnap: EditorSnapshot,
        nextSnap: EditorSnapshot,
        triggerChar: '@' | '/',
        before: string,
        after: string
    ) => {
        const now = Date.now();
        const kept = stackRef.current.slice(0, indexRef.current + 1);
        const minLen = before.length + after.length;
        while (kept.length > 1) {
            const t = kept[kept.length - 1].text;
            if (
                t.length > minLen &&
                t.startsWith(before) &&
                t.endsWith(after) &&
                t[before.length] === triggerChar
            ) {
                kept.pop();
            } else {
                break;
            }
        }
        const top = kept[kept.length - 1];
        if (!top || top.text !== baseSnap.text) {
            kept.push(clone(baseSnap));
        }
        kept.push(clone(nextSnap));
        const overflow = kept.length - MAX_STACK;
        stackRef.current = overflow > 0 ? kept.slice(overflow) : kept;
        indexRef.current = stackRef.current.length - 1;
        lastKindRef.current = 'op';
        lastTimeRef.current = now;
    };

    const undo = (): EditorSnapshot | null => {
        if (indexRef.current <= 0) return null;
        indexRef.current -= 1;
        // 撤销/重做后打断合并，下一次打字另起一帧
        lastKindRef.current = null;
        return clone(stackRef.current[indexRef.current]);
    };

    const redo = (): EditorSnapshot | null => {
        if (indexRef.current >= stackRef.current.length - 1) return null;
        indexRef.current += 1;
        lastKindRef.current = null;
        return clone(stackRef.current[indexRef.current]);
    };

    return { reset, commit, commitCompletion, undo, redo };
}
