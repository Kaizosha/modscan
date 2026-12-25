'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { columnsFor, fit, formatDate, formatSize, tableLine, widthOf } = require('../lib/format');

test('sizes are written in the largest unit that fits, and never as 1024 of one', () => {
  const sizes = {
    '0 B': 0,
    '1023 B': 1023,
    '1.00 KB': 1024,
    '1023.99 KB': 1024 * 1023.99,
    '1.00 MB': 1024 * 1024 - 1,
    '1.50 GB': 1.5 * 1024 ** 3,
    '2048.00 PB': 2 * 1024 ** 6,
  };
  for (const [text, bytes] of Object.entries(sizes)) assert.equal(formatSize(bytes), text);
  assert.equal(formatSize(-1), '0 B');
});

test('dates count calendar days and know the singular', () => {
  const now = new Date(2025, 5, 15, 9);
  const daysAgo = (days, hour = 12) => new Date(2025, 5, 15 - days, hour);
  const dates = {
    0: 'Today',
    1: 'Yesterday',
    2: '2 days ago',
    7: '1 week ago',
    29: '4 weeks ago',
    30: '1 month ago',
    365: '12 months ago',
    730: '2 years ago',
    [-3]: 'Today', // a clock that was wrong when the folder was made
  };
  for (const [days, text] of Object.entries(dates)) {
    assert.equal(formatDate(daysAgo(+days), now), text);
  }
  assert.equal(formatDate(daysAgo(1, 23), now), 'Yesterday');
});

test('a cut path keeps its end, where two projects differ', () => {
  assert.equal(fit('/home/me/work/alpha/node_modules', 20, 'end'), '…/alpha/node_modules');
  assert.equal(fit('a long project name', 8), 'a long …');
  assert.equal(fit('short', 8), 'short   ');
  assert.equal(fit('anything', 0), '');
});

test('text is measured in the cells that it takes', () => {
  assert.equal(widthOf('日本'), 4);
  assert.equal(fit('日本語', 5), '日本…');
  assert.equal(fit('日本語', 4), '日… ');
  assert.equal(widthOf('e\u{301}'), 1);
  assert.equal(fit('xe\u{323}\u{301}bcd', 4, 'end'), '…bcd');
});

test('a name cannot take over the terminal', () => {
  assert.equal(fit('a\x1b[31mb\nc\td', 12), 'a?[31mb?c?d ');
  assert.equal(fit('\u{202e}gpj.exe\u{2028}', 9), '?gpj.exe?');
  assert.equal(fit('\u{1f680} launch 1.0', 12), '? launch 1.0');
});

test('a line fills the window exactly, however wide it is', () => {
  const cells = {
    status: 'Available',
    project: 'project '.repeat(8),
    path: '/folder'.repeat(40),
    size: '1023.99 KB',
    modified: '23 months ago',
  };
  for (let width = 0; width <= 250; width += 1) {
    const columns = columnsFor(width);
    assert.ok(Object.values(columns).every((column) => column >= 0));
    assert.equal(widthOf(tableLine(cells, width)), width);
    if (width < 20) continue;
    // The columns that matter most are never cut.
    assert.match(tableLine(cells, width), /^Available .*1023\.99 KB/);
    if (width >= 64) assert.match(tableLine(cells, width), /23 months ago$/);
  }
});
