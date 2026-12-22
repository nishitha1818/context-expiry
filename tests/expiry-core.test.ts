import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanExpiry, planRenewal, dateValue, validateMaxExpiryDays, validateWarningDays } from '../src/expiry/core';
const file = (content: string, name = 'AGENTS.md') => ({ name, content });
const options = { today: '2027-01-15', warningDays: 7 };
const marker = (date: string, meta = '') =>
  `<!-- context-expiry: ${date}${meta ? ' ; ' + meta : ''} -->\nUse the old service.`;
test('an expiry date equal to today remains valid and warns', () => {
  const r = scanExpiry([file(marker('2027-01-15'))], options);
  assert.equal(r.records[0].daysRemaining, 0);
  assert.equal(r.summary.expiring, 1);
  assert.equal(r.summary.errors, 0);
});
test('date after expiration is an error, before it is active', () => {
  const r = scanExpiry([file(marker('2027-01-14')), file(marker('2027-01-23'), 'CLAUDE.md')], options);
  assert.equal(r.summary.expired, 1);
  assert.equal(r.summary.active, 1);
  assert.equal(r.issues[0].code, 'expired');
  assert.equal(r.records[0].daysRemaining, -1);
});
test('warning window is inclusive and configurable', () => {
  assert.equal(scanExpiry([file(marker('2027-01-22'))], options).summary.expiring, 1);
  assert.equal(scanExpiry([file(marker('2027-01-22'))], { ...options, warningDays: 6 }).summary.active, 1);
  assert.equal(scanExpiry([file(marker('2027-01-16'))], { ...options, warningDays: 0 }).summary.active, 1);
});
test('leap years and real dates are validated', () => {
  assert.doesNotThrow(() => dateValue('2028-02-29'));
  for (const invalid of [
    '2027-02-29',
    '2027-02-30',
    '2027-13-01',
    '2027-1-01',
    '2027-01-1',
    '0000-01-01',
    '2027-01-00',
    'today',
  ])
    assert.throws(() => dateValue(invalid));
});
test('day arithmetic crosses month, year and DST without hour drift', () => {
  const r = scanExpiry([file(marker('2027-01-01'))], { today: '2026-12-31' });
  assert.equal(r.records[0].daysRemaining, 1);
  assert.equal(scanExpiry([file(marker('2027-03-15'))], { today: '2027-03-14' }).records[0].daysRemaining, 1);
});
test('metadata parsed, source line and date offsets accurate with BOM and CRLF', () => {
  const content =
    '\ufeff# Rules\r\n<!-- context-expiry: 2027-01-10; id: auth; owner: Platform; reason: API migration -->\r\n\r\n- Use legacy auth.\r\n';
  const r = scanExpiry([file(content)], options);
  const m = r.records[0];
  assert.equal(m.markerLine, 2);
  assert.equal(m.instructionLine, 4);
  assert.equal(m.id, 'auth');
  assert.equal(m.owner, 'Platform');
  assert.equal(m.reason, 'API migration');
  assert.equal(content.slice(m.dateStart, m.dateEnd), m.expiresOn);
  assert.match(r.issues[0].message, /expired on 2027-01-10/);
  assert.equal(r.issues[0].owner, 'Platform');
});
test('BOM before first-line marker still produces correct offset', () => {
  const content = '\ufeff' + marker('2027-01-20', 'id: bom');
  const r = scanExpiry([file(content)], options);
  const m = r.records[0];
  assert.equal(content.slice(m.dateStart, m.dateEnd), '2027-01-20');
});
test('invalid date is finding instead of operational failure', () => {
  const r = scanExpiry([file(marker('2027-02-30'))], options);
  assert.equal(r.summary.invalid, 1);
  assert.equal(r.summary.errors, 1);
  assert.equal(r.records.length, 0);
});
test('unknown, duplicated, invalid or empty metadata is invalid', () => {
  for (const meta of ['unknown: x', 'id: a; id: b', 'owner: ', 'id: invalid id', 'reason: x; junk', 'reason: <x>']) {
    const r = scanExpiry([file(marker('2027-01-20', meta))], options);
    assert.equal(r.summary.invalid, 1, meta);
  }
});
test('malformed marker and unclosed comment report invalid', () => {
  for (const text of [
    '<!-- context-expiry 2027-04-10 -->\nUse it',
    '<!-- context-expiry: 2027-04-10\nUse it',
    '<!-- context-expiry: 2027-04-10 --> trailing\nUse it',
  ]) {
    assert.equal(scanExpiry([file(text)], options).summary.invalid, 1, text);
  }
});
test('orphan marker at EOF, before heading, fence or another marker', () => {
  for (const text of [
    '<!-- context-expiry: 2027-01-10 -->',
    '<!-- context-expiry: 2027-01-10 -->\n## Heading',
    '<!-- context-expiry: 2027-01-10 -->\n```\nexample\n```',
    '<!-- context-expiry: 2027-01-10 -->\n<!-- context-expiry: 2027-01-30 -->\nUse it',
  ]) {
    assert.equal(scanExpiry([file(text)], options).summary.invalid, 1, text);
  }
});
test('fences, nested ordinary comments, indented examples and quotes are ignored', () => {
  const text = [
    '```md',
    '<!-- context-expiry: 2027-01-10 -->',
    'example',
    '```',
    '~~~',
    '<!-- context-expiry: 2027-01-01 -->',
    '~~~',
    '<!-- ordinary',
    '<!-- context-expiry: 2027-01-01 -->',
    '-->',
    '    <!-- context-expiry: 2027-01-01 -->',
    '> <!-- context-expiry: 2027-01-01 -->',
    marker('2027-02-01'),
  ].join('\n');
  const r = scanExpiry([file(text)], options);
  assert.equal(r.records.length, 1);
  assert.equal(r.summary.invalid, 0);
  assert.equal(r.summary.active, 1);
});
test('escaped examples with literal HTML comment syntax do not swallow later markers', () => {
  const text = 'See `<!--` as a literal example.\n' + marker('2027-01-16');
  assert.equal(scanExpiry([file(text)], options).summary.expiring, 1);
});
test('ordinary comments and blank lines before a plain instruction are allowed', () => {
  const text = '<!-- context-expiry: 2027-01-17 -->\n<!-- explanatory -->\n\nUse service.';
  const r = scanExpiry([file(text)], options);
  assert.equal(r.records[0].instructionLine, 4);
});
test('same ID across files is rejected and no duplicate expiry finding emitted', () => {
  const r = scanExpiry(
    [file(marker('2027-01-10', 'id: duplicate')), file(marker('2027-02-20', 'id: duplicate'), 'CLAUDE.md')],
    options,
  );
  assert.equal(r.summary.invalid, 2);
  assert.equal(r.summary.expired, 0);
  assert.equal(r.summary.errors, 2);
  assert.ok(r.records.every(m => m.status === 'invalid'));
});
test('marker without ID is valid but renewal requires ID', () => {
  const r = scanExpiry([file(marker('2027-01-14'))], options);
  assert.equal(r.summary.expired, 1);
  assert.throws(() => planRenewal([file(marker('2027-01-14'))], 'missing', '2027-02-01', options), /unique/);
});
test('renewal changes only the exact date, preserves reason and CRLF', () => {
  const text =
    '<!-- context-expiry: 2027-01-10; id: auth; owner: Team; reason: 2027-01-10 migration -->\r\nUse the old API until 2027-01-10.\r\n';
  const plan = planRenewal([file(text)], 'auth', '2027-02-01', options);
  assert.equal(plan.before, text);
  assert.equal(plan.after, text.replace('context-expiry: 2027-01-10', 'context-expiry: 2027-02-01'));
  assert.equal(scanExpiry([file(plan.after)], options).summary.active, 1);
});
test('renewal must extend both existing expiry and today', () => {
  for (const date of ['2027-01-09', '2027-01-10', '2027-01-15', '2027-02-30'])
    assert.throws(() => planRenewal([file(marker('2027-01-10', 'id: auth'))], 'auth', date, options));
  assert.throws(() => planRenewal([file(marker('2027-02-10', 'id: auth'))], 'auth', '2027-02-09', options));
});
test('renewal refuses invalid unrelated marker or duplicate id', () => {
  const a = file(marker('2027-01-10', 'id: auth'));
  assert.throws(
    () => planRenewal([a, file(marker('2027-02-30'), 'GEMINI.md')], 'auth', '2027-02-01', options),
    /invalid/,
  );
  assert.throws(
    () => planRenewal([a, file(marker('2027-01-20', 'id: auth'), 'GEMINI.md')], 'auth', '2027-02-01', options),
    /invalid/,
  );
});
test('unmarked instructions are not given an inferred expiry', () => {
  const r = scanExpiry([file('Use this framework indefinitely.')], options);
  assert.equal(r.summary.annotatedInstructions, 0);
  assert.equal(r.issues.length, 0);
  assert.equal(scanExpiry([], options).summary.filesScanned, 0);
});
test('invalid option values are errors', () => {
  assert.throws(() => scanExpiry([], { today: '2027-02-30' }));
  for (const value of [-1, 1.5, 3651, NaN, Infinity]) assert.throws(() => validateWarningDays(value));
});

