import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { ToolBlock } from '../session/types.js';
import { resolveColor, type ThemeColor, type ThemePalette } from '../render/theme.js';
import type { RenderContext, ToolRendererRegistry } from '../render/tools/types.js';
import { ToolBodyView } from './StyledLines.js';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export const SpinnerGlyph: React.FC<{ readonly color?: string }> = ({ color }) => {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setFrame((prev) => (prev + 1) % SPINNER_FRAMES.length);
    }, 80);
    return () => clearInterval(timer);
  }, []);

  return <Text color={color}>{SPINNER_FRAMES[frame]}</Text>;
};

interface ToolBlockViewProps {
  readonly block: ToolBlock;
  readonly registry: ToolRendererRegistry;
  readonly terminalWidth: number;
  readonly workingDir: string;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly expanded?: boolean;
}

export const ToolBlockView: React.FC<ToolBlockViewProps> = ({
  block,
  registry,
  terminalWidth,
  workingDir,
  theme,
  lang,
  expanded = false,
}) => {
  const renderer = registry.resolve(block.toolName);
  const ctx: RenderContext = {
    terminalWidth,
    workingDir,
    expanded,
    theme,
    lang,
  };

  const header = renderer.renderHeader(block, ctx);
  const body = renderer.renderBody ? renderer.renderBody(block, ctx) : null;

  let glyphNode: React.ReactNode;
  let actionTone: ThemeColor | undefined = header.tone;

  if (block.status === 'running') {
    glyphNode = <SpinnerGlyph color={resolveColor(theme, 'accent')} />;
  } else if (block.status === 'error') {
    glyphNode = <Text color={resolveColor(theme, 'error')}>✗</Text>;
    actionTone = 'error';
  } else if (block.status === 'denied' || block.status === 'interrupted') {
    glyphNode = <Text color={resolveColor(theme, 'warning')}>⊘</Text>;
    actionTone = 'warning';
  } else {
    glyphNode = <Text color={resolveColor(theme, 'success')}>●</Text>;
  }

  const displayAction =
    block.status === 'error'
      ? `Error · ${header.action}`
      : block.status === 'denied'
        ? `Denied · ${header.action}`
        : block.status === 'interrupted'
          ? `Interrupted · ${header.action}`
          : header.action;

  return (
    <Box flexDirection="column" marginBottom={0}>
      <Text wrap="truncate-end">
        {glyphNode}
        <Text> </Text>
        <Text color={resolveColor(theme, actionTone)} bold>
          {displayAction}
        </Text>
        {header.target ? (
          <>
            <Text color={resolveColor(theme, 'muted')}>(</Text>
            <Text color={resolveColor(theme, 'secondary')}>{header.target}</Text>
            <Text color={resolveColor(theme, 'muted')}>)</Text>
          </>
        ) : null}
        {header.badges?.map((badge, idx) => (
          <Text key={idx} color={resolveColor(theme, badge.tone ?? 'muted')}>
            {'  '}
            {badge.text}
          </Text>
        ))}
        {block.autoApproved ? (
          <Text color={resolveColor(theme, 'muted')} dimColor>
            {'  [auto]'}
          </Text>
        ) : null}
      </Text>
      {body && body.lines.length > 0 ? (
        <ToolBodyView body={body} theme={theme} />
      ) : null}
    </Box>
  );
};
