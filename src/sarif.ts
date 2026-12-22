import { LintIssue, RuleId } from './types';

/** Rule metadata shown by SARIF viewers such as GitHub code scanning. */
const RULE_INFO: Record<RuleId, { name: string; short: string; full: string; level: 'error' | 'warning' }> = {
  'context-expiry': {
    name: 'ExpiredInstruction',
    level: 'error',
    short: 'Expired or invalid expiry-annotated instruction',
    full: 'An instruction annotated with a context-expiry marker is past its declared review date, or the marker is invalid. Review, renew or remove the instruction.',
  },
  'context-expiry-soon': {
    name: 'ExpiringInstruction',
    level: 'warning',
    short: 'Instruction approaching its expiry date',
    full: 'An expiry-annotated instruction reaches its review date within the configured warning window.',
  },
  'expiry-too-far': {
    name: 'ExpiryTooFar',
    level: 'warning',
    short: 'Expiry date is implausibly far in the future',
    full: 'An expiry-annotated temporary instruction expires further away than the configured maxExpiryDays maximum. Bring the expiry within the maximum, or remove the annotation if the instruction is permanent.',
  },
  'dead-paths': {
    name: 'DeadPath',
    level: 'error',
    short: 'Referenced path does not exist',
    full: 'A backticked file or directory path in an instruction file does not exist in the repository.',
  },
  'dead-scripts': {
    name: 'DeadScript',
    level: 'error',
    short: 'Referenced package script does not exist',
    full: 'An explicit npm/pnpm/yarn/bun run command in an instruction file names a script that is not defined in package.json.',
  },
  'conflicting-tools': {
    name: 'ConflictingPackageManager',
    level: 'error',
    short: 'Instruction files disagree on the package manager',
    full: 'Instruction files in the same scope give contradictory package-manager directives (for example npm and pnpm).',
  },
  'token-bloat': {
    name: 'TokenBloat',
    level: 'warning',
    short: 'Instruction file exceeds its token budget',
    full: 'An instruction file is estimated to exceed the configured token budget (characters / 4).',
  },
};
const RULE_ORDER = Object.keys(RULE_INFO) as RuleId[];
const HELP = 'https://github.com/nishitha1818/context-expiry#all-built-in-rules';

/** Render findings as a SARIF 2.1.0 log (one run). File URIs are relative to %SRCROOT%. */
export function toSarif(issues: LintIssue[], version: string): object {
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'ContextExpiry',
            version,
            semanticVersion: version,
            informationUri: 'https://github.com/nishitha1818/context-expiry',
            rules: RULE_ORDER.map(id => ({
              id,
              name: RULE_INFO[id].name,
              shortDescription: { text: RULE_INFO[id].short },
              fullDescription: { text: RULE_INFO[id].full },
              helpUri: HELP,
              defaultConfiguration: { level: RULE_INFO[id].level },
            })),
          },
        },
        originalUriBaseIds: { '%SRCROOT%': { uri: './' } },
        results: issues.map(issue => ({
          ruleId: issue.rule,
          ruleIndex: RULE_ORDER.indexOf(issue.rule),
          level: issue.severity,
          message: { text: issue.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: encodeURI(issue.file), uriBaseId: '%SRCROOT%' },
                // Whole-file findings (token-bloat) are anchored to line 1, which code scanning requires.
                region: { startLine: issue.line ?? 1 },
              },
            },
          ],
        })),
      },
    ],
  };
}
