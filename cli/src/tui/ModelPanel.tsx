import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  CONTEXT_LENGTH_OPTIONS,
  DEFAULT_CONTEXT_LENGTH,
  DEFAULT_MAX_TOKENS,
  listProviderPresets,
  maskApiKey,
  MAX_TOKENS_OPTIONS,
  parseModelFullName,
  PROVIDER_PRESETS,
} from '../features/model/presets.js';
import type {
  CliModelConfig,
  CliModelData,
  CliRemoteModelInfo,
  ModelAdapterType,
  ModelManagementService,
} from '../features/model/types.js';
import { t, type CliLang } from '../i18n/index.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

type ModelPanelMode =
  | 'list'
  | 'provider'
  | 'form'
  | 'fetch'
  | 'confirm_delete';

interface ModelFormDraft {
  readonly provider: string;
  readonly baseURL: string;
  readonly apiKey: string;
  readonly adapt: ModelAdapterType;
  readonly modelName: string;
  readonly maxTokens: number;
  readonly contextLength: number;
  readonly isEdit: boolean;
}

type FormFieldKey =
  | 'provider'
  | 'baseURL'
  | 'apiKey'
  | 'adapt'
  | 'modelName'
  | 'maxTokens'
  | 'contextLength';

const FORM_FIELDS: readonly FormFieldKey[] = [
  'provider',
  'baseURL',
  'apiKey',
  'adapt',
  'modelName',
  'maxTokens',
  'contextLength',
];

const MAX_VISIBLE_ROWS = 8;

interface StatusBanner {
  readonly tone: 'info' | 'success' | 'warning' | 'error';
  readonly text: string;
}

export interface ModelPanelProps {
  readonly modelService: ModelManagementService;
  readonly currentSessionModel: string;
  readonly initialWizard?: boolean;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onSwitchSessionModel: (modelName: string) => Promise<void>;
  readonly onModelListChanged: (data: CliModelData) => void;
  readonly onClose: () => void;
}

function createEmptyDraft(providerId = 'deepseek'): ModelFormDraft {
  const preset = PROVIDER_PRESETS[providerId] ?? PROVIDER_PRESETS.custom;
  return {
    provider: preset.id,
    baseURL: preset.baseURL,
    apiKey: '',
    adapt: preset.defaultAdapt,
    modelName: preset.defaultModel ?? '',
    maxTokens: preset.defaultMaxTokens ?? DEFAULT_MAX_TOKENS,
    contextLength: preset.defaultContextLength ?? DEFAULT_CONTEXT_LENGTH,
    isEdit: false,
  };
}

function cycleNumberOption(
  options: readonly number[],
  current: number,
  step = 1,
): number {
  const idx = options.indexOf(current);
  if (idx === -1) return options[0];
  return options[(idx + step + options.length) % options.length];
}

