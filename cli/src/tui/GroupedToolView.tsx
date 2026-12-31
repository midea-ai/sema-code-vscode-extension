import React from 'react';
import { Box, Text } from 'ink';
import { t } from '../i18n/index.js';
import { formatTerminalHyperlink, resolveLocalFileUrl } from '../render/fileLinks.js';
import {
  formatMcpRunSummary,
  formatToolGroupSummaryParts,
  formatTruncatedGroupSummary,
} from '../render/groupBlocks.js';
import { FEED_ICONS, TOOL_ICONS } from '../render/icons.js';
import { displayWidth } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import { baseName } from '../render/tools/helpers.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRendererRegistry,
} from '../render/tools/types.js';
import type { ToolFeedBlock } from '../session/types.js';
import {
  ExpandHint,
  getGroupExpandHintText,
  type ExpandLevel,
} from './ExpandHint.js';
import { SpinnerGlyph, ToolBlockView } from './ToolBlockView.js';

interface GroupedToolViewProps {
  readonly kind: 'tool_group' | 'mcp_run';
  readonly server?: string;
  readonly blocks: readonly ToolFeedBlock[];
  readonly registry: ToolRendererRegistry;
  readonly terminalWidth: number;
  readonly workingDir: string;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly expandLevel?: ExpandLevel;
  readonly expanded?: boolean;
}

type ExpandedGroupRow =
  | { readonly kind: 'read_summary'; readonly id: string; readonly blocks: readonly ToolFeedBlock[] }
  | { readonly kind: 'tool'; readonly block: ToolFeedBlock };

interface ReadSummaryEntry {
  readonly id: string;
  readonly label: string;
  readonly href?: string;
}

function isCompletedReadBlock(block: ToolFeedBlock): boolean {
  return (
    block.tool.toolName === 'view_file' && block.tool.status === 'completed'
  );
}

function parseReadSummaryEntry(
  block: ToolFeedBlock,
  workingDir: string,
): ReadSummaryEntry {
  const raw = (block.tool.title || '').trim();
  const rangeMatch = raw.match(/^(.+):(\d+-\d+)$/);
  const lineMatch = !rangeMatch ? raw.match(/^(.+):(\d+)$/) : null;
  const filePath = rangeMatch ? rangeMatch[1] : lineMatch ? lineMatch[1] : raw;
  const lineSuffix = rangeMatch
    ? `:${rangeMatch[2]}`
    : lineMatch
      ? `:${lineMatch[2]}`
      : '';
  return {
    id: block.id,
    label: `${baseName(filePath)}${lineSuffix}`,
    // Explicit tool file target: always style/link even if missing on disk (e.g. replayed or deleted files)
    href: resolveLocalFileUrl(filePath, workingDir, () => true) ?? undefined,
  };
}

/**
 * Wraps read-summary file labels onto lines at whole-filename boundaries
 * (matching VS Code ReadSummaryRow's flex-wrap behavior).
 */
function wrapReadSummaryEntries(
  entries: readonly ReadSummaryEntry[],
  maxWidth: number,
): ReadSummaryEntry[][] {
  const lines: ReadSummaryEntry[][] = [];
  let current: ReadSummaryEntry[] = [];
  let currentWidth = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const isLastEntry = i === entries.length - 1;
    const entryWidth = displayWidth(entry.label);
    const sepWidth = current.length > 0 ? 2 : 0; // ', '
    const trailingCommaWidth = isLastEntry ? 0 : 1; // reserve ',' if more follow

    if (
      current.length > 0 &&
      currentWidth + sepWidth + entryWidth + trailingCommaWidth > maxWidth
    ) {
      lines.push(current);
      current = [entry];
      currentWidth = entryWidth;
    } else {
      current.push(entry);
      currentWidth += sepWidth + entryWidth;
    }
  }

  if (current.length > 0) {
    lines.push(current);
  }
  return lines;
}

function buildExpandedRows(blocks: readonly ToolFeedBlock[]): ExpandedGroupRow[] {
  const rows: ExpandedGroupRow[] = [];
  let readRun: ToolFeedBlock[] = [];

  const flushReadRun = () => {
    if (readRun.length >= 2) {
      rows.push({
        kind: 'read_summary',
        id: `read-summary-${readRun[0].id}`,
        blocks: readRun,
      });
    } else if (readRun.length === 1) {
      rows.push({ kind: 'tool', block: readRun[0] });
    }
    readRun = [];
  };

  for (const block of blocks) {
    if (isCompletedReadBlock(block)) {
      readRun.push(block);
      continue;
    }
    flushReadRun();
    rows.push({ kind: 'tool', block });
  }
  flushReadRun();
  return rows;
}

