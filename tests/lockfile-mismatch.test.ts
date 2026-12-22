import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkLockfileMismatch } from '../src/rules/lockfile-mismatch';
import { lint } from '../src/engine';
import { defaults } from '../src/config';

function makeRepo(lockfiles: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-expiry-lockfile-'));
  for (const rel of lockfiles) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, '{}');
  }
  return dir;
}

describe('lockfile-mismatch rule', () => {
  it('flags when instructions say pnpm but only package-lock.json exists', () => {
    const root = makeRepo(['package-lock.json']);
    try {
      const files = [{ name: 'AGENTS.md', content: '# Rules\n\nUse pnpm.\n' }];
      const issues = checkLockfileMismatch(files, root);
      assert.equal(issues.length, 1);
      assert.equal(issues[0].rule, 'lockfile-mismatch');
      assert.equal(issues[0].file, 'AGENTS.md');
      assert.equal(issues[0].line, 3);
      assert.equal(issues[0].message, 'Instructions say pnpm, but the repository uses npm (package-lock.json).');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('passes when the lockfile matches the directive', () => {
    const root = makeRepo(['pnpm-lock.yaml']);
    try {
      const files = [{ name: 'AGENTS.md', content: 'Use pnpm.\n' }];
      assert.deepEqual(checkLockfileMismatch(files, root), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('passes when no lockfile exists', () => {
    const root = makeRepo([]);
    try {
      const files = [{ name: 'AGENTS.md', content: 'Use pnpm.\n' }];
      assert.deepEqual(checkLockfileMismatch(files, root), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('skips negated and conditional directives', () => {
    const root = makeRepo(['package-lock.json']);
    try {
      const files = [
        {
          name: 'AGENTS.md',
          content: 'Do not use pnpm.\nUse yarn instead of npm.\nIf using bun, check docs.\n',
        },
      ];
      assert.deepEqual(checkLockfileMismatch(files, root), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('integrates with lint() and respects rule=off', () => {
    const root = makeRepo(['yarn.lock']);
    try {
      const files = [{ name: 'CLAUDE.md', content: 'Package manager: npm.\n' }];
      const config = defaults();
      const issues = lint(files, root, config);
      assert.equal(issues.length, 1);
      assert.equal(issues[0].rule, 'lockfile-mismatch');

      config.rules['lockfile-mismatch'] = 'off';
      assert.deepEqual(lint(files, root, config), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
