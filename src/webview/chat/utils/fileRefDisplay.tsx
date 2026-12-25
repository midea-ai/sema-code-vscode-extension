/**
 * @ 文件引用的显示：把 `@path` / `@"path with space"` / `@path:13-17` 渲染成「文件图标 + 文件名」芯片，
 * 输入框（mention span）与用户气泡共用。只影响显示，发给 core 的文本仍是原始 `@...` 字面量。
 */
import React from 'react';
import { getFileIconHtml } from '../components/ui/FileIcon';

/** 与 core util/fileReference 的解析正则一致：@ 前须为行首或边界字符，引用体为双引号串或连续非边界字符 */
const BOUNDARY = '\\s。，、；：！？"\'「」『』（）《》〈〉【】,;!?';
const AT_BOUNDARY = new RegExp(`[${BOUNDARY}]`);
export const FILE_REF_RE = new RegExp(`(?:^|(?<=[${BOUNDARY}]))@(?:"([^"]+)"|([^${BOUNDARY}]+))`, 'g');

/** 生成引用文本：路径含空白/标点或双引号时用双引号包裹（与 core 及 FILE_REF_RE 对齐），可选带行号区间 */
export function formatFileRef(path: string, startLine?: number, endLine?: number): string {
    const range = startLine !== undefined ? `:${startLine}-${endLine ?? startLine}` : '';
    const body = path + range;
    return AT_BOUNDARY.test(path) || path.includes('"')
        ? `@"${body.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
        : `@${body}`;
}

export interface RefSegment {
    type: 'ref';
    /** 原始字面量（含 @ 与引号） */
    raw: string;
    /** 去掉行号后缀的路径 */
    path: string;
    line?: number;
    endLine?: number;
    isDirectory: boolean;
}
export type TextSegment = { type: 'text'; text: string };
export type Segment = TextSegment | RefSegment;

/** 解析引用体的行号后缀：`a.ts:13` / `a.ts:13-17`；解析不出行号时整个当作路径（与 core 一致） */
function parseRef(body: string): Pick<RefSegment, 'path' | 'line' | 'endLine'> {
    const m = body.match(/^(.+):(\d+)(?:-(\d+))?$/);
    if (!m) return { path: body };
    const line = Math.max(1, parseInt(m[2], 10));
    return { path: m[1], line, endLine: m[3] ? Math.max(line, parseInt(m[3], 10)) : undefined };
}

/**
 * 把文本切成普通段与引用段（无引用时返回单个普通段；空文本返回空数组）。
 * typingAt（输入框用）：@ 选择器正打开的那个引用的 @ 偏移，该引用视为"正在输入"保持为普通文本，
 * 避免刚敲到 `@sr` 就被换成芯片导致 query 无法继续编辑。
 */
export function splitFileRefs(text: string, typingAt: number | null = null): Segment[] {
    const out: Segment[] = [];
    let last = 0;
    for (const m of text.matchAll(FILE_REF_RE)) {
        const idx = m.index!;
        if (idx === typingAt) continue;
        if (idx > last) out.push({ type: 'text', text: text.slice(last, idx) });
        const body = m[1] ?? m[2]!;
        out.push({ type: 'ref', raw: m[0], ...parseRef(body), isDirectory: /[\\/]$/.test(body) });
        last = idx + m[0].length;
    }
    if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
    return out;
}

/** 存在性确认用的路径键：去掉尾部分隔符 */
export const refStatPath = (path: string) => path.replace(/[\\/]+$/, '') || path;

/** 文本里所有引用的路径键（去重） */
export function refPaths(text: string, typingAt: number | null = null): string[] {
    const out = new Set<string>();
    for (const s of splitFileRefs(text, typingAt)) if (s.type === 'ref') out.add(refStatPath(s.path));
    return [...out];
}

/** 芯片上显示的名字：basename（目录靠图标区分，名字不再加尾 /），带行号时追加 `:13-17` */
export function refLabel(path: string, line?: number, endLine?: number): string {
    const trimmed = path.replace(/[\\/]+$/, '');
    const base = trimmed.split(/[\\/]/).pop() || path;
    return line ? `${base}:${line}${endLine ? `-${endLine}` : ''}` : base;
}

/** 文件高亮统一图标尺寸（px）：.file-ref-icon 的盒子大小，SkillLabel 的图标也取这个值 */
export const FILE_LABEL_ICON = 15;

/** 芯片图标的 svg 与类名（尺寸 / 放大规则由 .file-ref-icon-file / -folder 给出，同 webui FileIcon：文件放大 1.35，目录不放大） */
function refIcon(path: string, isDirectory: boolean) {
    const { svg, color } = getFileIconHtml(path.split(/[\\/]/).pop() || path, isDirectory);
    return { svg, color, className: `file-icon file-ref-icon ${isDirectory ? 'file-ref-icon-folder' : 'file-ref-icon-file'}` };
}

/**
 * 文件高亮的统一外形（React 版）：图标 + 名字（无底色），类名 .file-ref-chip / .file-ref-icon / .file-ref-name，
 * 尺寸、间距、对齐全部由 input.css 的这组规则给出；四处（输入框 mention、用户气泡、@ 文件面板、Markdown 引用）都走这里，
 * 只有名字内容与颜色由调用方决定。
 * typeColor：图标按文件类型上色（@ 面板、Markdown 引用）；否则跟随文字色（输入框 mention、用户气泡芯片）。
 * plain：名字用正常字重（面板列表里每行都是文件，加粗反而突兀）。
 * 不用 FileIcon 组件是为了避开其内联的 scale(1.1)+contrast 滤镜，与 HTML 字符串版结构完全一致。
 */
export function FileLabel({ path, isDirectory = false, label, typeColor = true, plain, inertLabel = false, className, title, onMouseDown, onClick }: {
    path: string; isDirectory?: boolean; label: React.ReactNode; typeColor?: boolean; plain?: boolean; inertLabel?: boolean; className?: string; title?: string;
    onMouseDown?: React.MouseEventHandler; onClick?: React.MouseEventHandler;
}) {
    const icon = refIcon(path, isDirectory);
    const useAttr = inertLabel && typeof label === 'string';
    return (
        <span className={`file-ref-chip${plain ? ' plain' : ''}${className ? ' ' + className : ''}`} title={title} onMouseDown={onMouseDown} onClick={onClick}>
            <span className={icon.className} style={typeColor ? { color: icon.color } : undefined} dangerouslySetInnerHTML={{ __html: icon.svg }} />
            <span className="file-ref-name" data-label={useAttr ? label : undefined}>{useAttr ? null : label}</span>
        </span>
    );
}

/**
 * @ 引用芯片（用户气泡用）：名字只显示 basename；有 onOpen 时可点击。
 * 图标与文字统一用链接高亮色（同 webui FileRefChip 与输入框 mention），不按文件类型上色；
 * 正文 Markdown 引用与 @ 面板的图标仍保持文件类型色。
 */
export function FileRefChip({ seg, onOpen, inertLabel = false }: { seg: RefSegment; onOpen?: (seg: RefSegment) => void; inertLabel?: boolean }) {
    return (
        <FileLabel path={seg.path} isDirectory={seg.isDirectory} label={refLabel(seg.path, seg.line, seg.endLine)}
            typeColor={false} inertLabel={inertLabel} title={seg.path} className={onOpen ? 'clickable' : undefined}
            onMouseDown={onOpen ? e => { e.preventDefault(); e.stopPropagation(); } : undefined}
            onClick={onOpen ? e => { e.stopPropagation(); onOpen(seg); } : undefined} />
    );
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 文件图标（HTML 字符串版）：只有图标、没有名字，给「链接文字自己当标签」的场景用（如 file:// 链接） */
export function buildFileIconHtml(path: string, isDirectory = false, typeColor = true): string {
    const icon = refIcon(path, isDirectory);
    const style = typeColor ? ` style="color:${icon.color}"` : '';
    return `<span class="${icon.className}"${style}>${icon.svg}</span>`;
}

/**
 * 文件高亮的统一外形（HTML 字符串版，给非 React DOM 用：输入框 mention span、Markdown 验证后的文件链接）。
 * 结构与类名与 FileLabel 完全一致；label 已转义。
 */
export function buildFileLabelHtml(path: string, isDirectory: boolean, label: string, typeColor: boolean): string {
    return `<span class="file-ref-chip">${buildFileIconHtml(path, isDirectory, typeColor)}<span class="file-ref-name">${escapeHtml(label)}</span></span>`;
}
