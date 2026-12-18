import DOMPurify from 'dompurify';
import katex from 'katex';
import { t } from '../../common/i18n/core';
import { buildFileIconHtml, buildFileLabelHtml } from './fileRefDisplay';

/**
 * 简化的Markdown渲染，只支持：
 * 1. ## 标题加粗
 * 2. ``` 代码块高亮
 * 3. **文本** 加粗
 * 4. `代码` 颜色变化
 */
export function renderMarkdownToHtml(content: string, vscode?: any): string {
  if (!content || content.trim() === '') {
    return '';
  }

  let processedContent = content;
  const codeBlockPlaceholders: string[] = [];
  const inlineCodePlaceholders: string[] = [];
  // 内联代码原文：链接/图片目标被反引号整体包裹时（[text](`a/b.ts`)），要靠它把目标还原成裸地址
  const inlineCodeRaw: string[] = [];
  const imagePlaceholders: string[] = [];
  const urlPlaceholders: string[] = [];
  // 文件图标含 SVG，先用随机占位穿过 DOMPurify，最后恢复由本地静态图标和转义文本构成的 HTML。
  const localLinkHtml: string[] = [];
  const localLinkSalt = Math.random().toString(36).slice(2, 10);
  const localLinkToken = (i: number) => `__FILE_LINK_${localLinkSalt}_${i}__`;
  const mathPlaceholders: string[] = [];
  // 公式占位用纯 ASCII + 随机盐：要让占位串能"穿过" DOMPurify（不会被解析器吞掉），
  // 同时避免和用户原文里的字符串碰撞。\x00 那一套占位走的是 sanitize 之前恢复，公式不行。
  const mathSalt = Math.random().toString(36).slice(2, 10);
  const mathToken = (i: number) => `__KATEX_${mathSalt}_${i}__`;
  // 块级公式的序号：段落组装时要把它识别为块级节点，不包进 <p>
  const blockMathIdx = new Set<number>();

  // 步骤1: 提取代码块
  // 按 CommonMark 取开栏符同一行的 info string 作语言标记（取首个空白前的词，如 ```ts / ```bash title=x），
  // 不维护语言白名单：任何简写（ts/js/py/zsh/diff...）都能识别，不会漏到代码内容里。
  // 围栏必须行首出现，行内的 ```` ```handoff ```` 这类多反引号内联代码不会被误当成代码块
  processedContent = extractFencedCodeBlocks(processedContent, (info, code) => {
    const processedCode = code.replace(/^\n+/, '').replace(/\s+$/, '');
    const lang = info.toLowerCase();
    // handoff 是交接首条输入代码块，不走 hljs 语法高亮（避免未知语言告警），保留工具栏复制按钮
    const langClass = lang === 'handoff'
      ? ' class="nohighlight"'
      : (/^[\w+#.-]+$/.test(lang) ? ` class="language-${escapeHtml(lang)}"` : '');

    const escapedCode = escapeHtml(processedCode);
    // 占位符前后补换行，保证代码块独占一行：段落组装时按块级节点处理，不会被包进 <p>（div 不能嵌在 p 里）
    const placeholder = `\n\x00CODE_BLOCK_${codeBlockPlaceholders.length}\x00\n`;
    // 外层 .code-block-wrap 承载右上角悬浮工具栏（自动换行开关 / 复制），按钮用 data-action 标记，
    // 点击由 AiResponseBlock 事件委托处理；图标走 CSS mask，不必给 DOMPurify 放行 svg
    codeBlockPlaceholders.push(
      `<div class="code-block-wrap">` +
      `<div class="code-block-toolbar">` +
      `<span class="code-block-btn code-block-btn-wrap" data-action="toggle-wrap" title="${escapeHtml(t('chat.code.wrapOff'))}"></span>` +
      `<span class="code-block-btn code-block-btn-copy" data-action="copy-code" title="${escapeHtml(t('common.copy'))}"></span>` +
      `</div>` +
      `<pre class="code-block"><code${langClass}>${escapedCode}</code></pre>` +
      `</div>`
    );
    return placeholder;
  });

  // 步骤2/3: 按反引号数量配对内联代码。未闭合的定界符留在原文中，
  // 不跨行吞掉后续列表项；反斜杠转义的反引号不作为闭合定界符。
  processedContent = extractInlineCode(processedContent, (code) => {
    const placeholder = `\x00INLINE_CODE_${inlineCodePlaceholders.length}\x00`;
    inlineCodePlaceholders.push(createInlineCodeHtml(code, escapeHtml(code), vscode));
    inlineCodeRaw.push(code);
    return placeholder;
  });

  // 步骤3.3: 提取块级公式 $$...$$（必须早于行内 $...$，否则会被抢吃成 ""）
  // 占位符前后补换行，与代码块同理：块级公式独占一行，不包进 <p>
  processedContent = processedContent.replace(/\$\$([\s\S]+?)\$\$/g, (_match, expr) => {
    const i = mathPlaceholders.length;
    blockMathIdx.add(i);
    mathPlaceholders.push(
      `<div class="md-math-block">${katex.renderToString(expr.trim(), {
        displayMode: true,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
      })}</div>`
    );
    return `\n${mathToken(i)}\n`;
  });

  // 步骤3.4: 提取行内公式 $...$
  //   (?<![\\$])  起始 $ 前不是 \ 或 $（避开 \$ 转义、$$ 块级残留）
  //   \$(?!\s)     起始 $ 后不能紧跟空白
  //   ([^\n$]+?)   内容不跨行、不含 $（非贪婪）
  //   (?<!\s)\$    收尾 $ 前不能紧跟空白
  //   (?!\d)       收尾 $ 后不能紧跟数字（避开 "$5,$10 packs" 这种货币误识别）
  processedContent = processedContent.replace(
    /(?<![\\$])\$(?!\s)([^\n$]+?)(?<!\s)\$(?!\d)/g,
    (_match, expr) => {
      const i = mathPlaceholders.length;
      mathPlaceholders.push(
        `<span class="md-math-inline">${katex.renderToString(expr, {
          displayMode: false,
          throwOnError: false,
          strict: 'ignore',
          trust: false,
        })}</span>`
      );
      return mathToken(i);
    }
  );

  // 步骤3.5 / 3.6: 图片、本地 URL 仅在非流式（vscode 已传入）阶段提取并渲染
  // 流式阶段（vscode=undefined）整体跳过，保留原始 markdown 文本，避免：
  //   - partial regex 在打字过程中部分命中导致页面抖动
  //   - 图片无法走 resolveImagePath 解析、退化为 broken icon
  //   - 半截 URL 提前可点
  if (vscode) {
    // 目标整体被内联代码包裹（[text](`/abs/a.ts`)、![alt](`/abs/a.png`)）：不符合 CommonMark，
    // 但模型常这么写。内联代码在步骤 2 已抽成占位符，这里的占位符会让后续链接解析跳过目标，
    // 残留 [text](...) 定界符、路径反而被单独高亮成文件引用。把目标还原成裸地址后再走正常链路。
    // 目标内的空白按 CommonMark 约定写成 %20（createLocalLinkHtml 打开前会解码）。
    processedContent = processedContent.replace(
      /\]\(\s*\x00INLINE_CODE_(\d+)\x00\s*\)/g,
      (_match, idx) => `](${inlineCodeRaw[Number(idx)].replace(/\s/g, '%20')})`
    );

    // 原始 <img> 标签占位 - 收编到与 markdown 图片同一套渲染逻辑，统一点击跳转
    // 必须早于 ![]() 处理（markdown 语法不会写出 <img>，先后顺序无歧义）
    processedContent = processedContent.replace(/<img\b[^>]*?>/gi, (match) => {
      const srcMatch = match.match(/\bsrc=["']([^"']+)["']/i);
      if (!srcMatch) return match;
      const altMatch = match.match(/\balt=["']([^"']*)["']/i);
      const placeholder = `\x00IMG_${imagePlaceholders.length}\x00`;
      imagePlaceholders.push(createImageHtml(srcMatch[1].trim(), altMatch?.[1] ?? '', vscode, match));
      return placeholder;
    });

    // 图片占位 - ![alt](path) 语法，路径分本地/远程两支处理
    processedContent = processedContent.replace(/!\[([^\]]*)\]\(([^)\s]+?)\)/g, (match, alt, src) => {
      const placeholder = `\x00IMG_${imagePlaceholders.length}\x00`;
      imagePlaceholders.push(createImageHtml(src.trim(), alt, vscode, match));
      return placeholder;
    });

    // markdown 链接占位：共用扫描器识别 URL / 本地路径，支持文字里的嵌套方括号及反斜杠转义。
    // 必须晚于图片提取；目标地址仍沿用 scheme 白名单及本地路径规则。
    // "显示文本≠真实目标"的欺骗风险由两层缓解：title 悬停展示完整 URL；
    // http(s) 经 openExternal 打开时受 VS Code Trusted Domains 弹窗兜底。
    let linkedContent = '';
    let linkEnd = 0;
    for (const link of parseMarkdownLinks(processedContent)) {
      linkedContent += processedContent.slice(linkEnd, link.start);
      linkedContent += `\x00URL_${urlPlaceholders.length}\x00`;
      if (link.kind === 'url' && /^file:\/\//i.test(link.target)) {
        // file:// 绝对路径不是网页：只把前置图标换成文件类型图标，文字 / title / 点击都沿用网页链接。
        // 点击交给系统默认程序（与工作区外的链接一致），#L261 片段不会被忽略它的系统程序用上。
        // 图标是 SVG，DOMPurify 会剥掉，与本地文件链接一样借占位符绕过。
        const safeUrl = escapeHtml(link.target);
        const fileName = link.target.replace(/[?#].*$/, '').split('/').pop() || '';
        localLinkHtml.push(
          `<a class="md-url-link md-file-url-link" data-url="${safeUrl}" title="${safeUrl}">${buildFileIconHtml(fileName)}${escapeHtml(link.text)}</a>`
        );
        urlPlaceholders.push(localLinkToken(localLinkHtml.length - 1));
      } else if (link.kind === 'url') {
        const safeUrl = escapeHtml(link.target);
        urlPlaceholders.push(
          `<a class="md-url-link" data-url="${safeUrl}" title="${safeUrl}">${createLinkIconHtml(link.target)}${escapeHtml(link.text)}</a>`
        );
      } else {
        // Markdown 显式文件链接直接显示并可点击；是否存在留给打开文件的宿主逻辑处理。
        const i = localLinkHtml.length;
        localLinkHtml.push(createLocalLinkHtml(link.text, link.target));
        urlPlaceholders.push(localLinkToken(i));
      }
      linkEnd = link.end;
    }
    processedContent = linkedContent + processedContent.slice(linkEnd);

    // 裸 URL 占位 - 任意 host 的 http(s) 地址（本机 / 局域网 / 公网）及 GFM 风格的 www. 无 scheme 写法，
    // 去向由扩展端 openExternal 分流：私网地址在 VS Code 内置 Simple Browser 打开，其余系统浏览器。
    // 负向回顾排除 `](url)` 形式（markdown link 已在上一步提取，这里兜住文本含 ] 等未命中的残留）；
    // www. 分支额外要求前面不是单词字符 / . / / / @ / -，避免命中 foo.www.bar、user@www.x 等片段。
    // 字符类用排除法：空白、HTML/markdown 定界符、`*`（加粗闭合标记，如 **http://x/**）、
    // 占位符 \x00，以及 CJK 区段（U+3000-303F 中文标点、U+4E00-9FFF 汉字、U+FF00-FFEF 全角标点），
    // 兜住"打开http://localhost:3000查看"这类 URL 与中文无空格相连的写法，与 webui linkifyLocalUrls 一致。
    // \u{...} 写法需要 u 标志
    processedContent = processedContent.replace(
      /(?<!\]\()(?:https?:\/\/|(?<![\w./@-])www\.)[^\s<>"'`)\]*\x00\u{3000}-\u{303f}\u{4e00}-\u{9fff}\u{ff00}-\u{ffef}]+/giu,
      (match) => {
        let text = match;
        let trailing = '';
        const trailMatch = text.match(/[.,;:!?]+$/);
        if (trailMatch) {
          trailing = trailMatch[0];
          text = text.slice(0, -trailing.length);
        }
        // 显示原文，跳转用补全 scheme 后的地址（www. 写法补 http://）
        const url = toHttpUrl(text);
        const safeUrl = escapeHtml(url);
        const placeholder = `\x00URL_${urlPlaceholders.length}\x00`;
        urlPlaceholders.push(`<a class="md-url-link" data-url="${safeUrl}" title="${safeUrl}">${createLinkIconHtml(url)}${escapeHtml(text)}</a>`);
        return placeholder + trailing;
      }
    );
  }

  // 步骤3.7: 引用块处理 - 连续的 "> " 行合并为 <blockquote>
  // 行级纯文本变换，不依赖 vscode，流式阶段可安全执行（整行匹配，无 partial regex 抖动）。
  // 须早于表格处理：引用行若含 |，先被包进 blockquote，避免被表格扫描误收
  processedContent = processBlockquoteMarkdown(processedContent);

  // 步骤3.8: 无序列表处理 - 连续的 "- " 行合并为 <ul>
  // 只支持 "-" 符号，按缩进嵌套；有序列表/任务列表不处理，稳定性优先
  processedContent = processListMarkdown(processedContent);

  // 步骤4: 表格处理
  processedContent = processTableMarkdown(processedContent);

  // 步骤5: 标题处理 - 渲染为块级的 .md-heading，上下间距交给 CSS margin，不再用空行撑
  processedContent = processedContent.replace(/^#{1,6}\s+(.*)$/gm, (match, title) => {
    return `<strong class="md-heading">${title}</strong>`;
  });

  // 步骤6: 粗体处理
  processedContent = processedContent.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');

  // 步骤7: 段落组装 - 按空行分段包成 <p>，段内单个换行保留为 <br>；
  // 列表/表格/引用/标题/代码块/图片/块级公式这些独占一行的块级节点不进 <p>，直接作为兄弟节点输出。
  // 空行只决定分段、不再渲染成整行空白，块与段落的间距统一由 CSS margin 给（与 webui 的 Markdown 块模型一致）
  const blockMathLineRe = new RegExp(`^__KATEX_${mathSalt}_(\\d+)__$`);
  processedContent = buildParagraphs(processedContent, line =>
    BLOCK_LINE_RE.test(line) || blockMathIdx.has(Number(line.match(blockMathLineRe)?.[1] ?? -1))
  );

  // 步骤8: 恢复内联代码
  inlineCodePlaceholders.forEach((inlineCode, index) => {
    const placeholder = `\x00INLINE_CODE_${index}\x00`;
    processedContent = processedContent.split(placeholder).join(inlineCode);
  });

  // 步骤8.5: 恢复图片占位
  imagePlaceholders.forEach((img, index) => {
    const placeholder = `\x00IMG_${index}\x00`;
    processedContent = processedContent.split(placeholder).join(img);
  });

  // 步骤8.6: 恢复 URL 占位
  urlPlaceholders.forEach((url, index) => {
    const placeholder = `\x00URL_${index}\x00`;
    processedContent = processedContent.split(placeholder).join(url);
  });

  // 步骤9: 恢复代码块
  codeBlockPlaceholders.forEach((codeBlock, index) => {
    const placeholder = `\x00CODE_BLOCK_${index}\x00`;
    processedContent = processedContent.split(placeholder).join(codeBlock);
  });

  // 步骤10: DOMPurify最终消毒，防止XSS
  processedContent = DOMPurify.sanitize(processedContent, {
    ALLOWED_TAGS: ['p', 'strong', 'br', 'pre', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'a', 'blockquote', 'div', 'span', 'ul', 'li'],
    ALLOWED_ATTR: [
      'class', 'data-temp-id', 'data-file-path', 'data-line-info', 'data-action',
      'src', 'alt', 'data-img-path', 'data-img-url', 'data-img-temp-id', 'data-md-original',
      'data-url', 'title'
    ],
  });

  localLinkHtml.forEach((html, i) => {
    processedContent = processedContent.split(localLinkToken(i)).join(html);
  });

  // 步骤11: 恢复公式占位
  // KaTeX 输出含大量 span/style 和 MathML，加进 DOMPurify 白名单会显著扩大攻击面，
  // 因此让 KaTeX HTML 绕过 sanitize 直接注入。KaTeX 自身已用 trust:false 关掉 \href 等危险命令。
  mathPlaceholders.forEach((html, i) => {
    processedContent = processedContent.split(mathToken(i)).join(html);
  });

  return processedContent;
}

/** 独占一行的块级节点：列表 / 表格 / 引用 / 标题 / 代码块占位 / 图片占位（块级公式占位带随机盐，单独判断） */
const BLOCK_LINE_RE = /^(?:<(ul|table|blockquote)\b[\s\S]*<\/\1>|<strong class="md-heading">[\s\S]*<\/strong>|\x00CODE_BLOCK_\d+\x00|\x00IMG_\d+\x00)$/;

/**
 * 段落组装：按空行切段，每段包成 <p>，段内单个换行渲染为 <br>；
 * isBlockLine 判定为块级节点的行不进 <p>，原样作为兄弟节点输出。
 * 图片占位只有独占一行时才按块级处理，夹在文字或列表项中的图片保留在原位（img 可合法嵌在 p / li 里）
 */
function buildParagraphs(content: string, isBlockLine: (line: string) => boolean): string {
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length > 0) {
      out.push(`<p>${para.join('<br>')}</p>`);
      para = [];
    }
  };
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    if (!line) {
      flush();
    } else if (isBlockLine(line)) {
      flush();
      out.push(line);
    } else {
      para.push(raw);
    }
  }
  flush();
  return out.join('');
}

