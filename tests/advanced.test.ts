import { test, TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { defaults, loadConfig } from '../src/config';
import { checkDeadPaths } from '../src/rules/dead-paths';
import { checkDeadScripts } from '../src/rules/dead-scripts';
import { checkConflicts } from '../src/rules/conflicts';
import { checkTokenBloat, estimateTokens } from '../src/rules/token-bloat';
import { discover, relativeName } from '../src/repository';
import { lint, summarize } from '../src/engine';
import { planFixes, applyFixes } from '../src/fix';
import { inlineSpans } from '../src/markdown';
import { LintIssue } from '../src/types';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-lint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name: string, data: string | Buffer) => {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  };
  const text = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
  const config = (obj: unknown) => write('.contextlintrc.json', JSON.stringify(obj));
  write('src/current.ts', 'export {}\n');
  write(
    'package.json',
    JSON.stringify({
      scripts: { test: 'node --test', build: 'tsc', 'lint:new': 'echo lint', install: 'echo install' },
    }),
  );
  return { root, write, text, config };
}
const file = (content: string, name = 'AGENTS.md') => [{ name, content }];
const cliPath = path.join(__dirname, '../src/index.js');
function cli(root: string, ...args: string[]) {
  const p = spawnSync(process.execPath, [cliPath, root, ...args], { encoding: 'utf8' });
  assert.ifError(p.error);
  return p;
}

test('discovers defaults, including .github instructions', t => {
  const f = fixture(t);
  f.write('AGENTS.md', 'hi');
  f.write('.github/copilot-instructions.md', 'hello');
  assert.deepEqual(
    discover(f.root, defaults().files).map(x => x.name),
    ['AGENTS.md', '.github/copilot-instructions.md'],
  );
});
test('validates explicit folders, root filenames, and relative paths', t => {
  const { root } = fixture(t);
  const issues = checkDeadPaths(file('Use `./src/current.ts`, `src/`, `src/gone/`, `missing.json`, `./gone`.'), root);
  assert.equal(issues.length, 3);
  assert.match(issues[0].message, /src\/gone/);
});
test('ignores URLs, aliases, package paths, and unsafe paths', t => {
  const { root } = fixture(t);
  const input =
    'See `https://example.com/foo.ts` `@app/foo.ts` `lodash/map.js` `src/**/*.ts` `../outside.ts` `/etc/passwd`.';
  assert.deepEqual(checkDeadPaths(file(input), root), []);
  for (const value of ['../outside', '/outside', 'a/../b', 'C:/foo', 'a\\b', 'a/*'])
    assert.equal(relativeName(value), undefined);
});
test('checks single-segment and recursive globs against fixture files', t => {
  const f = fixture(t);
  f.write('src/top.test.ts', '');
  f.write('src/nested/deep.test.ts', '');
  f.write('src/nested/deeper/leaf.test.ts', '');
  f.write('src/a1.ts', '');
  f.write('src/a22.ts', '');
  assert.deepEqual(
    checkDeadPaths(
      file('`src/*.test.ts` `src/a?.ts` `src/**/leaf.test.ts` `src/**/top.test.ts` `**/deep.test.ts`'),
      f.root,
    ),
    [],
  );
  const missing = checkDeadPaths(
    file('`src/*.py` `src/a???.ts` `src/*/leaf.test.ts` `src/**/missing.test.ts`'),
    f.root,
  );
  assert.equal(missing.length, 4);
  assert.ok(missing.every(issue => issue.rule === 'dead-paths' && !issue.fix));
});

test('checks glob scope at the nested package and repository root', t => {
  const f = fixture(t);
  f.write('packages/web/src/local.test.ts', '');
  assert.deepEqual(checkDeadPaths(file('`src/*.test.ts` `./src/current.*`', 'packages/web/AGENTS.md'), f.root), []);
  const missing = checkDeadPaths(file('`src/no-*.ts`', 'packages/web/AGENTS.md'), f.root);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].file, 'packages/web/AGENTS.md');
});