export const GroupedToolView: React.FC<GroupedToolViewProps> = ({
  kind,
  server,
  blocks,
  registry,
  terminalWidth,
  workingDir,
  theme,
  lang,
  expandLevel,
  expanded,
}) => {
  const resolvedLevel: ExpandLevel =
    expandLevel ?? (expanded ? 'full' : 'collapsed');
  const showRows = resolvedLevel !== 'collapsed';
  const isFull = resolvedLevel === 'full';

  const hasRunning = blocks.some((b) => b.tool.status === 'running');
  const summaryParts =
    kind === 'mcp_run'
      ? [formatMcpRunSummary(server || 'mcp', blocks.length, lang)]
      : formatToolGroupSummaryParts(blocks, lang);
  const sep = lang === 'en' ? ', ' : '、';
  const summary = summaryParts.join(sep);

  const hintText = getGroupExpandHintText(resolvedLevel);
  const prefixWidth = 2; // '…' (or spinner) + single space
  const hintWidth = displayWidth(hintText);
  const summaryWidth = displayWidth(summary);

  let displaySummary = summary;
  let hintPrefix = '  ';
  if (prefixWidth + summaryWidth + 2 + hintWidth > terminalWidth) {
    hintPrefix = ' ';
    const maxSummaryWidth = terminalWidth - prefixWidth - 1 - hintWidth;
    if (maxSummaryWidth >= 2) {
      displaySummary = formatTruncatedGroupSummary(
        summaryParts,
        maxSummaryWidth,
        lang,
        blocks.length,
      );
    }
  }

  const innerWidth = Math.max(30, terminalWidth - 2);
  const expandedRows = showRows ? buildExpandedRows(blocks) : [];

  const precomputedRows = expandedRows.map((row) => {
    if (row.kind !== 'tool') {
      return { row, precomputed: undefined, hasBody: false };
    }
    const renderer = registry.resolve(row.block.tool.toolName);
    const ctx: RenderContext = {
      terminalWidth: innerWidth,
      workingDir,
      expanded: isFull,
      expandLevel: resolvedLevel,
      hasToolGroups: true,
      isLast: false,
      inLastTurn: false,
      theme,
      lang,
    };
    const header: ToolHeaderView = renderer.renderHeader(row.block.tool, ctx);
    const body: RenderBodyView | null =
      isFull && renderer.renderBody
        ? renderer.renderBody(row.block.tool, ctx)
        : null;
    const hasBody = Boolean(body && body.lines.length > 0);
    return {
      row,
      precomputed: { header, body },
      hasBody,
    };
  });

  const accentColor = resolveColor(theme, 'accent');
  const secondaryColor = resolveColor(theme, 'secondary');
  const mutedColor = resolveColor(theme, 'muted');
  const subtleColor = resolveColor(theme, 'subtle');

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text wrap="truncate-end">
        {hasRunning ? (
          <SpinnerGlyph color={resolveColor(theme, 'accent')} />
        ) : (
          <Text color={secondaryColor}>{FEED_ICONS.groupEllipsis}</Text>
        )}
        <Text> </Text>
        <Text color={secondaryColor}>{displaySummary}</Text>
        <ExpandHint
          level={resolvedLevel}
          hasToolGroups={true}
          mode="toggle"
          theme={theme}
          prefix={hintPrefix}
        />
      </Text>

      {showRows && (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderLeft
          borderTop={false}
          borderRight={false}
          borderBottom={false}
          borderColor={subtleColor}
          paddingLeft={1}
        >
          {precomputedRows.map(({ row, precomputed, hasBody }, rowIdx) => {
            const prevHasBody =
              rowIdx > 0 ? precomputedRows[rowIdx - 1].hasBody : false;
            const marginTop =
              isFull && rowIdx > 0 && (prevHasBody || hasBody) ? 1 : 0;

            if (row.kind === 'read_summary') {
              const verb = t(lang, 'tool.read');
              const readPrefixWidth = 3 + displayWidth(verb); // '≡ ' + verb + ' '
              const filesMaxWidth = Math.max(12, innerWidth - readPrefixWidth);
              const entries = row.blocks.map((b) =>
                parseReadSummaryEntry(b, workingDir),
              );
              const wrappedLines = wrapReadSummaryEntries(
                entries,
                filesMaxWidth,
              );
              return (
                <Box
                  key={row.id}
                  flexDirection="row"
                  marginTop={marginTop}
                >
                  <Box width={readPrefixWidth} flexShrink={0}>
                    <Text>
                      <Text color={subtleColor}>{TOOL_ICONS.read}</Text>
                      <Text> </Text>
                      <Text color={mutedColor}>{verb}</Text>
                      <Text> </Text>
                    </Text>
                  </Box>
                  <Box flexDirection="column" flexGrow={1} flexShrink={1}>
                    {wrappedLines.map((lineEntries, lineIdx) => {
                      const isLastLine = lineIdx === wrappedLines.length - 1;
                      return (
                        <Text
                          key={`${row.id}-line-${lineIdx}`}
                          wrap="wrap"
                        >
                          {lineEntries.map((entry, idx) => {
                            const isLastInLine = idx === lineEntries.length - 1;
                            const suffix = !isLastInLine
                              ? ', '
                              : isLastLine
                                ? ''
                                : ',';
                            return (
                              <React.Fragment key={entry.id}>
                                <Text
                                  color={
                                    entry.href ? accentColor : secondaryColor
                                  }
                                >
                                  {formatTerminalHyperlink(
                                    entry.label,
                                    entry.href,
                                    subtleColor,
                                  )}
                                </Text>
                                {suffix ? (
                                  <Text color={mutedColor}>{suffix}</Text>
                                ) : null}
                              </React.Fragment>
                            );
                          })}
                        </Text>
                      );
                    })}
                  </Box>
                </Box>
              );
            }

            return (
              <ToolBlockView
                key={row.block.id}
                block={row.block.tool}
                registry={registry}
                terminalWidth={innerWidth}
                workingDir={workingDir}
                theme={theme}
                lang={lang}
                expanded={isFull}
                expandLevel={resolvedLevel}
                hasToolGroups={true}
                hideBody={!isFull}
                marginTop={marginTop}
                precomputed={precomputed}
                isLast={false}
                inLastTurn={false}
              />
            );
          })}
        </Box>
      )}
    </Box>
  );
};
