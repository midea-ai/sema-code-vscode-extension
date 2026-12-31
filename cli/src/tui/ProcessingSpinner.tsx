import React, { useEffect, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { STATUS_ICONS } from '../render/icons.js';
import { displayWidth, truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { FeedBlock, TodoItem } from '../session/types.js';
import { SpinnerGlyph } from './ToolBlockView.js';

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
    const subtleColor = resolveColor(theme, 'subtle');
    const successColor = resolveColor(theme, 'success');

    const completedCount = todos.filter((item) => item.status === 'completed').length;
    const hasActiveTodos = todos.length > 0 && completedCount < todos.length;
    const stepWord = todos.length === 1 ? 'step' : 'steps';
    const stepsPrefix = hasActiveTodos
      ? `${completedCount}/${todos.length} ${stepWord} · `
      : '';
    const timeSuffix =
      elapsedTime > 0 ? ` (${formatSpinnerTime(elapsedTime)})` : '';

    const contentBudget = Math.max(16, terminalWidth - 4);
    const statusTextBudget = Math.max(
      8,
      contentBudget - displayWidth(stepsPrefix) - displayWidth(timeSuffix),
    );
    const clippedStatusText = truncateEnd(displayedText, statusTextBudget);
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
            <SpinnerGlyph color={subtleColor} />
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            <Text color={subtleColor} wrap="truncate-end">
              {stepsPrefix}
              {clippedStatusText}
              {timeSuffix}
            </Text>
          </Box>
        </Box>
        {hasActiveTodos && todos.map(renderTodoItem)}
      </Box>
    );
  },
);
