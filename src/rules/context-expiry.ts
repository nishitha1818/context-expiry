import type { LintRule, LintIssue } from '../types';
import { scanExpiry } from '../expiry/core';
import { escapeControl as safe } from '../text';
function run(
  files: Parameters<LintRule>[0],
  config: Parameters<LintRule>[2],
  mode: 'expired' | 'expiring' | 'too-far',
): LintIssue[] {
  const report = scanExpiry(files, {
    today: config.asOfDate,
    warningDays: config.expiryWarningDays,
    maxExpiryDays: config.maxExpiryDays,
  });
  return report.issues
    .filter(i => (mode === 'expired' ? i.code === 'expired' || i.code === 'invalid' : i.code === mode))
    .map(i => ({
      rule: mode === 'expiring' ? 'context-expiry-soon' : mode === 'too-far' ? 'expiry-too-far' : 'context-expiry',
      severity: mode === 'expired' ? 'error' : 'warning',
      file: i.file,
      line: i.line,
      message: safe(
        i.message +
          (i.owner ? ` Owner: ${i.owner}.` : '') +
          (i.reason ? ` Reason: ${i.reason}.` : '') +
          (i.id ? ` ID: ${i.id}.` : ''),
      ),
      expiry: {
        code: i.code,
        expiresOn: i.expiresOn,
        id: i.id,
        owner: i.owner,
        reason: i.reason,
        instructionLine: i.instructionLine,
      },
      // An expiry finding is never fixable by the general --fix command.
    }));
}
export const checkExpired: LintRule = (files, _root, config) => run(files, config, 'expired');
export const checkExpiring: LintRule = (files, _root, config) => run(files, config, 'expiring');
export const checkTooFar: LintRule = (files, _root, config) => run(files, config, 'too-far');
