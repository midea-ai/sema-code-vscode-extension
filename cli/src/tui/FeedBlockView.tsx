import React from 'react';
import { Box, Text } from 'ink';
import { t } from '../i18n/index.js';
import { formatMediaSize } from '../input/mediaAttachments.js';
import type { FeedBlock, GoalInputMark, InputSource } from '../session/types.js';
import { renderMarkdown } from '../render/markdown.js';
import { formatDisplayPath } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { ToolRendererRegistry } from '../render/tools/types.js';
import { ExpandHint } from './ExpandHint.js';
import { StyledLines } from './StyledLines.js';
import { ToolBlockView } from './ToolBlockView.js';

function formatSourceTag(
  lang: 'zh' | 'en',
  source?: InputSource,
  goal?: GoalInputMark,
): string | null {
  if (goal) {
    if (goal.action === 'set') return t(lang, 'source.goalSet');
    if (goal.action === 'update') return t(lang, 'source.goalUpdate');
    return t(lang, 'source.goalRound', {
      round: goal.round,
      max: goal.maxRounds,
    });
  }
  if (source === 'cron') {
    return t(lang, 'source.cron');
  }
  return null;
}

interface FeedBlockViewProps {
  readonly block: FeedBlock;
  readonly registry: ToolRendererRegistry;
  readonly terminalWidth: number;
  readonly workingDir: string;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly showThinkingText: boolean;
  readonly expanded?: boolean;
}

const GUTTER_WIDTH = 2;

