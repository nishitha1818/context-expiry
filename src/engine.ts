import { Config, ContextFile, LintIssue, LintRule, RuleId } from './types';
import { checkDeadPaths } from './rules/dead-paths';
import { checkDeadScripts } from './rules/dead-scripts';
import { checkConflicts } from './rules/conflicts';
import { checkTokenBloat, estimateTokens } from './rules/token-bloat';
import { checkExpired, checkExpiring, checkTooFar } from './rules/context-expiry';

export const RULES: Record<RuleId, LintRule> = {
  'dead-paths': checkDeadPaths,
  'dead-scripts': checkDeadScripts,
  'token-bloat': checkTokenBloat,
  'conflicting-tools': checkConflicts,
  'context-expiry': checkExpired,
  'context-expiry-soon': checkExpiring,
  'expiry-too-far': checkTooFar,
};
export function lint(files: ContextFile[], root: string, config: Config): LintIssue[] {
  return Object.entries(RULES)
    .flatMap(([id, rule]) => {
      const severity = config.rules[id as RuleId];
      if (severity === 'off') return [];
      return rule(files, root, config).map(issue => ({ ...issue, severity }));
    })
    .sort((a, b) =>
      a.file < b.file
        ? -1
        : a.file > b.file
          ? 1
          : (a.line ?? 0) - (b.line ?? 0) || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0),
    );
}
export function summarize(files: ContextFile[], issues: LintIssue[]) {
  const errors = issues.filter(i => i.severity === 'error').length;
  const warnings = issues.length - errors;
  return {
    filesScanned: files.length,
    estimatedTokens: files.reduce((total, file) => total + estimateTokens(file.content), 0),
    errors,
    warnings,
    healthScore: files.length ? Math.max(0, 100 - 15 * errors - 5 * warnings) : null,
  };
}
