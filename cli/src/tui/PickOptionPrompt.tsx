import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type {
  PickOptionQuestion,
  PickOptionRequest,
} from '../session/types.js';
import { STATUS_ICONS, UI_ICONS } from '../render/icons.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

export type PickOptionAnswerValue = string | readonly string[] | null;

/**
 * Formats collected answers into the plain-text protocol expected by
 * `sema-core` (`pick:option:response`):
 *   - <label>: <value>
 *   - <label>: (skipped)
 */
export function formatPickOptionAnswers(
  questions: readonly PickOptionQuestion[],
  values: ReadonlyMap<string, PickOptionAnswerValue>,
): string {
  const lines: string[] = [];
  for (const q of questions) {
    const val = values.get(q.id);
    let rendered = '(skipped)';
    if (Array.isArray(val)) {
      rendered = val.length > 0 ? val.join('; ') : '(skipped)';
    } else if (typeof val === 'string') {
      rendered = val.trim() || '(skipped)';
    }
    lines.push(`- ${q.label}: ${rendered}`);
  }
  return lines.join('\n');
}

interface PickOptionPromptProps {
  readonly request: PickOptionRequest;
  readonly queueCount: number;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly onRespond: (answers: string | null) => void;
  readonly onInterrupt: () => void;
}

const SELECT_WINDOW_SIZE = 7;