/**
 * 处理Markdown引用块 - 连续的 "> " 行合并为一个 <blockquote>
 * 引用内的粗体/内联代码占位符由后续步骤统一处理；多行内容用 <br> 连接。
 * 行首允许最多 3 个空格缩进（CommonMark 约定），"> " 后的空格可省略
 */
function processBlockquoteMarkdown(content: string): string {
  const lines = content.split('\n');
  const result: string[] = [];
  let quoteLines: string[] = [];

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    result.push(`<blockquote class="md-blockquote">${quoteLines.join('<br>')}</blockquote>`);
    quoteLines = [];
  };

  for (const line of lines) {
    // (?!>) 排除 >>、>>> 开头（嵌套引用不支持，避免误伤 Python REPL 提示符等）
    const match = line.match(/^\s{0,3}>(?!>)\s?(.*)$/);
    if (match) {
      quoteLines.push(match[1]);
    } else {
      flushQuote();
      result.push(line);
    }
  }
  flushQuote();

  return result.join('\n');
}

interface ListItem {
  text: string;
  children: ListItem[];
}

function renderListItems(items: ListItem[]): string {
  const lis = items.map(item =>
    `<li>${item.text}${item.children.length > 0 ? renderListItems(item.children) : ''}</li>`
  );
  return `<ul class="md-list">${lis.join('')}</ul>`;
}

