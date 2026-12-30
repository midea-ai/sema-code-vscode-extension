import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { t, type CliLang } from '../i18n/index.js';
import { writeClipboard } from '../platform/clipboard.js';
import { renderMarkdown } from '../render/markdown.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { QuickChatEntry, SessionController } from '../session/types.js';
import { StyledLines } from './StyledLines.js';

type QuickChatMode = 'ask' | 'waiting' | 'result';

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

  useEffect(() => {
    if (quickChat && quickChat.id !== seenId) {
      setSeenId(quickChat.id);
      setPendingQuestion('');
      setStatusMessage(null);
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
    if (input === 'n' || input === 'N') {
      setDraft('');
      setStatusMessage(null);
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
  const innerWidth = Math.max(36, terminalWidth - 6);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={info}
      paddingX={1}
      marginBottom={1}
      width={Math.max(40, terminalWidth - 2)}
    >
      <Box justifyContent="space-between">
        <Text color={info} bold>
          💡 {t(lang, 'quickchat.title')}
        </Text>
        <Text color={muted} dimColor>
          {t(lang, 'quickchat.subtitle')}
        </Text>
      </Box>

      {mode === 'ask' && (
        <Box flexDirection="column" marginTop={1}>
          <Text color={muted}>{t(lang, 'quickchat.questionLabel')}</Text>
          <Text wrap="wrap">
            <Text color={accent} bold>
              {'❯ '}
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
              ❯ {pendingQuestion}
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
                <Text color={accent}>❯ </Text>
                {quickChat.question}
              </Text>
            </Box>
          )}
          <StyledLines
            lines={renderMarkdown(quickChat.content, innerWidth, { workingDir })}
            theme={theme}
          />
        </Box>
      )}

      {statusMessage && (
        <Box marginTop={1}>
          <Text color={accent} wrap="wrap">
            ℹ {statusMessage}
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
