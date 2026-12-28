const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const out = process.env.APP_AUDIT_DIR || path.join(root, 'release', 'audit-2026-12-21');
fs.mkdirSync(out, {recursive: true});
const tests = [
  'test-preferences.cjs', 'test-chat-context.cjs', 'test-chat-stream.cjs',
  'test-monitor-background.cjs', 'test-monitor-alert-delivery.cjs',
  'test-monitor-background-ui.cjs', 'test-monitor-split.cjs',
  'test-monitor-timing.cjs', 'test-monitor-timing-ui.cjs',
  'test-launch.cjs', 'test-tools.cjs', 'test-features.cjs',
  'test-app.cjs', 'check-native-share.cjs',
  'test-native-deadlines.py', 'test-native-monitor.py',
  'test-native-share.py', 'test-copy-native.py'
];
const results = [];
for (const test of tests) {
  const start = Date.now();
  const isPython = test.endsWith('.py');
  const args = isPython ? [path.join(__dirname, test)] : ['-r', path.join(__dirname, 'audit-preload.cjs'), path.join(__dirname, test)];
  const result = spawnSync(isPython ? 'python' : process.execPath, args, {
    cwd: root, env: {...process.env, APP_AUDIT_DIR: out},
    encoding: 'utf8', timeout: 600000, maxBuffer: 16 * 1024 * 1024
  });
  const log = [result.stdout || '', result.stderr || '', result.error?.stack || ''].join('\n');
  fs.writeFileSync(path.join(out, test + '.log'), log);
  const item = {test, exitCode: result.status, signal: result.signal, durationMs: Date.now()-start, error: result.error?.message};
  results.push(item);
  fs.writeFileSync(path.join(out, 'existing-tests.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(item));
  console.log(log.slice(-3000));
}
process.exitCode = results.some(item => item.exitCode !== 0) ? 1 : 0;