/**
 * 处理Markdown无序列表 - 连续的 "- " 行合并为 <ul>，按缩进生成嵌套
 * 列表首行允许最多 3 个空格缩进（更深的视为缩进文本，不开列表）；"-" 后必须有空格，避开 "--flag" / "-1" 等写法。
 * 嵌套规则：比当前层缩进多 2 格及以上为子级，缩进回退则回到对应的外层，其余视为同级。
 * 空行、续行等非列表行一律结束当前列表，不支持多段落列表项，稳定性优先。
 * 列表项内的粗体/内联代码/链接占位符由后续步骤统一处理。
 */
function processListMarkdown(content: string): string {
  const lines = content.split('\n');
  const result: string[] = [];
  let roots: ListItem[] = [];
  // 当前打开的各层：indent 为该层列表项的缩进，items 为该层的列表项数组
  let levels: { indent: number; items: ListItem[] }[] = [];

  const flushList = () => {
    if (roots.length === 0) return;
    result.push(renderListItems(roots));
    roots = [];
    levels = [];
  };

  for (const line of lines) {
    const match = line.match(/^([ \t]*)-\s+(\S.*)$/);
    const indent = match ? match[1].replace(/\t/g, '    ').length : 0;
    if (!match || (levels.length === 0 && indent > 3)) {
      flushList();
      result.push(line);
      continue;
    }

    const item: ListItem = { text: match[2], children: [] };
    if (levels.length === 0) {
      levels.push({ indent, items: roots });
    } else {
      while (levels.length > 1 && indent < levels[levels.length - 1].indent) {
        levels.pop();
      }
      const current = levels[levels.length - 1];
      if (indent >= current.indent + 2) {
        const parent = current.items[current.items.length - 1];
        levels.push({ indent, items: parent.children });
      }
    }
    levels[levels.length - 1].items.push(item);
  }
  flushList();

  return result.join('\n');
}

