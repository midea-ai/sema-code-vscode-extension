import React, { useEffect, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const CHARACTERS = ['·', '✢', '✳', '∗', '✻', '✽'] as const;
const FRAMES: readonly string[] = [
  ...CHARACTERS,
  ...[...CHARACTERS].reverse(),
];

export interface ProcessingSpinnerProps {
  readonly inProgress?: string;
  readonly nextProgress?: string;
  readonly accumulatedSeconds?: number;
  readonly theme: ThemePalette;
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

export function formatSpinnerMessage(message?: string): string {
  const trimmed = (message ?? '').trim();
  if (!trimmed) {
    return 'Working…';
  }
  return `${trimmed.replace(/[.…]{1,3}$/, '')}…`;
}

export const ProcessingSpinner: React.FC<ProcessingSpinnerProps> = React.memo(
  ({
    inProgress = '',
    nextProgress = '',
    accumulatedSeconds = 0,
    theme,
  }) => {
    const [frame, setFrame] = useState(0);
    const [elapsedTime, setElapsedTime] = useState(accumulatedSeconds);
    const startTimeRef = useRef(Date.now() - accumulatedSeconds * 1000);

    useEffect(() => {
      const timer = setInterval(() => {
        setFrame((f) => (f + 1) % FRAMES.length);
      }, 120);
      return () => clearInterval(timer);
    }, []);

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
    const displayMessage = formatSpinnerMessage(inProgress);
    const trimmedNext = nextProgress.trim();

    return (
      <Box flexDirection="column" marginBottom={1}>
        <Box flexDirection="row">
          <Box width={2} flexShrink={0}>
            <Text color={accentColor}>{FRAMES[frame]}</Text>
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            <Text wrap="truncate-end">
              <Text color={primaryColor}>{displayMessage}</Text>
              <Text color={mutedColor} dimColor>
                {` (${formatSpinnerTime(elapsedTime)} · esc to interrupt)`}
              </Text>
            </Text>
          </Box>
        </Box>
        {trimmedNext ? (
          <Box flexDirection="row">
            <Box width={2} flexShrink={0} />
            <Box flexGrow={1} flexShrink={1}>
              <Text color={mutedColor} dimColor wrap="truncate-end">
                {`next: ${trimmedNext}`}
              </Text>
            </Box>
          </Box>
        ) : null}
      </Box>
    );
  },
);
