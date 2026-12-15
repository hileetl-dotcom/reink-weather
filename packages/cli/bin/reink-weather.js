#!/usr/bin/env node
const major = Number(process.versions.node.split('.')[0] ?? '0');
if (!Number.isFinite(major) || major < 24) {
  console.error(
    `[reink-weather] 需要 Node.js >= 24.0.0（使用內建 node:sqlite），目前版本為 v${process.versions.node}。\n` +
      '請切換至 Node.js 24 以上版本後重試（例如：nvm use 24）。',
  );
  process.exit(1);
}

const { runCliMain } = await import('../dist/cli.js');
await runCliMain();