test('expiry-too-far flags a date years away when maxExpiryDays is set', () => {
  const report = scanExpiry([file(marker('2031-01-24', 'id: freeze'))], {
    ...options,
    maxExpiryDays: 180,
  });
  assert.equal(report.issues.length, 1);
  assert.equal(report.issues[0].code, 'too-far');
  assert.equal(report.issues[0].severity, 'warning');
  assert.equal(report.issues[0].message, 'Expiry is 1,470 days away (max 180). Is this rule really temporary?');
  assert.equal(report.records[0].status, 'too-far');
  assert.equal(report.records[0].daysRemaining, 1470);
  assert.equal(report.summary.tooFar, 1);
  assert.equal(report.maxExpiryDays, 180);
  const duplicate = scanExpiry(
    [file(marker('2031-01-24', 'id: freeze')), file(marker('2031-01-24', 'id: freeze'), 'CLAUDE.md')],
    { ...options, maxExpiryDays: 180 },
  );
  assert.ok(duplicate.issues.length > 0);
  assert.ok(duplicate.issues.every(issue => issue.code === 'invalid'));
});

test('maxExpiryDays is inclusive at the boundary', () => {
  const atMax = scanExpiry([file(marker('2027-07-14'))], { ...options, maxExpiryDays: 180 });
  assert.equal(atMax.issues.length, 0);
  assert.equal(atMax.summary.tooFar, 0);
  const pastMax = scanExpiry([file(marker('2027-07-15'))], { ...options, maxExpiryDays: 180 });
  assert.equal(pastMax.issues.length, 1);
  assert.equal(pastMax.issues[0].message, 'Expiry is 181 days away (max 180). Is this rule really temporary?');
});

test('expiry-too-far is opt-in and silent without maxExpiryDays', () => {
  const report = scanExpiry([file(marker('2031-01-24', 'id: freeze'))], options);
  assert.equal(report.issues.length, 0);
  assert.equal(report.records[0].status, 'active');
  assert.equal(report.summary.tooFar, 0);
  assert.equal(report.maxExpiryDays, null);
});

test('invalid maxExpiryDays values are rejected', () => {
  for (const value of [-1, 1.5, 36501, Number.NaN, Number.POSITIVE_INFINITY, '180']) {
    assert.throws(() => validateMaxExpiryDays(value), /maxExpiryDays/);
  }
  assert.equal(validateMaxExpiryDays(0), 0);
  assert.equal(validateMaxExpiryDays(36500), 36500);
  assert.throws(() => scanExpiry([file(marker('2031-01-24'))], { ...options, maxExpiryDays: -1 }), /maxExpiryDays/);
});
