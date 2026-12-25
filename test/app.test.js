'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const {
  canLock,
  createFiles,
  createSandbox,
  later,
  lock,
  openApp,
  project,
  until,
} = require('./helpers');
const { formatSize } = require('../lib/format');

/** The app on a folder with three projects, scanned and sorted from large to small. */
async function openScanned(t, options) {
  const sandbox = createSandbox(t);
  createFiles(sandbox, {
    ...project('large', 300000),
    ...project('medium', 200000),
    ...project('small', 100000),
  });
  const ui = openApp(t, sandbox, options);
  await ui.scan();
  assert.deepEqual(ui.names(), ['large', 'medium', 'small']);
  const isThere = (name) => fs.existsSync(path.join(sandbox, name, 'node_modules/dep/index.js'));
  return { ...ui, sandbox, left: () => ['large', 'medium', 'small'].filter(isThere) };
}

/** Holds back the listing of one folder until it is released. */
function holdBack(t, folder) {
  const original = fs.promises.readdir;
  let release;
  const released = new Promise((resolve) => (release = resolve));
  t.mock.method(fs.promises, 'readdir', async (target, ...rest) => {
    if (target === folder) await released;
    return original.call(fs.promises, target, ...rest);
  });
  t.after(release);
  return release;
}

// Deleting the right folder

test('D deletes the highlighted folder and no other', async (t) => {
  const ui = await openScanned(t);
  ui.press('down', 'D');
  await ui.idle();
  assert.deepEqual(ui.left(), ['large', 'small']);
  assert.equal(ui.find('medium').status, 'Deleted');
  const freed = formatSize(ui.find('medium').size);
  const left = formatSize(ui.find('large').size + ui.find('small').size);
  assert.equal(ui.status(), `Deleted medium (${freed} freed)`);
  assert.ok(ui.lines()[0].endsWith(`NODE_MODULES: 2 | Size: ${left} | Freed: ${freed}`), ui.text());
});

test('pressing D again on a deleted row frees nothing more', async (t) => {
  const ui = await openScanned(t);
  const { size } = ui.find('large');
  ui.press('D', 'D', 'D');
  await ui.idle();
  ui.press('D');
  await ui.idle();
  assert.equal(ui.app.freed, size);
  assert.match(ui.status(), /large is already deleted/);
  assert.deepEqual(ui.left(), ['medium', 'small']);
});

test('two quick presses of d on one row delete it, and nothing else does', async (t) => {
  const ui = await openScanned(t);
  ui.press('d', 'down', 'd'); // two rows
  ui.press('up', 'd', 'x', 'd'); // another key in between
  later(1000);
  ui.press('d');
  later(600);
  ui.press('d'); // too slow
  later(600);
  await ui.idle();
  assert.deepEqual(ui.left(), ['large', 'medium', 'small']);
  ui.press('d', 'd');
  await ui.idle();
  assert.deepEqual(ui.left(), ['medium', 'small']);
});

test('a click moves the highlight, and ends what a first d began', async (t) => {
  const ui = await openScanned(t);
  ui.press('d');
  ui.click(1);
  assert.equal(ui.app.highlighted.name, 'medium');
  ui.press('d');
  await ui.idle();
  assert.deepEqual(ui.left(), ['large', 'medium', 'small']);
  ui.press('d');
  await ui.idle();
  assert.deepEqual(ui.left(), ['large', 'small']);
  ui.press('s');
  ui.click(2);
  assert.ok(!ui.app.hasMenu);
});

test('a key pressed during a scan is for the row that was highlighted then', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, { ...project('a-small', 1000), ...project('late/z-big', 500000) });
  const release = holdBack(t, path.join(sandbox, 'late'));
  const ui = openApp(t, sandbox);
  ui.press('r');
  await until(() => ui.app.highlighted?.name === 'a-small', 'the first row');
  later(1000);
  ui.press('D');
  await until(() => ui.find('a-small').status === 'Deleted', 'the deletion');
  release();
  await ui.idle();
  assert.ok(!fs.existsSync(path.join(sandbox, 'a-small/node_modules')));
  assert.ok(fs.existsSync(path.join(sandbox, 'late/z-big/node_modules')));
});

test('a row that only just came under the highlight needs another press', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, project('app'));
  const ui = openApp(t, sandbox);
  ui.press('r');
  await ui.idle();
  ui.press('D', 'd', 'd');
  assert.match(ui.status(), /The list just changed\. Press again to delete app/);
  assert.equal(ui.app.highlighted.status, 'Available');
  later(600);
  ui.press('D');
  await ui.idle();
  assert.ok(!fs.existsSync(path.join(sandbox, 'app/node_modules')));
});

