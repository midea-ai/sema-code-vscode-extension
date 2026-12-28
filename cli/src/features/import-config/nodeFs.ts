import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ImportFs } from './types.js';

export function createNodeImportFs(): ImportFs {
  return {
    async exists(p: string): Promise<boolean> {
      try {
        await stat(p);
        return true;
      } catch {
        return false;
      }
    },

    async readFile(p: string): Promise<string> {
      return readFile(p, 'utf8');
    },

    async readDir(p: string): Promise<{ name: string; isDir: boolean }[]> {
      try {
        const entries = await readdir(p, { withFileTypes: true });
        return entries.map((e) => ({
          name: e.name,
          isDir: e.isDirectory(),
        }));
      } catch {
        return [];
      }
    },

    async writeFile(p: string, content: string): Promise<void> {
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, content, 'utf8');
    },

    async copyDir(src: string, dst: string): Promise<void> {
      await mkdir(dirname(dst), { recursive: true });
      await cp(src, dst, { recursive: true });
    },
  };
}
