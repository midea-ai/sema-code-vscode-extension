import React, { useEffect, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { SPINNER_FRAMES, STATUS_ICONS } from '../render/icons.js';
import { displayWidth, truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { FeedBlock, TodoItem } from '../session/types.js';
import { useSpinnerTick } from './ToolBlockView.js';

const DEFAULT_THINKING_SWITCH_MS = 2_000;
const MIN_SENTENCE_DISPLAY_WIDTH = 6;
const WORKING_LABEL = 'Working…';

export interface ProcessingSpinnerProps {
  readonly thinkingSentence?: string | null;
  readonly thinkingSwitchMs?: number;
  readonly todos?: readonly TodoItem[];
  readonly terminalWidth?: number;
  readonly accumulatedSeconds?: number;
  readonly theme: ThemePalette;
}

function cleanThinkingSentence(raw: string): string {
  return raw
    .replace(/\*\*|__|`/g, '')
    .replace(/^[\s>*+#•-]+/, '')
    .replace(/^\d+[.)、]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。\.!！?？…]+$/, '')
    .trim();
}

/**
 * Extracts the latest completed sentence from streaming model reasoning.
 * Splits on Chinese sentence terminators (`。！？`), newlines, or ASCII `.!?`
 * followed by whitespace (avoiding splits inside filenames like `App.tsx`,
 * decimals like `3.14`, abbreviations like `e.g.`, or list numbers like `1. `).
 */
export function extractLatestThinkingSentence(
  reasoning?: string,
): string | null {
  if (!reasoning) return null;

  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < reasoning.length; i++) {
    const ch = reasoning[i];
    let isBoundary = false;

    if (ch === '\n' || ch === '。' || ch === '！' || ch === '？') {
      isBoundary = true;
    } else if (ch === '.' || ch === '!' || ch === '?') {
      const next = reasoning[i + 1];
      const prev = i > 0 ? reasoning[i - 1] : '';
      const followedBySpace = next !== undefined && /\s/.test(next);
      const isListNumber = ch === '.' && /\d/.test(prev);
      const isAbbrevOrEllipsis =
        ch === '.' && (prev === '.' || (i >= 2 && reasoning[i - 2] === '.'));
      if (followedBySpace && !isListNumber && !isAbbrevOrEllipsis) {
        isBoundary = true;
      }
    }

    if (isBoundary) {
      const cleaned = cleanThinkingSentence(reasoning.slice(start, i));
      if (displayWidth(cleaned) >= MIN_SENTENCE_DISPLAY_WIDTH) {
        sentences.push(cleaned);
      }
      start = i + 1;
    }
  }

  return sentences.length > 0 ? sentences[sentences.length - 1] : null;
}

/**
 * Returns the latest completed thinking sentence when the live turn is purely
 * in model reasoning (streaming reasoning, no assistant text yet, and no
 * running tool); otherwise returns `null` so the spinner shows `Working…`.
 */
export function getLiveThinkingSentence(
  liveBlocks: readonly FeedBlock[],
): string | null {
  if (
    liveBlocks.some(
      (block) => block.kind === 'tool' && block.tool.status === 'running',
    )
  ) {
    return null;
  }
  for (let i = liveBlocks.length - 1; i >= 0; i--) {
    const block = liveBlocks[i];
    if (block.kind === 'assistant' && block.streaming) {
      if (block.text.trim()) {
        return null;
      }
      return extractLatestThinkingSentence(block.reasoning);
    }
  }
  return null;
}

export function formatSpinnerTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) {
    return `${safe}s`;
  }
  const minutes = Math.floor(safe / 60);
  const remainingSeconds = safe % 60;
  return `${minutes}m${remainingSeconds}s`;
}

export interface ShimmerSegment {
  readonly text: string;
  readonly color: string | undefined;
}

function parseHexColor(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return null;
  const raw = match[1];
  return [
    parseInt(raw.slice(0, 2), 16),
    parseInt(raw.slice(2, 4), 16),
    parseInt(raw.slice(4, 6), 16),
  ];
}

function toHexColor(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function mixHexColor(a: string, b: string, t: number): string {
  const rgbA = parseHexColor(a);
  const rgbB = parseHexColor(b);
  if (!rgbA || !rgbB) return a;
  const clamped = Math.max(0, Math.min(1, t));
  return toHexColor(
    rgbA[0] + (rgbB[0] - rgbA[0]) * clamped,
    rgbA[1] + (rgbB[1] - rgbA[1]) * clamped,
    rgbA[2] + (rgbB[2] - rgbA[2]) * clamped,
  );
}

/**
 * Splits `text` into contiguous color runs with a smooth cosine highlight band
 * sweeping left-to-right across the text on top of the theme's `muted` base color.
 */
export function buildShimmerSegments(
  text: string,
  tick: number,
  theme: ThemePalette,
): ShimmerSegment[] {
  const mutedColor = resolveColor(theme, 'muted');
  if (!text || theme.noColor || !mutedColor || !parseHexColor(mutedColor)) {
    return text ? [{ text, color: mutedColor }] : [];
  }

  const totalCols = displayWidth(text);
  if (totalCols <= 0) {
    return [{ text, color: mutedColor }];
  }

  const secondaryColor = resolveColor(theme, 'secondary');
  const extreme = theme.appearance === 'light' ? '#0f172a' : '#ffffff';
  const peakColor = secondaryColor
    ? mixHexColor(secondaryColor, extreme, 0.65)
    : extreme;

  const bandHalfWidth = Math.max(2.5, Math.min(5, totalCols * 0.25));
  const sweepSteps = Math.max(
    14,
    Math.min(26, Math.round(totalCols * 0.55) + 10),
  );
  const pauseSteps = 5;
  const cycleSteps = sweepSteps + pauseSteps;
  const phase = ((tick % cycleSteps) + cycleSteps) % cycleSteps;

  if (phase >= sweepSteps) {
    return [{ text, color: mutedColor }];
  }

  const progress = phase / sweepSteps;
  const bandCenter = -bandHalfWidth + progress * (totalCols + bandHalfWidth * 2);

  const segments: Array<{ text: string; color: string }> = [];
  let col = 0;

  for (const ch of text) {
    const w = displayWidth(ch);
    if (w === 0 && segments.length > 0) {
      segments[segments.length - 1].text += ch;
      continue;
    }

    const charCenter = col + w / 2;
    col += w;

    const dist = Math.abs(charCenter - bandCenter) / bandHalfWidth;
    let color = mutedColor;
    if (dist < 1) {
      const intensity = 0.5 * (1 + Math.cos(Math.PI * dist));
      color = mixHexColor(mutedColor, peakColor, intensity);
    }

    const prev = segments[segments.length - 1];
    if (prev && prev.color === color) {
      prev.text += ch;
    } else {
      segments.push({ text: ch, color });
    }
  }

  return segments;
}

export const ProcessingSpinner: React.FC<ProcessingSpinnerProps> = React.memo(
  ({
    thinkingSentence = null,
    thinkingSwitchMs = DEFAULT_THINKING_SWITCH_MS,
    todos = [],
    terminalWidth = 80,
    accumulatedSeconds = 0,
    theme,
  }) => {
    const [elapsedTime, setElapsedTime] = useState(accumulatedSeconds);
    const startTimeRef = useRef(Date.now() - accumulatedSeconds * 1000);

    const candidateText = thinkingSentence?.trim() || WORKING_LABEL;
    const [displayedText, setDisplayedText] = useState(candidateText);
    const lastSwitchAtRef = useRef(Date.now());

    useEffect(() => {
      if (candidateText === displayedText) return;

      // Immediately enter/exit thinking mode; throttle transitions between two thinking sentences.
      const enteringOrLeavingThinking =
        displayedText === WORKING_LABEL || candidateText === WORKING_LABEL;
      const elapsedSinceSwitch = Date.now() - lastSwitchAtRef.current;

      if (
        enteringOrLeavingThinking ||
        thinkingSwitchMs <= 0 ||
        elapsedSinceSwitch >= thinkingSwitchMs
      ) {
        lastSwitchAtRef.current = Date.now();
        setDisplayedText(candidateText);
        return;
      }

      const remaining = thinkingSwitchMs - elapsedSinceSwitch;
      const timer = setTimeout(() => {
        lastSwitchAtRef.current = Date.now();
        setDisplayedText(candidateText);
      }, remaining);
      return () => clearTimeout(timer);
    }, [candidateText, displayedText, thinkingSwitchMs]);

    useEffect(() => {
      const timer = setInterval(() => {
        setElapsedTime(
          Math.floor((Date.now() - startTimeRef.current) / 1000),
        );
      }, 1000);
      return () => clearInterval(timer);
    }, []);

    useEffect(() => {
      startTimeRef.current = Date.now() - accumulatedSeconds * 1000;
      setElapsedTime(accumulatedSeconds);
    }, [accumulatedSeconds]);

    const accentColor = resolveColor(theme, 'accent');
    const primaryColor = resolveColor(theme, 'primary');
    const mutedColor = resolveColor(theme, 'muted');
    const successColor = resolveColor(theme, 'success');
    const spinnerTick = useSpinnerTick();

    const completedCount = todos.filter((item) => item.status === 'completed').length;
    const hasActiveTodos = todos.length > 0 && completedCount < todos.length;
    const stepWord = todos.length === 1 ? 'step' : 'steps';
    const stepsPrefix = hasActiveTodos
      ? `${completedCount}/${todos.length} ${stepWord} · `
      : '';
    const timeSuffix =
      elapsedTime > 0 ? ` ${formatSpinnerTime(elapsedTime)}` : '';

    const contentBudget = Math.max(16, terminalWidth - 4);
    const statusTextBudget = Math.max(
      8,
      contentBudget - displayWidth(stepsPrefix) - displayWidth(timeSuffix),
    );
    const clippedStatusText = truncateEnd(displayedText, statusTextBudget);
    const statusSegments = buildShimmerSegments(
      clippedStatusText,
      spinnerTick,
      theme,
    );
    const maxLineWidth = Math.max(24, terminalWidth - 6);

    const renderTodoItem = (item: TodoItem) => {
      const icon =
        item.status === 'completed'
          ? STATUS_ICONS.success
          : item.status === 'in_progress'
            ? STATUS_ICONS.inProgress
            : STATUS_ICONS.inactive;
      const iconColor =
        item.status === 'completed'
          ? successColor
          : item.status === 'in_progress'
            ? accentColor
            : primaryColor;
      const textColor =
        item.status === 'completed'
          ? mutedColor
          : item.status === 'in_progress'
            ? accentColor
            : primaryColor;
      const suffix =
        item.status === 'in_progress' && item.progressText
          ? ` — ${item.progressText}`
          : '';
      const text = truncateEnd(`${item.title}${suffix}`, maxLineWidth);
      return (
        <Box key={item.id} flexDirection="row">
          <Box width={2} flexShrink={0} />
          <Box flexGrow={1} flexShrink={1}>
            <Text wrap="truncate-end">
              <Text color={iconColor}>{icon} </Text>
              <Text color={textColor}>{text}</Text>
            </Text>
          </Box>
        </Box>
      );
    };

    return (
      <Box flexDirection="column" marginBottom={1} paddingRight={2}>
        <Box flexDirection="row">
          <Box width={2} flexShrink={0}>
            <Text color={mutedColor}>
              {SPINNER_FRAMES[spinnerTick % SPINNER_FRAMES.length]}
            </Text>
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            <Text color={mutedColor} wrap="truncate-end">
              {stepsPrefix}
              {statusSegments.map((seg, idx) =>
                seg.color && seg.color !== mutedColor ? (
                  <Text key={idx} color={seg.color}>
                    {seg.text}
                  </Text>
                ) : (
                  <React.Fragment key={idx}>{seg.text}</React.Fragment>
                ),
              )}
              {timeSuffix}
            </Text>
          </Box>
        </Box>
        {hasActiveTodos && todos.map(renderTodoItem)}
      </Box>
    );
  },
);