export const ModelPanel: React.FC<ModelPanelProps> = ({
  modelService,
  currentSessionModel,
  initialWizard = false,
  terminalWidth,
  theme,
  lang,
  onSwitchSessionModel,
  onModelListChanged,
  onClose,
}) => {
  const presets = useMemo(() => listProviderPresets(), []);
  const [modelData, setModelData] = useState<CliModelData>({
    modelName: currentSessionModel,
    modelList: [],
    taskConfig: { main: currentSessionModel, quick: '' },
  });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ModelPanelMode>(
    initialWizard ? 'provider' : 'list',
  );
  const [listIndex, setListIndex] = useState(0);
  const [providerIndex, setProviderIndex] = useState(0);
  const [fieldIndex, setFieldIndex] = useState(0);
  const [editingField, setEditingField] = useState(false);
  const [editBuffer, setEditBuffer] = useState('');
  const [draft, setDraft] = useState<ModelFormDraft>(() =>
    createEmptyDraft('deepseek'),
  );
  const [fetchedModels, setFetchedModels] = useState<readonly CliRemoteModelInfo[]>(
    [],
  );
  const [fetchQuery, setFetchQuery] = useState('');
  const [fetchIndex, setFetchIndex] = useState(0);
  const [banner, setBanner] = useState<StatusBanner | null>(null);

  const loadModels = useCallback(async () => {
    setLoading(true);
    try {
      const data = await modelService.getModelData();
      setModelData(data);
      onModelListChanged(data);
      if (data.modelList.length === 0 && initialWizard) {
        setMode('provider');
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBanner({ tone: 'error', text: msg });
    } finally {
      setLoading(false);
    }
  }, [initialWizard, modelService, onModelListChanged]);

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  useEffect(() => {
    if (listIndex >= modelData.modelList.length) {
      setListIndex(Math.max(0, modelData.modelList.length - 1));
    }
  }, [listIndex, modelData.modelList.length]);

  const filteredFetched = useMemo(() => {
    const q = fetchQuery.trim().toLowerCase();
    if (!q) return fetchedModels;
    return fetchedModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q),
    );
  }, [fetchedModels, fetchQuery]);

  useEffect(() => {
    if (fetchIndex >= filteredFetched.length) {
      setFetchIndex(Math.max(0, filteredFetched.length - 1));
    }
  }, [fetchIndex, filteredFetched.length]);

  const selectedModel = modelData.modelList[listIndex] ?? null;
  const hostSet = useMemo(
    () => new Set(modelData.hostModels ?? []),
    [modelData.hostModels],
  );

  const handleFetchRemoteModels = useCallback(async () => {
    if (!draft.baseURL.trim() || !draft.apiKey.trim()) {
      setBanner({
        tone: 'warning',
        text: t(lang, 'model.msg.validationFetch'),
      });
      return;
    }
    setBusy(true);
    setBanner({ tone: 'info', text: t(lang, 'model.msg.fetching') });
    try {
      const preset = PROVIDER_PRESETS[draft.provider];
      const res = await modelService.fetchAvailableModels({
        provider: draft.provider,
        baseURL: draft.baseURL.trim(),
        apiKey: draft.apiKey.trim(),
        adapt: draft.adapt,
        modelsUrl: preset?.modelsUrl,
      });
      if (res.success && res.models && res.models.length > 0) {
        setFetchedModels(res.models);
        setFetchQuery('');
        setFetchIndex(0);
        setBanner({
          tone: 'success',
          text: t(lang, 'model.msg.fetchOk', { count: res.models.length }),
        });
        setMode('fetch');
      } else if (preset?.presetModels && preset.presetModels.length > 0) {
        setFetchedModels(preset.presetModels);
        setFetchQuery('');
        setFetchIndex(0);
        setBanner({
          tone: 'warning',
          text: t(lang, 'model.msg.fetchFallback', {
            reason: res.message || 'no remote list',
          }),
        });
        setMode('fetch');
      } else {
        setBanner({
          tone: 'error',
          text: t(lang, 'model.msg.fetchFail', {
            reason: res.message || 'empty list',
          }),
        });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBanner({
        tone: 'error',
        text: t(lang, 'model.msg.fetchFail', { reason: msg }),
      });
    } finally {
      setBusy(false);
    }
  }, [draft, lang, modelService]);

  const handleTestApi = useCallback(async () => {
    if (
      !draft.baseURL.trim() ||
      !draft.apiKey.trim() ||
      !draft.modelName.trim()
    ) {
      setBanner({
        tone: 'warning',
        text: t(lang, 'model.msg.validationRequired'),
      });
      return;
    }
    setBusy(true);
    setBanner({ tone: 'info', text: t(lang, 'model.msg.testing') });
    try {
      const res = await modelService.testApiConnection({
        provider: draft.provider,
        baseURL: draft.baseURL.trim(),
        apiKey: draft.apiKey.trim(),
        modelName: draft.modelName.trim(),
        adapt: draft.adapt,
      });
      setBanner({
        tone: res.success ? 'success' : 'error',
        text: t(lang, res.success ? 'model.msg.testOk' : 'model.msg.testFail', {
          detail: res.message || (res.success ? 'OK' : 'Failed'),
        }),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBanner({
        tone: 'error',
        text: t(lang, 'model.msg.testFail', { detail: msg }),
      });
    } finally {
      setBusy(false);
    }
  }, [draft, lang, modelService]);

  const handleSaveDraft = useCallback(async () => {
    if (
      !draft.baseURL.trim() ||
      !draft.apiKey.trim() ||
      !draft.modelName.trim()
    ) {
      setBanner({
        tone: 'warning',
        text: t(lang, 'model.msg.validationRequired'),
      });
      return;
    }
    setBusy(true);
    try {
      const payload: CliModelConfig = {
        provider: draft.provider.trim() || 'custom',
        modelName: draft.modelName.trim(),
        baseURL: draft.baseURL.trim(),
        apiKey: draft.apiKey.trim(),
        maxTokens: draft.maxTokens,
        contextLength: draft.contextLength,
        adapt: draft.adapt,
      };
      const updated = await modelService.addModel(payload, true);
      setModelData(updated);
      onModelListChanged(updated);

      // If no active session model yet, immediately switch to the newly added model.
      const targetModel =
        updated.modelName ||
        updated.taskConfig.main ||
        updated.modelList[updated.modelList.length - 1];
      if (!currentSessionModel && targetModel) {
        try {
          await onSwitchSessionModel(targetModel);
        } catch {
          // Ignore session switch error; model is still persisted
        }
      }

      setBanner({
        tone: 'success',
        text: t(lang, 'model.msg.saved', { name: payload.modelName }),
      });
      setMode('list');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBanner({ tone: 'error', text: msg });
    } finally {
      setBusy(false);
    }
  }, [
    currentSessionModel,
    draft,
    lang,
    modelService,
    onModelListChanged,
    onSwitchSessionModel,
  ]);

  const handleStartEdit = useCallback(
    (fullName: string) => {
      if (hostSet.has(fullName)) {
        setBanner({
          tone: 'warning',
          text: t(lang, 'model.msg.cannotEditHost'),
        });
        return;
      }
      const { provider, modelName } = parseModelFullName(fullName);
      const profile = modelService.getModelProfile(provider, modelName);
      if (!profile) {
        setBanner({
          tone: 'error',
          text: t(lang, 'model.msg.profileNotFound'),
        });
        return;
      }
      setDraft({
        provider: profile.provider,
        baseURL: profile.baseURL ?? '',
        apiKey: profile.apiKey,
        adapt: profile.adapt,
        modelName: profile.modelName,
        maxTokens: profile.maxTokens || DEFAULT_MAX_TOKENS,
        contextLength: profile.contextLength || DEFAULT_CONTEXT_LENGTH,
        isEdit: true,
      });
      setFieldIndex(1); // Start on baseURL
      setEditingField(false);
      setBanner(null);
      setMode('form');
    },
    [hostSet, lang, modelService],
  );

  const handleSetTaskRole = useCallback(
    async (role: 'main' | 'quick', fullName: string) => {
      setBusy(true);
      try {
        const nextMain =
          role === 'main' ? fullName : modelData.taskConfig.main || fullName;
        const nextQuick =
          role === 'quick' ? fullName : modelData.taskConfig.quick || nextMain;
        const updated = await modelService.applyTaskModel({
          main: nextMain,
          quick: nextQuick,
        });
        setModelData(updated);
        onModelListChanged(updated);
        setBanner({
          tone: 'success',
          text: t(lang, role === 'main' ? 'model.msg.mainSet' : 'model.msg.quickSet', {
            name: fullName,
          }),
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        setBanner({ tone: 'error', text: msg });
      } finally {
        setBusy(false);
      }
    },
    [lang, modelData.taskConfig.main, modelData.taskConfig.quick, modelService, onModelListChanged],
  );

  const handleDeleteConfirm = useCallback(
    async (fullName: string) => {
      setBusy(true);
      try {
        const updated = await modelService.delModel(fullName);
        setModelData(updated);
        onModelListChanged(updated);
        setBanner({
          tone: 'success',
          text: t(lang, 'model.msg.deleted', { name: fullName }),
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        setBanner({ tone: 'error', text: msg });
      } finally {
        setBusy(false);
        setMode('list');
      }
    },
    [lang, modelService, onModelListChanged],
  );

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onClose();
      return;
    }
    if (busy) return;

    if (mode === 'confirm_delete') {
      if (input === 'y' || input === 'Y' || key.return) {
        if (selectedModel) {
          void handleDeleteConfirm(selectedModel);
        } else {
          setMode('list');
        }
        return;
      }
      if (input === 'n' || input === 'N' || key.escape) {
        setMode('list');
      }
      return;
    }

    if (mode === 'fetch') {
      if (key.escape) {
        setMode('form');
        return;
      }
      if (key.upArrow) {
        setFetchIndex((prev) =>
          filteredFetched.length > 0
            ? prev > 0
              ? prev - 1
              : filteredFetched.length - 1
            : 0,
        );
        return;
      }
      if (key.downArrow) {
        setFetchIndex((prev) =>
          filteredFetched.length > 0 ? (prev + 1) % filteredFetched.length : 0,
        );
        return;
      }
      if (key.return) {
        const picked = filteredFetched[fetchIndex];
        if (picked) {
          setDraft((prev) => ({ ...prev, modelName: picked.id }));
        }
        setMode('form');
        return;
      }
      if (key.backspace || key.delete) {
        setFetchQuery((prev) => Array.from(prev).slice(0, -1).join(''));
        setFetchIndex(0);
        return;
      }
      if (input && !key.ctrl && !key.meta) {
        setFetchQuery((prev) => prev + input);
        setFetchIndex(0);
      }
      return;
    }

    if (mode === 'provider') {
      if (key.escape) {
        if (modelData.modelList.length === 0 && initialWizard) {
          onClose();
        } else {
          setMode('list');
        }
        return;
      }
      if (key.upArrow || input === 'k') {
        setProviderIndex((prev) =>
          prev > 0 ? prev - 1 : presets.length - 1,
        );
        return;
      }
      if (key.downArrow || input === 'j') {
        setProviderIndex((prev) => (prev + 1) % presets.length);
        return;
      }
      if (key.return) {
        const picked = presets[providerIndex] ?? presets[0];
        setDraft(createEmptyDraft(picked.id));
        setFieldIndex(picked.baseURL ? 2 : 1); // Jump straight to apiKey if baseURL is prefilled
        setEditingField(false);
        setBanner(null);
        setMode('form');
      }
      return;
    }

    if (mode === 'form') {
      const currentField = FORM_FIELDS[fieldIndex];

      if (editingField) {
        if (key.escape) {
          setEditingField(false);
          setEditBuffer('');
          return;
        }
        if (key.return) {
          const val = editBuffer.trim();
          setDraft((prev) => {
            if (currentField === 'provider') {
              return { ...prev, provider: val || 'custom' };
            }
            if (currentField === 'baseURL') {
              let nextAdapt = prev.adapt;
              try {
                nextAdapt = modelService.getModelAdapter(
                  prev.provider,
                  prev.modelName,
                  val,
                );
              } catch {
                // Keep previous adapter
              }
              return { ...prev, baseURL: val, adapt: nextAdapt };
            }
            if (currentField === 'apiKey') {
              return { ...prev, apiKey: val };
            }
            if (currentField === 'modelName') {
              return { ...prev, modelName: val };
            }
            return prev;
          });
          setEditingField(false);
          setEditBuffer('');
          return;
        }
        if (key.backspace || key.delete) {
          setEditBuffer((prev) => Array.from(prev).slice(0, -1).join(''));
          return;
        }
        if (input && !key.ctrl && !key.meta) {
          setEditBuffer((prev) => prev + input);
        }
        return;
      }

      if (key.escape) {
        setBanner(null);
        setMode(draft.isEdit ? 'list' : 'provider');
        return;
      }
      if (key.upArrow || input === 'k') {
        setFieldIndex((prev) =>
          prev > 0 ? prev - 1 : FORM_FIELDS.length - 1,
        );
        return;
      }
      if (key.downArrow || input === 'j') {
        setFieldIndex((prev) => (prev + 1) % FORM_FIELDS.length);
        return;
      }
      if (
        key.return ||
        input === ' ' ||
        key.leftArrow ||
        key.rightArrow
      ) {
        if (currentField === 'adapt') {
          setDraft((prev) => ({
            ...prev,
            adapt: prev.adapt === 'openai' ? 'anthropic' : 'openai',
          }));
          return;
        }
        if (currentField === 'maxTokens') {
          const step = key.leftArrow ? -1 : 1;
          setDraft((prev) => ({
            ...prev,
            maxTokens: cycleNumberOption(MAX_TOKENS_OPTIONS, prev.maxTokens, step),
          }));
          return;
        }
        if (currentField === 'contextLength') {
          const step = key.leftArrow ? -1 : 1;
          setDraft((prev) => ({
            ...prev,
            contextLength: cycleNumberOption(
              CONTEXT_LENGTH_OPTIONS,
              prev.contextLength,
              step,
            ),
          }));
          return;
        }
        if (key.return) {
          if (currentField === 'provider' && draft.isEdit) {
            return;
          }
          setEditBuffer(String(draft[currentField] ?? ''));
          setEditingField(true);
        }
        return;
      }
      if (input === 'f') {
        void handleFetchRemoteModels();
        return;
      }
      if (input === 't') {
        void handleTestApi();
        return;
      }
      if (input === 's') {
        void handleSaveDraft();
      }
      return;
    }

    // List mode
    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow || input === 'k') {
      setListIndex((prev) =>
        modelData.modelList.length > 0
          ? prev > 0
            ? prev - 1
            : modelData.modelList.length - 1
          : 0,
      );
      return;
    }
    if (key.downArrow || input === 'j') {
      setListIndex((prev) =>
        modelData.modelList.length > 0
          ? (prev + 1) % modelData.modelList.length
          : 0,
      );
      return;
    }
    if (key.return && selectedModel) {
      setBusy(true);
      void onSwitchSessionModel(selectedModel)
        .then(() => {
          setBanner({
            tone: 'success',
            text: t(lang, 'model.msg.switched', { name: selectedModel }),
          });
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          setBanner({ tone: 'error', text: msg });
        })
        .finally(() => setBusy(false));
      return;
    }
    if (input === 'm' && selectedModel) {
      void handleSetTaskRole('main', selectedModel);
      return;
    }
    if (input === 'q' && selectedModel) {
      void handleSetTaskRole('quick', selectedModel);
      return;
    }
    if (input === 'a') {
      setBanner(null);
      setProviderIndex(0);
      setMode('provider');
      return;
    }
    if (input === 'e' && selectedModel) {
      handleStartEdit(selectedModel);
      return;
    }
    if (input === 'd' && selectedModel) {
      if (hostSet.has(selectedModel)) {
        setBanner({
          tone: 'warning',
          text: t(lang, 'model.msg.cannotEditHost'),
        });
        return;
      }
      setMode('confirm_delete');
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const secondary = resolveColor(theme, 'secondary');
  const info = resolveColor(theme, 'accent');
  const success = resolveColor(theme, 'success');
  const warning = resolveColor(theme, 'warning');
  const errorColor = resolveColor(theme, 'error');
  const contentWidth = Math.max(44, terminalWidth - 6);

  const bannerColor =
    banner?.tone === 'error'
      ? errorColor
      : banner?.tone === 'warning'
        ? warning
        : banner?.tone === 'success'
          ? success
          : info;

  const renderHeaderTitle = (): string => {
    if (mode === 'provider') return t(lang, 'model.providerTitle');
    if (mode === 'fetch') return t(lang, 'model.fetchTitle');
    if (mode === 'form') {
      return t(
        lang,
        draft.isEdit ? 'model.wizardTitleEdit' : 'model.wizardTitleAdd',
      );
    }
    return `${t(lang, 'model.title')} (${modelData.modelList.length})`;
  };

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={accent}
      paddingX={1}
      marginY={1}
    >
      <Box justifyContent="space-between">
        <Text color={accent} bold>
          {renderHeaderTitle()}
        </Text>
        <Text color={muted}>
          {currentSessionModel || t(lang, 'app.noModel')}
        </Text>
      </Box>

      {banner ? (
        <Box marginTop={0}>
          <Text color={bannerColor} wrap="truncate-end">
            {banner.text}
          </Text>
        </Box>
      ) : null}

      {loading ? (
        <Box marginTop={1}>
          <Text color={muted}>{t(lang, 'common.loading')}</Text>
        </Box>
      ) : mode === 'list' || mode === 'confirm_delete' ? (
        <Box flexDirection="column" marginTop={1}>
          {modelData.modelList.length === 0 ? (
            <Text color={warning}>{t(lang, 'model.empty')}</Text>
          ) : (
            (() => {
              const start = Math.max(
                0,
                Math.min(
                  listIndex - Math.floor(MAX_VISIBLE_ROWS / 2),
                  Math.max(0, modelData.modelList.length - MAX_VISIBLE_ROWS),
                ),
              );
              const slice = modelData.modelList.slice(
                start,
                start + MAX_VISIBLE_ROWS,
              );
              return slice.map((name, idx) => {
                const realIdx = start + idx;
                const selected = realIdx === listIndex;
                const tags: string[] = [];
                if (name === currentSessionModel) {
                  tags.push(`[${t(lang, 'model.tag.session')}]`);
                }
                if (name === modelData.taskConfig.main) {
                  tags.push(`[${t(lang, 'model.tag.main')}]`);
                }
                if (name === modelData.taskConfig.quick) {
                  tags.push(`[${t(lang, 'model.tag.quick')}]`);
                }
                if (hostSet.has(name)) {
                  tags.push(`[${t(lang, 'model.tag.host')}]`);
                }
                return (
                  <Box key={name} justifyContent="space-between">
                    <Text
                      color={selected ? accent : secondary}
                      bold={selected}
                      wrap="truncate-end"
                    >
                      {selected ? '❯ ' : '  '}
                      {truncateEnd(name, Math.max(20, contentWidth - 26))}
                    </Text>
                    <Text color={selected ? accent : muted}>
                      {tags.join(' ')}
                    </Text>
                  </Box>
                );
              });
            })()
          )}
        </Box>
      ) : mode === 'provider' ? (
        <Box flexDirection="column" marginTop={1}>
          {(() => {
            const start = Math.max(
              0,
              Math.min(
                providerIndex - Math.floor(MAX_VISIBLE_ROWS / 2),
                Math.max(0, presets.length - MAX_VISIBLE_ROWS),
              ),
            );
            const slice = presets.slice(start, start + MAX_VISIBLE_ROWS);
            return slice.map((preset, idx) => {
              const realIdx = start + idx;
              const selected = realIdx === providerIndex;
              const label = preset.isCustom
                ? t(lang, 'model.provider.custom')
                : preset.name;
              return (
                <Box key={preset.id} justifyContent="space-between">
                  <Text color={selected ? accent : secondary} bold={selected}>
                    {selected ? '❯ ' : '  '}
                    {label}
                  </Text>
                  <Text color={muted} wrap="truncate-end">
                    {truncateEnd(
                      preset.baseURL || preset.baseURLPlaceholder,
                      Math.max(18, contentWidth - 28),
                    )}{' '}
                    ({preset.defaultAdapt})
                  </Text>
                </Box>
              );
            });
          })()}
        </Box>
      ) : mode === 'form' ? (
        <Box flexDirection="column" marginTop={1}>
          {FORM_FIELDS.map((fieldKey, idx) => {
            const selected = idx === fieldIndex;
            const isEditing = selected && editingField;
            const label = t(lang, `model.field.${fieldKey}`);
            let displayValue = '';
            if (isEditing) {
              displayValue = editBuffer;
            } else if (fieldKey === 'apiKey') {
              displayValue = draft.apiKey
                ? maskApiKey(draft.apiKey)
                : t(lang, 'model.field.unset');
            } else if (fieldKey === 'maxTokens' || fieldKey === 'contextLength') {
              displayValue = draft[fieldKey].toLocaleString();
            } else {
              displayValue = String(draft[fieldKey] || '') || t(lang, 'model.field.unset');
            }

            return (
              <Box key={fieldKey}>
                <Text color={selected ? accent : muted} bold={selected}>
                  {selected ? '❯ ' : '  '}
                  {label.padEnd(16)}
                </Text>
                {isEditing ? (
                  <Text color={accent}>
                    {displayValue}
                    <Text inverse> </Text>
                  </Text>
                ) : (
                  <Text
                    color={
                      displayValue === t(lang, 'model.field.unset')
                        ? muted
                        : selected
                          ? accent
                          : secondary
                    }
                  >
                    {truncateEnd(displayValue, Math.max(20, contentWidth - 20))}
                  </Text>
                )}
              </Box>
            );
          })}
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          <Box>
            <Text color={accent}>{t(lang, 'resume.searchLabel')}</Text>
            <Text color={accent}>
              {fetchQuery}
              <Text inverse> </Text>
            </Text>
          </Box>
          <Box flexDirection="column" marginTop={1}>
            {filteredFetched.length === 0 ? (
              <Text color={muted}>{t(lang, 'common.none')}</Text>
            ) : (
              (() => {
                const start = Math.max(
                  0,
                  Math.min(
                    fetchIndex - Math.floor(MAX_VISIBLE_ROWS / 2),
                    Math.max(0, filteredFetched.length - MAX_VISIBLE_ROWS),
                  ),
                );
                const slice = filteredFetched.slice(
                  start,
                  start + MAX_VISIBLE_ROWS,
                );
                return slice.map((item, idx) => {
                  const realIdx = start + idx;
                  const selected = realIdx === fetchIndex;
                  return (
                    <Text
                      key={item.id}
                      color={selected ? accent : secondary}
                      bold={selected}
                      wrap="truncate-end"
                    >
                      {selected ? '❯ ' : '  '}
                      {truncateEnd(item.id, contentWidth - 4)}
                    </Text>
                  );
                });
              })()
            )}
          </Box>
        </Box>
      )}

      {mode === 'confirm_delete' && selectedModel ? (
        <Box marginTop={1}>
          <Text color={errorColor} bold>
            {t(lang, 'model.confirmDelete', { name: selectedModel })}
          </Text>
        </Box>
      ) : null}

      <Box marginTop={1}>
        <Text color={muted} dimColor wrap="truncate-end">
          {mode === 'confirm_delete'
            ? t(lang, 'model.footer.delete')
            : mode === 'provider'
              ? t(lang, 'model.footer.provider')
              : mode === 'fetch'
                ? t(lang, 'model.footer.fetch')
                : mode === 'form'
                  ? editingField
                    ? t(lang, 'model.footer.editing')
                    : t(lang, 'model.footer.form')
                  : t(lang, 'model.footer.list')}
        </Text>
      </Box>
    </Box>
  );
};