/**
 * 处理Markdown表格
 */
function processTableMarkdown(content: string): string {
  const lines = content.split('\n');
  const result: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 检查是否是表格的开始（包含 | 且下一行是分隔行）
    if (isTableRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      // 找到表格的所有行
      const tableLines: string[] = [line];
      let j = i + 1;

      while (j < lines.length && (isTableRow(lines[j]) || isTableSeparator(lines[j]))) {
        tableLines.push(lines[j]);
        j++;
      }

      // 转换表格为HTML
      const tableHtml = convertTableToHtml(tableLines);
      result.push(tableHtml);
      i = j;
    } else {
      result.push(line);
      i++;
    }
  }

  return result.join('\n');
}

/**
 * 检查是否是表格行（包含 |）
 */
function isTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.includes('|') && !isTableSeparator(line);
}

/**
 * 检查是否是表格分隔行（如 |------|------|）
 */
function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  // 分隔行只包含 |、-、: 和空格
  return /^\|?[\s\-:|]+\|?$/.test(trimmed) && trimmed.includes('-');
}

/**
 * 将表格行转换为HTML
 */
function convertTableToHtml(tableLines: string[]): string {
  const rows: string[][] = [];

  for (const line of tableLines) {
    if (isTableSeparator(line)) {
      continue; // 跳过分隔行
    }

    // 解析单元格
    const cells = parseTableRow(line);
    if (cells.length > 0) {
      rows.push(cells);
    }
  }

  if (rows.length === 0) {
    return '';
  }

  // 生成HTML表格
  let html = '<table class="markdown-table">';

  // 第一行作为表头
  if (rows.length > 0) {
    html += '<thead><tr>';
    for (const cell of rows[0]) {
      html += `<th>${cell}</th>`;
    }
    html += '</tr></thead>';
  }

  // 剩余行作为表体
  if (rows.length > 1) {
    html += '<tbody>';
    for (let i = 1; i < rows.length; i++) {
      html += '<tr>';
      for (const cell of rows[i]) {
        html += `<td>${cell}</td>`;
      }
      html += '</tr>';
    }
    html += '</tbody>';
  }

  html += '</table>';
  return html;
}

