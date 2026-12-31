import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { ToolBlock } from '../session/types.js';
import type { ExpandLevel } from '../render/expandHint.js';
import { formatTerminalHyperlink } from '../render/fileLinks.js';
import {
  FEED_ICONS,
  SPINNER_FRAMES,
  TOOL_ICONS,
} from '../render/icons.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRendererRegistry,
} from '../render/tools/types.js';
import { ToolBodyView } from './StyledLines.js';

let sharedSpinnerTick = 0;
let sharedSpinnerTimer: ReturnType<typeof setInterval> | null = null;
const spinnerListeners = new Set<(tick: number) => void>();

function subscribeSpinnerTick(listener: (tick: number) => void): () => void {
  spinnerListeners.add(listener);
  if (!sharedSpinnerTimer) {
    sharedSpinnerTimer = setInterval(() => {
      sharedSpinnerTick = (sharedSpinnerTick + 1) % 1_000_000;
      for (const fn of spinnerListeners) {
        fn(sharedSpinnerTick);
      }
    }, 80);
  }
  return () => {
    spinnerListeners.delete(listener);
    if (spinnerListeners.size === 0 && sharedSpinnerTimer) {
      clearInterval(sharedSpinnerTimer);
      sharedSpinnerTimer = null;
      sharedSpinnerTick = 0;
    }
  };
}

export function useSpinnerTick(): number {
  const [tick, setTick] = useState(sharedSpinnerTick);

  useEffect(() => {
    setTick(sharedSpinnerTick);
    return subscribeSpinnerTick(setTick);
  }, []);

  return tick;
}

export const SpinnerGlyph: React.FC<{ readonly color?: string }> = ({ color }) => {
  const tick = useSpinnerTick();

  return <Text color={color}>{SPINNER_FRAMES[tick % SPINNER_FRAMES.length]}</Text>;
};

interface ToolBlockViewProps {
  readonly block: ToolBlock;
  readonly registry: ToolRendererRegistry;
  readonly terminalWidth: number;
  readonly workingDir: string;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly expanded?: boolean;
  readonly expandLevel?: ExpandLevel;
  readonly hasToolGroups?: boolean;
  readonly hideBody?: boolean;
  readonly marginTop?: number;
  readonly precomputed?: {
    readonly header: ToolHeaderView;
    readonly body: RenderBodyView | null;
  };
  readonly isLast?: boolean;
  readonly inLastTurn?: boolean;
}

export const ToolBlockView: React.FC<ToolBlockViewProps> = ({
  block,
  registry,
  terminalWidth,
  workingDir,
  theme,
  lang,
  expanded = false,
  expandLevel,
  hasToolGroups,
  hideBody = false,
  marginTop = 0,
  precomputed,
  isLast = false,
  inLastTurn = true,
}) => {
  const renderer = precomputed ? null : registry.resolve(block.toolName);
  const ctx: RenderContext | null = precomputed
    ? null
    : {
        terminalWidth,
        workingDir,
        expanded,
        expandLevel,
        hasToolGroups,
        isLast,
        inLastTurn,
        theme,
        lang,
      };

  const header = precomputed
    ? precomputed.header
    : renderer!.renderHeader(block, ctx!);
  const body = precomputed
    ? hideBody
      ? null
      : precomputed.body
    : !hideBody && renderer!.renderBody
      ? renderer!.renderBody(block, ctx!)
      : null;
  const hasBody = Boolean(body && body.lines.length > 0);

  const secondaryColor = resolveColor(theme, 'secondary');
  const subtleColor = resolveColor(theme, 'subtle');
  let glyphNode: React.ReactNode;

  if (block.status === 'running') {
    glyphNode = <SpinnerGlyph color={resolveColor(theme, 'accent')} />;
  } else if (block.status === 'error') {
    // Matches VS Code ToolErrorRow: only the error icon is red; verb stays muted, target secondary
    glyphNode = <Text color={resolveColor(theme, 'error')}>{TOOL_ICONS.error}</Text>;
  } else if (block.status === 'denied') {
    glyphNode = (
      <Text color={resolveColor(theme, 'warning')}>{TOOL_ICONS.denied}</Text>
    );
  } else if (block.status === 'interrupted') {
    // Matches VS Code: sub_agent shows error icon; other tools keep normal icon & neutral colors
    glyphNode =
      block.toolName === 'sub_agent' ? (
        <Text color={resolveColor(theme, 'error')}>{TOOL_ICONS.error}</Text>
      ) : (
        <Text color={secondaryColor}>{header.icon ?? FEED_ICONS.fallbackDot}</Text>
      );
  } else if (header.iconTone) {
    glyphNode = (
      <Text color={resolveColor(theme, header.iconTone)}>
        {header.icon ?? FEED_ICONS.fallbackDot}
      </Text>
    );
  } else {
    glyphNode = <Text color={secondaryColor}>{header.icon ?? FEED_ICONS.fallbackDot}</Text>;
  }

  // Neutral hierarchy:
  // primary (assistant body) > secondary (tool header: icon/verb/target) > muted (bash command) > subtle (tool body/suffix/borders)
  const actionColor = resolveColor(theme, header.tone ?? 'secondary');
  const targetColor = secondaryColor;
  const renderedTarget = header.target
    ? formatTerminalHyperlink(header.target, header.targetHref, subtleColor)
    : null;

  return (
    <Box flexDirection="column" marginTop={marginTop}>
      <Text wrap="truncate-end">
        {glyphNode}
        <Text> </Text>
        <Text color={actionColor}>{header.action}</Text>
        {renderedTarget ? (
          <>
            <Text> </Text>
            <Text color={targetColor}>{renderedTarget}</Text>
          </>
        ) : null}
        {header.suffix ? (
          <Text color={subtleColor}>
            {' '}
            {header.suffix}
          </Text>
        ) : null}
        {header.badges?.map((badge, idx) => (
          <Text
            key={idx}
            color={resolveColor(theme, badge.tone ?? 'muted')}
          >
            {idx === 0 ? '  ' : ' '}
            {badge.text}
          </Text>
        ))}
      </Text>
      {hasBody && body ? (
        <ToolBodyView body={body} theme={theme} indent="  " />
      ) : null}
    </Box>
  );
};
