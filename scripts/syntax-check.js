'use strict';
/**
 * `node --check` on every JavaScript file the app or CI runs (main process, preload, offline
 * page, lib, scripts, tests, builder config). Fails on the first syntax error.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const files = ['main.js', 'preload.js', 'offline.js', 'electron-builder.cjs'].filter((f) => fs.existsSync(path.join(root, f)));
for (const dir of ['lib', 'scripts', 'test']) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) continue;
  for (const f of fs.readdirSync(abs)) if (/\.c?js$/.test(f)) files.push(path.join(dir, f));
}
let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
  if (r.status !== 0) {
    failed += 1;
    process.stderr.write(`${f}\n${r.stderr}\n`);
  }
}
console.log(`syntax check: ${files.length - failed}/${files.length} files ok`);
process.exit(failed ? 1 : 0);
