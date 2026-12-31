import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { PlanExitOption, PlanExitRequest } from '../session/types.js';
import { UI_ICONS } from '../render/icons.js';
import { renderMarkdown } from '../render/markdown.js';
import { formatDisplayPath } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import { StyledLines } from './StyledLines.js';

interface PlanExitPromptProps {
  readonly request: PlanExitRequest;
  readonly queueCount: number;
  readonly terminalWidth: number;
  readonly workingDir: string;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly onRespond: (selected: PlanExitOption) => void;
  readonly onInterrupt: () => void;
}

const PREVIEW_MAX_LINES = 12;

export const PlanExitPrompt: React.FC<PlanExitPromptProps> = ({
  request,
  queueCount,
  terminalWidth,
  workingDir,
  theme,
  lang,
  onRespond,
  onInterrupt,
}) => {
  const options = useMemo(
    (): ReadonlyArray<{ readonly key: PlanExitOption; readonly label: string }> => [
      {
        key: 'startEditing',
        label:
          request.options?.startEditing ||
          (lang === 'en' ? 'Start editing' : '开始代码编辑'),
      },
      {
        key: 'clearContextAndStart',
        label:
          request.options?.clearContextAndStart ||
          (lang === 'en'
            ? 'Clear context and start editing'
            : '清理上下文并开始代码编辑'),
      },
    ],
    [request.options, lang],
  );

  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showFullPlan, setShowFullPlan] = useState(false);

  const renderedPlanLines = useMemo(() => {
    const content = (request.planContent ?? '').trim();
    if (!content) return [];
    return renderMarkdown(content, Math.max(40, terminalWidth - 6), {
      workingDir,
    });
  }, [request.planContent, terminalWidth, workingDir]);

  const hiddenLineCount =
    !showFullPlan && renderedPlanLines.length > PREVIEW_MAX_LINES
      ? renderedPlanLines.length - PREVIEW_MAX_LINES
      : 0;
  const visiblePlanLines =
    hiddenLineCount > 0
      ? renderedPlanLines.slice(0, PREVIEW_MAX_LINES)
      : renderedPlanLines;

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onInterrupt();
      return;
    }
    if (key.tab) {
      if (renderedPlanLines.length > PREVIEW_MAX_LINES) {
        setShowFullPlan((prev) => !prev);
      }
      return;
    }
    if (key.upArrow || input === 'k') {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : options.length - 1));
      return;
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) => (prev + 1) % options.length);
      return;
    }
    if (key.return) {
      const chosen = options[selectedIndex];
      if (chosen) onRespond(chosen.key);
      return;
    }
    if (input === '1') {
      onRespond(options[0].key);
      return;
    }
    if (input === '2') {
      onRespond(options[1].key);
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
      marginY={1}
    >
      <Box justifyContent="space-between">
        <Text color={info} bold>
          {lang === 'en' ? 'Exit Plan Mode' : '退出 Plan 模式确认'}
          {request.planFilePath
            ? ` · ${formatDisplayPath(request.planFilePath, workingDir)}`
            : ''}
        </Text>
        {queueCount > 1 && (
          <Text color={muted} dimColor>
            +{queueCount - 1} pending
          </Text>
        )}
      </Box>

      {visiblePlanLines.length > 0 && (
        <Box
          flexDirection="column"
          marginTop={1}
          marginBottom={1}
          paddingLeft={1}
        >
          <StyledLines lines={visiblePlanLines} theme={theme} />
          {hiddenLineCount > 0 && (
            <Text color={muted} dimColor>
              {lang === 'en'
                ? `… ${hiddenLineCount} more lines (Tab to expand)`
                : `… 其余 ${hiddenLineCount} 行（按 Tab 展开完整计划）`}
            </Text>
          )}
          {showFullPlan && renderedPlanLines.length > PREVIEW_MAX_LINES && (
            <Text color={muted} dimColor>
              {lang === 'en'
                ? '(Tab to collapse plan preview)'
                : '（按 Tab 收起计划预览）'}
            </Text>
          )}
        </Box>
      )}

      <Box flexDirection="column" marginTop={visiblePlanLines.length > 0 ? 0 : 1}>
        {options.map((opt, idx) => {
          const active = idx === selectedIndex;
          return (
            <Text key={opt.key} wrap="wrap">
              <Text color={active ? accent : muted} bold={active}>
                {active ? `${UI_ICONS.pointer} ` : '  '}
                {idx + 1}. {opt.label}
              </Text>
            </Text>
          );
        })}
      </Box>

      <Box marginTop={1}>
        <Text color={muted} dimColor>
          {lang === 'en'
            ? '↑/↓ select · Enter confirm · 1/2 quick pick · Tab toggle plan'
            : '↑/↓ 选择 · Enter 确认 · 1/2 快选 · Tab 展开/收起计划'}
        </Text>
      </Box>
    </Box>
  );
};