/**
 * 解析表格行，提取单元格内容
 */
function parseTableRow(line: string): string[] {
  let trimmed = line.trim();

  // 移除首尾的 |
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|')) {
    trimmed = trimmed.slice(0, -1);
  }

  // 按 | 分割并清理每个单元格
  const cells = trimmed.split('|').map(cell => cell.trim());
  return cells;
}

/**
 * HTML 转义：字符替换，避免每次调用都创建 DOM 节点。
 * 比 textContent → innerHTML 多转义了引号，属性值里同样安全，文本上下文渲染结果一致。
 */
const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => HTML_ESCAPE_MAP[ch]);
}

/**
 * 逐行提取围栏代码块（CommonMark 围栏规则）：
 * - 开栏符：行首最多 3 个空格缩进 + 不少于 3 个反引号，同行剩余部分为 info string（不能含反引号）；
 *   取首个空白前的词作语言标记（如 ```ts / ```bash title=x）。
 * - 闭合围栏：行首最多 3 个空格缩进 + 不少于开栏符长度的反引号，其后只允许空白。
 * 行内出现的 ``` 不是围栏，交给后续内联代码处理（避免 ```` ```handoff ```` 这类内联代码被误切成代码块）；
 * 未闭合的围栏（流式输出尚未收到闭合围栏）保持原文不动。
 */
