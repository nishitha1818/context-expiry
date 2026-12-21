/**
 * ContextExpiry core: deterministic, dependency-free, side-effect-free scanner.
 * Used by the context-expiry lint rules and exported through the public API.
 */
import { codeRanges, frontmatterEnd } from '../markdown';

export interface ContextFile {
  name: string;
  content: string;
}
export interface ExpiryOptions {
  today?: string;
  warningDays?: number;
  maxExpiryDays?: number;
}
export type ExpiryState = 'active' | 'expiring' | 'expired' | 'too-far' | 'invalid';
export type ExpiryCode = 'expired' | 'expiring' | 'too-far' | 'invalid';
export interface ExpiryIssue {
  code: ExpiryCode;
  severity: 'error' | 'warning';
  file: string;
  line: number;
  instructionLine?: number;
  id?: string;
  expiresOn?: string;
  owner?: string;
  reason?: string;
  message: string;
}
export interface ExpiryRecord {
  file: string;
  markerLine: number;
  instructionLine: number;
  instruction: string;
  expiresOn: string;
  id?: string;
  owner?: string;
  reason?: string;
  daysRemaining: number;
  status: ExpiryState;
  dateStart: number;
  dateEnd: number;
}
export interface ExpiryReport {
  today: string;
  warningDays: number;
  maxExpiryDays: number | null;
  summary: {
    filesScanned: number;
    annotatedInstructions: number;
    active: number;
    expiring: number;
    expired: number;
    tooFar: number;
    invalid: number;
    errors: number;
    warnings: number;
  };
  records: ExpiryRecord[];
  issues: ExpiryIssue[];
}
type Pending = Omit<ExpiryRecord, 'instructionLine' | 'instruction' | 'daysRemaining' | 'status'>;
const DAY = 86_400_000;
export const DEFAULT_WARNING_DAYS = 7;
export function dateValue(date: string): number {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date))
    throw new Error(`Invalid date "${date}"; expected a real YYYY-MM-DD date (years 1000–9999).`);
  const value = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(value) || new Date(value).toISOString().slice(0, 10) !== date)
    throw new Error(`Invalid calendar date "${date}".`);
  return value;
}
export function validateWarningDays(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 3650)
    throw new Error('warningDays must be an integer between 0 and 3650.');
  return value;
}

export function validateMaxExpiryDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 36500)
    throw new Error('maxExpiryDays must be an integer between 0 and 36500.');
  return value;
}
export function validateId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id);
}
function invalid(file: string, line: number, message: string, id?: string): ExpiryIssue {
  return { code: 'invalid', severity: 'error', file, line, ...(id ? { id } : {}), message };
}
const MARKER_PREFIX = /^(?:\uFEFF)? {0,3}<!--\s*context-expiry\s*:/;
/**
 * Parse a standalone marker line. Deliberately regex-light: a lazy `(.*?)\s*-->`
 * pattern backtracks quadratically on long lines without a closing `-->`.
 */
