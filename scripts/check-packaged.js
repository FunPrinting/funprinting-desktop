'use strict';
/**
 * CI and local check: runs the packaged app (electron-builder --dir output in dist/) with
 * --self-test and fails unless it reports ok and ran packaged. Catches packaging mistakes
 * (files missing from app.asar, electron-updater not bundled) that tests on the source miss.
 *
 *   npx electron-builder --dir --publish never && node scripts/check-packaged.js
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const NAME = 'FunPrinting';
const dist = path.join(__dirname, '..', 'dist');
const exe = {
  win32: () => path.join(dist, 'win-unpacked', `${NAME}.exe`),
  darwin: () => {
    // A full mac build has dist/mac (x64) and dist/mac-arm64: run the one for this CPU.
    const dirs = fs.readdirSync(dist).filter((d) => d.startsWith('mac') && fs.existsSync(path.join(dist, d, `${NAME}.app`)));
    const native = process.arch === 'x64' ? ['mac', 'mac-x64'] : [`mac-${process.arch}`];
    const dir = dirs.find((d) => native.includes(d)) || dirs[0];
    if (!dir) throw new Error(`No ${NAME}.app under ${dist}`);
    return path.join(dist, dir, `${NAME}.app`, 'Contents', 'MacOS', NAME);
  },
  linux: () => {
    const dir = path.join(dist, 'linux-unpacked');
    const bin = fs.readdirSync(dir).find((f) => {
      const st = fs.statSync(path.join(dir, f));
      return st.isFile() && st.mode & 0o111 && !f.includes('.') && !/chrome|crashpad/.test(f);
    });
    if (!bin) throw new Error(`No executable in ${dir}`);
    return path.join(dir, bin);
  },
}[process.platform]();
const out = path.join(os.tmpdir(), `funprinting-self-test-${process.pid}-${Date.now()}.json`);
const args = ['--self-test', `--self-test-out=${out}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
console.log(`running ${exe} ${args.join(' ')}`);
const r = spawnSync(exe, args, { encoding: 'utf8', timeout: 90_000 });
if (r.error) throw r.error;
let report;
try {
  report = JSON.parse(fs.readFileSync(out, 'utf8'));
} catch {
  console.log('stdout:', r.stdout, '\nstderr:', r.stderr);
  console.error(`The packaged app wrote no report (exit ${r.status})`);
  process.exit(1);
} finally {
  fs.rmSync(out, { force: true });
}
console.log(JSON.stringify(report, null, 2));
const problems = [];
if (r.status !== 0) problems.push(`exit code ${r.status}`);
if (!report.ok) problems.push(`failed checks: ${report.failed.join(', ')}`);
if (!report.packaged) problems.push('the app did not run packaged');
if (problems.length) {
  console.error(`Packaged app check FAILED:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('Packaged app check passed');
