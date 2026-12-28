import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: false,
  dts: false,
  external: [
    'sema-core',
    'sema-core/types',
    'sema-core/event',
    'ink',
    'react',
    'react/jsx-runtime',
    'commander',
  ],
});