function parseMarker(line: string, file: string, lineNumber: number, offset: number): Pending {
  const prefix = MARKER_PREFIX.exec(line);
  const close = line.lastIndexOf('-->');
  if (!prefix || close < prefix[0].length || line.slice(close + 3).trim())
    throw new Error('Malformed marker; expected a standalone <!-- context-expiry: YYYY-MM-DD --> comment.');
  const fields = line
    .slice(prefix[0].length, close)
    .split(';')
    .map(s => s.trim());
  const expiresOn = fields.shift() ?? '';
  dateValue(expiresOn);
  const options: { id?: string; owner?: string; reason?: string } = {};
  for (const field of fields) {
    const pair = /^(id|owner|reason)\s*:\s*(.+)$/.exec(field);
    if (!pair) throw new Error(`Invalid expiry metadata "${field}". Use id, owner or reason separated by semicolons.`);
    const key = pair[1] as keyof typeof options;
    const value = pair[2].trim();
    if (options[key] !== undefined) throw new Error(`Duplicate expiry metadata field "${key}".`);
    if (!value || value.length > 200 || /[\x00-\x1f<>]/.test(value))
      throw new Error(`Invalid expiry metadata value for "${key}".`);
    if (key === 'id' && !validateId(value))
      throw new Error(
        'id must be 1–64 alphanumeric, dot, underscore or hyphen characters and start with a letter or number.',
      );
    options[key] = value;
  }
  const dateStart = offset + line.indexOf(expiresOn, prefix[0].length);
  return { file, markerLine: lineNumber, expiresOn, dateStart, dateEnd: dateStart + expiresOn.length, ...options };
}
/** Strip ordinary HTML comments while remembering multiline comment state. */
function visibleText(text: string, state: { inComment: boolean }): string {
  // Inline code may show literal HTML comment syntax. Preserve it rather
  // than treating the example as an ordinary multiline comment.
  const ranges = codeRanges(text);
  let out = '',
    at = 0,
    rangeIndex = 0;
  while (at < text.length) {
    if (state.inComment) {
      const end = text.indexOf('-->', at);
      if (end < 0) return out;
      at = end + 3;
      state.inComment = false;
    } else {
      let start = text.indexOf('<!--', at);
      while (start >= 0) {
        while (rangeIndex < ranges.length && ranges[rangeIndex].end <= start) rangeIndex++;
        const range = ranges[rangeIndex];
        if (!range || range.start > start) break;
        start = text.indexOf('<!--', range.end);
      }
      if (start < 0) return out + text.slice(at);
      out += text.slice(at, start);
      at = start + 4;
      state.inComment = true;
    }
  }
  return out;
}
function parseFile(file: ContextFile, todayMs: number, warningDays: number, maxExpiryDays: number | null) {
  const records: ExpiryRecord[] = [];
  const issues: ExpiryIssue[] = [];
  let pending: Pending | undefined;
  let fence: { marker: string; size: number } | undefined;
  let offset = 0;
  const comments = { inComment: false };
  const orphan = () => {
    if (pending)
      issues.push(
        invalid(
          file.name,
          pending.markerLine,
          'Expiry marker has no following plain instruction line. Attach it immediately before a line or list item.',
          pending.id,
        ),
      );
    pending = undefined;
  };
  const metadataEnd = frontmatterEnd(file.content);
  for (const [index, raw] of file.content.split('\n').entries()) {
    let line = raw.replace(/\r$/, '');
    const number = index + 1;
    let lineOffset = offset;
    offset += raw.length + 1;
    if (index <= metadataEnd) continue; // YAML frontmatter (e.g. Cursor .mdc metadata) is not instruction text
    // A leading UTF-8 BOM must not hide a fence or heading on line 1. Offsets stay source-relative.
    if (index === 0 && line.startsWith('\uFEFF')) {
      line = line.slice(1);
      lineOffset += 1;
    }
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.marker &&
        fenceMatch[1].length >= fence.size &&
        !fenceMatch[2].trim()
      )
        fence = undefined;
      continue;
    }
    if (!comments.inComment && fenceMatch) {
      orphan();
      fence = { marker: fenceMatch[1][0], size: fenceMatch[1].length };
      continue;
    }
    // A marker is intentionally only recognized on its own visible,
    // non-indented line. Example comments inside fences remain inert.
    if (!comments.inComment && /^(?:\uFEFF)? {0,3}<!--\s*context-expiry(?:\s|:|-->|$)/.test(line)) {
      orphan();
      try {
        pending = parseMarker(line, file.name, number, lineOffset);
      } catch (error) {
        issues.push(invalid(file.name, number, error instanceof Error ? error.message : String(error)));
        // Treat an unterminated ordinary HTML comment as a comment from now on.
        if (!line.includes('-->')) comments.inComment = true;
      }
      continue;
    }
    // Indented code and blockquotes may contain arbitrary comment syntax.
    if (!comments.inComment && /^(?: {4}|\t|\s*>)/.test(line)) {
      orphan();
      continue;
    }
    // Blockquotes, indented code and headings are not instruction targets.
    const visible = visibleText(line, comments);
    if (!visible.trim()) continue;
    if (/^(?: {4}|\t|\s*>| {0,3}#{1,6}(?:\s|$)| {0,3}(?:---+|===+|\*\*\*+)\s*$)/.test(visible)) {
      orphan();
      continue;
    }
    if (pending) {
      const daysRemaining = (dateValue(pending.expiresOn) - todayMs) / DAY;
      records.push({
        ...pending,
        instructionLine: number,
        instruction: visible.trim(),
        daysRemaining,
        status:
          daysRemaining < 0
            ? 'expired'
            : maxExpiryDays !== null && daysRemaining > maxExpiryDays
              ? 'too-far'
              : daysRemaining <= warningDays
                ? 'expiring'
                : 'active',
      });
      pending = undefined;
    }
  }
  orphan();
  return { records, issues };
}
export function scanExpiry(files: ReadonlyArray<ContextFile>, options: ExpiryOptions = {}): ExpiryReport {
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const todayMs = dateValue(today);
  const warningDays = validateWarningDays(options.warningDays ?? DEFAULT_WARNING_DAYS);
  const maxExpiryDays = options.maxExpiryDays === undefined ? null : validateMaxExpiryDays(options.maxExpiryDays);
  const parsed = files.map(f => parseFile(f, todayMs, warningDays, maxExpiryDays));
  const records = parsed.flatMap(p => p.records);
  const issues = parsed.flatMap(p => p.issues);
  const ids = new Map<string, ExpiryRecord[]>();
  for (const record of records) if (record.id) ids.set(record.id, [...(ids.get(record.id) ?? []), record]);
  for (const record of records) {
    const meta = {
      file: record.file,
      line: record.markerLine,
      instructionLine: record.instructionLine,
      ...(record.id ? { id: record.id } : {}),
      expiresOn: record.expiresOn,
      ...(record.owner ? { owner: record.owner } : {}),
      ...(record.reason ? { reason: record.reason } : {}),
    };
    if (record.id && ids.get(record.id)!.length > 1) {
      record.status = 'invalid';
      issues.push({
        ...meta,
        code: 'invalid',
        severity: 'error',
        message: `Duplicate expiry id "${record.id}". IDs must be unique across scanned files.`,
      });
    } else if (record.status === 'expired') {
      issues.push({
        ...meta,
        code: 'expired',
        severity: 'error',
        message: `Instruction expired on ${record.expiresOn} (${-record.daysRemaining} day(s) overdue). Review, renew, or remove it manually.`,
      });
    } else if (record.status === 'too-far' && maxExpiryDays !== null) {
      issues.push({
        ...meta,
        code: 'too-far',
        severity: 'warning',
        message: `Expiry is ${record.daysRemaining.toLocaleString('en-US')} days away (max ${maxExpiryDays}). Is this rule really temporary?`,
      });
    } else if (record.status === 'expiring') {
      issues.push({
        ...meta,
        code: 'expiring',
        severity: 'warning',
        message: `Instruction expires on ${record.expiresOn} (${record.daysRemaining} day(s) remaining). Review before expiration.`,
      });
    }
  }
  issues.sort((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
  );
  return {
    today,
    warningDays,
    maxExpiryDays,
    records,
    issues,
    summary: {
      filesScanned: files.length,
      annotatedInstructions: records.length,
      active: records.filter(r => r.status === 'active').length,
      expiring: records.filter(r => r.status === 'expiring').length,
      expired: records.filter(r => r.status === 'expired').length,
      tooFar: records.filter(r => r.status === 'too-far').length,
      invalid: issues.filter(i => i.code === 'invalid').length,
      errors: issues.filter(i => i.severity === 'error').length,
      warnings: issues.filter(i => i.severity === 'warning').length,
    },
  };
}
export interface RenewalPlan {
  file: string;
  line: number;
  id: string;
  previous: string;
  until: string;
  before: string;
  after: string;
}
export function planRenewal(
  files: ReadonlyArray<ContextFile>,
  id: string,
  until: string,
  options: ExpiryOptions = {},
): RenewalPlan {
  if (!validateId(id)) throw new Error('Invalid renewal id.');
  const untilMs = dateValue(until);
  const report = scanExpiry(files, options);
  if (report.issues.some(i => i.code === 'invalid')) throw new Error('Resolve invalid expiry markers before renewal.');
  const targets = report.records.filter(r => r.id === id);
  if (targets.length !== 1)
    throw new Error(`Renewal requires one uniquely identified marker; found ${targets.length} for "${id}".`);
  const target = targets[0];
  if (untilMs <= dateValue(target.expiresOn) || untilMs <= dateValue(report.today))
    throw new Error('Renewal date must be later than both the current expiry and today.');
  const file = files.find(f => f.name === target.file)!;
  if (file.content.slice(target.dateStart, target.dateEnd) !== target.expiresOn)
    throw new Error('Expiry date offset no longer matches source.');
  return {
    file: target.file,
    line: target.markerLine,
    id,
    previous: target.expiresOn,
    until,
    before: file.content,
    after: file.content.slice(0, target.dateStart) + until + file.content.slice(target.dateEnd),
  };
}
