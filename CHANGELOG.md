# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `expiry-too-far` rule (default warning), driven by the optional `maxExpiryDays` setting: temporary instructions expiring more than `maxExpiryDays` days away are flagged. The check is opt-in and inactive until `maxExpiryDays` is configured; the maximum is inclusive.

## [0.1.0] - 2026-12-19

First public open-source release.

### Added

- One npm package and one CLI, `context-expiry`, combining expiry annotations with repository consistency checks.
- Rules: `context-expiry`, `context-expiry-soon`, `dead-paths`, `dead-scripts`, `conflicting-tools` and `token-bloat`.
- Context Health Score, configurable rule severities, JSON reports and strict CI mode.
- Explicit date-only renewal with preview, verified reference corrections and dry-run.
- Expiry-only mode, UTC date simulation, warning-window override and expiry status inventory.
- Configuration file `.context-expiry.json`, with fallback to `.contextlintrc.json` and a `warningDays` alias.
- Public TypeScript API for expiry scanning, pure renewal planning and combined linting.
- Monorepo support: `--recursive` (or `"recursive": true`) scans nested instruction files, resolving paths against each file's folder, scripts against the nearest `package.json`, and package-manager conflicts per folder. Dependency and build folders are skipped; `exclude` adds more.
- Cursor rules: `.cursor/rules/**/*.mdc` is discovered by default, and YAML frontmatter is not linted as instructions.
- SARIF 2.1.0 output (`--format sarif`) for GitHub code scanning, plus `recursive`, `format` and `output-file` action inputs.
- Composite GitHub Action, combined and monorepo demos, and 114 automated tests.
- Symlinked instruction files (such as `CLAUDE.md` -> `AGENTS.md`) are scanned once through their in-repository target; links outside the repository are skipped with a note.
- Windows-friendly parsing: a UTF-8 byte-order mark in `package.json`, `.context-expiry.json` or an instruction file is tolerated.

Earlier versions were private prototypes and were never published.

[Unreleased]: https://github.com/nishitha1818/context-expiry/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/nishitha1818/context-expiry/releases/tag/v0.1.0
