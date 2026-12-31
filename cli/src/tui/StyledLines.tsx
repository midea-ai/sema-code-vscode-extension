import React from 'react';
import { Box, Text } from 'ink';
import { formatTerminalHyperlink } from '../render/fileLinks.js';
import { FEED_ICONS } from '../render/icons.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { RenderBodyLine, RenderBodyView } from '../render/tools/types.js';

function isEmptyLine(line: RenderBodyLine): boolean {
  return line.spans.every((span) => span.text.length === 0);
}

export const StyledLines: React.FC<{
  readonly lines: readonly RenderBodyLine[];
  readonly theme: ThemePalette;
  readonly indent?: string;
}> = ({ lines, theme, indent = '' }) => {
  return (
    <Box flexDirection="column">
      {lines.map((line, lineIdx) => {
        if (!indent && isEmptyLine(line)) {
          return <Box key={lineIdx} height={1} />;
        }
        return (
          <Text key={lineIdx} wrap={line.wrap ?? 'wrap'}>
            {indent}
            {line.spans.map((span, spanIdx) => (
              <Text
                key={spanIdx}
                color={resolveColor(theme, span.color)}
                backgroundColor={resolveColor(theme, span.bgColor)}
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
    </Box>
  );
};

export const ToolBodyView: React.FC<{
  readonly body: RenderBodyView;
  readonly theme: ThemePalette;
  readonly showTreeBranch?: boolean;
  readonly indent?: string;
}> = ({ body, theme, showTreeBranch = false, indent = '' }) => {
  const subtleColor = resolveColor(theme, 'subtle');
  const firstPrefix = showTreeBranch ? `  ${FEED_ICONS.continuation}  ` : indent;
  const contPrefix = showTreeBranch ? '     ' : indent;

  const topHint =
    body.truncationHint?.position === 'top' ? body.truncationHint.text : null;
  const bottomHint =
    body.truncationHint?.position === 'bottom'
      ? body.truncationHint.text
      : null;

  return (
    <Box flexDirection="column">
      {topHint && (
        <Text color={subtleColor} wrap="truncate-end">
          {firstPrefix}
          {topHint}
        </Text>
      )}
      {body.lines.map((line, idx) => {
        const prefix = !topHint && idx === 0 ? firstPrefix : contPrefix;
        if ((!prefix || !prefix.trim()) && isEmptyLine(line)) {
          return <Box key={idx} height={1} />;
        }
        return (
          <Text key={idx} wrap={line.wrap ?? 'wrap'}>
            {prefix ? <Text color={subtleColor}>{prefix}</Text> : null}
            {line.spans.map((span, spanIdx) => (
              <Text
                key={spanIdx}
                color={resolveColor(theme, span.color)}
                backgroundColor={resolveColor(theme, span.bgColor)}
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
        <Text color={subtleColor} wrap="truncate-end">
          {contPrefix}
          {bottomHint}
        </Text>
      )}
    </Box>
  );
};
