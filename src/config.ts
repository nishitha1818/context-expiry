import { Config, RuleId, RuleSetting } from './types';
import { readRepoFile, relativeName } from './repository';
import { DEFAULT_WARNING_DAYS, validateMaxExpiryDays, validateWarningDays } from './expiry/core';

export const RULE_IDS: RuleId[] = [
  'dead-paths',
  'dead-scripts',
  'token-bloat',
  'conflicting-tools',
  'context-expiry',
  'context-expiry-soon',
  'expiry-too-far',
];
// A trailing '/' marks a directory of Cursor rule files (*.mdc), searched within that directory.
export const DEFAULT_FILES = [
  'CLAUDE.md',
  '.cursorrules',
  'AGENTS.md',
  'GEMINI.md',
  '.github/copilot-instructions.md',
  '.cursor/rules/',
];
export const CONFIG_FILE = '.context-expiry.json';
export const LEGACY_CONFIG_FILE = '.contextlintrc.json';

export function defaults(): Config {
  return {
    files: [...DEFAULT_FILES],
    rules: {
      'dead-paths': 'error',
      'dead-scripts': 'error',
      'token-bloat': 'warning',
      'conflicting-tools': 'error',
      'context-expiry': 'error',
      'context-expiry-soon': 'warning',
      'expiry-too-far': 'warning',
    },
    maxTokens: 2000,
    expiryWarningDays: DEFAULT_WARNING_DAYS,
    maxExpiryDays: undefined,
    ignorePaths: [],
    ignoreScripts: [],
    pathReplacements: Object.create(null),
    scriptReplacements: Object.create(null),
    recursive: false,
    exclude: [],
  };
}
function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function stringList(value: unknown, label: string, validate: (s: string) => boolean): string[] {
  if (!Array.isArray(value) || !value.every(x => typeof x === 'string' && validate(x)))
    throw new Error(`Invalid ${label}: expected a list of valid strings`);
  return [...new Set(value as string[])];
}
export const scriptName = (s: string) => /^[a-zA-Z0-9_:@.-]+$/.test(s) && !s.startsWith('-');
const safeName = (s: string) => relativeName(s) !== undefined;
function replacements(value: unknown, label: string, valid: (s: string) => boolean): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const [key, replacement] of Object.entries(object(value, label))) {
    if (!valid(key) || typeof replacement !== 'string' || !valid(replacement) || key === replacement) {
      throw new Error(`Invalid ${label} entry: ${key}`);
    }
    result[key] = replacement;
  }
  return result;
}
export function loadConfig(root: string, custom?: string): Config {
  let file = custom ?? CONFIG_FILE;
  if (!relativeName(file)) throw new Error('Config must be a repository-relative file path.');
  let raw = readRepoFile(root, file);
  if (raw === undefined && !custom) {
    file = LEGACY_CONFIG_FILE;
    raw = readRepoFile(root, file);
  }
  if (raw === undefined) {
    if (custom) throw new Error(`Config file not found: ${file}`);
    return defaults();
  }
  let val: unknown;
  // Windows editors and PowerShell 5.1 often prepend a UTF-8 BOM; JSON.parse rejects it.
  try {
    val = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`Invalid JSON in ${file}`);
  }
  const input = object(val, file);
  const config = defaults();
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(config, key) && key !== 'warningDays') throw new Error(`Unknown config option: ${key}`);
  }
  if (input.files !== undefined) {
    // Keep a trailing '/' so a rules directory stays distinguishable from a file.
    config.files = [
      ...new Set(stringList(input.files, 'files', safeName).map(s => relativeName(s)! + (s.endsWith('/') ? '/' : ''))),
    ];
    if (!config.files.length) throw new Error('files must not be empty');
  }
  if (input.rules !== undefined) {
    for (const [rule, setting] of Object.entries(object(input.rules, 'rules'))) {
      if (!RULE_IDS.includes(rule as RuleId) || !['off', 'warning', 'error'].includes(setting as string)) {
        throw new Error(`Invalid rule setting: ${rule}=${String(setting)}`);
      }
      config.rules[rule as RuleId] = setting as RuleSetting;
    }
  }
  if (input.maxTokens !== undefined) {
    if (!Number.isSafeInteger(input.maxTokens) || (input.maxTokens as number) < 1)
      throw new Error('maxTokens must be a positive integer');
    config.maxTokens = input.maxTokens as number;
  }
  if (input.maxExpiryDays !== undefined) {
    config.maxExpiryDays = validateMaxExpiryDays(input.maxExpiryDays);
  }
  if (input.expiryWarningDays !== undefined && input.warningDays !== undefined)
    throw new Error('Specify either expiryWarningDays or warningDays, not both.');
  const warningDays = input.expiryWarningDays !== undefined ? input.expiryWarningDays : input.warningDays;
  if (input.expiryWarningDays !== undefined || input.warningDays !== undefined)
    config.expiryWarningDays = validateWarningDays(warningDays as number);
  if (input.ignorePaths !== undefined)
    config.ignorePaths = stringList(input.ignorePaths, 'ignorePaths', safeName).map(s => relativeName(s)!);
  if (input.ignoreScripts !== undefined)
    config.ignoreScripts = stringList(input.ignoreScripts, 'ignoreScripts', scriptName);
  if (input.pathReplacements !== undefined)
    config.pathReplacements = replacements(input.pathReplacements, 'pathReplacements', safeName);
  if (input.recursive !== undefined) {
    if (typeof input.recursive !== 'boolean') throw new Error('recursive must be true or false');
    config.recursive = input.recursive;
  }
  if (input.exclude !== undefined)
    config.exclude = stringList(input.exclude, 'exclude', safeName).map(s => relativeName(s)!);
  if (input.scriptReplacements !== undefined)
    config.scriptReplacements = replacements(input.scriptReplacements, 'scriptReplacements', scriptName);
  return config;
}
