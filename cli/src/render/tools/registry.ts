import { agentToolRenderer } from './agentRenderer.js';
import { bashToolRenderer } from './bashRenderer.js';
import { bgJobToolRenderer } from './bgJobRenderer.js';
import { defaultToolRenderer } from './defaultRenderer.js';
import { editToolRenderer } from './editRenderer.js';
import { generateImageToolRenderer } from './generateImageRenderer.js';
import { mcpToolRenderer } from './mcpRenderer.js';
import { notebookEditToolRenderer } from './notebookEditRenderer.js';
import { readToolRenderer, searchToolRenderer } from './readSearchRenderer.js';
import type { ToolRenderer, ToolRendererRegistry } from './types.js';

export function createToolRendererRegistry(
  fallback: ToolRenderer = defaultToolRenderer,
): ToolRendererRegistry {
  const renderers = new Map<string, ToolRenderer>();

  const getSorted = (): ToolRenderer[] =>
    [...renderers.values()].sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
    );

  return {
    register(renderer: ToolRenderer): void {
      renderers.set(renderer.id, renderer);
    },
    resolve(toolName: string): ToolRenderer {
      for (const renderer of getSorted()) {
        if (renderer.match(toolName)) {
          return renderer;
        }
      }
      return fallback;
    },
    list(): readonly ToolRenderer[] {
      return getSorted();
    },
  };
}

export function createDefaultToolRendererRegistry(): ToolRendererRegistry {
  const registry = createToolRendererRegistry(defaultToolRenderer);
  registry.register(editToolRenderer);
  registry.register(generateImageToolRenderer);
  registry.register(notebookEditToolRenderer);
  registry.register(bashToolRenderer);
  registry.register(bgJobToolRenderer);
  registry.register(readToolRenderer);
  registry.register(searchToolRenderer);
  registry.register(mcpToolRenderer);
  registry.register(agentToolRenderer);
  registry.register(defaultToolRenderer);
  return registry;
}
