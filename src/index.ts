#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, RULE_IDS } from './config';
import { discoverAll } from './repository';
import { lint, summarize } from './engine';
import { applyFixes, describeFixes, planFixes } from './fix';
import { dateValue, scanExpiry, planRenewal, validateWarningDays } from './expiry/core';
import { applyRenewal } from './expiry/renew';
import { toSarif } from './sarif';
import { escapeControl } from './text';
// Single source of truth: the version in package.json (dist/src/index.js -> ../../package.json).
const VERSION: string = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')).version;
const HELP = `context-expiry v${VERSION}
Manage temporary and stale AI coding instructions without an LLM or API key.

Usage: context-expiry [directory] [options]

  --config <file>       Repository-relative config (default .context-expiry.json)
  --format <fmt>        Report format: text, json or sarif (default text)
  --recursive           Also scan nested instruction files in subdirectories
  --strict              Fail on warnings as well as errors
  --today <date>        Simulate a UTC YYYY-MM-DD date
  --warning-days <n>    Override expiry warning window
  --expiry-only         Run only expiry, approaching-expiry and expiry-too-far rules
  --fix                 Apply verified stale-reference corrections, then re-lint
  --fix-dry-run         Preview verified corrections without writing
  --renew <id>          Preview the renewal of a uniquely identified expiry marker
  --until <date>        New expiry date (requires --renew)
  --apply-renewal       Explicitly apply renewal and re-lint
  -h, --help            Show help
  -v, --version         Show version

Exit codes: 0 clean (or warnings only), 1 lint failures, 2 usage/operational error.
`;
const safe = escapeControl;
function run(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      config: { type: 'string' },
      format: { type: 'string', default: 'text' },
      today: { type: 'string' },
      'warning-days': { type: 'string' },
      'expiry-only': { type: 'boolean' },
      recursive: { type: 'boolean' },
      strict: { type: 'boolean' },
      fix: { type: 'boolean' },
      'fix-dry-run': { type: 'boolean' },
      renew: { type: 'string' },
      until: { type: 'string' },
      'apply-renewal': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help) {
    console.log(HELP.trimEnd());
    return 0;
  }
  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  if (positionals.length > 1) throw new Error('Expected at most one target directory.');
  if (values.fix && values['fix-dry-run']) throw new Error('--fix and --fix-dry-run are mutually exclusive.');
  if (
    (values.renew === undefined) !== (values.until === undefined) ||
    (values['apply-renewal'] && values.renew === undefined)
  )
    throw new Error('--renew and --until must be used together; --apply-renewal requires both.');
  if (values.renew !== undefined && (values.fix || values['fix-dry-run']))
    throw new Error('Renewal and general stale-reference fixes must be run separately.');
  if (!['text', 'json', 'sarif'].includes(values.format!)) throw new Error('--format must be text, json or sarif.');
  const target = path.resolve(positionals[0] ?? '.');
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error(`Not a directory: ${target}`);
  const root = fs.realpathSync(target);
  const config = loadConfig(root, values.config);
  config.asOfDate = values.today ?? new Date().toISOString().slice(0, 10);
  if (values.recursive) config.recursive = true;
  const discoveryOptions = { recursive: config.recursive, exclude: config.exclude };
  dateValue(config.asOfDate);
  if (values['warning-days'] !== undefined) {
    if (!/^\d+$/.test(values['warning-days'])) throw new Error('--warning-days must be an integer.');
    config.expiryWarningDays = validateWarningDays(Number(values['warning-days']));
  }
  if (values['expiry-only']) {
    for (const id of RULE_IDS)
      if (id !== 'context-expiry' && id !== 'context-expiry-soon' && id !== 'expiry-too-far') config.rules[id] = 'off';
  }
  const expiryOptions = {
    today: config.asOfDate,
    warningDays: config.expiryWarningDays,
    maxExpiryDays: config.maxExpiryDays,
  };
  let discovery = discoverAll(root, config.files, discoveryOptions);
  let files = discovery.files;
  let issues = lint(files, root, config);
  const before = summarize(files, issues);
  const plans = values.fix || values['fix-dry-run'] ? planFixes(files, issues) : [];
  const changes = describeFixes(plans);
  let renewal:
    | {
        mode: 'preview' | 'applied';
        file: string;
        line: number;
        id: string;
        previous: string;
        until: string;
        before?: ReturnType<typeof summarize>;
      }
    | undefined;
  if (values.fix && plans.length) {
    applyFixes(root, plans);
    discovery = discoverAll(root, config.files, discoveryOptions);
    files = discovery.files;
    issues = lint(files, root, config);
  } else if (values.renew !== undefined) {
    const plan = planRenewal(files, values.renew, values.until!, expiryOptions);
    renewal = {
      mode: values['apply-renewal'] ? 'applied' : 'preview',
      file: plan.file,
      line: plan.line,
      id: plan.id,
      previous: plan.previous,
      until: plan.until,
      ...(values['apply-renewal'] ? { before } : {}),
    };
    if (values['apply-renewal']) {
      applyRenewal(root, plan);
      discovery = discoverAll(root, config.files, discoveryOptions);
      files = discovery.files;
      issues = lint(files, root, config);
    }
  }
  const summary = summarize(files, issues);
  // Raw inventory is informative, independent of configured severities.
  // Only effective rule issues determine score and exit code.
  const inventory = scanExpiry(files, expiryOptions);
  const expiryInventory = {
    today: inventory.today,
    warningDays: inventory.warningDays,
    maxExpiryDays: inventory.maxExpiryDays,
    summary: inventory.summary,
    records: inventory.records.map(({ dateStart, dateEnd, ...record }) => record),
  };
  const report = {
    version: VERSION,
    mode: values['expiry-only'] ? 'expiry-only' : 'all',
    expiryAsOfDate: config.asOfDate,
    recursive: config.recursive,
    summary,
    scannedFiles: files.map(f => f.name),
    skippedFiles: discovery.skipped,
    issues,
    expiryInventory,
    fix: {
      mode: values.fix ? 'applied' : values['fix-dry-run'] ? 'preview' : 'none',
      changes,
      before: values.fix ? before : undefined,
    },
    ...(renewal ? { renewal } : {}),
  };
  if (values.format === 'json') console.log(JSON.stringify(report, null, 2));
  else if (values.format === 'sarif') console.log(JSON.stringify(toSarif(issues, VERSION), null, 2));
  else {
    console.log(
      `context-expiry v${VERSION} | expiry as of ${config.asOfDate} UTC${values['expiry-only'] ? ' | expiry-only' : ''}${config.recursive ? ' | recursive' : ''}`,
    );
    for (const s of discovery.skipped) console.log(`Note: ${safe(s.name)} skipped (${safe(s.reason)}).`);
    if (!summary.filesScanned) console.log('No instruction files found. Health score: N/A.');
    else {
      console.log(`Scanned ${summary.filesScanned} instruction file(s). Estimated tokens: ${summary.estimatedTokens}.`);
      for (const issue of issues) {
        console.log(
          `  ${issue.severity.toUpperCase()} [${issue.rule}] ${safe(issue.file)}${issue.line ? ':' + issue.line : ''}`,
        );
        console.log(`        ${safe(issue.message)}`);
      }
      if (values.fix || values['fix-dry-run']) {
        console.log(
          `\n${values.fix ? 'Applied' : 'Preview'}: ${changes.reduce((n, c) => n + c.replacements.length, 0)} verified replacement(s).`,
        );
        for (const change of changes)
          for (const edit of change.replacements)
            console.log(
              `  ${safe(change.file)}:${edit.line}: ${JSON.stringify(edit.from)} -> ${JSON.stringify(edit.to)}`,
            );
        if (changes.length) {
          const delta = changes.reduce((n, c) => n + c.estimatedTokenDelta, 0);
          console.log(`  Estimated token change: ${delta > 0 ? '+' : ''}${delta} (negative means fewer tokens).`);
        }
      }
      if (renewal)
        console.log(
          `\nRenewal ${renewal.mode}: ${safe(renewal.file)}:${renewal.line} [${renewal.id}] ${renewal.previous} -> ${renewal.until}`,
        );
      const e = expiryInventory.summary;
      console.log(
        `Expiry inventory (before severity overrides): ${e.active} active | ${e.expiring} expiring | ${e.expired} expired | ${e.invalid} invalid finding(s)`,
      );
      if (!e.annotatedInstructions && !e.invalid)
        console.log('No attached expiry markers. Unmarked instructions have no inferred expiry.');
      console.log(
        `\nContext Health Score: ${summary.healthScore}/100 | ${summary.errors} error(s), ${summary.warnings} warning(s)`,
      );
      if ((values.fix && plans.length) || renewal?.mode === 'applied')
        console.log(`Previous score: ${before.healthScore}/100`);
    }
  }
  return summary.errors || (values.strict && summary.warnings) ? 1 : 0;
}
try {
  process.exitCode = run();
} catch (error) {
  console.error(`context-expiry: ${safe(error instanceof Error ? error.message : String(error))}`);
  process.exitCode = 2;
}