test('glob matching preserves folder-only references and never proposes rewrites', t => {
  const f = fixture(t);
  f.write('src/dir/index.ts', '');
  assert.deepEqual(checkDeadPaths(file('`src/d*/`'), f.root), []);
  const issues = checkDeadPaths(file('`src/*.ts/` `src/*.js`'), f.root, {
    ...defaults(),
    pathReplacements: { 'src/*.js': 'src/current.ts' },
  });
  assert.equal(issues.length, 2);
  assert.ok(issues.every(issue => !issue.fix));
  assert.equal(checkDeadPaths(file('`src/current.ts`'), f.root).length, 0);
});

test('glob discovery does not descend into excluded folders', t => {
  const f = fixture(t);
  f.write('src/cache/only.test.ts', '');
  f.write('src/node_modules/dependency/only.test.ts', '');
  assert.equal(
    checkDeadPaths(file('`src/**/only.test.ts`'), f.root, { ...defaults(), exclude: ['src/cache'] }).length,
    1,
  );
  assert.deepEqual(checkDeadPaths(file('`src/cache/*.test.ts`'), f.root), []);
});

test('does not follow globbed symlinks', t => {
  const f = fixture(t);
  f.write('src/internal/test.txt', '');
  try {
    fs.symlinkSync(path.join(f.root, 'src/internal'), path.join(f.root, 'src/link'), 'dir');
  } catch {
    t.skip('symlinks unavailable');
    return;
  }
  const missing = checkDeadPaths(file('`src/l*/test.txt` `src/link/*.txt`'), f.root);
  assert.equal(missing.length, 2);
});

test('keeps invalid and unsupported glob references outside the rule', t => {
  const { root } = fixture(t);
  const input = [
    '`../*.ts`',
    '`src/../*.ts`',
    '`/tmp/*.ts`',
    '`@app/*.ts`',
    '`https://example.com/*.ts`',
    '`src/*.{ts,js}`',
    '`src/[ab]*.ts`',
  ].join(' ');
  assert.deepEqual(checkDeadPaths(file(input), root), []);
});

