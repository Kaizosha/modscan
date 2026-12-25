'use strict';

const unicode = require('blessed/lib/unicode');

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/** Bytes as people read them: 0 B, 12.00 KB, 1.50 GB. */
function formatSize(bytes) {
  let value = Math.max(0, bytes);
  let unit = 0;
  // From 1023.995 on, two decimals would print 1024.00, so it moves to the next unit.
  while (value >= 1023.995 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${Math.round(value)} B` : `${value.toFixed(2)} ${UNITS[unit]}`;
}

/** How long ago a date was, counted in calendar days. */
function formatDate(date, now = new Date()) {
  const midnight = (day) => new Date(day.getFullYear(), day.getMonth(), day.getDate());
  // Rounded, because the days on which clocks change have 23 or 25 hours.
  const days = Math.round((midnight(now) - midnight(date)) / (24 * 60 * 60 * 1000));
  const ago = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'} ago`;

  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return ago(days, 'day');
  if (days < 30) return ago(Math.floor(days / 7), 'week');
  if (days < 730) return ago(Math.floor(days / 30), 'month');
  return ago(Math.floor(days / 365), 'year');
}

/**
 * Names come from disk and from other people's package.json files. Characters that could move
 * the cursor, start a color or reverse the reading order are shown as question marks, and so are
 * emoji: they take two cells, but blessed counts one, which would tear the table apart.
 */
function printable(text) {
  return text
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}\p{Emoji_Presentation}]/gu, '?');
}

const cellsOf = (character) => unicode.charWidth(character.codePointAt(0));

/** The number of terminal cells that a text takes. */
const widthOf = (text) =>
  Array.from(printable(text)).reduce((sum, character) => sum + cellsOf(character), 0);

/**
 * Text cut or padded to an exact number of terminal cells. `keep` says which end survives a cut:
 * a path keeps its end, because that is where two projects differ.
 */
function fit(text, width, keep = 'start') {
  const characters = Array.from(printable(text));
  const total = widthOf(text);
  if (total <= width) return characters.join('') + ' '.repeat(width - total);
  if (width <= 0) return '';

  if (keep === 'end') characters.reverse();
  const kept = [];
  let used = 1; // the ellipsis
  for (const character of characters) {
    if (used + cellsOf(character) > width) break;
    used += cellsOf(character);
    kept.push(character);
  }
  if (keep === 'end') {
    // An accent whose letter was cut off would land on the ellipsis.
    while (kept.length > 0 && cellsOf(kept[kept.length - 1]) === 0) kept.pop();
    kept.reverse();
  }
  const cut = keep === 'end' ? `…${kept.join('')}` : `${kept.join('')}…`;
  return cut + ' '.repeat(width - used);
}

/** Column widths that never add up to more than the window; narrow windows lose columns. */
function columnsFor(width) {
  const columns = { status: 9, project: 0, path: 0, size: 10, modified: width >= 64 ? 13 : 0 };
  const taken = columns.status + columns.size + 2 + (columns.modified ? columns.modified + 1 : 0);
  const rest = Math.max(0, width - taken);
  if (rest < 24) {
    columns.project = rest; // it says more than the "…modules" that would be left of a path
  } else {
    columns.project = Math.min(30, Math.floor(rest * 0.3));
    columns.path = rest - columns.project - 1;
  }
  return columns;
}

/** One line of the table. The heading uses it too, so the two cannot drift apart. */
function tableLine(cells, width) {
  const columns = columnsFor(width);
  const line = Object.keys(columns)
    .filter((name) => columns[name] > 0)
    .map((name) => fit(cells[name], columns[name], name === 'path' ? 'end' : 'start'))
    .join(' ');
  return fit(line, width);
}

module.exports = { columnsFor, fit, formatDate, formatSize, tableLine, widthOf };
