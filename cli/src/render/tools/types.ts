import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import type { ExpandLevel } from '../expandHint.js';
import type { ThemeColor, ThemePalette } from '../theme.js';

export interface RenderContext {
  readonly terminalWidth: number;
  readonly workingDir?: string;
  readonly expanded: boolean;
  readonly expandLevel?: ExpandLevel;
  readonly hasToolGroups?: boolean;
  /** Whether this block is the latest item in the feed (matches VS Code isLast). */
  readonly isLast?: boolean;
  /** Whether this block belongs to the latest user turn (matches VS Code inLastTurn). */
  readonly inLastTurn?: boolean;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
}

export interface ToolBadge {
  readonly text: string;
  readonly tone?: ThemeColor;
}

export interface ToolHeaderView {
  /** Single-cell Unicode glyph aligned in the left icon column. */
  readonly icon?: string;
  /** Optional tone for the left icon glyph (defaults to muted). */
  readonly iconTone?: ThemeColor;
  /** Natural-language verb or title (e.g. '已编辑', '已运行', 'Edited', 'Ran'). */
  readonly action: string;
  /** Primary target (filename / command / search term / tool name). */
  readonly target?: string;
  /** Optional OSC 8 hyperlink href attached to `target`. */
  readonly targetHref?: string;
  /** Optional suffix rendered after target (e.g. '在 tui (*.tsx)' or 'cell:4'). */
  readonly suffix?: string;
  readonly badges?: readonly ToolBadge[];
  readonly tone?: ThemeColor;
}

export interface StyledSpan {
  readonly text: string;
  readonly color?: ThemeColor;
  readonly bgColor?: ThemeColor;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly underlineColor?: ThemeColor;
  readonly href?: string;
}

export interface RenderBodyLine {
  readonly spans: readonly StyledSpan[];
  readonly wrap?: 'wrap' | 'truncate-end';
}

export interface RenderBodyView {
  readonly lines: readonly RenderBodyLine[];
  readonly truncationHint?: {
    readonly position: 'top' | 'bottom';
    readonly text: string;
  };
  readonly totalLines?: number;
  readonly truncated?: boolean;
}

export interface ToolRenderer {
  readonly id: string;
  readonly priority?: number;
  match(toolName: string): boolean;
  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView;
  renderBody?(block: ToolBlock, ctx: RenderContext): RenderBodyView | null;
  renderPermissionPreview?(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView | null;
}

export interface ToolRendererRegistry {
  register(renderer: ToolRenderer): void;
  resolve(toolName: string): ToolRenderer;
  list(): readonly ToolRenderer[];
}
