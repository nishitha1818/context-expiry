import { ContextFile, LintIssue, Config } from '../types';
import { defaults } from '../config';
import { entry, relativeName, caseCorrection, scopeOf, globName, globExists } from '../repository';
import { inlineSpans } from '../markdown';

// Bare package imports such as lodash/map.js are ambiguous. Recognize common
// repository prefixes, existing top-level directories, or explicit ./ paths.
const COMMON_ROOTS = new Set([
  'src',
  'app',
  'apps',
  'lib',
  'libs',
  'packages',
  'test',
  'tests',
  'docs',
  'scripts',
  'config',
  'public',
  'assets',
  'dist',
  'build',
  'server',
  'client',
  'frontend',
  'backend',
  '.github',
  '.cursor',
  '.claude',
  'examples',
  'fixtures',
  'bin',
  'tools',
]);
const ROOT_FILE =
  /^(?:[\w.-]+\.(?:json|ya?ml|toml|md|mdc|tsx?|jsx?|py|java|sh|xml|gradle|sql|css|html|rs|go|rb|php|txt|lock)|Dockerfile|Makefile|Gemfile|\.gitignore|\.env(?:\.[\w-]+)?)$/i;
const within = (scope: string, value: string) => (scope ? `${scope}/${relativeName(value)}` : value);

function isReference(value: string, root: string, scope: string): boolean {
  const clean = relativeName(value) ?? globName(value);
  if (!clean || /\s|^@/.test(clean)) return false;
  if (value.startsWith('./') || value.endsWith('/')) return true;
  if (!clean.includes('/')) return ROOT_FILE.test(clean.replace(/[*?]/g, 'x'));
  const top = clean.split('/')[0];
  return (
    /[*?]/.test(top) ||
    COMMON_ROOTS.has(top) ||
    entry(root, top) === 'directory' ||
    (!!scope && entry(root, within(scope, top)) === 'directory')
  );
}

/**
 * Paths in a nested instruction file (e.g. packages/web/AGENTS.md) are usually
 * written relative to that package. A reference is valid if it exists relative to
 * the file's scope or to the repository root; fixes keep the base that matched.
 */
export function checkDeadPaths(files: ContextFile[], root: string, config: Config = defaults()): LintIssue[] {
  const issues: LintIssue[] = [];
  for (const file of files) {
    const scope = scopeOf(file.name);
    for (const span of inlineSpans(file.content)) {
      const value = span.value;
      if (!isReference(value, root, scope)) continue;
      const glob = globName(value);
      if (glob) {
        const scoped = scope
          ? globExists(root, `${scope}/${glob}${value.endsWith('/') ? '/' : ''}`, config.exclude)
          : false;
        if (scoped === false && globExists(root, value, config.exclude) === false) {
          issues.push({
            rule: 'dead-paths',
            severity: 'error',
            file: file.name,
            line: span.line,
            message: `Referenced glob '${value}' matches no repository paths.`,
          });
        }
        continue;
      }
      const clean = relativeName(value)!;
      if (config.ignorePaths.includes(clean) || (scope && config.ignorePaths.includes(within(scope, value)))) continue;
      if (entry(root, value) !== 'missing' || (scope && entry(root, within(scope, value)) !== 'missing')) continue;
      const explicit = Object.hasOwn(config.pathReplacements, value) ? config.pathReplacements[value] : undefined;
      let suggested: string | undefined;
      let kind: ReturnType<typeof entry> = 'missing';
      if (explicit) {
        // Accept the replacement if it exists in the file's scope or at the root.
        for (const base of scope ? [within(scope, explicit), explicit] : [explicit]) {
          kind = entry(root, base);
          if (kind === 'file' || kind === 'directory') {
            suggested = explicit;
            break;
          }
        }
      } else {
        const scoped = scope ? caseCorrection(root, within(scope, value)) : undefined;
        if (scoped) {
          suggested =
            (value.startsWith('./') ? './' : '') +
            scoped.replace(/^\.\//, '').slice(scope.length + 1) +
            (value.endsWith('/') ? '/' : '');
          kind = entry(root, scoped.replace(/^\.\//, '').replace(/\/$/, ''));
        } else {
          suggested = caseCorrection(root, value);
          kind = suggested ? entry(root, suggested) : 'missing';
        }
      }
      const fixable =
        suggested && (kind === 'file' || kind === 'directory') && (!value.endsWith('/') || kind === 'directory');
      issues.push({
        rule: 'dead-paths',
        severity: 'error',
        file: file.name,
        line: span.line,
        message:
          `Referenced path '${value}' does not exist.` + (fixable ? ` Verified replacement: '${suggested}'.` : ''),
        ...(fixable
          ? { fix: { start: span.start, end: span.start + value.length, original: value, replacement: suggested! } }
          : {}),
      });
    }
  }
  return issues;
}
