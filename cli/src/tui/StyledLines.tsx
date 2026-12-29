import React from 'react';
import { Box, Text } from 'ink';
import { formatTerminalHyperlink } from '../render/fileLinks.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { RenderBodyLine, RenderBodyView } from '../render/tools/types.js';

export const StyledLines: React.FC<{
  readonly lines: readonly RenderBodyLine[];
  readonly theme: ThemePalette;
  readonly indent?: string;
}> = ({ lines, theme, indent = '' }) => {
  return (
    <Box flexDirection="column">
      {lines.map((line, lineIdx) => (
        <Text key={lineIdx} wrap="wrap">
          {indent}
          {line.spans.map((span, spanIdx) => (
            <Text
              key={spanIdx}
              color={resolveColor(theme, span.color)}
              bold={span.bold}
              dimColor={span.dim}
            >
              {formatTerminalHyperlink(
                span.text,
                span.href,
                resolveColor(theme, span.underlineColor),
              )}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
};

export const ToolBodyView: React.FC<{
  readonly body: RenderBodyView;
  readonly theme: ThemePalette;
  readonly showTreeBranch?: boolean;
}> = ({ body, theme, showTreeBranch = true }) => {
  const mutedColor = resolveColor(theme, 'muted');
  const firstPrefix = showTreeBranch ? '  ⎿  ' : '  ';
  const contPrefix = showTreeBranch ? '     ' : '  ';

  const topHint =
    body.truncationHint?.position === 'top' ? body.truncationHint.text : null;
  const bottomHint =
    body.truncationHint?.position === 'bottom'
      ? body.truncationHint.text
      : null;

  return (
    <Box flexDirection="column">
      {topHint && (
        <Text color={mutedColor} dimColor>
          {firstPrefix}
          {topHint}
        </Text>
      )}
      {body.lines.map((line, idx) => {
        const prefix = !topHint && idx === 0 ? firstPrefix : contPrefix;
        return (
          <Text key={idx} wrap="wrap">
            <Text color={mutedColor} dimColor>
              {prefix}
            </Text>
            {line.spans.map((span, spanIdx) => (
              <Text
                key={spanIdx}
                color={resolveColor(theme, span.color)}
                bold={span.bold}
                dimColor={span.dim}
              >
                {formatTerminalHyperlink(
                span.text,
                span.href,
                resolveColor(theme, span.underlineColor),
              )}
              </Text>
            ))}
          </Text>
        );
      })}
      {bottomHint && (
        <Text color={mutedColor} dimColor>
          {contPrefix}
          {bottomHint}
        </Text>
      )}
    </Box>
  );
};
