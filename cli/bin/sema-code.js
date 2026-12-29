#!/usr/bin/env node

const [major] = process.versions.node.split('.').map(Number);
if (!Number.isFinite(major) || major < 20) {
  console.error(
    `sema-code requires Node.js >= 20.0.0 (current: ${process.versions.node}).`,
  );
  process.exit(1);
}

process.title = 'semacode';

await import('../dist/main.js');
