import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { homedir } from 'node:os';
import { sep } from 'node:path';
import { Box, Text, useInput } from 'ink';
import { UI_ICONS } from '../render/icons.js';
import {
  detectSources,
  executeImport,
  previewImport,
} from '../features/import-config/importer.js';
import { createNodeImportFs } from '../features/import-config/nodeFs.js';
import {
  CATEGORY_LABELS,
  SOURCE_LABELS,
  type ImportCore,
  type ImportItem,
  type ImportPreview,
  type ImportResult,
  type ImportRoots,
  type ImportScope,
  type ImportSource,
  type SourceStatus,
} from '../features/import-config/types.js';
import { t, type CliLang } from '../i18n/index.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE = 10;

type PanelStep = 'sources' | 'preview';

export interface ImportPanelProps {
  readonly importCore: ImportCore;
  readonly workingDir: string;
  readonly semaRootDir: string;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onSlashSuggestionsChanged?: () => void;
  readonly onClose: () => void;
}

export const ImportPanel: React.FC<ImportPanelProps> = ({
  importCore,
  workingDir,
  semaRootDir,
  terminalWidth,
  theme,
  lang,
  onSlashSuggestionsChanged,
  onClose,
}) => {
  const fs = useMemo(() => createNodeImportFs(), []);
  const roots = useMemo<ImportRoots>(
    () => ({
      home: homedir(),
      semaRoot: semaRootDir,
      project: workingDir,
      sep,
    }),
    [semaRootDir, workingDir],
  );

  const [step, setStep] = useState<PanelStep>('sources');
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [statuses, setStatuses] = useState<readonly SourceStatus[]>([]);
  const [sourceIndex, setSourceIndex] = useState(0);

  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [scopeTab, setScopeTab] = useState<ImportScope>('project');
  const [selectedIds, setSelectedIds] = useState<
    Record<ImportScope, ReadonlySet<string>>
  >({
    project: new Set(),
    user: new Set(),
  });
  const [itemIndex, setItemIndex] = useState(0);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);

  const detectedSources = useMemo(
    () => statuses.filter((s) => s.detected).map((s) => s.source),
    [statuses],
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    void detectSources(fs, roots)
      .then((res) => {
        if (!active) return;
        setStatuses(res);
      })
      .catch((err) => {
        if (!active) return;
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fs, roots]);

  const openSourcePreview = useCallback(
    async (source: ImportSource) => {
      setLoading(true);
      setMessage(null);
      try {
        const res = await previewImport(fs, roots, importCore, source);
        setPreview(res);
        const hasProjectItems = res.categories.some((c) =>
          c.items.some((i) => i.scope === 'project'),
        );
        setScopeTab(hasProjectItems ? 'project' : 'user');
        const pick = (scope: ImportScope) =>
          new Set(
            res.categories.flatMap((c) =>
              c.items
                .filter((i) => i.scope === scope && !i.exists)
                .map((i) => i.id),
            ),
          );
        setSelectedIds({
          project: pick('project'),
          user: pick('user'),
        });
        setItemIndex(0);
        setStep('preview');
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [fs, importCore, roots],
  );

  const visibleItems = useMemo<readonly ImportItem[]>(() => {
    if (!preview) return [];
    return preview.categories.flatMap((c) =>
      c.items.filter((i) => i.scope === scopeTab),
    );
  }, [preview, scopeTab]);

  useEffect(() => {
    if (itemIndex >= visibleItems.length) {
      setItemIndex(Math.max(0, visibleItems.length - 1));
    }
  }, [itemIndex, visibleItems.length]);

  const selectedInTab = selectedIds[scopeTab];
  const selectedCount = useMemo(
    () => visibleItems.filter((i) => selectedInTab.has(i.id)).length,
    [selectedInTab, visibleItems],
  );

  const toggleItem = useCallback(
    (item: ImportItem) => {
      if (item.exists) return;
      setSelectedIds((prev) => {
        const next = new Set(prev[scopeTab]);
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        return { ...prev, [scopeTab]: next };
      });
    },
    [scopeTab],
  );

  const toggleAllInTab = useCallback(() => {
    const selectable = visibleItems.filter((i) => !i.exists);
    if (selectable.length === 0) return;
    const allSelected = selectable.every((i) => selectedInTab.has(i.id));
    setSelectedIds((prev) => ({
      ...prev,
      [scopeTab]: allSelected
        ? new Set()
        : new Set(selectable.map((i) => i.id)),
    }));
  }, [scopeTab, selectedInTab, visibleItems]);

  const runImport = useCallback(async () => {
    if (!preview || importing) return;
    const chosen = visibleItems.filter((i) => selectedInTab.has(i.id));
    if (chosen.length === 0) {
      setMessage({ text: t(lang, 'import.msg.noneSelected'), error: true });
      return;
    }
    setImporting(true);
    setMessage(null);
    try {
      const result: ImportResult = await executeImport(
        fs,
        roots,
        importCore,
        chosen,
      );
      onSlashSuggestionsChanged?.();
      setMessage({
        text: t(lang, 'import.msg.done', {
          imported: result.imported,
          skipped: result.skipped,
          failed: result.failed,
        }),
        error: result.failed > 0 && result.imported === 0,
      });
      // Re-scan to mark newly imported items as existing
      const refreshed = await previewImport(
        fs,
        roots,
        importCore,
        preview.source,
      );
      setPreview(refreshed);
      const pick = (scope: ImportScope) =>
        new Set(
          refreshed.categories.flatMap((c) =>
            c.items
              .filter((i) => i.scope === scope && !i.exists)
              .map((i) => i.id),
          ),
        );
      setSelectedIds({ project: pick('project'), user: pick('user') });
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : String(err),
        error: true,
      });
    } finally {
      setImporting(false);
    }
  }, [
    fs,
    importCore,
    importing,
    lang,
    onSlashSuggestionsChanged,
    preview,
    roots,
    selectedInTab,
    visibleItems,
  ]);

  useInput((input, key) => {
    if (loading || importing) return;

    if (step === 'sources') {
      if (key.escape) {
        onClose();
        return;
      }
      if (key.upArrow) {
        setSourceIndex((i) => Math.max(0, i - 1));
        return;
      }
      if (key.downArrow) {
        setSourceIndex((i) =>
          Math.min(Math.max(0, detectedSources.length - 1), i + 1),
        );
        return;
      }
      if (key.return && detectedSources[sourceIndex]) {
        void openSourcePreview(detectedSources[sourceIndex]);
      }
      return;
    }

    // Preview step
    if (key.escape) {
      setStep('sources');
      setPreview(null);
      setMessage(null);
      return;
    }
    if (key.tab || key.leftArrow || key.rightArrow) {
      if (preview?.hasProject) {
        setScopeTab((prev) => (prev === 'project' ? 'user' : 'project'));
        setItemIndex(0);
      }
      return;
    }
    if (key.upArrow) {
      setItemIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setItemIndex((i) => Math.min(Math.max(0, visibleItems.length - 1), i + 1));
      return;
    }
    if (input === ' ') {
      const target = visibleItems[itemIndex];
      if (target) toggleItem(target);
      return;
    }
    if (input === 'a' || input === 'A') {
      toggleAllInTab();
      return;
    }
    if (key.return) {
      void runImport();
    }
  });

  const innerWidth = Math.max(40, terminalWidth - 6);
  const windowStart = Math.max(
    0,
    Math.min(
      itemIndex - Math.floor(MAX_VISIBLE / 2),
      Math.max(0, visibleItems.length - MAX_VISIBLE),
    ),
  );

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={resolveColor(theme, 'accent')}
      paddingX={1}
      marginBottom={1}
    >
      <Box justifyContent="space-between">
        <Text bold color={resolveColor(theme, 'accent')}>
          {step === 'preview' && preview
            ? t(lang, 'import.previewTitle', {
                source: SOURCE_LABELS[preview.source],
              })
            : t(lang, 'import.title')}
        </Text>
        {step === 'preview' && preview && (
          <Text>
            {preview.hasProject && (
              <>
                <Text
                  bold={scopeTab === 'project'}
                  color={
                    scopeTab === 'project'
                      ? resolveColor(theme, 'accent')
                      : resolveColor(theme, 'muted')
                  }
                >
                  {scopeTab === 'project'
                    ? `[${t(lang, 'res.scope.project')}]`
                    : t(lang, 'res.scope.project')}
                </Text>
                <Text color={resolveColor(theme, 'muted')}> · </Text>
              </>
            )}
            <Text
              bold={scopeTab === 'user'}
              color={
                scopeTab === 'user'
                  ? resolveColor(theme, 'accent')
                  : resolveColor(theme, 'muted')
              }
            >
              {scopeTab === 'user'
                ? `[${t(lang, 'res.scope.user')}]`
                : t(lang, 'res.scope.user')}
            </Text>
          </Text>
        )}
      </Box>

      {(loading || importing) && (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {importing ? t(lang, 'import.importing') : t(lang, 'common.loading')}
          </Text>
        </Box>
      )}

      {!loading && !importing && step === 'sources' && (
        <Box flexDirection="column" marginTop={1}>
          {detectedSources.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'import.noneDetected')}
            </Text>
          ) : (
            detectedSources.map((src, idx) => {
              const isSelected = idx === sourceIndex;
              return (
                <Text key={src}>
                  <Text
                    color={
                      isSelected
                        ? resolveColor(theme, 'accent')
                        : resolveColor(theme, 'secondary')
                    }
                    bold={isSelected}
                  >
                    {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                    {SOURCE_LABELS[src]}
                  </Text>
                </Text>
              );
            })
          )}
        </Box>
      )}

      {!loading && !importing && step === 'preview' && (
        <Box flexDirection="column" marginTop={1}>
          {visibleItems.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'import.nothingInScope')}
            </Text>
          ) : (
            visibleItems
              .slice(windowStart, windowStart + MAX_VISIBLE)
              .map((item, idx) => {
                const absIdx = windowStart + idx;
                const isSelected = absIdx === itemIndex;
                const checked = selectedInTab.has(item.id);
                const mark = item.exists
                  ? '[-]'
                  : checked
                    ? '[x]'
                    : '[ ]';
                const catLabel = CATEGORY_LABELS[item.category];
                const trailing =
                  item.category === 'mcp' || item.category === 'hook'
                    ? (item.detail ?? '')
                    : item.sourcePath;
                return (
                  <Text key={item.id} wrap="truncate-end">
                    <Text
                      color={
                        isSelected
                          ? resolveColor(theme, 'accent')
                          : item.exists
                            ? resolveColor(theme, 'muted')
                            : resolveColor(theme, 'secondary')
                      }
                      bold={isSelected}
                      dimColor={item.exists}
                    >
                      {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                      {mark} [{catLabel}] {item.name}
                    </Text>
                    {item.exists && (
                      <Text color={resolveColor(theme, 'warning')}>
                        {' '}
                        ({t(lang, 'import.exists')})
                      </Text>
                    )}
                    {trailing && (
                      <Text color={resolveColor(theme, 'muted')} dimColor>
                        {' · '}
                        {truncateEnd(
                          trailing,
                          Math.max(12, innerWidth - item.name.length - 24),
                        )}
                      </Text>
                    )}
                  </Text>
                );
              })
          )}
          {visibleItems.length > 0 && (
            <Box marginTop={1}>
              <Text color={resolveColor(theme, 'accent')}>
                {t(lang, 'import.selectedCount', { count: selectedCount })}
              </Text>
            </Box>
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
          {step === 'sources'
            ? t(lang, 'import.hint.sources')
            : t(lang, 'import.hint.preview')}
        </Text>
      </Box>
    </Box>
  );
};
