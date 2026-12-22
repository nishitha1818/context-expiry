# ContextExpiry

[![CI](https://github.com/nishitha1818/context-expiry/actions/workflows/ci.yml/badge.svg)](https://github.com/nishitha1818/context-expiry/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/context-expiry.svg)](https://www.npmjs.com/package/context-expiry)
[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

> **Temporary instructions should not become permanent rules.**

ContextExpiry is an offline, configurable linter for AI coding-agent instruction files (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, Cursor `.cursor/rules/*.mdc`, `GEMINI.md`, `.github/copilot-instructions.md`). It checks explicit instruction expiration, stale repository paths, broken package scripts, contradictory package-manager directives and estimated context budgets. It provides a transparent Context Health Score, safe reference fixes, explicit expiry renewal, monorepo support and SARIF output for GitHub code scanning — all from one CLI.

```markdown
<!-- context-expiry: 2027-01-10; id: legacy-auth; owner: platform-team -->
Use the old authentication flow during the migration.
```

After January 10, `context-expiry` fails the check until someone renews, revises or removes that instruction.

## Why ContextExpiry?

A codebase evolves, but instructions supplied to coding agents can drift independently. A temporary migration instruction may survive long after migration is complete. The file referenced by another instruction may be renamed, a test script may disappear, or two instruction files may disagree.

These are maintainable engineering artifacts. ContextExpiry brings a focused static-analysis feedback loop to them — without requiring an LLM, API key, remote service, or runtime npm dependency. Build dependencies are installed separately.

## Quickstart

Requires Node.js 20+ (22 or 24 recommended).

Run it in any repository:

```bash
npx context-expiry .
```

Or install it:

```bash
npm install -g context-expiry
context-expiry /path/to/your/repository
```

From a source checkout:

```bash
git clone https://github.com/nishitha1818/context-expiry.git
cd context-expiry
npm ci
npm test
node dist/src/index.js /path/to/your/repository
```

## See the combined demo

```bash
npm run demo
```

It copies a deliberately broken synthetic repository to a temporary directory, uses a fixed simulated date (2027-01-15), and demonstrates read-only scan, reference fixes, explicit renewal and a human package-manager decision.

| Demo state | Errors | Warnings | Health score |
|---|---:|---:|---:|
| Initial scan | 4 | 1 | 35 |
| Reference fix preview | 4 | 1 | 35 |
| Verified reference corrections applied | 2 | 1 | 65 |
| Renewal preview | 2 | 1 | 65 |
| Explicit renewal applied | 1 | 1 | 80 |
| Human resolves package-manager conflict | 0 | 1 | 95 |

The remaining warning signals another approaching expiry. With strict mode, the final state still fails. The score is a heuristic rather than a measured agent-accuracy statistic.

## All built-in rules

| Rule ID | Default severity | What it checks |
|---|---|---|
| `context-expiry` | Error | Expired or invalid explicitly annotated temporary instructions. |
| `context-expiry-soon` | Warning | Instructions approaching the end of their declared validity window. |
| `expiry-too-far` | Warning | Temporary instructions expiring implausibly far in the future (opt-in via `maxExpiryDays`). |
| `dead-paths` | Error | Explicit backticked repository paths that no longer exist. |
| `dead-scripts` | Error | Simple explicit `npm run`, `pnpm run`, `yarn run`, or `bun run` commands whose scripts are absent from the nearest `package.json` (or an enclosing one). |
| `conflicting-tools` | Error | Contradictory affirmative package-manager directives between instruction files in the same folder. |
| `token-bloat` | Warning | Individual instruction files exceeding an estimated token budget. |

The expiry checks use exact declared dates. Reference validation is deliberately conservative and excludes obvious examples, URLs, aliases, unsupported patterns and ambiguous commands. Conflict detection recognizes a narrow class of direct instructions rather than interpreting arbitrary natural language.

## Annotate temporary instructions

Add a standalone HTML comment to a supported instruction file:

```markdown
<!-- context-expiry: 2027-01-15 -->
Use the legacy authentication API until migration is complete.
```

For traceability and optional explicit renewal:

```markdown
<!-- context-expiry: 2027-01-10; id: legacy-auth; owner: platform-team; reason: Complete the authentication migration -->
Use the legacy authentication service until migration is complete.
```

The marker applies to the next visible nonempty **plain instruction line or list item**, not an entire section or file. Blank lines and ordinary comments may intervene; headings, fenced code, blockquotes and indented code are not instruction targets. Ordinary comments and fenced examples are excluded when looking for markers.

- Use a real ISO YYYY-MM-DD calendar date (years 1000–9999).
- That date is the **last valid UTC calendar day**. An instruction is expired on the following day.
- With the default seven-day warning window, 0–7 remaining days generate a warning.
- An optional ID is unique and case-sensitive among scanned files (1–64 alphanumeric, dot, underscore or hyphen characters, starting with a letter or number). Renewal requires an ID.
- Owner and reason are optional (up to 200 characters each; delimit fields with semicolons).
- Invalid dates, duplicate IDs, unknown metadata, malformed and orphan markers generate errors.

Unmarked instructions have no inferred expiry. Expiration is a review deadline, not proof the guidance is no longer needed.

## Scan a repository

```bash
context-expiry .
context-expiry . --expiry-only
context-expiry . --strict
context-expiry . --format json
context-expiry . --format sarif > context-expiry.sarif
context-expiry . --recursive
context-expiry . --warning-days 14
context-expiry . --today 2027-01-15
```

`--expiry-only` disables non-expiry checks for that run; scores and exit status reflect the rules enabled in that mode. `--today` is for simulation/testing. Ordinary CI should omit it and use the actual UTC date.

| Option | What it does |
|---|---|
| `[directory]` | Repository to scan (default: current directory) |
| `--config <file>` | Repository-relative config file (default `.context-expiry.json`) |
| `--format <text\|json\|sarif>` | Report format (default `text`); `sarif` is for GitHub code scanning |
| `--recursive` | Also scan nested instruction files in subdirectories (monorepos) |
| `--strict` | Fail on warnings as well as errors |
| `--expiry-only` | Run only the three expiry rules |
| `--today <date>` | Simulate a UTC `YYYY-MM-DD` date |
| `--warning-days <n>` | Override the expiry warning window |
| `--fix-dry-run` / `--fix` | Preview / apply verified stale-reference corrections |
| `--renew <id> --until <date>` | Preview renewing one marker; add `--apply-renewal` to write it |
| `-h, --help` / `-v, --version` | Show help / version |

By default ContextExpiry discovers these exact root-relative paths:

- `AGENTS.md`
- `CLAUDE.md`
- `.cursorrules`
- `GEMINI.md`
- `.github/copilot-instructions.md`
- `.cursor/rules/` — every Cursor rule file (`*.mdc`) inside it, including subfolders

YAML frontmatter at the top of a file (the `description` / `globs` / `alwaysApply` block in `.mdc` rules) is metadata and is not linted as instructions.

You can specify additional exact paths through config; an entry ending in `/` means a directory of `.mdc` rule files. Missing files are skipped. An instruction file that is a symlink (for example `CLAUDE.md` -> `AGENTS.md`) is scanned once, through its real file inside the repository; links that point outside the repository are skipped with a note, and the link itself is never rewritten. Invalid UTF-8 is rejected, and a leading UTF-8 byte-order mark is tolerated. Discovery is root-only unless you turn on recursive mode (below). The CLI never executes the instruction contents or package scripts.

### Monorepos

```bash
context-expiry . --recursive
```

Recursive mode (or `"recursive": true` in the config) also finds `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `GEMINI.md` and `.cursor/rules/` in every subfolder. Each nested file is checked in the context of its own folder:

| Check | In `packages/web/AGENTS.md` |
|---|---|
| Paths | `src/Button.tsx` is valid if it exists in `packages/web/` or at the repository root |
| Scripts | `npm run dev` must exist in `packages/web/package.json` or an enclosing `package.json` (such as the workspace root) |
| Package manager | Compared only with other instruction files in `packages/web/`, so packages may differ |
| Expiry IDs | Must be unique across the whole repository, so `--renew` stays unambiguous |

`node_modules`, `.git`, `dist`, `build`, `out`, `coverage`, `vendor`, `target`, `.next`, `.turbo`, `.venv` and similar folders are always skipped; add your own with `exclude`. Symlinked directories are never followed. `.github/copilot-instructions.md` is only read at the root. See [`examples/monorepo`](examples/monorepo).

### Configuration

Add `.context-expiry.json` at the repository root:

```json
{
  "files": ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md", ".cursor/rules/"],
  "recursive": true,
  "exclude": ["packages/legacy"],
  "expiryWarningDays": 7,
  "maxExpiryDays": 180,
  "maxTokens": 1500,
  "rules": {
    "context-expiry": "error",
    "context-expiry-soon": "warning",
    "expiry-too-far": "warning",
    "dead-paths": "error",
    "dead-scripts": "error",
    "conflicting-tools": "warning",
    "token-bloat": "warning"
  },
  "ignorePaths": ["dist/generated.js"],
  "ignoreScripts": ["generated:test"],
  "pathReplacements": {
    "src/legacy-auth.ts": "src/auth.ts"
  },
  "scriptReplacements": {
    "test:e2e": "test:integration"
  }
}
```

All settings are optional; without a config file, the defaults are the five files above, the default severities in the rules table, a 7-day warning window and a 2,000-token budget per file. `files` replaces the default file list. Rule severity is `error`, `warning`, or `off`. Warning days must be an integer from 0–3650 and token budget a positive integer. `maxExpiryDays` is optional and opt-in: when set (an integer from 0–36500), `expiry-too-far` warns about temporary instructions whose expiry is more than that many days away; exactly `maxExpiryDays` away is fine, and without the setting the rule is inactive. Ignore and replacement lists refer to exact paths or script names; no patterns. `recursive` is `true` or `false` (default `false`); `exclude` lists repository-relative folders to skip in recursive mode. `--config settings/lint.json` provides an explicit repository-relative config path.

Migration: if `.context-expiry.json` is absent, ContextExpiry reads the earlier `.contextlintrc.json` file. If both are present the canonical file takes precedence; they are not merged. The old standalone `warningDays` field is accepted as an alias for `expiryWarningDays`; specifying both is an error.

## Safe reference correction

```bash
context-expiry . --fix-dry-run
context-expiry . --fix
```

The preview displays the exact old/new references without writing. Fixes are offered only for a configured stale path or script whose replacement exists, or a uniquely verified case-only path correction on a case-sensitive filesystem. The CLI verifies unchanged source text, applies atomic per-file replacements and re-lints.

It does not delete instruction lines, resolve package-manager disagreements, execute scripts, truncate context files, guess which file to use, or automatically renew expiry annotations. Review the resulting diff in a clean version-controlled worktree; multi-file edits are not one transaction.

## Explicit renewal

Use a stable ID assigned to the annotation:

```bash
context-expiry . --renew legacy-auth --until 2027-02-01
context-expiry . --renew legacy-auth --until 2027-02-01 --apply-renewal
```

The first command is a read-only preview. The second explicitly applies the date change and re-runs all enabled rules. The new date must be later than both the existing expiry and the as-of date. Resolve invalid/duplicate markers before renewal.

General fixes and renewal are separate operations. Renewal changes just the expiration date, preserving surrounding source, owner/reason, permissions and line endings. It cannot decide whether the instruction should be renewed: that responsibility belongs to a human reviewer.

## Health score and reports

```text
score = max(0, 100 - 15 × errors - 5 × warnings)
```

Only enabled findings with their effective severity count. A score of 100 means no enabled rule reported an issue; it is not a guarantee of agent accuracy, security, or complete instruction quality. With no discovered files, score is N/A.

Token estimation uses `ceil(character_count / 4)` per file and is not a model-specific tokenizer. Token counts may increase after a correct fix.

JSON reports include the tool version, mode, as-of date, whether the scan was recursive, score summary, `scannedFiles`, `skippedFiles` (for example a symlinked `CLAUDE.md` that points at an already-scanned `AGENTS.md`), effective rule issues, raw `expiryInventory` (status for attached markers before severity overrides), fix plan changes, and renewal metadata when relevant. The inventory may list an expired marker even if a user disabled or downgraded its lint rule; the effective findings determine exit status.

| Exit | Meaning |
|---|---|
| 0 | No failing findings; warning-only scans pass unless strict. |
| 1 | Lint error or strict-mode warning. |
| 2 | Invalid option/configuration, unsafe write or operational error. |

## GitHub Actions

Add this workflow to your repository, for example as `.github/workflows/context-expiry.yml`:

```yaml
name: ContextExpiry
on:
  pull_request:
  schedule:
    - cron: '17 6 * * *'   # daily, to catch instructions that expire between pull requests
permissions:
  contents: read
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '24'
      - uses: nishitha1818/context-expiry@v0.1.0
        with:
          directory: '.'
          strict: 'true'
          expiry-only: 'false'
```

The action compiles ContextExpiry from its own source at the pinned tag, scans read-only, and propagates the exit code. For stricter supply-chain hygiene, pin a full commit SHA instead of the tag. Alternatively, run `npx --yes context-expiry@0.1.0 . --strict` as a plain step.

A pull-request check only runs when something changes, so an instruction can expire between pull requests; the daily `schedule:` trigger above catches those too.

### Show findings in GitHub code scanning (SARIF)

```yaml
name: ContextExpiry
on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: '17 6 * * *'
permissions:
  contents: read
  security-events: write
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '24'
      - uses: nishitha1818/context-expiry@v0.1.0
        continue-on-error: true
        with:
          recursive: 'true'
          format: sarif
          output-file: context-expiry.sarif
      - uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: context-expiry.sarif
          category: context-expiry
```

Findings then appear as code-scanning alerts on the exact file and line, and in pull-request annotations. `continue-on-error` lets the upload run even when the scan finds problems.

Action inputs: `directory` (default `.`), `strict`, `expiry-only`, `recursive` (each `true`/`false`, default `false`), `format` (`text`, `json` or `sarif`) and `output-file` (write the report to a file instead of the log).

Make the check a required status check if you want failing expiry or stale-reference checks to prevent merging. ContextExpiry does not intercept or filter instructions during live agent execution.

## Other CI systems and local checks

The same CLI works outside GitHub Actions. Use Node.js 20 or newer, and run from the repository root. These examples pin the package version and fail on warnings as well as errors with `--strict`. The first `npx` invocation may need to download the package; the scan itself is offline and read-only.

### GitLab CI

Add a job to `.gitlab-ci.yml` (for a runner using container images):

```yaml
context-expiry:
  image: node:24
  script:
    - npx --yes context-expiry@0.1.0 . --strict
```

The job fails when the scanner returns a nonzero exit code. Configure a scheduled GitLab pipeline as well if you want to catch expiry dates even when nobody pushes a commit.

### Git pre-commit hook

In a local clone, create `.git/hooks/pre-commit` with the following contents and make it executable (`chmod +x .git/hooks/pre-commit`). If you already have a hook, add the scan to it rather than replacing it.

```sh
#!/bin/sh
set -e
cd "$(git rev-parse --show-toplevel)"
npx --yes context-expiry@0.1.0 . --strict
```

This checks the working tree at commit time and blocks the commit on a failing scan. Hooks are local to each clone; use CI for a shared check.

### npm script

Add the script to the existing `scripts` object in your `package.json`:

```json
{
  "scripts": {
    "lint:context": "npx --yes context-expiry@0.1.0 . --strict"
  }
}
```

Then run `npm run lint:context` locally or as a step in another CI system. For an environment without package-registry access, install the pinned version as a development dependency ahead of time.

## Programmatic API

The same npm package provides the pure scanner and combined linter. These exported operations are read-only.

```ts
import { scanExpiry, planRenewal, lint, summarize, defaults } from 'context-expiry';

const files = [{
  name: 'AGENTS.md',
  content: '<!-- context-expiry: 2027-01-10; id: auth -->\nUse legacy authentication.'
}];

const expiry = scanExpiry(files, { today: '2027-01-15' });
const renewal = planRenewal(files, 'auth', '2027-02-01', { today: '2027-01-15' });

// The planner returns the before/after source; it never writes.
const cfg = defaults();
cfg.asOfDate = '2027-01-15';
const findings = lint(files, '/path/to/repo', cfg);
const health = summarize(files, findings);
```

## Design and contribution

```text
src/index.ts          Unified CLI and workflow
src/api.ts            Public library exports
src/config.ts         Validated configuration and migration fallback
src/repository.ts     Safe discovery (root, recursive, .cursor/rules) and strict UTF-8 reads
src/markdown.ts       Conservative reference extraction
src/engine.ts         Rule registry and scoring
src/sarif.ts          SARIF 2.1.0 output for code scanning
src/rules/            Expiry, paths, scripts, conflicts and budget checks
src/expiry/core.ts    Pure expiry and renewal planner
src/expiry/renew.ts   Explicit guarded renewal
src/fix.ts            Verified reference corrections
tests/                Core, CLI, regression and unified-workflow tests
examples/             Broken, expiry-only, combined and monorepo fixtures
action.yml            Read-only composite action
```

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and the pull-request process, and the [Code of Conduct](CODE_OF_CONDUCT.md). Report bugs and propose rules in [Issues](https://github.com/nishitha1818/context-expiry/issues); report security issues privately as described in [SECURITY.md](SECURITY.md). Release notes are in [CHANGELOG.md](CHANGELOG.md).

## Limitations

Checks intentionally cover limited Markdown and command syntax. Recursive mode finds nested files by name; it does not model each agent's own scoping rules. There is no semantic conflict solving, inferred expiration, automatic runtime prompt filtering, exact tokenizer, Git history analysis or automatic expiry reminders. Missing generated files may need explicit exemptions. CI and agent enforcement are integration decisions.

CI runs on Linux with Node.js 20, 22 and 24. Windows and macOS are expected to work but are not yet part of the CI matrix.

## License

[MIT](LICENSE) © 2026 Gnana Nishitha Chowdary Aluri
