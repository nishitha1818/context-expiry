import { test, TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../src/config';
import { scanExpiry, lint, defaults } from '../src/api';
const exe = path.join(__dirname, '../src/index.js');
const expired = '<!-- context-expiry: 2027-01-10; id: auth; owner: Team; reason: migration -->\nUse legacy API.\n';
function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unified-context-expiry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    root,
    write: (f: string, c: string) => {
      const p = path.join(root, f);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, c);
    },
  };
}
function cli(root: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [exe, root, '--today', '2027-01-15', '--format', 'json', ...args], {
    encoding: 'utf8',
  });
  assert.ifError(r.error);
  return r;
}
test('full scan reports expiry and stale references in one command', t => {
  const f = fixture(t);
  f.write('AGENTS.md', expired + 'Use `src/missing.ts`.\nRun `npm run obsolete`.');
  f.write('package.json', '{"scripts":{}}');
  const result = cli(f.root);
  assert.equal(result.status, 1);
  const r = JSON.parse(result.stdout);
  assert.equal(r.mode, 'all');
  assert.equal(r.summary.errors, 3);
  assert.equal(r.summary.healthScore, 55);
  assert.deepEqual(
    new Set(r.issues.map((i: { rule: string }) => i.rule)),
    new Set(['context-expiry', 'dead-paths', 'dead-scripts']),
  );
  assert.equal(r.expiryInventory.summary.expired, 1);
});
test('expiry-only mode ignores non-expiry findings and uses scope-specific health score', t => {
  const f = fixture(t);
  f.write('AGENTS.md', expired + 'Use `src/missing.ts`.');
  const result = cli(f.root, '--expiry-only');
  assert.equal(result.status, 1);
  const r = JSON.parse(result.stdout);
  assert.equal(r.mode, 'expiry-only');
  assert.equal(r.summary.errors, 1);
  assert.equal(r.summary.healthScore, 85);
  assert.equal(r.issues[0].rule, 'context-expiry');
});
test('unified config takes precedence, legacy fallback still works, alias conflict rejected', t => {
  const f = fixture(t);
  f.write('.contextlintrc.json', '{"expiryWarningDays":3,"maxTokens":500}');
  assert.equal(loadConfig(f.root).expiryWarningDays, 3);
  f.write('.context-expiry.json', '{"warningDays":14,"maxTokens":1000}');
  const c = loadConfig(f.root);
  assert.equal(c.expiryWarningDays, 14);
  assert.equal(c.maxTokens, 1000);
  f.write('.context-expiry.json', '{"warningDays":3,"expiryWarningDays":4}');
  assert.throws(() => loadConfig(f.root), /either/);
  f.write('.context-expiry.json', '{"expiryWarningDays":null}');
  assert.throws(() => loadConfig(f.root));
});
test('disabled expiry rules do not count toward health score even when inventory lists an expired marker', t => {
  const f = fixture(t);
  f.write('AGENTS.md', expired);
  f.write('.context-expiry.json', '{"rules":{"context-expiry":"off","context-expiry-soon":"off"}}');
  const r = cli(f.root);
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.summary.healthScore, 100);
  assert.equal(out.expiryInventory.summary.expired, 1);
  assert.equal(out.issues.length, 0);
});
test('renewal updates only date, then re-lints unrelated path finding', t => {
  const f = fixture(t);
  const before = expired + 'Use `src/missing.ts`.';
  f.write('AGENTS.md', before);
  const r = cli(f.root, '--renew', 'auth', '--until', '2027-02-01', '--apply-renewal');
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.renewal.before.healthScore, 70);
  assert.equal(out.summary.healthScore, 85);
  assert.equal(out.issues[0].rule, 'dead-paths');
  assert.equal(fs.readFileSync(path.join(f.root, 'AGENTS.md'), 'utf8'), before.replace('2027-01-10', '2027-02-01'));
});
test('renewal and ordinary reference fix are mutually exclusive', t => {
  const f = fixture(t);
  f.write('AGENTS.md', expired);
  assert.equal(cli(f.root, '--renew', 'auth', '--until', '2027-02-01', '--fix').status, 2);
  assert.equal(fs.readFileSync(path.join(f.root, 'AGENTS.md'), 'utf8'), expired);
});
test('public API exposes expiry and combined linting without running CLI', t => {
  const f = fixture(t);
  const files = [{ name: 'AGENTS.md', content: expired }];
  const c = defaults();
  c.asOfDate = '2027-01-15';
  assert.equal(scanExpiry(files, { today: '2027-01-15' }).summary.expired, 1);
  assert.equal(lint(files, f.root, c)[0].rule, 'context-expiry');
});

test('maxExpiryDays config drives expiry-too-far severity on, off and error', t => {
  const f = fixture(t);
  f.write('AGENTS.md', '# Agents\n\n<!-- context-expiry: 2031-01-24; id: freeze -->\nKeep the freeze.\n');
  const config = (severity?: string) =>
    f.write(
      '.context-expiry.json',
      JSON.stringify({
        maxExpiryDays: 180,
        ...(severity ? { rules: { 'expiry-too-far': severity } } : {}),
      }),
    );
  config();
  const onResult = cli(f.root, '--expiry-only');
  const on = { status: onResult.status, report: JSON.parse(onResult.stdout) };
  assert.equal(on.status, 0);
  assert.equal(on.report.issues.length, 1);
  assert.equal(on.report.issues[0].rule, 'expiry-too-far');
  assert.equal(on.report.issues[0].severity, 'warning');
  assert.match(
    on.report.issues[0].message,
    /Expiry is 1,470 days away \(max 180\). Is this rule really temporary\? ID: freeze\./,
  );
  assert.equal(on.report.expiryInventory.maxExpiryDays, 180);
  assert.equal(on.report.expiryInventory.summary.tooFar, 1);
  config('off');
  assert.equal(JSON.parse(cli(f.root, '--expiry-only').stdout).issues.length, 0);
  config('error');
  const asErrorResult = cli(f.root, '--expiry-only');
  const asError = { status: asErrorResult.status, report: JSON.parse(asErrorResult.stdout) };
  assert.equal(asError.status, 1);
  assert.equal(asError.report.issues[0].severity, 'error');
  f.write('.context-expiry.json', JSON.stringify({ maxExpiryDays: -1 }));
  assert.equal(cli(f.root, '--expiry-only').status, 2);
});