test('the highlight stays on its project when the scan ends', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, { ...project('a', 1000), ...project('b', 2000), 'late/file': 1 });
  createFiles(sandbox, project('late/huge', 900000));
  const release = holdBack(t, path.join(sandbox, 'late'));
  const ui = openApp(t, sandbox);
  ui.press('r');
  await until(() => ui.app.shown.length === 2, 'two rows');
  ui.press('down');
  const { name } = ui.app.highlighted;
  release();
  await ui.idle();
  assert.equal(ui.names()[0], 'huge');
  assert.equal(ui.app.highlighted.name, name);
});

test('a folder that became a link is refused, with the reason', async (t) => {
  const ui = await openScanned(t);
  const modules = path.join(ui.sandbox, 'large/node_modules');
  fs.renameSync(modules, path.join(ui.sandbox, 'precious'));
  fs.symlinkSync('../precious', modules);
  ui.press('D');
  await ui.idle();
  assert.equal(ui.find('large').status, 'Error');
  assert.match(ui.status(), /Not deleted, it was replaced after the scan.*large\/node_modules$/);
  assert.equal(ui.app.freed, 0);
  assert.ok(fs.existsSync(path.join(ui.sandbox, 'precious/dep/index.js')));
});

test('a failed deletion shows what is left', { skip: !canLock }, async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, { ...project('app', 300000), 'app/node_modules/locked/file': 100000 });
  const locked = path.join(sandbox, 'app/node_modules/locked');
  lock(locked, 0o555);
  const ui = openApp(t, sandbox);
  await ui.scan();
  const { size } = ui.app.highlighted;

  ui.press('D');
  await ui.idle();
  const app = ui.find('app');
  assert.equal(app.status, 'Error');
  assert.match(ui.status(), /1 item of app not deleted, EACCES: .*locked\/file$/);
  assert.ok(app.size >= 100000 && app.size < 200000, `${app.size} bytes`);
  assert.equal(ui.app.freed, size - app.size);

  fs.chmodSync(locked, 0o755);
  ui.press('D');
  await ui.idle();
  assert.equal(app.status, 'Deleted');
  assert.equal(ui.app.freed, size);
});

// Menus

test('an open menu keeps the keys to itself', async (t) => {
  for (const letter of ['s', 'f']) {
    const ui = await openScanned(t);
    ui.press(letter);
    assert.ok(ui.app.hasMenu);
    ui.press('D', 'd', 'd', 'r');
    await ui.idle();
    assert.ok(ui.app.hasMenu);
    assert.deepEqual(ui.left(), ['large', 'medium', 'small']);
    ui.press(letter);
    assert.ok(!ui.app.hasMenu);
  }
});

test('Escape and q close a menu, and quit without one', async (t) => {
  for (const key of ['escape', 'q']) {
    const ui = await openScanned(t);
    ui.press('s', key);
    assert.ok(!ui.app.hasMenu);
    assert.deepEqual(ui.exits, []);
    ui.press(key);
    assert.deepEqual(ui.exits, [0]);
  }
});

test('Enter in a menu chooses, and does not scan again', async (t) => {
  const ui = await openScanned(t);
  ui.press('D');
  await ui.idle();
  ui.press('s', 'down', 'enter');
  assert.ok(!ui.app.hasMenu);
  assert.ok(!ui.app.isBusy);
  assert.deepEqual(ui.names(), ['small', 'medium', 'large']);
  assert.equal(ui.find('large').status, 'Deleted');
});

test('every sort order does what it says', async (t) => {
  const ui = await openScanned(t);
  const days = { large: 2, medium: 3, small: 1 };
  for (const item of ui.app.shown) {
    item.lastModified = new Date(Date.now() - days[item.name] * 24 * 60 * 60 * 1000);
  }
  const orders = [
    ['large', 'medium', 'small'],
    ['small', 'medium', 'large'],
    ['small', 'large', 'medium'],
    ['medium', 'large', 'small'],
    ['large', 'medium', 'small'],
    ['small', 'medium', 'large'],
    ['large', 'medium', 'small'],
    ['small', 'medium', 'large'],
  ];
  for (const [index, names] of orders.entries()) {
    // The menu opens at the order that is in use.
    ui.press('s', ...(index > 0 ? ['down'] : []), 'enter');
    assert.deepEqual(ui.names(), names, `choice ${index + 1}`);
  }
  ui.press('s', 'down', 'enter'); // Cancel
  assert.deepEqual(ui.names(), orders[7]);
});

