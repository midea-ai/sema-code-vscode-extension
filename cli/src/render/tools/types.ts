import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import type { ThemeColor, ThemePalette } from '../theme.js';

export interface RenderContext {
  readonly terminalWidth: number;
  readonly workingDir?: string;
  readonly expanded: boolean;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
}

export interface ToolBadge {
  readonly text: string;
  readonly tone?: ThemeColor;
}

export interface ToolHeaderView {
  readonly action: string;
  readonly target?: string;
  readonly badges?: readonly ToolBadge[];
  readonly tone?: ThemeColor;
}

export interface StyledSpan {
  readonly text: string;
  readonly color?: ThemeColor;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly underlineColor?: ThemeColor;
  readonly href?: string;
}

export interface RenderBodyLine {
  readonly spans: readonly StyledSpan[];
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