function extractFencedCodeBlocks(content: string, replaceBlock: (lang: string, code: string) => string): string {
  const lines = content.split('\n');
  const result: string[] = [];
  const openRe = /^ {0,3}(`{3,})([^`]*)$/;
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(openRe);
    if (!open) {
      result.push(lines[i]);
      continue;
    }
    const fenceLength = open[1].length;
    const closeRe = new RegExp(`^ {0,3}\`{${fenceLength},}[ \\t]*$`);
    let end = i + 1;
    while (end < lines.length && !closeRe.test(lines[end])) end++;
    if (end >= lines.length) {
      result.push(lines[i]);
      continue;
    }
    const info = open[2].trim().split(/\s+/)[0] ?? '';
    result.push(replaceBlock(info, lines.slice(i + 1, end).join('\n')));
    i = end;
  }
  return result.join('\n');
}

/** 只在当前行内寻找同长度的闭合反引号，避免未闭合片段吞掉后续 Markdown 块。 */
function extractInlineCode(content: string, replaceCode: (code: string) => string): string {
  return content.split('\n').map(line => {
    let result = '';
    let i = 0;
    while (i < line.length) {
      if (line[i] === '\\' && line[i + 1] === '`') {
        result += line.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (line[i] !== '`') {
        result += line[i++];
        continue;
      }

      let openerEnd = i;
      while (line[openerEnd] === '`') openerEnd++;
      const delimiterLength = openerEnd - i;
      let close = openerEnd;
      while (close < line.length) {
        if (line[close] === '\\' && line[close + 1] === '`') {
          close += 2;
          continue;
        }
        if (line[close] !== '`') {
          close++;
          continue;
        }
        let closeEnd = close;
        while (line[closeEnd] === '`') closeEnd++;
        if (closeEnd - close === delimiterLength) break;
        close = closeEnd;
      }
      if (close >= line.length || close === openerEnd) {
        result += line.slice(i, openerEnd);
        i = openerEnd;
        continue;
      }
      let code = line.slice(openerEnd, close);
      // CommonMark：首尾各有一个空格且内容不全是空格时，两端各去掉一个空格
      // （`` ```` ```handoff ```` `` 这类用更多反引号包裹的内联代码书写习惯）
      if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
        code = code.slice(1, -1);
      }
      result += replaceCode(code.replace(/\\`/g, '`'));
      i = close + delimiterLength;
    }
    return result;
  }).join('\n');
}

/**
 * 创建内联代码HTML，如果是文件路径格式则添加点击事件；反引号内的 http(s) 地址渲染为可点链接
 */
function createInlineCodeHtml(originalCode: string, escapedCode: string, vscode?: any): string {
  // 反引号内的 URL（模型常写成 `http://localhost:3000`，也含 `www.x.com` 写法）：与裸 URL 同一套 md-url-link 渲染与点击/跳转逻辑，
  // 样式完全一致不再保留代码底色。内联代码在步骤 2/3 已整体抽走，步骤 3.6 的裸 URL 识别看不到它，需在此单独处理。
  // 与裸 URL 一样仅在非流式（vscode 已传入）阶段生效，流式阶段保持纯内联代码
  if (vscode && /^(?:https?:\/\/|www\.)\S+$/i.test(originalCode)) {
    const url = toHttpUrl(originalCode);
    const safeUrl = escapeHtml(url);
    return `<a class="md-url-link" data-url="${safeUrl}" title="${safeUrl}">${createLinkIconHtml(url)}${escapedCode}</a>`;
  }

  // 仅在 vscode 可用（非流式）时检测并发起文件路径校验；流式阶段一律按纯内联代码渲染，等结束后再走完整逻辑
  if (vscode && isPotentialFilePath(originalCode)) {
    const { filePath, lineInfo } = parseFilePath(originalCode);
    const randomStr = Array.from(crypto.getRandomValues(new Uint8Array(5)), b => b.toString(36)).join('').slice(0, 9);
    const tempId = `file-check-${Date.now()}-${randomStr}`;

    setTimeout(() => {
      vscode.postMessage({
        type: 'verifyFilePath',
        filePath: filePath,
        tempId: tempId,
        originalCode: originalCode,
        lineInfo: lineInfo
      });
    }, 0);

    return `<code class="inline-code" data-temp-id="${tempId}" data-file-path="${escapeHtml(filePath)}" ${lineInfo ? `data-line-info="${escapeHtml(lineInfo)}"` : ''}>${escapedCode}</code>`;
  }

  return `<code class="inline-code">${escapedCode}</code>`;
}

/**
 * 补全 scheme：www. 无 scheme 写法补 http://（与 GFM 自动链接的处理一致），其余原样返回
 */
function toHttpUrl(raw: string): string {
  return /^www\./i.test(raw) ? `http://${raw}` : raw;
}

/**
 * 链接前的站点图标：
 * - 本机 / 局域网 / 非 https：CSS mask 地球图标（span，不依赖外部资源）
 * - 外网 https：直接引用站点 /favicon.ico（CSP 已放行 https: 图片），加载失败由 AiResponseBlock
 *   的 error 捕获监听替换为地球图标
 */
function createLinkIconHtml(url: string): string {
  const globe = '<span class="md-link-icon md-link-globe"></span>';
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || isPrivateHost(u.hostname)) return globe;
    return `<img class="md-link-icon md-link-favicon" src="${escapeHtml(u.origin)}/favicon.ico" alt="" />`;
  } catch {
    return globe;
  }
}

