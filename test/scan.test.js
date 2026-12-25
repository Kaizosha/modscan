'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const {
  canLock,
  createFiles,
  createSandbox,
  lock,
  mountAt,
  project,
  scanAll,
} = require('./helpers');
const { measure } = require('../lib/scan');

/** What `du` says, in kilobytes. */
const diskUsage = (folder) =>
  Number(execFileSync('du', ['-sk', folder], { encoding: 'utf8' }).split('\t')[0]);
const kilobytes = (bytes) => Math.ceil(bytes / 1024);

test('it finds the node_modules folder of every project and no other', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, {
    ...project('.'),
    ...project('a'),
    ...project('a/packages/b'),
    ...project('a/node_modules/dep'),
    ...project('deep/1/2/3/4/5/6/7/8/9/10'),
    ...project('.hidden'),
    'no-package/node_modules/dep/index.js': 1,
    'not-installed/package.json': '{}',
    'file/package.json': '{}',
    'file/node_modules': 1,
  });
  const { names } = await scanAll(sandbox);
  assert.deepEqual(names, ['', 'a', 'a/packages/b', 'deep/1/2/3/4/5/6/7/8/9/10']);
});

test('it never follows a link', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, {
    ...project('outside/project'),
    'start/link': { link: '../outside' },
    'start/loop': { link: '.' },
    'start/linked/package.json': '{}',
    'start/linked/node_modules': { link: '../../outside/project/node_modules' },
  });
  const { names } = await scanAll(path.join(sandbox, 'start'));
  assert.deepEqual(names, []);
});

test('the size is what du says', { skip: process.platform === 'win32' }, async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, {
    'outside/data': 700000,
    'node_modules/.bin/broken': { link: '../nowhere' },
    'node_modules/a/index.js': 500000,
    'node_modules/a/empty': 0,
    'node_modules/a/one-byte': 1,
    'node_modules/file-link': { link: '../outside/data' },
    'node_modules/folder-link': { link: '../outside' },
  });
  const modules = path.join(sandbox, 'node_modules');
  fs.linkSync(path.join(modules, 'a/index.js'), path.join(modules, 'second-name.js'));
  const size = await measure(modules);
  assert.equal(kilobytes(size), diskUsage(modules));
  assert.ok(size > 500000 && size < 700000, `${size} bytes`);
});

test('packages of a workspace that link to each other are measured once', async (t) => {
  const sandbox = createSandbox(t);
  const names = ['a', 'b', 'c', 'd'];
  for (const name of names) {
    createFiles(sandbox, project(`packages/${name}`, 1000));
    for (const other of names) {
      createFiles(sandbox, {
        [`packages/${name}/node_modules/${other}-link`]: { link: `../../${other}` },
      });
    }
  }
  const { found } = await scanAll(sandbox);
  assert.equal(Object.keys(found).length, 4);
  for (const { path: folder, size } of Object.values(found)) {
    assert.equal(size, await measure(folder));
    assert.ok(size < 50000, `${size} bytes`);
  }
});

test('a folder is judged by its own name, not by where the scan starts', async (t) => {
  const start = path.join(createSandbox(t), 'tmp/cache');
  createFiles(start, {
    ...project('app'),
    ...project('packages/cache'),
    ...project('tmp/leftover'),
  });
  const { names, progress } = await scanAll(start);
  assert.deepEqual(names, ['app', 'packages/cache']);
  assert.equal(progress.skipped, 1);
});

test('a folder that cannot be read does not end the scan', { skip: !canLock }, async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, { ...project('a'), 'locked/inside': 1, ...project('z') });
  lock(path.join(sandbox, 'locked'), 0);
  const { names, progress } = await scanAll(sandbox);
  assert.deepEqual(names, ['a', 'z']);
  assert.equal(progress.unreadable, 1);
});

test('an odd package.json gives the project the name of its folder', async (t) => {
  const sandbox = createSandbox(t);
  const texts = {
    number: '{"name": 42}',
    empty: '{"name": " "}',
    list: '[]',
    nothing: 'null',
    broken: '{"name":',
    marked: '\u{feff}{"name": "with a byte order mark"}',
  };
  for (const [folder, text] of Object.entries(texts)) {
    createFiles(sandbox, { ...project(folder), [`${folder}/package.json`]: text });
  }
  const { found } = await scanAll(sandbox);
  for (const folder of Object.keys(texts)) {
    assert.equal(found[folder].name, folder === 'marked' ? 'with a byte order mark' : folder);
  }
});

test('starting in two places that overlap lists a project once', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, project('work/app'));
  const roots = [sandbox, path.join(sandbox, 'work'), sandbox];
  assert.deepEqual((await scanAll(sandbox, { roots })).names, ['work/app']);
});

test('it does not start inside node_modules', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, project('app/node_modules/dep'));
  for (const folder of ['app/node_modules', 'app/node_modules/dep']) {
    await assert.rejects(scanAll(path.join(sandbox, folder)), /inside node_modules/);
  }
});

test('a global scan stays on its volume, and a mounted node_modules is not offered', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, { ...project('app'), ...project('server/app'), ...project('container') });
  mountAt(t, path.join(sandbox, 'server'), path.join(sandbox, 'container/node_modules'));
  assert.deepEqual((await scanAll(sandbox, { oneVolume: true })).names, ['app']);
  assert.deepEqual((await scanAll(sandbox)).names, ['app', 'server/app']);
});

test('it can be stopped, and finds nothing afterwards', async (t) => {
  const sandbox = createSandbox(t);
  for (let number = 0; number < 40; number += 1) createFiles(sandbox, project(`p${number}`));
  const controller = new AbortController();
  let found = 0;
  await scanAll(sandbox, {
    signal: controller.signal,
    onFound() {
      found += 1;
      controller.abort();
    },
  });
  assert.equal(found, 1);
});

test('a mistake while showing a project is not taken for a closed folder', async (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, project('app'));
  const onFound = () => {
    throw new TypeError('cannot show this');
  };
  await assert.rejects(scanAll(sandbox, { onFound }), /cannot show this/);
});
