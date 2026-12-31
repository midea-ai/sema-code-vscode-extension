import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { t, type CliLang } from '../i18n/index.js';
import { writeClipboard } from '../platform/clipboard.js';
import { STATUS_ICONS, UI_ICONS } from '../render/icons.js';
import { renderMarkdown } from '../render/markdown.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { QuickChatEntry, SessionController } from '../session/types.js';
import { StyledLines } from './StyledLines.js';

type QuickChatMode = 'ask' | 'waiting' | 'result';

const RESULT_VIEW_LINES = 14;

export interface QuickChatPanelProps {
  readonly controller: SessionController;
  readonly quickChat: QuickChatEntry | null;
  readonly terminalWidth: number;
  readonly workingDir?: string;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onClose: () => void;
}

export const QuickChatPanel: React.FC<QuickChatPanelProps> = ({
  controller,
  quickChat,
  terminalWidth,
  workingDir,
  theme,
  lang,
  onClose,
}) => {
  const [mode, setMode] = useState<QuickChatMode>(() =>
    quickChat ? 'result' : 'ask',
  );
  const [draft, setDraft] = useState('');
  const [pendingQuestion, setPendingQuestion] = useState('');
  const [seenId, setSeenId] = useState<string | null>(quickChat?.id ?? null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [scrollOffset, setScrollOffset] = useState(0);

  const innerWidth = Math.max(36, terminalWidth - 6);
  const resultLines = useMemo(
    () =>
      quickChat
        ? renderMarkdown(quickChat.content, innerWidth, { workingDir })
        : [],
    [quickChat, innerWidth, workingDir],
  );
  const maxScroll = Math.max(0, resultLines.length - RESULT_VIEW_LINES);

  useEffect(() => {
    if (quickChat && quickChat.id !== seenId) {
      setSeenId(quickChat.id);
      setPendingQuestion('');
      setStatusMessage(null);
      setScrollOffset(0);
      setMode('result');
    }
  }, [quickChat, seenId]);

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      controller.dismissQuickChat?.();
      onClose();
      return;
    }

    if (mode === 'ask') {
      if (key.escape) {
        onClose();
        return;
      }
      if (key.return) {
        const question = draft.trim();
        if (!question) {
          onClose();
          return;
        }
        setPendingQuestion(question);
        setDraft('');
        setStatusMessage(null);
        setMode('waiting');
        controller.sendInput(`/quickchat ${question}`, `/quickchat ${question}`);
        return;
      }
      if (key.backspace || key.delete) {
        setDraft((prev) => prev.slice(0, -1));
        return;
      }
      if (!key.ctrl && !key.meta && input) {
        setDraft((prev) => prev + input);
      }
      return;
    }

    if (mode === 'waiting') {
      if (key.escape) {
        onClose();
      }
      return;
    }

    // Result mode
    if (key.escape || key.return) {
      controller.dismissQuickChat?.();
      onClose();
      return;
    }
    if (key.upArrow || input === 'k') {
      setScrollOffset((prev) => Math.max(0, prev - 1));
      return;
    }
    if (key.downArrow || input === 'j') {
      setScrollOffset((prev) => Math.min(maxScroll, prev + 1));
      return;
    }
    if (key.pageUp) {
      setScrollOffset((prev) => Math.max(0, prev - RESULT_VIEW_LINES));
      return;
    }
    if (key.pageDown) {
      setScrollOffset((prev) => Math.min(maxScroll, prev + RESULT_VIEW_LINES));
      return;
    }
    if (input === 'g') {
      setScrollOffset(0);
      return;
    }
    if (input === 'G') {
      setScrollOffset(maxScroll);
      return;
    }
    if (input === 'n' || input === 'N') {
      setDraft('');
      setStatusMessage(null);
      setScrollOffset(0);
      setMode('ask');
      return;
    }
    if ((input === 'c' || input === 'C') && quickChat?.content) {
      void writeClipboard(quickChat.content).then((res) => {
        if (res.ok) {
          setStatusMessage(
            t(lang, 'quickchat.copied', {
              chars: quickChat.content.length,
              method: res.method,
            }),
          );
        } else {
          setStatusMessage(t(lang, 'quickchat.copyFailed', { error: res.error }));
        }
      });
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const info = resolveColor(theme, 'accent');

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={info}
      paddingX={1}
      marginBottom={1}
      width={Math.max(40, terminalWidth - 2)}
    >
      <Text color={info} bold>
        💡 {t(lang, 'quickchat.title')}
      </Text>

      {mode === 'ask' && (
        <Box flexDirection="column" marginTop={1}>
          <Text color={muted}>{t(lang, 'quickchat.questionLabel')}</Text>
          <Text wrap="wrap">
            <Text color={accent} bold>
              {`${UI_ICONS.pointer} `}
            </Text>
            {draft ? (
              <Text>{draft}▌</Text>
            ) : (
              <Text color={muted} dimColor>
                {t(lang, 'quickchat.inputPlaceholder')}
              </Text>
            )}
          </Text>
        </Box>
      )}

      {mode === 'waiting' && (
        <Box flexDirection="column" marginTop={1}>
          {pendingQuestion && (
            <Text bold wrap="wrap">
              {UI_ICONS.pointer} {pendingQuestion}
            </Text>
          )}
          <Text color={muted}>{t(lang, 'quickchat.sending')}</Text>
        </Box>
      )}

      {mode === 'result' && quickChat && (
        <Box flexDirection="column" marginTop={1}>
          {quickChat.question && (
            <Box marginBottom={1}>
              <Text bold wrap="wrap">
                <Text color={accent}>{UI_ICONS.pointer} </Text>
                {quickChat.question}
              </Text>
            </Box>
          )}
          <StyledLines
            lines={resultLines.slice(
              scrollOffset,
              scrollOffset + RESULT_VIEW_LINES,
            )}
            theme={theme}
          />
          {resultLines.length > RESULT_VIEW_LINES && (
            <Text color={muted} dimColor>
              {scrollOffset + 1}-
              {Math.min(scrollOffset + RESULT_VIEW_LINES, resultLines.length)}{' '}
              / {resultLines.length}
            </Text>
          )}
        </Box>
      )}

      {statusMessage && (
        <Box marginTop={1}>
          <Text color={accent} wrap="wrap">
            {STATUS_ICONS.info} {statusMessage}
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text color={muted} dimColor wrap="truncate-end">
          {mode === 'result'
            ? t(lang, 'quickchat.footer.result')
            : t(lang, 'quickchat.footer.ask')}
        </Text>
      </Box>
    </Box>
  );
};