function isPrivateHost(h: string): boolean {
  return h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '[::1]' || h === '::1'
    || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')
    || /^10\.\d+\.\d+\.\d+$/.test(h) || /^192\.168\.\d+\.\d+$/.test(h) || /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h);
}

/**
 * 创建本地路径链接 HTML - [text](wiki/foo.md) 等无 scheme 路径。
 * 显式链接不校验存在性，直接显示文件类型色图标与主题链接色文字；点击交给宿主打开文件。
 */
function createLocalLinkHtml(text: string, path: string): string {
  // 模型按 CommonMark 把空格写成 %20（my%20notes.md），打开前还原路径；非法编码保持原样。
  let decoded = path;
  try { decoded = decodeURIComponent(path); } catch { /* keep */ }
  // 剥掉锚点（wiki/foo.md#章节）后交给 parseFilePath 拆出可能的 :12 / :12-20 行号后缀
  const { filePath, lineInfo } = parseFilePath(decoded.replace(/#.*$/, ''));
  const lineAttr = lineInfo ? ` data-line-info="${escapeHtml(lineInfo)}"` : '';
  // 链接不校验存在性，拿不到真实类型：尾部分隔符即视为目录（[managers/](src/managers/)），用目录图标
  const isDirectory = /[\\/]$/.test(filePath);
  return `<a class="md-local-link file-path-code" data-file-path="${escapeHtml(filePath)}"${lineAttr} title="${escapeHtml(decoded)}">${buildFileLabelHtml(filePath, isDirectory, text, true)}</a>`;
}

/**
 * 判断是否可能是文件路径格式（仅做基本格式检查）
 */
function isPotentialFilePath(code: string): boolean {
  // 排除一些明显不是文件路径的情况
  if (code.includes(' ') || code.length > 200 || code.length < 2) {
    return false;
  }

  // 匹配文件路径格式：
  // 1. filename.ext
  // 2. filename.ext:line
  // 3. filename.ext:line~line
  // 4. filename.ext:line-line
  // 5. path/filename.ext
  // 6. path/filename.ext:line
  // 7. path/filename.ext:line~line
  // 8. path/filename.ext:line-line
  // 9. 没有扩展名的文件：src/readme
  const filePathPattern = /^[a-zA-Z0-9_\-./\\]+(\.[a-zA-Z0-9]+)?(:\d+[-~]\d+|:\d+)?$/;

  // 基本格式检查
  if (!filePathPattern.test(code)) {
    return false;
  }

  // 更严格的检查：至少包含一个字母、数字、斜杠或点
  const hasValidChars = /[a-zA-Z0-9./]/.test(code);
  if (!hasValidChars) {
    return false;
  }

  // 检查是否看起来像文件路径
  const looksLikeFile =
    code.includes('/') ||           // 包含路径分隔符
    code.includes('.') ||           // 包含文件扩展名
    code.includes(':') ||           // 包含行号信息
    /^[a-zA-Z0-9_-]+$/.test(code);  // 或者是简单的文件名

  return looksLikeFile;
}

/**
 * 解析文件路径，提取文件名和行号信息
 */
function parseFilePath(code: string): { filePath: string; lineInfo?: string } {
  const match = code.match(/^(.+?)(:(\d+[-~]\d+|\d+))?$/);
  if (match) {
    const filePath = match[1];
    const lineInfo = match[3]; // 直接获取行号信息，不需要去掉冒号
    return { filePath, lineInfo };
  }
  return { filePath: code };
}

interface MarkdownLink {
  start: number;
  end: number;
  text: string;
  target: string;
  kind: 'url' | 'local';
}

/**
 * 扫描链接文字的成对方括号；转义字符不参与括号配对。
 * 渲染与 hasMarkdownFormatting 共用，避免嵌套 / 转义文字只在其中一处被识别。
 * 目标规则保持不变：URL 仅 http/https/file；本地路径须含 / 或 .，
 * 放行文件名:行号、单字母盘符及一层成对括号，排除其它 scheme 和纯锚点。
 */
function* parseMarkdownLinks(content: string): Generator<MarkdownLink> {
  const openings: number[] = [];
  // sticky 匹配只从链接文字后紧接的 ( 开始，不搜索后面的其它括号。
  const urlTarget = /\(((?:https?|file):\/\/[^)\s]+)\)/y;
  const localTarget = /\((?![a-zA-Z][a-zA-Z0-9+.\-]+:(?!\d+(?:[-~]\d+)?\)))(?=(?:[^()\s\x00]|\([^()\s\x00]*\))*[/.])((?:[^()\s\x00#]|\([^()\s\x00]*\))(?:[^()\s\x00]|\([^()\s\x00]*\))*)\)/y;

  for (let i = 0; i < content.length; i++) {
    if (content[i] === '\\') {
      i++;
      continue;
    }
    if (content[i] === '[') {
      openings.push(i);
      continue;
    }
    if (content[i] !== ']') continue;
    const start = openings.pop();
    if (start === undefined || i === start + 1 || content[i + 1] !== '(') continue;
    // 图片交给图片解析器，不能把未被提取的图片降级成文字链接。
    if (content[start - 1] === '!') continue;

    urlTarget.lastIndex = localTarget.lastIndex = i + 1;
    const url = urlTarget.exec(content);
    const target = url || localTarget.exec(content);
    if (!target) continue;
    const rawText = content.slice(start + 1, i);
    if (!url && rawText.includes('\x00')) continue;

    yield {
      start,
      end: i + 1 + target[0].length,
      // CommonMark 只反转义 ASCII 标点，保留普通字符前的反斜杠。
      text: rawText.replace(/\\([!-/:-@[-`{-~])/g, '$1'),
      target: target[1],
      kind: url ? 'url' : 'local',
    };
    i += target[0].length;
    // 已经生成的链接不能再被外层括号包成嵌套链接。
    openings.length = 0;
  }
}

/**
 * 检查内容是否包含Markdown格式
 */
export function hasMarkdownFormatting(content: string): boolean {
  if (!content) return false;

  const markdownPatterns = [
    /#{1,6}\s+/,           // 标题
    /\*\*.*?\*\*/,         // 粗体
    /``[\s\S]+?``/,        // 双反引号内联代码
    /`[^`]+?`/,            // 单反引号内联代码
    /```[\s\S]*?```/,      // 代码块
    /^\|.+\|$/m,           // 表格行
    /!\[[^\]]*\]\([^)\s]+?\)/, // 图片
    /<img\b[^>]*?>/i,          // 原始 <img> 标签
    /(?:https?:\/\/|(?<![\w./@-])www\.)\S+/i, // 裸 URL（任意 host / www. 写法，与步骤 3.6 一致）
    /\$\$[\s\S]+?\$\$/,    // 块级公式
    /(?<![\\$])\$(?!\s)[^\n$]+?(?<!\s)\$(?!\d)/, // 行内公式
    /^\s{0,3}>\s/m,        // 引用块（要求 > 后有空格，避开 >>> 等误判）
    /^\s{0,3}-\s+\S/m,      // 无序列表（要求 - 后有空格且有内容）
  ];

  return markdownPatterns.some(pattern => pattern.test(content)) || !parseMarkdownLinks(content).next().done;
}

/**
 * 创建图片 HTML
 * - 远程 URL（http/https）：直接渲染 src，标记 data-img-url，点击在浏览器打开
 * - 本地路径：webview 不能直接加载相对/绝对路径（CSP + 资源协议限制），
 *   先渲染 1×1 透明占位，并发 resolveImagePath 让扩展端用 webview.asWebviewUri 转出真实 src 后回填；
 *   data-img-path 保留以维持点击跳转逻辑（openFile 对不存在的路径静默 no-op）
 */
function createImageHtml(src: string, alt: string, vscode?: any, originalMd?: string): string {
  const safeAlt = escapeHtml(alt || '');

  if (/^https?:\/\//i.test(src)) {
    const safeSrc = escapeHtml(src);
    return `<img src="${safeSrc}" alt="${safeAlt}" class="md-image md-image-remote" data-img-url="${safeSrc}" />`;
  }

  const safePath = escapeHtml(src);
  // 原始 markdown 文本，本地图片不存在时回退展示用
  const safeOriginal = escapeHtml(originalMd || `![${alt}](${src})`);

  if (vscode) {
    const randomStr = Array.from(crypto.getRandomValues(new Uint8Array(5)), b => b.toString(36)).join('').slice(0, 9);
    const tempId = `img-resolve-${Date.now()}-${randomStr}`;
    // 1×1 透明 GIF，避免初次渲染触发无效请求或被 CSP 拦截
    const placeholderSrc = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

    setTimeout(() => {
      vscode.postMessage({
        type: 'resolveImagePath',
        filePath: src,
        tempId
      });
    }, 0);

    return `<img src="${placeholderSrc}" alt="${safeAlt}" class="md-image md-image-local" data-img-path="${safePath}" data-img-temp-id="${tempId}" data-md-original="${safeOriginal}" />`;
  }

  // 没有 vscode 对象（如静态/测试场景），退回原生路径渲染
  return `<img src="${safePath}" alt="${safeAlt}" class="md-image md-image-local" data-img-path="${safePath}" data-md-original="${safeOriginal}" />`;
}
