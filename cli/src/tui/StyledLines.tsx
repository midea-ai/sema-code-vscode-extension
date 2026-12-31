import React from 'react';
import { Box, Text } from 'ink';
import { formatTerminalHyperlink } from '../render/fileLinks.js';
import { FEED_ICONS } from '../render/icons.js';
import { displayWidth } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type {
  RenderBodyLine,
  RenderBodyView,
  StyledSpan,
} from '../render/tools/types.js';

function isEmptyLine(line: RenderBodyLine): boolean {
  return line.spans.every((span) => span.text.length === 0);
}

function renderSpanText(span: StyledSpan, theme: ThemePalette): string {
  return formatTerminalHyperlink(
    span.text,
    span.href,
    resolveColor(theme, span.underlineColor),
  );
}

/**
 * Renders a single `RenderBodyLine` while hoisting uniform or trailing explicit
 * foreground color onto the outer `<Text>` node.
 *
 * Ink 5.1 applies outer `<Text>` transforms line-by-line after `wrap-ansi`,
 * whereas nested `<Text color="#hex">` applies TrueColor SGR 38;2 before
 * wrapping and `wrap-ansi` drops 24-bit foreground codes on continuation lines
 * (causing wrapped lines to fall back to terminal default `primary`). Hoisting
 * the color to the outer `<Text>` ensures every wrapped line keeps its color.
 */
function renderStyledLineText(
  line: RenderBodyLine,
  theme: ThemePalette,
): React.ReactNode {
  const wrap = line.wrap ?? 'wrap';
  const nonEmpty = line.spans.filter((s) => s.text.length > 0);

  if (nonEmpty.length === 0) {
    return <Text wrap={wrap} />;
  }

  const first = nonEmpty[0];
  const uniformStyle = nonEmpty.every(
    (s) =>
      s.color === first.color &&
      s.bgColor === first.bgColor &&
      Boolean(s.bold) === Boolean(first.bold) &&
      Boolean(s.dim) === Boolean(first.dim),
  );

  if (uniformStyle) {
    return (
      <Text
        wrap={wrap}
        color={resolveColor(theme, first.color)}
        backgroundColor={resolveColor(theme, first.bgColor)}
        bold={first.bold}
        dimColor={first.dim}
      >
        {line.spans.map((span) => renderSpanText(span, theme)).join('')}
      </Text>
    );
  }

  const allHaveExplicitColor = nonEmpty.every((s) => s.color !== undefined);
  const trailingColorToken = allHaveExplicitColor
    ? nonEmpty[nonEmpty.length - 1].color
    : undefined;
  const outerColor = resolveColor(theme, trailingColorToken);

  return (
    <Text wrap={wrap} color={outerColor}>
      {line.spans.map((span, spanIdx) => {
        const text = renderSpanText(span, theme);
        const matchesOuter =
          trailingColorToken !== undefined &&
          span.color === trailingColorToken &&
          !span.bgColor &&
          !span.bold &&
          !span.dim;
        if (matchesOuter) {
          return <React.Fragment key={spanIdx}>{text}</React.Fragment>;
        }
        return (
          <Text
            key={spanIdx}
            color={resolveColor(theme, span.color)}
            backgroundColor={resolveColor(theme, span.bgColor)}
            bold={span.bold}
            dimColor={span.dim}
          >
            {text}
          </Text>
        );
      })}
    </Text>
  );
}

export const StyledLines: React.FC<{
  readonly lines: readonly RenderBodyLine[];
  readonly theme: ThemePalette;
  readonly indent?: string;
}> = ({ lines, theme, indent = '' }) => {
  const indentWidth = displayWidth(indent);
  return (
    <Box flexDirection="column">
      {lines.map((line, lineIdx) => {
        if (!indent && isEmptyLine(line)) {
          return <Box key={lineIdx} height={1} />;
        }
        if (indentWidth > 0) {
          return (
            <Box key={lineIdx} flexDirection="row">
              <Box width={indentWidth} flexShrink={0}>
                <Text>{indent}</Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                {renderStyledLineText(line, theme)}
              </Box>
            </Box>
          );
        }
        return (
          <React.Fragment key={lineIdx}>
            {renderStyledLineText(line, theme)}
          </React.Fragment>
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
        const prefixWidth = displayWidth(prefix);
        if (prefixWidth > 0) {
          return (
            <Box key={idx} flexDirection="row">
              <Box width={prefixWidth} flexShrink={0}>
                <Text color={subtleColor}>{prefix}</Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                {renderStyledLineText(line, theme)}
              </Box>
            </Box>
          );
        }
        return (
          <React.Fragment key={idx}>
            {renderStyledLineText(line, theme)}
          </React.Fragment>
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
