'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, Writable } = require('node:stream');

// The same terminal everywhere, also where there is none.
process.env.TERM = 'xterm-256color';
process.env.LC_ALL = 'en_US.UTF-8';

const { createApp } = require('../lib/app');
const { createRules } = require('../lib/places');
const { scan } = require('../lib/scan');

const sandboxes = [];
const locked = [];

// Whatever mistake a test uncovers, it can only ever delete inside its own temporary folder.
for (const name of ['rm', 'rmdir', 'unlink']) {
  const original = fs.promises[name];
  fs.promises[name] = async (target, ...rest) => {
    const place = path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
    const isOurs = sandboxes.some((sandbox) => place.startsWith(sandbox + path.sep));
    assert.ok(isOurs, `a test tried to delete ${place}`);
    return original.call(fs.promises, target, ...rest);
  };
}

/** A temporary folder that is gone after the test. */
function createSandbox(t) {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'modscan-test-')));
  sandboxes.push(sandbox);
  t.after(() => {
    for (const folder of locked.splice(0)) if (fs.existsSync(folder)) fs.chmodSync(folder, 0o755);
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  return sandbox;
}

const canLock = process.platform !== 'win32' && process.getuid() !== 0;

/** Takes permissions away from a folder until the end of the test. */
function lock(folder, mode) {
  locked.push(folder);
  fs.chmodSync(folder, mode);
}

/**
 * Creates files from an object of paths: a number is a file of that many bytes, a string is its
 * text, null is an empty folder, and { link } is a symbolic link.
 */
function createFiles(folder, files) {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(folder, name);
    fs.mkdirSync(content === null ? target : path.dirname(target), { recursive: true });
    if (content === null) continue;
    if (typeof content === 'object') fs.symlinkSync(content.link, target);
    else fs.writeFileSync(target, typeof content === 'number' ? 'x'.repeat(content) : content);
  }
}

/** The files of a project whose node_modules folder holds one file of so many bytes. */
const project = (folder, bytes = 10, name = path.basename(folder)) => ({
  [`${folder}/package.json`]: JSON.stringify({ name }),
  [`${folder}/node_modules/dep/index.js`]: bytes,
});

/** Everything that a scan finds, by the path of the project. */
async function scanAll(folder, options = {}) {
  const found = {};
  const progress = await scan({
    roots: [folder],
    rules: createRules({ home: folder }),
    onFound(item) {
      const name = path.relative(folder, path.dirname(item.path)).split(path.sep).join('/');
      assert.ok(!(name in found), `${name} was found twice`);
      found[name] = item;
    },
    ...options,
  });
  return { found, progress, names: Object.keys(found).sort() };
}

/** Makes the lstat of some paths report another volume. */
function mountAt(t, ...folders) {
  const original = fs.promises.lstat;
  t.mock.method(fs.promises, 'lstat', async (target, options) => {
    const stats = await original.call(fs.promises, target, options);
    const isMounted = folders.some((folder) => (target + path.sep).startsWith(folder + path.sep));
    if (isMounted) stats.dev += 1n;
    return stats;
  });
}

async function until(condition, what = condition) {
  const deadline = performance.now() + 10000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, `this never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// The app asks Date.now() how much time has passed, so tests can let it pass at once.
let clock = 0;
const realNow = Date.now;
Date.now = () => realNow() + clock;
const later = (milliseconds) => (clock += milliseconds);

const KEYS = { up: '\x1b[A', down: '\x1b[B', enter: '\r', escape: '\x1b', 'ctrl-c': '\x03' };

/** The real interface on a terminal that only exists in memory. */
function openApp(t, folder, { columns = 120, rows = 30, ...options } = {}) {
  const input = new PassThrough();
  const output = new Writable({ write: (chunk, encoding, done) => done() });
  Object.assign(output, { columns, rows, isTTY: true });
  const exits = [];
  const app = createApp({
    roots: [folder],
    rules: createRules({ home: folder }),
    input,
    output,
    exit: (code) => exits.push(code),
    ...options,
  });
  t.after(() => app.screen.destroy());

  const lines = () =>
    app.screen.lines.map((line) =>
      line
        .map(([, character]) => character)
        .join('')
        .replaceAll('\x03', '')
        .trimEnd()
    );
  return {
    app,
    exits,
    lines,
    text: () => lines().join('\n'),
    status: () => lines()[1],
    /** Presses keys one after the other, each a letter or a name from KEYS. */
    press(...keys) {
      for (const key of keys) input.emit('data', Buffer.from(KEYS[key] ?? key));
    },
    /** Clicks on a row of the list; the first one is the fifth line of the window. */
    click(row) {
      for (const action of ['M', 'm'])
        input.emit('data', Buffer.from(`\x1b[<0;10;${row + 5}${action}`));
    },
    resize(newColumns, newRows) {
      Object.assign(output, { columns: newColumns, rows: newRows });
      output.emit('resize');
    },
    /** Scans and waits until it has ended and the list has settled. */
    async scan() {
      this.press('r');
      await until(() => !app.isBusy, 'the end of the scan');
      later(1000);
    },
    idle: () => until(() => !app.isBusy, 'the end of the work'),
    names: () => app.shown.map((item) => item.name),
    find: (name) => app.shown.find((item) => item.name === name),
  };
}

module.exports = {
  canLock,
  createFiles,
  createSandbox,
  later,
  lock,
  mountAt,
  openApp,
  project,
  scanAll,
  until,
};
