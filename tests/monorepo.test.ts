// Monorepo (recursive) discovery, Cursor .mdc rules and SARIF output.
import { test, TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { defaults, loadConfig } from '../src/config';
import { discover, discoverAll, scopeOf } from '../src/repository';
import { checkDeadPaths } from '../src/rules/dead-paths';
import { checkDeadScripts } from '../src/rules/dead-scripts';
import { checkConflicts } from '../src/rules/conflicts';
import { visibleLines, inlineSpans, frontmatterEnd } from '../src/markdown';
import { scanExpiry } from '../src/expiry/core';
import { toSarif } from '../src/sarif';
import { lint } from '../src/engine';

const CLI = path.join(__dirname, '../src/index.js');
const EXAMPLE = path.join(__dirname, '../../examples/monorepo');

function fixture(t: TestContext, files: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'context-expiry-mono-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name: string, data: string) => {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  };
  for (const [name, data] of Object.entries(files)) write(name, data);
  return { root, write, read: (name: string) => fs.readFileSync(path.join(root, name), 'utf8') };
}
const cli = (root: string, ...args: string[]) =>
  spawnSync(process.execPath, [CLI, root, '--today', '2027-01-15', ...args], { encoding: 'utf8' });
const names = (root: string, recursive = false, exclude: string[] = []) =>
  discover(root, defaults().files, { recursive, exclude }).map(f => f.name);

// ---------- scopes ----------

test('scopeOf maps each instruction file to the folder it governs', () => {
  assert.equal(scopeOf('AGENTS.md'), '');
  assert.equal(scopeOf('.github/copilot-instructions.md'), '');
  assert.equal(scopeOf('.cursor/rules/general.mdc'), '');
  assert.equal(scopeOf('.cursor/rules/frontend/react.mdc'), '');
  assert.equal(scopeOf('packages/web/AGENTS.md'), 'packages/web');
  assert.equal(scopeOf('packages/web/.cursor/rules/a/b.mdc'), 'packages/web');
  assert.equal(scopeOf('docs/agent-guide.md'), 'docs');
});

// ---------- discovery ----------

test('default discovery adds root .cursor/rules/**/*.mdc but not nested packages', t => {
  const f = fixture(t, {
    'AGENTS.md': 'Use npm.',
    '.cursor/rules/b.mdc': 'B',
    '.cursor/rules/a.mdc': 'A',
    '.cursor/rules/deep/c.mdc': 'C',
    '.cursor/rules/notes.md': 'not a rule file',
    'packages/web/AGENTS.md': 'nested',
  });
  assert.deepEqual(names(f.root), [
    'AGENTS.md',
    '.cursor/rules/a.mdc',
    '.cursor/rules/b.mdc',
    '.cursor/rules/deep/c.mdc',
  ]);
});

test('recursive discovery finds nested files and skips dependency/build folders and excludes', t => {
  const f = fixture(t, {
    'AGENTS.md': 'root',
    'packages/web/AGENTS.md': 'web',
    'packages/web/CLAUDE.md': 'web claude',
    'packages/web/.cursor/rules/x.mdc': 'rule',
    'packages/api/GEMINI.md': 'api',
    'packages/legacy/AGENTS.md': 'legacy',
    'node_modules/lib/AGENTS.md': 'dependency',
    'dist/AGENTS.md': 'build output',
    '.git/AGENTS.md': 'vcs',
    'packages/web/.github/copilot-instructions.md': 'copilot only counts at the root',
  });
  assert.deepEqual(names(f.root, true, ['packages/legacy']), [
    'AGENTS.md',
    'packages/api/GEMINI.md',
    'packages/web/CLAUDE.md',
    'packages/web/AGENTS.md',
    'packages/web/.cursor/rules/x.mdc',
  ]);
});

test('recursive discovery does not follow symlinked directories', t => {
  const f = fixture(t, { 'AGENTS.md': 'root', 'real/AGENTS.md': 'real' });
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'context-expiry-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'AGENTS.md'), 'outside');
  try {
    fs.symlinkSync(outside, path.join(f.root, 'linked'), 'dir');
  } catch {
    t.skip('symlinks unavailable');
    return;
  }
  assert.deepEqual(names(f.root, true), ['AGENTS.md', 'real/AGENTS.md']);
});

test('config accepts recursive, exclude and rule directories; rejects bad values', t => {
  const f = fixture(t, {
    '.context-expiry.json': JSON.stringify({
      recursive: true,
      exclude: ['packages/legacy/'],
      files: ['AGENTS.md', '.cursor/rules/'],
    }),
  });
  const config = loadConfig(f.root);
  assert.equal(config.recursive, true);
  assert.deepEqual(config.exclude, ['packages/legacy']);
  assert.deepEqual(config.files, ['AGENTS.md', '.cursor/rules/']);
  f.write('.context-expiry.json', JSON.stringify({ recursive: 'yes' }));
  assert.throws(() => loadConfig(f.root), /recursive must be true or false/);
  f.write('.context-expiry.json', JSON.stringify({ exclude: ['../x'] }));
  assert.throws(() => loadConfig(f.root), /Invalid exclude/);
  assert.equal(defaults().recursive, false);
});

// ---------- Cursor .mdc frontmatter ----------

const MDC =
  '---\ndescription: Use npm for everything (metadata, not an instruction)\nglobs: src/**/*.ts, `src/missing.ts`\nalwaysApply: true\n---\nUse pnpm.\n\nSee `src/real.ts`.\n';

test('YAML frontmatter is not treated as instructions', () => {
  assert.equal(frontmatterEnd(MDC), 4);
  assert.deepEqual(
    visibleLines(MDC).map(l => l.line),
    [6, 8],
  );
  assert.deepEqual(
    inlineSpans(MDC).map(s => s.value),
    ['src/real.ts'],
  );
  assert.deepEqual(checkConflicts([{ name: '.cursor/rules/a.mdc', content: MDC }]), []);
});

test('an unterminated or non-leading --- is not frontmatter', () => {
  assert.equal(frontmatterEnd('---\nno closing line\nUse npm.'), -1);
  assert.equal(frontmatterEnd('Intro\n---\nx\n---\n'), -1);
  assert.equal(frontmatterEnd('\uFEFF---\r\na: 1\r\n---\r\nbody'), 2);
});

test('expiry markers in .mdc rules work after frontmatter; markers inside frontmatter are ignored', t => {
  const content =
    '---\ndescription: x\n<!-- context-expiry: 2020-01-01; id: in-meta -->\n---\n<!-- context-expiry: 2027-01-05; id: react-pin -->\nStay on React 18.\n';
  const scan = scanExpiry([{ name: '.cursor/rules/react.mdc', content }], { today: '2027-01-15' });
  assert.deepEqual(
    scan.records.map(r => [r.id, r.status, r.markerLine]),
    [['react-pin', 'expired', 5]],
  );
  const f = fixture(t, { '.cursor/rules/react.mdc': content });
  assert.equal(cli(f.root, '--renew', 'react-pin', '--until', '2027-03-01', '--apply-renewal').status, 0);
  assert.match(
    f.read('.cursor/rules/react.mdc'),
    /^---\ndescription: x\n[\s\S]*context-expiry: 2027-03-01; id: react-pin/,
  );
});

// ---------- scope-aware rules ----------

test('nested paths resolve against their package first, then the repository root', t => {
  const f = fixture(t, { 'packages/web/src/Button.tsx': '', 'docs/guide.md': '' });
  const content = 'See `src/Button.tsx`, `docs/guide.md` and `src/Card.tsx`.';
  const issues = checkDeadPaths([{ name: 'packages/web/AGENTS.md', content }], f.root);
  assert.deepEqual(
    issues.map(i => i.message.match(/'([^']+)'/)![1]),
    ['src/Card.tsx'],
  );
  // The same text at the root has no package to fall back on.
  assert.equal(checkDeadPaths([{ name: 'AGENTS.md', content }], f.root).length, 2);
});

test('nested path fixes verify the replacement inside the package and keep the relative form', t => {
  const f = fixture(t, {
    'packages/web/src/Button.tsx': '',
    'packages/web/AGENTS.md': 'See `src/Btn.tsx`.\n',
    '.context-expiry.json': JSON.stringify({ pathReplacements: { 'src/Btn.tsx': 'src/Button.tsx' } }),
  });
  const r = cli(f.root, '--recursive', '--fix');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(f.read('packages/web/AGENTS.md'), 'See `src/Button.tsx`.\n');
});

test('nested case-only path correction stays relative to the package', t => {
  const f = fixture(t, { 'packages/web/src/Button.tsx': '' });
  if (fs.existsSync(path.join(f.root, 'packages/web/src/button.tsx'))) {
    t.skip('case-insensitive filesystem');
    return;
  }
  const [issue] = checkDeadPaths([{ name: 'packages/web/AGENTS.md', content: 'See `src/button.tsx`.' }], f.root);
  assert.equal(issue.fix?.replacement, 'src/Button.tsx');
});

test('scripts are checked against the nearest package.json, accepting enclosing ones', t => {
  const f = fixture(t, {
    'package.json': JSON.stringify({ scripts: { lint: 'eslint .' } }),
    'packages/web/package.json': JSON.stringify({ scripts: { dev: 'vite', 'test:e2e': 'playwright' } }),
    'packages/docs/README.md': 'no package.json here',
  });
  const web = checkDeadScripts(
    [{ name: 'packages/web/AGENTS.md', content: '`npm run dev` `npm run lint` `npm run e2e`' }],
    f.root,
    { ...defaults(), scriptReplacements: { e2e: 'test:e2e' } },
  );
  assert.equal(web.length, 1);
  assert.match(
    web[0].message,
    /'e2e' is not defined in packages\/web\/package\.json or an enclosing package\.json\. Verified replacement: 'test:e2e'/,
  );
  // No package.json in packages/docs: falls back to the root one.
  const docs = checkDeadScripts([{ name: 'packages/docs/AGENTS.md', content: '`npm run lint` `npm run dev`' }], f.root);
  assert.deepEqual(
    docs.map(i => i.message),
    ["Referenced script 'dev' is not defined in package.json."],
  );
});

test('package-manager conflicts are reported per folder, not across packages', () => {
  const files = [
    { name: 'AGENTS.md', content: 'Use pnpm.' },
    { name: '.cursor/rules/a.mdc', content: '---\ndescription: d\n---\nUse yarn.' },
    { name: 'packages/web/AGENTS.md', content: 'Use npm.' },
    { name: 'packages/web/CLAUDE.md', content: 'Use npm.' },
    { name: 'packages/api/AGENTS.md', content: 'Use bun.' },
    { name: 'packages/api/CLAUDE.md', content: 'Use npm.' },
  ];
  const issues = checkConflicts(files);
  assert.deepEqual(
    issues.map(i => i.file),
    ['AGENTS.md', 'packages/api/AGENTS.md'],
  );
  assert.match(issues[0].message, /pnpm \(AGENTS\.md:1\) vs yarn \(\.cursor\/rules\/a\.mdc:4\)/);
});

test('the bundled monorepo example produces the expected findings', () => {
  const files = discover(EXAMPLE, defaults().files, { recursive: true });
  const config = { ...loadConfig(EXAMPLE), asOfDate: '2027-01-15' };
  const found = lint(files, EXAMPLE, config).map(i => `${i.rule} ${i.file}:${i.line}`);
  assert.deepEqual(found, [
    'context-expiry .cursor/rules/frontend/react.mdc:5',
    'dead-paths .cursor/rules/general.mdc:8',
    'context-expiry packages/api/AGENTS.md:5',
    'dead-scripts packages/api/AGENTS.md:8',
    'dead-paths packages/web/.cursor/rules/styling.mdc:4',
    'dead-paths packages/web/AGENTS.md:5',
    'dead-scripts packages/web/AGENTS.md:6',
    'conflicting-tools packages/web/CLAUDE.md:1',
  ]);
});

// ---------- CLI and SARIF ----------

test('--recursive and config "recursive" both enable nested scanning; JSON lists scanned files', t => {
  const f = fixture(t, { 'AGENTS.md': 'Use npm.', 'packages/a/AGENTS.md': 'Use npm. See `src/missing.ts`.' });
  assert.equal(cli(f.root).status, 0);
  const flag = cli(f.root, '--recursive', '--format', 'json');
  assert.equal(flag.status, 1);
  const report = JSON.parse(flag.stdout);
  assert.equal(report.recursive, true);
  assert.deepEqual(report.scannedFiles, ['AGENTS.md', 'packages/a/AGENTS.md']);
  f.write('.context-expiry.json', JSON.stringify({ recursive: true }));
  assert.equal(cli(f.root).status, 1);
  assert.match(cli(f.root).stdout, /\| recursive/);
});

test('--format sarif emits a SARIF 2.1.0 log with relative locations and the usual exit code', t => {
  const f = fixture(t, {
    'AGENTS.md': 'Use npm.\n\nSee `src/missing.ts`.\n',
    'CLAUDE.md': 'x'.repeat(9000),
    'packages/my app/AGENTS.md': 'See `src/gone.ts`.',
  });
  const r = cli(f.root, '--recursive', '--format', 'sarif');
  assert.equal(r.status, 1);
  const log = JSON.parse(r.stdout);
  assert.equal(log.version, '2.1.0');
  const run = log.runs[0];
  assert.equal(run.tool.driver.name, 'ContextExpiry');
  assert.equal(run.tool.driver.rules.length, 7);
  const results = run.results.map((x: any) => [
    x.ruleId,
    x.level,
    x.locations[0].physicalLocation.artifactLocation.uri,
    x.locations[0].physicalLocation.region.startLine,
  ]);
  assert.deepEqual(results, [
    ['dead-paths', 'error', 'AGENTS.md', 3],
    ['token-bloat', 'warning', 'CLAUDE.md', 1],
    ['dead-paths', 'error', 'packages/my%20app/AGENTS.md', 1],
  ]);
  for (const x of run.results) assert.equal(run.tool.driver.rules[x.ruleIndex].id, x.ruleId);
  // A clean repo still produces a valid, empty run and exit code 0.
  const clean = fixture(t, { 'AGENTS.md': 'Use npm.' });
  const ok = cli(clean.root, '--format', 'sarif');
  assert.equal(ok.status, 0);
  assert.deepEqual(JSON.parse(ok.stdout).runs[0].results, []);
});

test('toSarif maps severities and keeps whole-file findings on line 1', () => {
  const log = toSarif([{ rule: 'context-expiry-soon', severity: 'error', file: 'a.md', message: 'm' }], '9.9.9') as any;
  assert.equal(log.runs[0].results[0].level, 'error');
  assert.equal(log.runs[0].results[0].locations[0].physicalLocation.region.startLine, 1);
  assert.equal(log.runs[0].tool.driver.version, '9.9.9');
});

test('an invalid --format is a usage error', t => {
  const f = fixture(t, { 'AGENTS.md': 'x' });
  const r = cli(f.root, '--format', 'xml');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /text, json or sarif/);
});

