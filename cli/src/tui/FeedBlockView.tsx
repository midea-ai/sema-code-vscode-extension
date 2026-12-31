import React from 'react';
import { Box, Text } from 'ink';
import { t } from '../i18n/index.js';
import { formatMediaSize } from '../input/mediaAttachments.js';
import { formatAttachmentSummary } from '../input/pasteAttachments.js';
import type { FeedBlock, GoalInputMark, InputSource } from '../session/types.js';
import { FEED_ICONS, STATUS_ICONS } from '../render/icons.js';
import { renderMarkdown } from '../render/markdown.js';
import {
  formatTerminalHyperlink,
  resolveLocalFileUrl,
} from '../render/fileLinks.js';
import {
  displayWidth,
  formatDisplayPath,
  truncateEnd,
} from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { ToolRendererRegistry } from '../render/tools/types.js';
import { ExpandHint, type ExpandLevel } from './ExpandHint.js';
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
  readonly expandLevel?: ExpandLevel;
  readonly hasToolGroups?: boolean;
  readonly isLast?: boolean;
  readonly inLastTurn?: boolean;
  readonly compactBottom?: boolean;
}

export const GUTTER_WIDTH = 2;
const INJECTED_LEFT_INDENT = 6;

export const FeedBlockView: React.FC<FeedBlockViewProps> = ({
  block,
  registry,
  terminalWidth,
  workingDir,
  theme,
  lang,
  showThinkingText: _showThinkingText,
  expanded = false,
  expandLevel,
  hasToolGroups = false,
  isLast = false,
  inLastTurn = true,
  compactBottom = false,
}) => {
  const resolvedLevel: ExpandLevel =
    expandLevel ?? (expanded ? 'full' : 'collapsed');
  const isFullExpanded = resolvedLevel === 'full';
  switch (block.kind) {
    case 'user': {
      const accentColor = resolveColor(theme, 'accent');
      const sourceTag = formatSourceTag(lang, block.source, block.goal);
      // Automatic goal continuation round: compact label line only (no duplicate user bubble)
      if (block.source === 'goal' && block.goal?.action === 'round') {
        return (
          <Box
            flexDirection="row"
            marginTop={0}
            marginBottom={compactBottom ? 0 : 1}
            paddingRight={GUTTER_WIDTH}
          >
            <Box width={GUTTER_WIDTH} flexShrink={0}>
              <Text color={accentColor} dimColor>
                {FEED_ICONS.goal}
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
      // 文件不存在且没有正文预览时不显示；有正文预览时照常展示预览（无链接、点击不开）
      const resolvedPastes = (block.pastes ?? [])
        .map((item) => ({
          item,
          preview: item.preview?.trim() ?? '',
          href: resolveLocalFileUrl(item.path) ?? undefined,
        }))
        .filter(({ preview, href }) => Boolean(href || preview));
      const pasteCount = resolvedPastes.length;
      const totalAttachments = mediaCount + pasteCount;
      const hasTextLines = lines.length > 0;
      const mutedColor = resolveColor(theme, 'muted');
      const subtleColor = resolveColor(theme, 'subtle');

      // In-turn injected user input: borderless, right-aligned with `<` in the dedicated right gutter
      if (block.injected) {
        const leftIndent =
          terminalWidth >= 40 ? INJECTED_LEFT_INDENT : GUTTER_WIDTH;
        const maxContentWidth = Math.max(
          10,
          terminalWidth - leftIndent - GUTTER_WIDTH,
        );
        const rawMaxLineWidth = lines.reduce(
          (max, line) => Math.max(max, displayWidth(line)),
          0,
        );
        const textBlockWidth = Math.min(
          maxContentWidth,
          Math.max(1, rawMaxLineWidth),
        );
        const rightGutter = (icon?: React.ReactNode) => (
          <Box width={GUTTER_WIDTH} flexShrink={0} justifyContent="flex-end">
            {icon ?? <Text> </Text>}
          </Box>
        );
        const injectedGlyph = (
          <Text color={accentColor} bold>
            {FEED_ICONS.injectedPrompt}
          </Text>
        );

        return (
          <Box
            flexDirection="column"
            marginTop={0}
            marginBottom={compactBottom ? 0 : 1}
            width={terminalWidth}
          >
            {sourceTag && (
              <Box
                flexDirection="row"
                justifyContent="flex-end"
                paddingLeft={leftIndent}
              >
                <Box flexShrink={1}>
                  <Text color={accentColor} dimColor wrap="wrap">
                    [{sourceTag}]
                  </Text>
                </Box>
                {rightGutter(
                  <Text color={accentColor} dimColor>
                    {block.goal ? FEED_ICONS.goal : FEED_ICONS.cronSource}
                  </Text>,
                )}
              </Box>
            )}
            {hasTextLines && (
              <Box
                flexDirection="row"
                justifyContent="flex-end"
                paddingLeft={leftIndent}
              >
                <Box flexDirection="column" width={textBlockWidth}>
                  {lines.map((line, idx) =>
                    line.length === 0 ? (
                      <Box key={idx} height={1} />
                    ) : (
                      <Text key={idx} color={accentColor} bold wrap="wrap">
                        {line}
                      </Text>
                    ),
                  )}
                </Box>
                {rightGutter(injectedGlyph)}
              </Box>
            )}
            {totalAttachments === 1 && mediaCount === 1 && (() => {
              const label = `${FEED_ICONS.attachment} 1 image attached (${block.attachments![0].source}, ${formatMediaSize(block.attachments![0].bytes)}, ${block.attachments![0].mediaType})`;
              return (
                <Box
                  flexDirection="row"
                  justifyContent="flex-end"
                  paddingLeft={leftIndent}
                >
                  <Box
                    width={Math.min(maxContentWidth, Math.max(1, displayWidth(label)))}
                  >
                    <Text color={mutedColor} wrap="wrap">
                      {label}
                    </Text>
                  </Box>
                  {rightGutter(!hasTextLines ? injectedGlyph : undefined)}
                </Box>
              );
            })()}
            {totalAttachments === 1 && pasteCount === 1 && (() => {
              const { preview, href } = resolvedPastes[0];
              const prefix = `${FEED_ICONS.attachment} `;
              const maxLabelWidth = Math.max(
                10,
                maxContentWidth - displayWidth(prefix),
              );
              const clipped = truncateEnd(
                preview || 'pasted-text.txt',
                maxLabelWidth,
              );
              const label = formatTerminalHyperlink(clipped, href, subtleColor);
              return (
                <Box
                  flexDirection="row"
                  justifyContent="flex-end"
                  paddingLeft={leftIndent}
                >
                  <Box flexShrink={1}>
                    <Text color={mutedColor}>
                      {prefix}
                      {label}
                    </Text>
                  </Box>
                  {rightGutter(!hasTextLines ? injectedGlyph : undefined)}
                </Box>
              );
            })()}
            {totalAttachments >= 2 && (() => {
              const totalMediaBytesText =
                pasteCount === 0
                  ? formatMediaSize(
                      block.attachments!.reduce((sum, item) => sum + item.bytes, 0),
                    )
                  : undefined;
              const summary = formatAttachmentSummary(
                mediaCount,
                pasteCount,
                totalMediaBytesText,
              );
              const imgItems = isFullExpanded
                ? (block.attachments ?? []).map(
                    (item, idx) =>
                      `${idx + 1}. ${item.source} · ${formatMediaSize(item.bytes)} · ${item.mediaType}`,
                  )
                : [];
              const pasteItems = isFullExpanded
                ? resolvedPastes.map(({ item, preview, href }, idx) => {
                    const prefix = `${mediaCount + idx + 1}. `;
                    const maxLabelWidth = Math.max(
                      10,
                      maxContentWidth - displayWidth(prefix),
                    );
                    const clipped = truncateEnd(
                      preview || 'pasted-text.txt',
                      maxLabelWidth,
                    );
                    return {
                      key: `paste-${item.path}-${idx}`,
                      prefix,
                      plain: `${prefix}${clipped}`,
                      label: formatTerminalHyperlink(clipped, href, subtleColor),
                    };
                  })
                : [];
              const detailWidth = isFullExpanded
                ? Math.min(
                    maxContentWidth,
                    Math.max(
                      1,
                      ...imgItems.map((s) => displayWidth(s)),
                      ...pasteItems.map((p) => displayWidth(p.plain)),
                    ),
                  )
                : 0;
              return (
                <Box flexDirection="column">
                  <Box
                    flexDirection="row"
                    justifyContent="flex-end"
                    paddingLeft={leftIndent}
                  >
                    <Box flexShrink={1}>
                      <Text wrap="wrap">
                        <Text color={mutedColor}>{`${FEED_ICONS.attachment} ${summary}`}</Text>
                        <ExpandHint
                          level={resolvedLevel}
                          hasToolGroups={hasToolGroups}
                          mode="toggle"
                          theme={theme}
                          prefix="  "
                        />
                      </Text>
                    </Box>
                    {rightGutter(!hasTextLines ? injectedGlyph : undefined)}
                  </Box>
                  {isFullExpanded && (imgItems.length > 0 || pasteItems.length > 0) ? (
                    <Box
                      flexDirection="row"
                      justifyContent="flex-end"
                      paddingLeft={leftIndent}
                    >
                      <Box flexDirection="column" width={detailWidth}>
                        {imgItems.map((text, idx) => (
                          <Text
                            key={`img-${idx}`}
                            color={subtleColor}
                            wrap="truncate-end"
                          >
                            {text}
                          </Text>
                        ))}
                        {pasteItems.map((p) => (
                          <Text key={p.key} color={subtleColor}>
                            {p.prefix}
                            {p.label}
                          </Text>
                        ))}
                      </Box>
                      {rightGutter()}
                    </Box>
                  ) : null}
                </Box>
              );
            })()}
          </Box>
        );
      }

      return (
        <Box
          flexDirection="column"
          marginTop={0}
          marginBottom={compactBottom ? 0 : 1}
          borderStyle="single"
          borderTop
          borderBottom={false}
          borderLeft={false}
          borderRight={false}
          borderColor={subtleColor}
        >
          <Box flexDirection="column" paddingRight={GUTTER_WIDTH}>
            {sourceTag && (
              <Box flexDirection="row">
                <Box width={GUTTER_WIDTH} flexShrink={0}>
                  <Text color={accentColor} dimColor>
                    {block.goal ? FEED_ICONS.goal : FEED_ICONS.cronSource}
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
                    {idx === 0 ? FEED_ICONS.userPrompt : ' '}
                  </Text>
                </Box>
                <Box flexGrow={1} flexShrink={1}>
                  <Text color={accentColor} bold wrap="wrap">
                    {line}
                  </Text>
                </Box>
              </Box>
            ))}
            {totalAttachments === 1 && mediaCount === 1 && (
              <Box flexDirection="row">
                <Box width={GUTTER_WIDTH} flexShrink={0}>
                  {!hasTextLines ? (
                    <Text color={accentColor} bold>
                      {FEED_ICONS.userPrompt}
                    </Text>
                  ) : (
                    <Text> </Text>
                  )}
                </Box>
                <Box flexGrow={1} flexShrink={1}>
                  <Text color={mutedColor}>
                    {`${FEED_ICONS.attachment} 1 image attached (${block.attachments![0].source}, ${formatMediaSize(block.attachments![0].bytes)}, ${block.attachments![0].mediaType})`}
                  </Text>
                </Box>
              </Box>
            )}
            {totalAttachments === 1 && pasteCount === 1 && (() => {
              const { preview, href } = resolvedPastes[0];
              const prefix = `${FEED_ICONS.attachment} `;
              const maxLabelWidth = Math.max(
                10,
                terminalWidth - GUTTER_WIDTH * 2 - displayWidth(prefix),
              );
              const clipped = truncateEnd(
                preview || 'pasted-text.txt',
                maxLabelWidth,
              );
              const label = formatTerminalHyperlink(clipped, href, subtleColor);
              return (
                <Box flexDirection="row">
                  <Box width={GUTTER_WIDTH} flexShrink={0}>
                    {!hasTextLines ? (
                      <Text color={accentColor} bold>
                        {FEED_ICONS.userPrompt}
                      </Text>
                    ) : (
                      <Text> </Text>
                    )}
                  </Box>
                  <Box flexGrow={1} flexShrink={1}>
                    <Text color={mutedColor}>
                      {prefix}
                      {label}
                    </Text>
                  </Box>
                </Box>
              );
            })()}
            {totalAttachments >= 2 && (() => {
              const totalMediaBytesText =
                pasteCount === 0
                  ? formatMediaSize(
                      block.attachments!.reduce((sum, item) => sum + item.bytes, 0),
                    )
                  : undefined;
              const summary = formatAttachmentSummary(
                mediaCount,
                pasteCount,
                totalMediaBytesText,
              );
              return (
                <Box flexDirection="column">
                  <Box flexDirection="row">
                    <Box width={GUTTER_WIDTH} flexShrink={0}>
                      {!hasTextLines ? (
                        <Text color={accentColor} bold>
                          {FEED_ICONS.userPrompt}
                        </Text>
                      ) : (
                        <Text> </Text>
                      )}
                    </Box>
                    <Box flexGrow={1} flexShrink={1}>
                      <Text wrap="wrap">
                        <Text color={mutedColor}>{`${FEED_ICONS.attachment} ${summary}`}</Text>
                        <ExpandHint
                          level={resolvedLevel}
                          hasToolGroups={hasToolGroups}
                          mode="toggle"
                          theme={theme}
                          prefix="  "
                        />
                      </Text>
                    </Box>
                  </Box>
                  {isFullExpanded
                    ? (block.attachments ?? []).map((item, idx) => (
                        <Box key={`img-${idx}`} flexDirection="row">
                          <Box width={GUTTER_WIDTH} flexShrink={0}>
                            <Text> </Text>
                          </Box>
                          <Box flexGrow={1} flexShrink={1}>
                            <Text color={subtleColor} wrap="truncate-end">
                              {`  ${idx + 1}. ${item.source} · ${formatMediaSize(item.bytes)} · ${item.mediaType}`}
                            </Text>
                          </Box>
                        </Box>
                      ))
                    : null}
                  {isFullExpanded
                    ? resolvedPastes.map(({ item, preview, href }, idx) => {
                        const prefix = `  ${mediaCount + idx + 1}. `;
                        const maxLabelWidth = Math.max(
                          10,
                          terminalWidth - GUTTER_WIDTH * 2 - displayWidth(prefix),
                        );
                        const clipped = truncateEnd(
                          preview || 'pasted-text.txt',
                          maxLabelWidth,
                        );
                        const label = formatTerminalHyperlink(
                          clipped,
                          href,
                          subtleColor,
                        );
                        return (
                          <Box key={`paste-${item.path}-${idx}`} flexDirection="row">
                            <Box width={GUTTER_WIDTH} flexShrink={0}>
                              <Text> </Text>
                            </Box>
                            <Box flexGrow={1} flexShrink={1}>
                              <Text color={subtleColor} wrap="truncate-end">
                                {prefix}
                                {label}
                              </Text>
                            </Box>
                          </Box>
                        );
                      })
                    : null}
                </Box>
              );
            })()}
          </Box>
        </Box>
      );
    }

    case 'assistant': {
      const contentWidth = Math.max(20, terminalWidth - GUTTER_WIDTH * 2);
      const mdLines = block.text
        ? renderMarkdown(block.text, contentWidth, { workingDir })
        : [];
      if (mdLines.length === 0) {
        return null;
      }

      return (
        <Box
          flexDirection="row"
          marginTop={0}
          marginBottom={1}
          paddingRight={GUTTER_WIDTH}
        >
          <Box width={GUTTER_WIDTH} flexShrink={0}>
            <Text color={resolveColor(theme, 'primary')}>{FEED_ICONS.assistantDot}</Text>
          </Box>
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            <StyledLines lines={mdLines} theme={theme} />
          </Box>
        </Box>
      );
    }

    case 'tool': {
      return (
        <Box marginBottom={0} paddingRight={GUTTER_WIDTH}>
          <ToolBlockView
            block={block.tool}
            registry={registry}
            terminalWidth={Math.max(20, terminalWidth - GUTTER_WIDTH)}
            workingDir={workingDir}
            theme={theme}
            lang={lang}
            expanded={isFullExpanded}
            expandLevel={resolvedLevel}
            hasToolGroups={hasToolGroups}
            isLast={isLast}
            inLastTurn={inLastTurn}
          />
        </Box>
      );
    }

    case 'system': {
      if (block.supplementary) {
        const mutedColor = resolveColor(theme, 'muted');
        const subtleColor = resolveColor(theme, 'subtle');
        return (
          <Box
            flexDirection="row"
            marginTop={0}
            marginBottom={1}
            paddingLeft={GUTTER_WIDTH}
            paddingRight={GUTTER_WIDTH}
          >
            <Box width={2} flexShrink={0}>
              <Text color={subtleColor}>{FEED_ICONS.continuation}</Text>
            </Box>
            <Box flexGrow={1} flexShrink={1}>
              <Text wrap="wrap" color={mutedColor}>
                {block.title ? `${block.title}: ` : ''}
                {block.text}
              </Text>
            </Box>
          </Box>
        );
      }

      if (block.level === 'muted') {
        const mutedColor = resolveColor(theme, 'muted');
        return (
          <Box
            flexDirection="row"
            marginTop={0}
            marginBottom={1}
            paddingRight={GUTTER_WIDTH}
          >
            <Box width={GUTTER_WIDTH} flexShrink={0} />
            <Box flexGrow={1} flexShrink={1}>
              <Text wrap="wrap" color={mutedColor}>
                {block.title ? `${block.title}: ` : ''}
                {block.text}
              </Text>
            </Box>
          </Box>
        );
      }

      const tone =
        block.level === 'error'
          ? 'error'
          : block.level === 'warning'
            ? 'warning'
            : 'accent';
      const icon =
        block.level === 'error'
          ? STATUS_ICONS.error
          : block.level === 'warning'
            ? STATUS_ICONS.warning
            : STATUS_ICONS.info;
      return (
        <Box
          flexDirection="row"
          marginTop={0}
          marginBottom={1}
          paddingRight={GUTTER_WIDTH}
        >
          <Box width={GUTTER_WIDTH} flexShrink={0}>
            <Text color={resolveColor(theme, tone)} bold>
              {icon}
            </Text>
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            <Text wrap="wrap">
              {block.title ? (
                <Text color={resolveColor(theme, tone)}>
                  {block.title}
                  {': '}
                </Text>
              ) : null}
              <Text color={resolveColor(theme, 'secondary')}>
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
      const subtle = resolveColor(theme, 'subtle');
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
      const visibleItems = isFullExpanded
        ? items
        : items.slice(0, MAX_COLLAPSED_REFS);
      const hiddenCount = items.length - visibleItems.length;
      return (
        <Box
          flexDirection="column"
          marginTop={0}
          marginBottom={1}
          paddingLeft={GUTTER_WIDTH}
          paddingRight={GUTTER_WIDTH}
        >
          {visibleItems.map((line, idx) => (
            <Box key={`${block.id}-${idx}`} flexDirection="row">
              <Box width={2} flexShrink={0}>
                <Text color={subtle}>{FEED_ICONS.continuation}</Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text color={muted} wrap="wrap">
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
                  <Text color={subtle}>{`… show more ${hiddenCount}`}</Text>
                  <ExpandHint
                    level={resolvedLevel}
                    hasToolGroups={hasToolGroups}
                    mode="expand-only"
                    theme={theme}
                    prefix=" "
                  />
                </Text>
              </Box>
            </Box>
          ) : null}
        </Box>
      );
    }

    case 'goal_achieved': {
      const success = resolveColor(theme, 'success');
      const muted = resolveColor(theme, 'muted');
      return (
        <Box
          flexDirection="column"
          marginTop={0}
          marginBottom={1}
          paddingRight={GUTTER_WIDTH}
        >
          <Box flexDirection="row">
            <Box width={GUTTER_WIDTH} flexShrink={0}>
              <Text color={success} bold>
                {FEED_ICONS.goal}
              </Text>
            </Box>
            <Box flexGrow={1} flexShrink={1}>
              <Text color={success} bold>
                {t(lang, 'goal.achieved.title')}
              </Text>
            </Box>
          </Box>
          {block.summary ? (
            <Box flexDirection="row">
              <Box width={GUTTER_WIDTH} flexShrink={0} />
              <Box flexGrow={1} flexShrink={1}>
                <Text color={muted} wrap="wrap">
                  {block.summary}
                </Text>
              </Box>
            </Box>
          ) : null}
        </Box>
      );
    }
  }
};