export const FeedBlockView: React.FC<FeedBlockViewProps> = ({
  block,
  registry,
  terminalWidth,
  workingDir,
  theme,
  lang,
  showThinkingText: _showThinkingText,
  expanded = false,
}) => {
  switch (block.kind) {
    case 'user': {
      const accentColor = resolveColor(theme, 'accent');
      const sourceTag = formatSourceTag(lang, block.source, block.goal);
      // Automatic goal continuation round: compact label line only (no duplicate user bubble)
      if (block.source === 'goal' && block.goal?.action === 'round') {
        return (
          <Box flexDirection="row" marginTop={0} marginBottom={1}>
            <Box width={GUTTER_WIDTH} flexShrink={0}>
              <Text color={accentColor} dimColor>
                ◎
              </Text>
            </Box>
            <Box flexGrow={1} flexShrink={1}>
              <Text color={accentColor} dimColor wrap="wrap">
                {sourceTag}
              </Text>
            </Box>
          </Box>
        );
      }
      const lines = block.text ? block.text.split(/\r?\n/) : [];
      const mediaCount = block.attachments?.length ?? 0;
      const mutedColor = resolveColor(theme, 'muted');
      return (
        <Box
          flexDirection="column"
          marginTop={0}
          marginBottom={1}
          borderStyle="single"
          borderTop
          borderBottom={false}
          borderLeft={false}
          borderRight={false}
          borderColor={mutedColor}
          borderDimColor
        >
          {sourceTag && (
            <Box flexDirection="row">
              <Box width={GUTTER_WIDTH} flexShrink={0}>
                <Text color={accentColor} dimColor>
                  {block.goal ? '◎' : '⏱'}
                </Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text color={accentColor} dimColor wrap="wrap">
                  [{sourceTag}]
                </Text>
              </Box>
            </Box>
          )}
          {lines.map((line, idx) => (
            <Box key={idx} flexDirection="row">
              <Box width={GUTTER_WIDTH} flexShrink={0}>
                <Text color={accentColor} bold>
                  {idx === 0 ? '>' : ' '}
                </Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text color={accentColor} bold wrap="wrap">
                  {line}
                </Text>
              </Box>
            </Box>
          ))}
          {mediaCount > 0 && (
            <Box flexDirection="row">
              <Box width={GUTTER_WIDTH} flexShrink={0}>
                <Text> </Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text color={mutedColor}>
                  {mediaCount === 1
                    ? `📎 1 media attached (${block.attachments![0].source}, ${formatMediaSize(block.attachments![0].bytes)}, ${block.attachments![0].mediaType})`
                    : `📎 ${mediaCount} media attached`}
                </Text>
              </Box>
            </Box>
          )}
        </Box>
      );
    }

    case 'assistant': {
      const contentWidth = Math.max(20, terminalWidth - GUTTER_WIDTH);
      const mdLines = block.text
        ? renderMarkdown(block.text, contentWidth, { workingDir })
        : [];
      if (mdLines.length === 0) {
        return null;
      }

      return (
        <Box flexDirection="row" marginTop={0} marginBottom={1}>
          <Box width={GUTTER_WIDTH} flexShrink={0}>
            <Text color={resolveColor(theme, 'primary')}>●</Text>
          </Box>
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            <StyledLines lines={mdLines} theme={theme} />
          </Box>
        </Box>
      );
    }

    case 'tool': {
      return (
        <Box marginBottom={0}>
          <ToolBlockView
            block={block.tool}
            registry={registry}
            terminalWidth={terminalWidth}
            workingDir={workingDir}
            theme={theme}
            lang={lang}
            expanded={expanded}
          />
        </Box>
      );
    }

    case 'system': {
      const tone =
        block.level === 'error'
          ? 'error'
          : block.level === 'warning'
            ? 'warning'
            : 'accent';
      const icon =
        block.level === 'error' ? '✗' : block.level === 'warning' ? '⚠' : 'ℹ';
      return (
        <Box flexDirection="row" marginTop={0} marginBottom={1}>
          <Box width={GUTTER_WIDTH} flexShrink={0}>
            <Text color={resolveColor(theme, tone)} bold>
              {icon}
            </Text>
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            <Text wrap="wrap">
              {block.title ? (
                <Text color={resolveColor(theme, tone)} bold>
                  [{block.title}]{' '}
                </Text>
              ) : null}
              <Text color={resolveColor(theme, block.level === 'info' ? 'secondary' : tone)}>
                {block.text}
              </Text>
            </Text>
          </Box>
        </Box>
      );
    }

    case 'file_reference': {
      const MAX_COLLAPSED_REFS = 5;
      const muted = resolveColor(theme, 'muted');
      const items = block.references
        .map((ref) => {
          const content = (ref.content ?? '').trim();
          if (content) return content;
          const display = formatDisplayPath(ref.name, workingDir);
          return ref.type === 'dir' && !display.endsWith('/')
            ? `${display}/`
            : display;
        })
        .filter((line) => line.length > 0);
      if (items.length === 0) {
        return null;
      }
      const visibleItems = expanded
        ? items
        : items.slice(0, MAX_COLLAPSED_REFS);
      const hiddenCount = items.length - visibleItems.length;
      return (
        <Box
          flexDirection="column"
          marginTop={0}
          marginBottom={1}
          paddingLeft={GUTTER_WIDTH}
        >
          {visibleItems.map((line, idx) => (
            <Box key={`${block.id}-${idx}`} flexDirection="row">
              <Box width={2} flexShrink={0}>
                <Text color={muted} dimColor>
                  ⎿
                </Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text color={muted} dimColor wrap="wrap">
                  {line}
                </Text>
              </Box>
            </Box>
          ))}
          {hiddenCount > 0 ? (
            <Box flexDirection="row">
              <Box width={2} flexShrink={0} />
              <Box flexGrow={1} flexShrink={1}>
                <Text wrap="truncate-end">
                  <Text color={muted} dimColor>
                    {`… show more ${hiddenCount}`}
                  </Text>
                  <ExpandHint expanded={false} mode="expand-only" theme={theme} prefix=" " />
                </Text>
              </Box>
            </Box>
          ) : null}
        </Box>
      );
    }

    case 'goal_achieved': {
      const success = resolveColor(theme, 'success');
      const secondary = resolveColor(theme, 'secondary');
      return (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={success}
          paddingX={1}
          marginLeft={GUTTER_WIDTH}
          marginTop={0}
          marginBottom={1}
        >
          <Text color={success} bold>
            ◎ {t(lang, 'goal.achieved.title')}
          </Text>
          {block.summary ? (
            <Text color={secondary} wrap="wrap">
              {block.summary}
            </Text>
          ) : null}
        </Box>
      );
    }
  }
};