test('every filter shows the rows it promises', async (t) => {
  const ui = await openScanned(t);
  ui.find('small').lastModified = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  ui.find('medium').size = 101 * 1024 * 1024;
  ui.press('D');
  await ui.idle();
  const choices = [
    ['medium', 'large', 'small'],
    ['medium', 'small'],
    ['large'],
    ['medium'],
    ['small'],
  ];
  for (const [index, names] of choices.entries()) {
    ui.press('f', ...(index > 0 ? ['down'] : []), 'enter');
    assert.deepEqual(ui.names(), names, `choice ${index + 1}`);
    const count = `Showing ${names.length} of 3 projects`;
    assert.equal(ui.status(), count);
  }
});

test('D deletes the highlighted folder under a filter as well', async (t) => {
  const ui = await openScanned(t);
  const left = ui.names();
  // They are found in an order that changes from run to run, so each of them has its turn.
  for (const [index, item] of [...ui.app.shown].entries()) {
    item.lastModified = new Date(0);
    ui.press('f', ...(index === 0 ? Array(4).fill('down') : []), 'enter');
    assert.deepEqual(ui.names(), [item.name]);
    later(1000);
    ui.press('D');
    await ui.idle();
    left.shift();
    assert.deepEqual(ui.left(), left);
  }
});

// Scanning and quitting

test('keys work while a folder does not answer', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, { ...project('app'), 'stuck/file': 1 });
  holdBack(t, path.join(sandbox, 'stuck'));
  const ui = openApp(t, sandbox);
  ui.press('r');
  await until(() => ui.app.shown.length === 1, 'the first row');
  assert.ok(ui.app.isBusy);
  ui.press('s');
  assert.ok(ui.app.hasMenu);
  ui.press('escape', 'ctrl-c');
  assert.deepEqual(ui.exits, [0]);
});

test('scanning again starts over', async (t) => {
  const ui = await openScanned(t);
  ui.press('D');
  await ui.idle();
  ui.press('r', 'enter', 'r');
  await ui.idle();
  assert.deepEqual(ui.names(), ['medium', 'small']);
});

test('quitting and scanning wait for a deletion', async (t) => {
  const ui = await openScanned(t);
  const release = holdBack(t, path.join(ui.sandbox, 'large/node_modules/dep'));
  ui.press('D', 'r');
  assert.match(ui.status(), /Wait until the deletion has finished/);
  assert.equal(ui.app.shown.length, 3);
  ui.press('q');
  assert.deepEqual(ui.exits, []);
  assert.match(ui.status(), /Finishing the deletion before quitting/);
  release();
  await until(() => ui.exits.length > 0, 'the end');
  assert.deepEqual(ui.left(), ['medium', 'small']);
});

test('quitting twice does not wait', async (t) => {
  const ui = await openScanned(t);
  holdBack(t, path.join(ui.sandbox, 'large/node_modules/dep'));
  ui.press('D', 'ctrl-c', 'ctrl-c');
  assert.deepEqual(ui.exits, [0]);
});

test('the result of a scan stays on the screen', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, { ...project('app'), 'cache/file': 1 });
  const ui = openApp(t, sandbox);
  await ui.scan();
  assert.match(ui.status(), /^Found 1 project in \d+\.\d\ds \| Skipped 1 folder$/);
});

test('the progress of a scan does not wipe out news', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, { ...project('app'), 'stuck/file': 1 });
  holdBack(t, path.join(sandbox, 'stuck'));
  const ui = openApp(t, sandbox);
  ui.press('r');
  await until(() => ui.app.shown.length === 1, 'the first row');
  later(1000);
  ui.press('D');
  await until(() => ui.app.shown[0].status === 'Deleted', 'the deletion');
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.match(ui.status(), /^Deleted app/);
  later(3000);
  await until(() => /^Scanning: \d+ folders?/.test(ui.status()), 'the progress');
});

// What the screen shows

test('projects with a long path in common can be told apart', async (t) => {
  const sandbox = createSandbox(t);
  const parent = 'a-rather-long-name-for-a-folder/and-another-one-inside-of-it';
  for (const name of ['one', 'two']) createFiles(sandbox, project(`${parent}/${name}`, 10, 'same'));
  const ui = openApp(t, sandbox, { columns: 80, rows: 24 });
  await ui.scan();
  assert.match(ui.text(), /…\S*\/one\/node_modules /);
  assert.match(ui.text(), /…\S*\/two\/node_modules /);
});