// ---------- remaining edge cases ----------

test('--help prints usage including the new options', () => {
  const r = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /--recursive/);
  assert.match(r.stdout, /text, json or sarif/);
});

test('a broken symlinked instruction file is skipped with a note', t => {
  const f = fixture(t, { 'CLAUDE.md': 'Use npm.' });
  try {
    fs.symlinkSync('missing-target.md', path.join(f.root, 'AGENTS.md'));
  } catch {
    t.skip('symlinks unavailable');
    return;
  }
  const found = discoverAll(f.root, defaults().files);
  assert.deepEqual(
    found.files.map(x => x.name),
    ['CLAUDE.md'],
  );
  assert.deepEqual(found.skipped, [{ name: 'AGENTS.md', reason: 'broken symlink' }]);
});

test('frontmatter that never closes within 200 lines is treated as normal text', () => {
  const content = '---\n' + 'key: value\n'.repeat(205) + '---\nUse npm.';
  assert.equal(frontmatterEnd(content), -1);
  assert.equal(
    scanExpiry([{ name: 'a.mdc', content: content + '\n<!-- context-expiry: 2020-01-01 -->\nOld.' }], {
      today: '2027-01-15',
    }).records.length,
    1,
  );
});

test('recursive discovery stops with a clear error on extremely large trees', t => {
  const f = fixture(t, { 'AGENTS.md': 'root' });
  for (let i = 0; i < 20001; i++) fs.mkdirSync(path.join(f.root, 'd' + i));
  assert.throws(
    () => discover(f.root, defaults().files, { recursive: true }),
    /stopped after 20000 directories; add large folders to "exclude"/,
  );
  assert.deepEqual(
    discover(f.root, defaults().files, { recursive: false }).map(x => x.name),
    ['AGENTS.md'],
  );
});