test('ignores fences, multiline comments, block quotes, and escaped/double backticks', t => {
  const { root } = fixture(t);
  const content = [
    '<!--',
    '`src/ignored.ts`',
    '-->',
    '```md',
    '`src/example.ts`',
    '```',
    '~~~',
    '`src/other.ts`',
    '~~~',
    '> `src/quote.ts`',
    '    `src/indent.ts`',
    '\\`src/escaped.ts`',
    '``src/double.ts``',
    'use `src/real.ts`',
  ].join('\r\n');
  const issues = checkDeadPaths(file(content), root);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].line, 14);
  const span = inlineSpans(content)[0];
  assert.equal(content.slice(span.start, span.start + span.value.length), 'src/real.ts');
});
test('reports multiple references on the same line independently', t => {
  const { root } = fixture(t);
  assert.equal(checkDeadPaths(file('`src/a.ts` then `src/b.ts`'), root).length, 2);
});
test('reports explicit missing scripts across all four managers', t => {
  const { root } = fixture(t);
  const input = ['`npm run gone`', '`pnpm run gone`', '`yarn run gone`', '`bun run gone`', '`npm run install`'].join(
    ' ',
  );
  assert.equal(checkDeadScripts(file(input), root).length, 4);
});
test('checks explicit run of builtin-shaped names and inherited keys', t => {
  const f = fixture(t);
  f.write('package.json', '{"scripts":{}}');
  assert.equal(checkDeadScripts(file('`npm run install` `npm run toString` `npm run __proto__`'), f.root).length, 3);
});
test('ignores ambiguous commands, workspace flags and shell chains', t => {
  const { root } = fixture(t);
  assert.deepEqual(
    checkDeadScripts(
      file('`pnpm install` `yarn add x` `npm run x && npm test` `npm --workspace a run x` `npm run x --workspace a`'),
      root,
    ),
    [],
  );
});
test('handles no package.json and surfaces malformed manifests', t => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.root, 'package.json'));
  assert.deepEqual(checkDeadScripts(file('`npm run gone`'), f.root), []);
  f.write('package.json', 'not json');
  assert.throws(() => checkDeadScripts(file('`npm run gone`'), f.root), /invalid JSON/);
});
test('conflict checker ignores incidental mentions, conditional advice, and alternatives', () => {
  assert.deepEqual(
    checkConflicts([
      ...file('Use pnpm.'),
      ...file(
        'We migrated from npm.\nDo not use npm.\nUse npm or pnpm.\nIf needed, run npm.\nRun pnpm instead of npm.',
        'CLAUDE.md',
      ),
    ]),
    [],
  );
});
test('conflict checker reports locations and handles same-file contradictions', () => {
  const issues = checkConflicts(file('Always use `pnpm`.\n- Run npm test.'));
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /AGENTS.md:1/);
  assert.match(issues[0].message, /AGENTS.md:2/);
});
test('does not compare custom nested package instructions against root', () => {
  assert.deepEqual(checkConflicts([...file('Use pnpm.'), ...file('Use npm.', 'packages/a/AGENTS.md')]), []);
});
test('token budget boundary is inclusive and estimate is labeled', () => {
  const cfg = defaults();
  cfg.maxTokens = 10;
  assert.equal(estimateTokens('a'.repeat(40)), 10);
  assert.equal(checkTokenBloat(file('a'.repeat(40)), '', cfg).length, 0);
  assert.match(checkTokenBloat(file('a'.repeat(41)), '', cfg)[0].message, /Estimated 11 tokens/);
});
test('config overrides severity, rules, budgets, files and ignore lists', t => {
  const f = fixture(t);
  f.config({
    files: ['custom.md', './custom.md'],
    rules: { 'dead-scripts': 'off', 'dead-paths': 'warning', 'token-bloat': 'off' },
    maxTokens: 10,
    ignorePaths: ['./src/ignored.ts'],
    ignoreScripts: ['ignored'],
  });
  const cfg = loadConfig(f.root);
  assert.deepEqual(cfg.files, ['custom.md']);
  assert.equal(cfg.maxTokens, 10);
  f.write('custom.md', '`src/ignored.ts` `src/gone.ts` `npm run gone`');
  const issues = lint(discover(f.root, cfg.files), f.root, cfg);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'warning');
});
test('rejects invalid configuration and missing explicit config', t => {
  const f = fixture(t);
  for (const bad of [
    { unknown: true },
    { rules: { bogus: 'off' } },
    { rules: { 'dead-paths': 'warn' } },
    { maxTokens: 0 },
    { maxTokens: 1.5 },
    { files: ['../outside.md'] },
    { files: [] },
    { ignoreScripts: 5 },
    { pathReplacements: { a: '../b' } },
    { scriptReplacements: { a: 'b && c' } },
  ]) {
    f.config(bad);
    assert.throws(() => loadConfig(f.root));
  }
  assert.throws(() => loadConfig(f.root, 'absent.json'), /not found/);
});
test('invalid UTF-8 is rejected; symlinked instructions resolve to their in-repo target', t => {
  const f = fixture(t);
  f.write('AGENTS.md', Buffer.from([0xff]));
  assert.throws(() => discover(f.root, defaults().files), /invalid UTF-8/);
  fs.unlinkSync(path.join(f.root, 'AGENTS.md'));
  try {
    fs.symlinkSync(path.join(f.root, 'src/current.ts'), path.join(f.root, 'AGENTS.md'));
  } catch {
    t.skip('symlinks unavailable');
    return;
  }
  // The link is never read or written under its own name; the real file is scanned instead.
  assert.deepEqual(
    discover(f.root, defaults().files).map(x => x.name),
    ['src/current.ts'],
  );
});
test('symlink paths are not followed or corrected', t => {
  const f = fixture(t);
  try {
    fs.symlinkSync(path.join(f.root, 'src'), path.join(f.root, 'link'), 'dir');
  } catch {
    t.skip('symlinks unavailable');
    return;
  }
  assert.deepEqual(checkDeadPaths(file('`./link/missing.ts`'), f.root), []);
});
test('score formula, floor and empty-repo N/A', () => {
  const issues: LintIssue[] = [
    { rule: 'dead-paths', severity: 'error', file: 'AGENTS.md', message: 'x' },
    { rule: 'token-bloat', severity: 'warning', file: 'AGENTS.md', message: 'y' },
  ];
  assert.equal(summarize(file('abc'), issues).healthScore, 80);
  assert.equal(summarize(file('abc'), Array(8).fill(issues[0])).healthScore, 0);
  assert.equal(summarize([], []).healthScore, null);
});
test('case-only correction is unique and verifies target', t => {
  const f = fixture(t);
  if (fs.existsSync(path.join(f.root, 'Src/CURRENT.ts'))) {
    t.skip('case-insensitive filesystem');
    return;
  }
  const issues = checkDeadPaths(file('See `Src/CURRENT.ts`.'), f.root);
  // An entirely misspelled top-level directory is ambiguous unless ./ is explicit.
  const explicit = checkDeadPaths(file('See `./Src/CURRENT.ts`.'), f.root);
  assert.equal(issues.length, 0);
  assert.equal(explicit[0].fix?.replacement, './src/current.ts');
  f.write('src/CURRENT.TS', '');
  assert.equal(checkDeadPaths(file('`src/Current.ts`'), f.root)[0].fix, undefined);
});
test('maps both path and script changes without altering surrounding CRLF or BOM', t => {
  const f = fixture(t);
  f.config({ pathReplacements: { 'src/old.ts': 'src/current.ts' }, scriptReplacements: { 'lint:old': 'lint:new' } });
  const initial = '\ufeff# Rules\r\nUse `src/old.ts` and `npm run lint:old`.\r\n';
  f.write('AGENTS.md', initial);
  const cfg = loadConfig(f.root);
  const files = discover(f.root, cfg.files);
  const plans = planFixes(files, lint(files, f.root, cfg));
  assert.equal(plans[0].edits.length, 2);
  assert.equal(f.text('AGENTS.md'), initial);
  applyFixes(f.root, plans);
  assert.equal(f.text('AGENTS.md'), initial.replace('src/old.ts', 'src/current.ts').replace('lint:old', 'lint:new'));
  assert.equal(lint(discover(f.root, cfg.files), f.root, cfg).length, 0);
});
test('never guesses/deletes missing refs or applies nonexistent mapped replacements', t => {
  const f = fixture(t);
  f.config({ pathReplacements: { 'src/old.ts': 'src/missing.ts' }, scriptReplacements: { old: 'not-real' } });
  const cfg = loadConfig(f.root);
  const files = file('Use `src/old.ts` and `npm run old`.');
  const issues = lint(files, f.root, cfg);
  assert.equal(issues.length, 2);
  assert.deepEqual(planFixes(files, issues), []);
});
test('rejects overlapping edits and concurrently changed files', t => {
  const f = fixture(t);
  f.write('AGENTS.md', '`src/old.ts`');
  f.config({ pathReplacements: { 'src/old.ts': 'src/current.ts' } });
  const cfg = loadConfig(f.root);
  const files = discover(f.root, cfg.files);
  const issues = lint(files, f.root, cfg);
  assert.throws(() => planFixes(files, [issues[0], issues[0]]), /overlapping/);
  const plans = planFixes(files, issues);
  f.write('AGENTS.md', 'new instructions');
  assert.throws(() => applyFixes(f.root, plans), /changed/);
  assert.equal(f.text('AGENTS.md'), 'new instructions');
});
test('CLI outputs valid JSON, failing score and positional directory', t => {
  const f = fixture(t);
  f.write('AGENTS.md', '`src/old.ts`');
  const p = cli(f.root, '--format', 'json');
  assert.equal(p.status, 1);
  assert.equal(p.stderr, '');
  const report = JSON.parse(p.stdout);
  assert.equal(report.summary.healthScore, 85);
  assert.equal(report.issues[0].line, 1);
});
test('CLI warning-only default success and strict failure', t => {
  const f = fixture(t);
  f.write('AGENTS.md', 'abcdefgh');
  f.config({ maxTokens: 1 });
  assert.equal(cli(f.root).status, 0);
  assert.equal(cli(f.root, '--strict').status, 1);
});
test('CLI empty repository score N/A, correct usage errors and version', t => {
  const f = fixture(t);
  assert.equal(JSON.parse(cli(f.root, '--format', 'json').stdout).summary.healthScore, null);
  assert.equal(cli(f.root, '--bogus').status, 2);
  assert.equal(cli(f.root, '--format', 'xml').status, 2);
  assert.equal(cli(f.root, '--fix', '--fix-dry-run').status, 2);
  assert.equal(cli(path.join(f.root, 'missing')).status, 2);
  assert.equal(cli(f.root, '--version').stdout.trim(), '0.1.0');
});
test('CLI preview never writes; fix re-lints; repeated fix idempotent', t => {
  const f = fixture(t);
  const original = 'See `src/old.ts`.\n';
  f.write('AGENTS.md', original);
  f.config({ pathReplacements: { 'src/old.ts': 'src/current.ts' } });
  const preview = cli(f.root, '--fix-dry-run', '--format', 'json');
  assert.equal(preview.status, 1);
  assert.equal(JSON.parse(preview.stdout).fix.changes.length, 1);
  assert.equal(f.text('AGENTS.md'), original);
  const fixed = cli(f.root, '--fix', '--format', 'json');
  assert.equal(fixed.status, 0);
  const report = JSON.parse(fixed.stdout);
  assert.equal(report.fix.before.healthScore, 85);
  assert.equal(report.summary.healthScore, 100);
  const again = cli(f.root, '--fix', '--format', 'json');
  assert.equal(JSON.parse(again.stdout).fix.changes.length, 0);
});
test('CLI returns nonzero for remaining unresolved issues after partial fix', t => {
  const f = fixture(t);
  f.write('AGENTS.md', '`src/old.ts` `npm run gone`');
  f.config({ pathReplacements: { 'src/old.ts': 'src/current.ts' } });
  const out = cli(f.root, '--fix', '--format', 'json');
  assert.equal(out.status, 1);
  assert.equal(JSON.parse(out.stdout).issues[0].rule, 'dead-scripts');
});
test('multi-backtick spans containing literal single backticks do not leak references', t => {
  const { root } = fixture(t);
  const content = 'Example: `` literal `src/ignore.ts` here ``; use `src/check.ts`.';
  const issues = checkDeadPaths(file(content), root);
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /src\/check.ts/);
});
test('scoped package manager instructions are not treated as global conflicts', () => {
  assert.deepEqual(
    checkConflicts([...file('Use npm for frontend.'), ...file('Use pnpm for backend.', 'CLAUDE.md')]),
    [],
  );
});
test('fix preserves permissions and does not modify a hardlinked sibling', t => {
  const f = fixture(t);
  f.write('AGENTS.md', 'Use `src/old.ts`.');
  f.config({ pathReplacements: { 'src/old.ts': 'src/current.ts' } });
  const target = path.join(f.root, 'AGENTS.md');
  const sibling = path.join(f.root, 'copy.md');
  fs.chmodSync(target, 0o640);
  try {
    fs.linkSync(target, sibling);
  } catch {
    t.skip('hardlinks unavailable');
    return;
  }
  assert.equal(cli(f.root, '--fix').status, 0);
  assert.equal(fs.readFileSync(sibling, 'utf8'), 'Use `src/old.ts`.');
  if (process.platform !== 'win32') assert.equal(fs.statSync(target).mode & 0o777, 0o640);
});
test('invalid custom config and invalid target return exit 2', t => {
  const f = fixture(t);
  f.config({ rules: { unknown: 'error' } });
  assert.equal(cli(f.root, '--format', 'json').status, 2);
  assert.equal(cli(f.root, '--config', '../outside.json').status, 2);
});
