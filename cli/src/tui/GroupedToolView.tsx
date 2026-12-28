import React from 'react';
import { Box, Text } from 'ink';
import {
  formatExploreGroupSummary,
  formatMcpRunSummary,
} from '../render/groupBlocks.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { ToolRendererRegistry } from '../render/tools/types.js';
import type { ToolFeedBlock } from '../session/types.js';
import { SpinnerGlyph, ToolBlockView } from './ToolBlockView.js';

interface GroupedToolViewProps {
  readonly kind: 'explore_group' | 'mcp_run';
  readonly server?: string;
  readonly blocks: readonly ToolFeedBlock[];
  readonly registry: ToolRendererRegistry;
  readonly terminalWidth: number;
  readonly workingDir: string;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly expanded: boolean;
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
      : formatExploreGroupSummary(blocks, lang);

  const hint = expanded
    ? lang === 'en'
      ? '(Ctrl+O to collapse)'
      : '（Ctrl+O 折叠）'
    : lang === 'en'
      ? '(Ctrl+O to expand)'
      : '（Ctrl+O 展开明细）';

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
        <Box flexDirection="column" paddingLeft={2}>
          {blocks.map((item) => (
            <ToolBlockView
              key={item.id}
              block={item.tool}
              registry={registry}
              terminalWidth={Math.max(30, terminalWidth - 2)}
              workingDir={workingDir}
              theme={theme}
              lang={lang}
              expanded={expanded}
            />
          ))}
        </Box>
      )}
    </Box>
  );
};
