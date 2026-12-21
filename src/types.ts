export type Severity = 'error' | 'warning';
export type RuleSetting = Severity | 'off';
export type RuleId =
  | 'dead-paths'
  | 'dead-scripts'
  | 'token-bloat'
  | 'conflicting-tools'
  | 'context-expiry'
  | 'context-expiry-soon'
  | 'expiry-too-far';
export interface TextEdit {
  start: number;
  end: number;
  replacement: string;
  original: string;
}
export interface LintIssue {
  rule: RuleId;
  severity: Severity;
  file: string;
  line?: number;
  message: string;
  fix?: TextEdit;
  expiry?: { code: string; expiresOn?: string; id?: string; owner?: string; reason?: string; instructionLine?: number };
}
export interface ContextFile {
  name: string;
  content: string;
}
export interface Config {
  files: string[];
  rules: Record<RuleId, RuleSetting>;
  maxTokens: number;
  expiryWarningDays: number;
  maxExpiryDays?: number;
  /** Internal CLI simulation parameter, not configurable in JSON. */
  asOfDate?: string;
  ignorePaths: string[];
  ignoreScripts: string[];
  pathReplacements: Record<string, string>;
  scriptReplacements: Record<string, string>;
  /** Also scan nested instruction files in subdirectories (monorepos). */
  recursive: boolean;
  /** Extra repo-relative directories to skip when recursive. */
  exclude: string[];
}
export type LintRule = (files: ContextFile[], rootDir: string, config: Config) => LintIssue[];
