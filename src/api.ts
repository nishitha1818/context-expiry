/** Public, dependency-free programmatic API. All exported scanners are read-only. */
export {
  scanExpiry,
  planRenewal,
  dateValue,
  validateMaxExpiryDays,
  validateWarningDays,
  DEFAULT_WARNING_DAYS,
} from './expiry/core';
export type { ExpiryOptions, ExpiryReport, ExpiryRecord, ExpiryIssue, ExpiryState, RenewalPlan } from './expiry/core';
export { lint, summarize } from './engine';
export { defaults, DEFAULT_FILES, RULE_IDS } from './config';
export type { Config, ContextFile, LintIssue, RuleId, RuleSetting, Severity, TextEdit } from './types';
