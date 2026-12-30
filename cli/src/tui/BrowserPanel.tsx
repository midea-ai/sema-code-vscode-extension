import React, { useCallback, useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type {
  BrowserControlService,
  BrowserControlStatus,
} from '../features/browser-control/types.js';
import { t, type CliLang } from '../i18n/index.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

export interface BrowserPanelProps {
  readonly browserService: BrowserControlService;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onSlashSuggestionsChanged?: () => void;
  readonly onClose: () => void;
}

export const BrowserPanel: React.FC<BrowserPanelProps> = ({
  browserService,
  theme,
  lang,
  onSlashSuggestionsChanged,
  onClose,
}) => {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<BrowserControlStatus | null>(null);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const st = await browserService.getStatus();
      setStatus(st);
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : String(err),
        error: true,
      });
    } finally {
      setLoading(false);
    }
  }, [browserService]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleToggle = useCallback(
    async (target: boolean) => {
      setBusy(true);
      setMessage(null);
      try {
        const next = await browserService.setEnabled(target);
        setStatus(next);
        onSlashSuggestionsChanged?.();
        setMessage({
          text: t(
            lang,
            next.enabled ? 'browser.msg.enabled' : 'browser.msg.disabled',
          ),
        });
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setBusy(false);
      }
    },
    [browserService, lang, onSlashSuggestionsChanged],
  );

  useInput((input, key) => {
    if (busy) return;
    if (key.escape) {
      onClose();
      return;
    }
    if (input === 'r' || input === 'R') {
      setMessage({ text: t(lang, 'res.refreshed') });
      void loadStatus();
      return;
    }
    if ((input === ' ' || key.return) && status) {
      void handleToggle(!status.enabled);
    }
  });

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={resolveColor(theme, 'accent')}
      paddingX={1}
      marginBottom={1}
    >
      <Text bold color={resolveColor(theme, 'accent')}>
        {t(lang, 'browser.title')}
      </Text>
      <Text color={resolveColor(theme, 'muted')}>
        {t(lang, 'browser.subtitle')}
      </Text>

      {(loading || busy) && (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {busy ? t(lang, 'browser.applying') : t(lang, 'common.loading')}
          </Text>
        </Box>
      )}

      {!loading && !busy && status && (
        <Box flexDirection="column" marginTop={1}>
          <Text>
            <Text color={resolveColor(theme, 'secondary')}>
              {t(lang, 'browser.statusLabel')}:{' '}
            </Text>
            <Text
              bold
              color={resolveColor(theme, status.enabled ? 'success' : 'warning')}
            >
              {status.enabled
                ? t(lang, 'res.enabled')
                : t(lang, 'res.disabled')}
            </Text>
          </Text>
          <Text color={resolveColor(theme, 'muted')}>
            {'  '}• Chrome MCP (user):{' '}
            {status.mcpInstalled
              ? `${t(lang, 'browser.installed')}${status.mcpConnectStatus ? ` (${status.mcpConnectStatus})` : ''}`
              : t(lang, 'browser.notInstalled')}
          </Text>
          <Text color={resolveColor(theme, 'muted')}>
            {'  '}• chrome-use Skill (user):{' '}
            {status.skillInstalled
              ? t(lang, 'browser.installed')
              : t(lang, 'browser.notInstalled')}
          </Text>
          {status.mcpError && (
            <Text color={resolveColor(theme, 'error')} wrap="wrap">
              {'  '}! {status.mcpError}
            </Text>
          )}
        </Box>
      )}

      {message && (
        <Box marginTop={1}>
          <Text
            color={resolveColor(theme, message.error ? 'error' : 'success')}
          >
            {message.text}
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text color={resolveColor(theme, 'muted')} dimColor>
          {t(lang, 'browser.hint')}
        </Text>
      </Box>
    </Box>
  );
};
