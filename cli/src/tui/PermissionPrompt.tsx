import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ToolPermissionRequest } from '../session/types.js';
import { UI_ICONS } from '../render/icons.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { RenderContext, ToolRendererRegistry } from '../render/tools/types.js';
import { formatDisplayPath } from '../render/terminalText.js';
import { baseName } from '../render/tools/helpers.js';
import { parseMcpToolName } from '../render/tools/mcpRenderer.js';
import { ToolBodyView } from './StyledLines.js';

interface PermissionPromptProps {
  readonly request: ToolPermissionRequest;
  readonly queueCount: number;
  readonly registry: ToolRendererRegistry;
  readonly terminalWidth: number;
  readonly workingDir: string;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly onRespond: (selected: string) => void;
  readonly onInterrupt: () => void;
}

const OPTION_ORDER = ['agree', 'allow', 'refuse'];

const TOOL_TITLE_LABELS: Record<string, string> = {
  view_file: 'Read',
  write_file: 'Write',
  patch_file: 'Edit',
  run_shell: 'Shell Command',
  fetch_url: 'Fetch',
  skill: 'Skill',
  generate_image: 'Generate Image',
  sub_agent: 'Sub Agent',
  search_files: 'Search Files',
  search_content: 'Search Content',
  edit_notebook: 'Edit Notebook',
  ask_form: 'Ask',
  pick_option: 'Ask',
  create_cron: 'Create Cron',
  delete_cron: 'Delete Cron',
  list_crons: 'List Crons',
  peek_bg_job: 'Peek Job',
  stop_bg_job: 'Stop Job',
};

export const PermissionPrompt: React.FC<PermissionPromptProps> = ({
  request,
  queueCount,
  registry,
  terminalWidth,
  workingDir,
  theme,
  lang,
  onRespond,
  onInterrupt,
}) => {
  const options = useMemo(() => {
    const entries = Object.entries(request.options || {});
    if (entries.length === 0) {
      return [
        { key: 'agree', label: lang === 'en' ? 'Yes' : '允许本次执行' },
        { key: 'refuse', label: lang === 'en' ? 'No' : '拒绝' },
      ];
    }
    return entries
      .sort(([a], [b]) => {
        const ia = OPTION_ORDER.indexOf(a);
        const ib = OPTION_ORDER.indexOf(b);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      })
      .map(([key, label]) => ({ key, label }));
  }, [request.options, lang]);

  const [selectedIndex, setSelectedIndex] = useState(0);

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onInterrupt();
      return;
    }
    if (key.escape) {
      const refuseOpt = options.find((o) => o.key === 'refuse');
      onRespond(refuseOpt?.key ?? 'refuse');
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
    if (/^[1-9]$/.test(input)) {
      const idx = Number(input) - 1;
      if (idx >= 0 && idx < options.length) {
        onRespond(options[idx].key);
      }
    }
  });

  const renderer = registry.resolve(request.toolName);
  const ctx: RenderContext = {
    terminalWidth: Math.max(40, terminalWidth - 4),
    workingDir,
    expanded: false,
    theme,
    lang,
  };
  const preview = renderer.renderPermissionPreview
    ? renderer.renderPermissionPreview(request, ctx)
    : null;

  const mcpTool = parseMcpToolName(request.toolName);
  const toolLabel = TOOL_TITLE_LABELS[request.toolName] ?? request.toolName;
  let titleLabel: string;
  if (request.toolName === 'patch_file' || request.toolName === 'write_file') {
    titleLabel = `${toolLabel} · ${formatDisplayPath(request.title, workingDir)}`;
  } else if (
    request.toolName === 'run_shell' ||
    request.toolName === 'fetch_url'
  ) {
    titleLabel = toolLabel;
  } else if (request.toolName === 'view_file') {
    titleLabel = `${toolLabel} · ${baseName(request.title)}`;
  } else if (mcpTool) {
    titleLabel = `MCP · ${mcpTool.server}:${mcpTool.tool}`;
  } else {
    const detail =
      request.toolName === 'generate_image'
        ? request.title.replace(/^generate\s+image\s*/i, '').trim()
        : request.title.trim();
    titleLabel = detail ? `${toolLabel} · ${detail}` : toolLabel;
  }

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={resolveColor(theme, 'warning')}
      paddingX={1}
      marginY={1}
    >
      <Box justifyContent="space-between">
        <Text color={resolveColor(theme, 'warning')} bold>
          {lang === 'en' ? 'Permission Required' : '权限确认'} · {titleLabel}
        </Text>
        {queueCount > 1 && (
          <Text color={resolveColor(theme, 'muted')} dimColor>
            +{queueCount - 1} pending
          </Text>
        )}
      </Box>

      {preview && preview.lines.length > 0 && (
        <Box marginTop={1} marginBottom={1} flexDirection="column">
          <ToolBodyView body={preview} theme={theme} showTreeBranch={false} />
        </Box>
      )}

      <Box flexDirection="column" marginTop={preview ? 0 : 1}>
        {options.map((opt, idx) => {
          const active = idx === selectedIndex;
          return (
            <Text key={opt.key} wrap="wrap">
              <Text
                color={resolveColor(theme, active ? 'accent' : 'muted')}
                bold={active}
              >
                {active ? `${UI_ICONS.pointer} ` : '  '}
                {idx + 1}. {opt.label}
              </Text>
            </Text>
          );
        })}
      </Box>

      <Box marginTop={1}>
        <Text color={resolveColor(theme, 'muted')} dimColor>
          {lang === 'en'
            ? '↑/↓ select · Enter confirm · 1-9 quick pick · Esc deny'
            : '↑/↓ 选择 · Enter 确认 · 数字键快选 · Esc 拒绝'}
        </Text>
      </Box>
    </Box>
  );
};