export const PickOptionPrompt: React.FC<PickOptionPromptProps> = ({
  request,
  queueCount,
  theme,
  lang,
  onRespond,
  onInterrupt,
}) => {
  const questions = request.questions;
  const [stepIdx, setStepIdx] = useState(0);
  const [answers, setAnswers] = useState<Map<string, PickOptionAnswerValue>>(
    () => new Map(),
  );
  const [cursorIdx, setCursorIdx] = useState(0);
  const [checkedSet, setCheckedSet] = useState<Set<number>>(() => new Set());
  const [textDraft, setTextDraft] = useState('');
  const [validationMsg, setValidationMsg] = useState('');

  const currentQuestion = questions[stepIdx];

  const loadQuestionState = (
    targetIdx: number,
    map: ReadonlyMap<string, PickOptionAnswerValue>,
  ) => {
    const q = questions[targetIdx];
    setValidationMsg('');
    if (!q) return;
    const saved = map.get(q.id);
    if (q.type === 'radio' || q.type === 'select') {
      const idx = typeof saved === 'string' ? q.options.indexOf(saved) : -1;
      setCursorIdx(idx >= 0 ? idx : 0);
      setCheckedSet(new Set());
      setTextDraft('');
    } else if (q.type === 'checkbox') {
      const nextSet = new Set<number>();
      if (Array.isArray(saved)) {
        for (const s of saved) {
          const idx = q.options.indexOf(s);
          if (idx >= 0) nextSet.add(idx);
        }
      }
      setCursorIdx(0);
      setCheckedSet(nextSet);
      setTextDraft('');
    } else {
      setCursorIdx(0);
      setCheckedSet(new Set());
      setTextDraft(typeof saved === 'string' ? saved : '');
    }
  };

  const commitAndAdvance = (value: PickOptionAnswerValue) => {
    if (!currentQuestion) {
      onRespond(null);
      return;
    }
    const nextMap = new Map(answers);
    nextMap.set(currentQuestion.id, value);
    setAnswers(nextMap);

    if (stepIdx + 1 >= questions.length) {
      onRespond(formatPickOptionAnswers(questions, nextMap));
      return;
    }
    const nextIdx = stepIdx + 1;
    setStepIdx(nextIdx);
    loadQuestionState(nextIdx, nextMap);
  };

  const goPrevious = () => {
    if (stepIdx <= 0) return;
    const prevIdx = stepIdx - 1;
    setStepIdx(prevIdx);
    loadQuestionState(prevIdx, answers);
  };

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onInterrupt();
      return;
    }
    if (key.escape) {
      onRespond(null);
      return;
    }
    if (!currentQuestion) {
      onRespond(null);
      return;
    }

    // Shift+Tab: previous question
    if (key.tab && key.shift) {
      goPrevious();
      return;
    }

    // Tab: skip current optional question
    if (key.tab && !key.shift) {
      if (currentQuestion.required) {
        setValidationMsg(
          lang === 'en'
            ? 'This question is required and cannot be skipped.'
            : '此题为必填项，无法跳过。',
        );
        return;
      }
      commitAndAdvance(null);
      return;
    }

    if (
      currentQuestion.type === 'radio' ||
      currentQuestion.type === 'select'
    ) {
      const opts = currentQuestion.options;
      if (key.upArrow || input === 'k') {
        setCursorIdx((prev) => (prev > 0 ? prev - 1 : opts.length - 1));
        setValidationMsg('');
        return;
      }
      if (key.downArrow || input === 'j') {
        setCursorIdx((prev) => (prev + 1) % opts.length);
        setValidationMsg('');
        return;
      }
      if (key.leftArrow && stepIdx > 0) {
        goPrevious();
        return;
      }
      if (key.return) {
        const chosen = opts[cursorIdx];
        if (chosen !== undefined) {
          commitAndAdvance(chosen);
        }
        return;
      }
      if (/^[1-9]$/.test(input)) {
        const idx = Number(input) - 1;
        if (idx >= 0 && idx < opts.length) {
          commitAndAdvance(opts[idx]);
        }
      }
      return;
    }

    if (currentQuestion.type === 'checkbox') {
      const opts = currentQuestion.options;
      const toggleAt = (idx: number) => {
        if (idx < 0 || idx >= opts.length) return;
        setCheckedSet((prev) => {
          const next = new Set(prev);
          if (next.has(idx)) {
            next.delete(idx);
            setValidationMsg('');
          } else {
            if (
              currentQuestion.maxSelections &&
              next.size >= currentQuestion.maxSelections
            ) {
              setValidationMsg(
                lang === 'en'
                  ? `At most ${currentQuestion.maxSelections} option(s) allowed.`
                  : `最多选择 ${currentQuestion.maxSelections} 项。`,
              );
              return prev;
            }
            next.add(idx);
            setValidationMsg('');
          }
          return next;
        });
      };

      if (key.upArrow || input === 'k') {
        setCursorIdx((prev) => (prev > 0 ? prev - 1 : opts.length - 1));
        return;
      }
      if (key.downArrow || input === 'j') {
        setCursorIdx((prev) => (prev + 1) % opts.length);
        return;
      }
      if (key.leftArrow && stepIdx > 0) {
        goPrevious();
        return;
      }
      if (input === ' ') {
        toggleAt(cursorIdx);
        return;
      }
      if (/^[1-9]$/.test(input)) {
        toggleAt(Number(input) - 1);
        return;
      }
      if (key.return) {
        const selected = [...checkedSet]
          .sort((a, b) => a - b)
          .map((i) => opts[i])
          .filter((v): v is string => v !== undefined);
        if (selected.length === 0 && currentQuestion.required) {
          setValidationMsg(
            lang === 'en'
              ? 'Please select at least one option (Space to toggle).'
              : '请至少选择一项（空格键勾选）。',
          );
          return;
        }
        commitAndAdvance(selected.length > 0 ? selected : null);
      }
      return;
    }

    // `text` or `textarea`
    if (key.return) {
      if (
        currentQuestion.type === 'textarea' &&
        (key.shift || textDraft.endsWith('\\'))
      ) {
        const base = textDraft.endsWith('\\')
          ? textDraft.slice(0, -1)
          : textDraft;
        setTextDraft(`${base}\n`);
        return;
      }
      const trimmed = textDraft.trim();
      if (!trimmed && currentQuestion.required) {
        setValidationMsg(
          lang === 'en'
            ? 'Please enter a response before continuing.'
            : '此题为必填项，请输入内容后再确认。',
        );
        return;
      }
      commitAndAdvance(trimmed ? trimmed : null);
      return;
    }

    if (
      currentQuestion.type === 'textarea' &&
      key.ctrl &&
      input === 'j'
    ) {
      setTextDraft((prev) => `${prev}\n`);
      return;
    }

    if (key.backspace || key.delete) {
      setTextDraft((prev) => {
        const chars = Array.from(prev);
        chars.pop();
        return chars.join('');
      });
      setValidationMsg('');
      return;
    }

    if (key.ctrl && input === 'u') {
      setTextDraft('');
      setValidationMsg('');
      return;
    }

    if (!key.ctrl && !key.meta && input) {
      const printable = input.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
      if (printable) {
        setTextDraft((prev) => prev + printable);
        setValidationMsg('');
      }
    }
  });

  // Viewport calculation for `select` when there are many options
  const selectSlice = useMemo(() => {
    if (!currentQuestion || currentQuestion.type !== 'select') return null;
    const total = currentQuestion.options.length;
    if (total <= SELECT_WINDOW_SIZE) {
      return { start: 0, end: total, total };
    }
    const half = Math.floor(SELECT_WINDOW_SIZE / 2);
    let start = Math.max(0, cursorIdx - half);
    if (start + SELECT_WINDOW_SIZE > total) {
      start = Math.max(0, total - SELECT_WINDOW_SIZE);
    }
    return { start, end: start + SELECT_WINDOW_SIZE, total };
  }, [currentQuestion, cursorIdx]);

  if (!currentQuestion) {
    return null;
  }

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const warning = resolveColor(theme, 'warning');
  const success = resolveColor(theme, 'success');

  const typeBadge =
    currentQuestion.type === 'checkbox'
      ? currentQuestion.maxSelections
        ? lang === 'en'
          ? `multi-select, max ${currentQuestion.maxSelections}`
          : `多选，最多 ${currentQuestion.maxSelections} 项`
        : lang === 'en'
          ? 'multi-select'
          : '多选'
      : currentQuestion.type === 'select'
        ? lang === 'en'
          ? 'select'
          : '列表单选'
        : currentQuestion.type === 'textarea'
          ? lang === 'en'
            ? 'multiline text'
            : '多行输入'
          : currentQuestion.type === 'text'
            ? lang === 'en'
              ? 'text'
              : '单行输入'
            : lang === 'en'
              ? 'single-select'
              : '单选';

  const footerHint =
    currentQuestion.type === 'checkbox'
      ? lang === 'en'
        ? '↑/↓ move · Space/1-9 toggle · Enter confirm · Tab skip · Esc cancel'
        : '↑/↓ 移动 · 空格/数字勾选 · Enter 确认 · Tab 跳过 · Esc 取消'
      : currentQuestion.type === 'textarea'
        ? lang === 'en'
          ? 'Type text · Ctrl+J newline · Enter confirm · Tab skip · Esc cancel'
          : '直接输入 · Ctrl+J 换行 · Enter 确认 · Tab 跳过 · Esc 取消'
        : currentQuestion.type === 'text'
          ? lang === 'en'
            ? 'Type text · Enter confirm · Tab skip · Esc cancel'
            : '直接输入 · Enter 确认 · Tab 跳过 · Esc 取消'
          : lang === 'en'
            ? '↑/↓ select · Enter/1-9 confirm · Tab skip · Esc cancel'
            : '↑/↓ 选择 · Enter/数字确认 · Tab 跳过 · Esc 取消';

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
          {lang === 'en' ? 'Question' : '交互问答'} ({stepIdx + 1}/
          {questions.length})
          {request.estimatedTime ? ` · ${request.estimatedTime}` : ''}
        </Text>
        {queueCount > 1 && (
          <Text color={muted} dimColor>
            +{queueCount - 1} pending
          </Text>
        )}
      </Box>

      {request.intro && stepIdx === 0 && (
        <Box marginTop={1}>
          <Text color={muted} wrap="wrap">
            {request.intro}
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text wrap="wrap">
          <Text bold>{currentQuestion.label}</Text>
          {currentQuestion.required ? (
            <Text color={warning}> *</Text>
          ) : (
            <Text color={muted} dimColor>
              {' '}
              ({lang === 'en' ? 'optional' : '可选'})
            </Text>
          )}
          <Text color={muted} dimColor>
            {' '}
            [{typeBadge}]
          </Text>
        </Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        {currentQuestion.type === 'radio' &&
          currentQuestion.options.map((opt, idx) => {
            const active = idx === cursorIdx;
            return (
              <Text key={`${currentQuestion.id}-${idx}`} wrap="wrap">
                <Text color={active ? accent : muted} bold={active}>
                  {active
                    ? `${UI_ICONS.pointer} ${STATUS_ICONS.active} `
                    : `  ${STATUS_ICONS.inactive} `}
                  {idx + 1}. {opt}
                </Text>
              </Text>
            );
          })}

        {currentQuestion.type === 'select' && selectSlice && (
          <>
            {selectSlice.start > 0 && (
              <Text color={muted} dimColor>
                {'  '}↑ {selectSlice.start} more…
              </Text>
            )}
            {currentQuestion.options
              .slice(selectSlice.start, selectSlice.end)
              .map((opt, relIdx) => {
                const idx = selectSlice.start + relIdx;
                const active = idx === cursorIdx;
                return (
                  <Text key={`${currentQuestion.id}-${idx}`} wrap="wrap">
                    <Text color={active ? accent : muted} bold={active}>
                      {active ? `${UI_ICONS.pointer} ` : '  '}
                      {idx + 1}. {opt}
                    </Text>
                  </Text>
                );
              })}
            {selectSlice.end < selectSlice.total && (
              <Text color={muted} dimColor>
                {'  '}↓ {selectSlice.total - selectSlice.end} more…
              </Text>
            )}
          </>
        )}

        {currentQuestion.type === 'checkbox' &&
          currentQuestion.options.map((opt, idx) => {
            const active = idx === cursorIdx;
            const checked = checkedSet.has(idx);
            return (
              <Text key={`${currentQuestion.id}-${idx}`} wrap="wrap">
                <Text color={active ? accent : muted} bold={active}>
                  {active ? `${UI_ICONS.pointer} ` : '  '}
                </Text>
                <Text color={checked ? success : muted} bold={checked}>
                  {checked ? `[${STATUS_ICONS.success}] ` : '[ ] '}
                </Text>
                <Text color={active ? accent : undefined} bold={active}>
                  {idx + 1}. {opt}
                </Text>
              </Text>
            );
          })}

        {(currentQuestion.type === 'text' ||
          currentQuestion.type === 'textarea') && (
          <Box
            flexDirection="column"
            borderStyle="single"
            borderColor={muted}
            paddingX={1}
          >
            {textDraft ? (
              textDraft.split('\n').map((line, i, arr) => (
                <Text key={i} wrap="wrap">
                  {line}
                  {i === arr.length - 1 ? <Text inverse> </Text> : null}
                </Text>
              ))
            ) : (
              <Text color={muted} dimColor>
                <Text inverse> </Text>
                {currentQuestion.placeholder ||
                  (lang === 'en' ? 'Type your answer…' : '请输入内容…')}
              </Text>
            )}
          </Box>
        )}
      </Box>

      {validationMsg ? (
        <Box marginTop={1}>
          <Text color={warning}>{STATUS_ICONS.warning} {validationMsg}</Text>
        </Box>
      ) : null}

      <Box marginTop={1}>
        <Text color={muted} dimColor>
          {stepIdx > 0
            ? `${lang === 'en' ? 'Shift+Tab back · ' : 'Shift+Tab 上一题 · '}${footerHint}`
            : footerHint}
        </Text>
      </Box>
    </Box>
  );
};
