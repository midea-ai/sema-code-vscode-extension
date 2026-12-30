import React from 'react';
import { Box, Text } from 'ink';
import {
  formatMcpRunSummary,
  formatToolGroupSummary,
} from '../render/groupBlocks.js';
import {
  formatDisplayPath,
  truncateEnd,
  truncatePathKeepTail,
} from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { ToolRendererRegistry } from '../render/tools/types.js';
import type { ToolFeedBlock } from '../session/types.js';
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
  readonly expanded: boolean;
}

type ExpandedGroupRow =
  | { readonly kind: 'read_summary'; readonly id: string; readonly blocks: readonly ToolFeedBlock[] }
  | { readonly kind: 'tool'; readonly block: ToolFeedBlock };

function isCompletedReadBlock(block: ToolFeedBlock): boolean {
  return (
    block.tool.toolName === 'view_file' && block.tool.status === 'completed'
  );
}

function formatReadTarget(title: string, workingDir: string): string {
  const raw = (title || '').trim();
  const rangeMatch = raw.match(/^(.+):(\d+-\d+)$/);
  if (rangeMatch) {
    return `${formatDisplayPath(rangeMatch[1], workingDir)}:${rangeMatch[2]}`;
  }
  const lineMatch = raw.match(/^(.+):(\d+)$/);
  if (lineMatch) {
    return `${formatDisplayPath(lineMatch[1], workingDir)}:${lineMatch[2]}`;
  }
  return formatDisplayPath(raw, workingDir);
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
  expanded,
}) => {
  const hasRunning = blocks.some((b) => b.tool.status === 'running');
  const summary =
    kind === 'mcp_run'
      ? formatMcpRunSummary(server || 'mcp', blocks.length, lang)
      : formatToolGroupSummary(blocks, lang);

  const hint = expanded
    ? lang === 'en'
      ? '(Ctrl+O to collapse)'
      : '（Ctrl+O 折叠）'
    : lang === 'en'
      ? '(Ctrl+O to expand)'
      : '（Ctrl+O 展开明细）';

  const innerWidth = Math.max(30, terminalWidth - 2);
  const expandedRows = expanded ? buildExpandedRows(blocks) : [];

  return (
    <Box flexDirection="column" marginBottom={0}>
      <Text wrap="truncate-end">
        {hasRunning ? (
          <SpinnerGlyph color={resolveColor(theme, 'accent')} />
        ) : (
          <Text color={resolveColor(theme, 'success')}>●</Text>
        )}
        <Text> </Text>
        <Text color={resolveColor(theme, 'secondary')} bold>
          {summary}
        </Text>
        <Text color={resolveColor(theme, 'muted')} dimColor>
          {'  '}
          {hint}
        </Text>
      </Text>

      {expanded && (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderLeft
          borderTop={false}
          borderRight={false}
          borderBottom={false}
          borderColor={resolveColor(theme, 'muted')}
          borderDimColor
          paddingLeft={1}
        >
          {expandedRows.map((row) => {
            if (row.kind === 'read_summary') {
              const labels = row.blocks.map((b) =>
                truncatePathKeepTail(
                  formatReadTarget(b.tool.title, workingDir),
                  Math.max(20, Math.floor(innerWidth / 2)),
                ),
              );
              const joined = truncateEnd(
                labels.join(', '),
                Math.max(20, innerWidth - 10),
              );
              return (
                <Text key={row.id} wrap="truncate-end">
                  <Text color={resolveColor(theme, 'success')}>●</Text>
                  <Text> </Text>
                  <Text bold>Read</Text>
                  <Text color={resolveColor(theme, 'muted')}>(</Text>
                  <Text color={resolveColor(theme, 'secondary')}>{joined}</Text>
                  <Text color={resolveColor(theme, 'muted')}>)</Text>
                </Text>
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
                expanded={expanded}
              />
            );
          })}
        </Box>
      )}
    </Box>
  );
};
