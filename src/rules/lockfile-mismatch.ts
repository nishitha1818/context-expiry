import { ContextFile, LintIssue } from '../types';
import { visibleLines } from '../markdown';
import { entry, scopeOf } from '../repository';

const MANAGER = '(npm|pnpm|yarn|bun)';
const DIRECTIVE = new RegExp('^(?:(?:always|only|must)\\s+)?(?:use|run)\\s+' + MANAGER + '(?:\\b|$)', 'i');
const PACKAGE_MANAGER = new RegExp('^package manager\\s*:\\s*' + MANAGER + '\\s*[.!]?$', 'i');
const SKIP_LINE =
  /\b(?:if|unless|when|or|either|not|never|instead|versus|vs|except|previously|formerly|without|for|on|in|e\.g\.)\b/i;

const LOCKFILES: Array<{ manager: string; file: string }> = [
  { manager: 'npm', file: 'package-lock.json' },
  { manager: 'npm', file: 'npm-shrinkwrap.json' },
  { manager: 'pnpm', file: 'pnpm-lock.yaml' },
  { manager: 'yarn', file: 'yarn.lock' },
  { manager: 'bun', file: 'bun.lock' },
  { manager: 'bun', file: 'bun.lockb' },
];

function findLockfiles(root: string, scope: string): Array<{ manager: string; file: string }> {
  const dirs: string[] = [];
  let current = scope;
  while (true) {
    dirs.push(current);
    if (!current) break;
    current = current.split('/').slice(0, -1).join('/');
  }
  for (const dir of dirs) {
    const found = LOCKFILES.filter(({ file }) => entry(root, dir ? `${dir}/${file}` : file) === 'file');
    if (found.length) return found;
  }
  return [];
}

/**
 * Flags affirmative package-manager directives whose manager has no matching
 * lockfile while another package manager's lockfile is present.
 */
export function checkLockfileMismatch(files: ContextFile[], root: string): LintIssue[] {
  const lockfileCache = new Map<string, Array<{ manager: string; file: string }>>();
  const lockfilesFor = (scope: string) => {
    if (!lockfileCache.has(scope)) lockfileCache.set(scope, findLockfiles(root, scope));
    return lockfileCache.get(scope)!;
  };
  const issues: LintIssue[] = [];
  for (const file of files) {
    const lockfiles = lockfilesFor(scopeOf(file.name));
    if (!lockfiles.length) continue;
    for (const line of visibleLines(file.content)) {
      const text = line.text
        .trim()
        .replace(/^[-*+]\s+|^\d+\.\s+/, '')
        .replace(/[`*]/g, '');
      if (SKIP_LINE.test(text)) continue;
      const managers = new Set(text.match(/\b(?:npm|pnpm|yarn|bun)\b/gi)?.map(s => s.toLowerCase()));
      if (managers.size !== 1) continue;
      const match = DIRECTIVE.exec(text) ?? PACKAGE_MANAGER.exec(text);
      if (!match) continue;
      const declared = match[1].toLowerCase();
      if (lockfiles.some(l => l.manager === declared)) continue;
      const actual = lockfiles[0];
      issues.push({
        rule: 'lockfile-mismatch',
        severity: 'error',
        file: file.name,
        line: line.line,
        message: `Instructions say ${declared}, but the repository uses ${actual.manager} (${actual.file}).`,
      });
    }
  }
  return issues;
}