test('names are shown as they are', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, {
    ...project('x{bold}y', 10, '{red-fg}{{name}}{/}'),
    ...project('日本語', 10, '日本語の名前'),
  });
  const ui = openApp(t, sandbox);
  await ui.scan();
  assert.match(ui.text(), /\{red-fg\}\{\{name\}\}\{\/\} .*\/x\{bold\}y\/node_modules /);
  assert.match(ui.text(), /日本語の名前 .*\/日本語\/node_modules /);
  ui.press('D');
  await ui.idle();
  ui.press('down', 'D');
  await ui.idle();
  assert.match(ui.text(), /Deleted \{red-fg\}\{\{name\}\}\{\/\} \(/);
});

test('the columns line up and nothing overlaps, in any window', async (t) => {
  const ui = await openScanned(t);
  ui.find('large').lastModified = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
  ui.find('medium').size = 1023.99 * 1024;
  for (const [columns, rows] of [
    [200, 50],
    [80, 24],
    [64, 12],
    [40, 10],
    [30, 10],
  ]) {
    ui.resize(columns, rows);
    const lines = ui.lines();
    const where = `at ${columns} by ${rows}`;
    assert.equal(lines.length, rows, where);
    const heading = lines[2];
    assert.match(heading, /^STATUS .*SIZE/, where);
    const row = lines.find((line) => line.includes('1023.99 KB'));
    assert.equal(row.indexOf('1023.99 KB'), heading.indexOf('SIZE'), where);
    assert.match(row, /^Available medium /, where);
    if (columns < 80) continue;
    assert.match(lines[0], /NODE_MODULES: 3 \| Size: \S+ [KM]B \| Freed: 0 B$/, where);
    const old = lines.find((line) => line.includes('/large/node_modules'));
    assert.equal(old.indexOf('13 months ago'), heading.indexOf('MODIFIED'), where);
  }
});

test('the header keeps its figures when the window is narrow', async (t) => {
  const ui = await openScanned(t, { columns: 80, rows: 24 });
  const figures = /NODE_MODULES: 3 \| Size: \S+ KB \| Freed: 0 B$/;
  assert.match(ui.lines()[0], /^Sort: size\(↓\) \| Filter: all +NODE/);
  assert.match(ui.lines()[0], figures);
  ui.resize(120, 24);
  assert.match(ui.lines()[0], /^MODSCAN \| Sort: size\(↓\) \| Filter: all +NODE/);
  assert.match(ui.lines()[0], figures);
});

test('the menu shows all its choices, or scrolls to them', async (t) => {
  const ui = await openScanned(t, { columns: 80, rows: 24 });
  ui.press('s');
  assert.match(ui.text(), /Size \(Largest First\)/);
  assert.match(ui.text(), /Path \(Z-A\)/);
  assert.match(ui.text(), /Cancel/);
  ui.press('s');
  ui.resize(24, 8);
  ui.press('s', ...Array(8).fill('down'));
  assert.match(ui.text(), /Cancel/);
});

test('no window is too small', async (t) => {
  const ui = await openScanned(t);
  for (const [columns, rows] of [
    [10, 4],
    [1, 1],
    [3, 40],
    [300, 2],
  ]) {
    ui.resize(columns, rows);
    ui.press('down', 's', 'down', 'escape', 'f', 'q', 'up');
  }
  ui.resize(120, 30);
  assert.match(ui.text(), /\/large\/node_modules /);
});

test('resizing under a filter keeps the filtered rows', async (t) => {
  const ui = await openScanned(t);
  const all = [...ui.app.shown];
  for (const [index, { name }] of all.entries()) {
    for (const item of all) item.lastModified = new Date(item.name === name ? 0 : Date.now());
    ui.press('f', ...(index === 0 ? Array(4).fill('down') : []), 'enter');
    ui.resize(100 + index, 20);
    const rows = ui.lines().filter((line) => line.includes('/node_modules '));
    assert.equal(rows.length, 1);
    assert.ok(rows[0].includes(`/${name}/node_modules `), rows[0]);
  }
});

test('an empty list has nothing to delete', async (t) => {
  const ui = openApp(t, createSandbox(t));
  ui.press('D');
  assert.match(ui.status(), /nothing to delete/);
  await ui.scan();
  assert.match(ui.status(), /^Found 0 projects/);
  ui.press('D', 'd', 'd', 'down', 's', 'enter', 'f', 'enter');
  assert.deepEqual(ui.names(), []);
});
