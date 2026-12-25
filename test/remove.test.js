'use strict';

const assert = require('node:assert/strict');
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
const { removeProjectModules } = require('../lib/remove');
const { measure } = require('../lib/scan');

/** A sandbox with these files, and what a scan of it finds. */
async function prepare(t, files) {
  const sandbox = createSandbox(t);
  createFiles(sandbox, files);
  const { found } = await scanAll(sandbox);
  return { at: (name) => path.join(sandbox, name), found };
}

test('it deletes the folder, only the folder, and says what that freed', async (t) => {
  const { at, found } = await prepare(t, {
    ...project('app', 300000),
    'app/node_modules/.bin/tool': { link: '../dep/index.js' },
    'app/node_modules/@scope/a/b/c/index.js': 5000,
    'app/node_modules/empty': null,
    'app/index.js': 1,
    ...project('other'),
  });
  const result = await removeProjectModules(found.app);
  assert.deepEqual(result, { freed: found.app.size, failures: [], wasGone: false });
  assert.deepEqual(fs.readdirSync(at('app')).sort(), ['index.js', 'package.json']);
  assert.ok(fs.existsSync(at('other/node_modules/dep/index.js')));
});

test('it refuses when the folder became a link to something else', async (t) => {
  const { at, found } = await prepare(t, {
    ...project('app'),
    'precious/thesis.txt': 10,
    'precious/photos/one.jpg': 10,
  });
  fs.rmSync(at('app/node_modules'), { recursive: true });
  fs.symlinkSync('../precious', at('app/node_modules'));
  await assert.rejects(removeProjectModules(found.app), /replaced after the scan/);
  assert.deepEqual(fs.readdirSync(at('precious')).sort(), ['photos', 'thesis.txt']);
  assert.ok(fs.existsSync(at('precious/photos/one.jpg')));
  assert.ok(fs.lstatSync(at('app/node_modules')).isSymbolicLink());
});

test('it refuses when the project became a link to another project', async (t) => {
  const { at, found } = await prepare(t, { ...project('app'), ...project('other') });
  fs.renameSync(at('app'), at('moved'));
  fs.symlinkSync('other', at('app'));
  await assert.rejects(removeProjectModules(found.app), /replaced after the scan/);
  assert.ok(fs.existsSync(at('other/node_modules/dep/index.js')));
});

test('it refuses when the folder was installed anew', async (t) => {
  const { at, found } = await prepare(t, project('app'));
  // The old one stays around, so that the new one cannot get its number.
  fs.renameSync(at('app/node_modules'), at('app/old'));
  createFiles(at('.'), project('app'));
  fs.utimesSync(at('app/node_modules'), new Date(), new Date(Date.now() + 5000));
  await assert.rejects(removeProjectModules(found.app), /replaced after the scan/);
  assert.ok(fs.existsSync(at('app/node_modules/dep/index.js')));
});

test('it refuses everything that is not called node_modules', async (t) => {
  const { at, found } = await prepare(t, { ...project('app'), 'app/src/index.js': 1 });
  await assert.rejects(
    removeProjectModules({ ...found.app, path: at('app') }),
    /not a node_modules/
  );
  await assert.rejects(
    removeProjectModules({ ...found.app, path: at('app/node_modules/..') }),
    /not a node_modules/
  );
  assert.ok(fs.existsSync(at('app/src/index.js')));
});

test('links inside go, and what they point to stays', async (t) => {
  const { at, found } = await prepare(t, {
    ...project('app'),
    ...project('packages/shared'),
    'packages/shared/index.js': 1000,
    'app/node_modules/shared': { link: '../../packages/shared' },
    'app/node_modules/file': { link: '../../packages/shared/index.js' },
    'app/node_modules/broken': { link: 'nowhere' },
    'app/node_modules/loop': { link: '.' },
  });
  const { failures } = await removeProjectModules(found.app);
  assert.deepEqual(failures, []);
  assert.ok(!fs.existsSync(at('app/node_modules')));
  assert.ok(fs.existsSync(at('packages/shared/index.js')));
  assert.ok(fs.existsSync(at('packages/shared/node_modules/dep/index.js')));
});

test('a folder that is already gone frees nothing', async (t) => {
  const { at, found } = await prepare(t, project('app', 100000));
  fs.rmSync(at('app'), { recursive: true });
  const result = await removeProjectModules(found.app);
  assert.deepEqual(result, { freed: 0, failures: [], wasGone: true });
});

test('what cannot be deleted is reported and the rest goes', { skip: !canLock }, async (t) => {
  const { at, found } = await prepare(t, {
    ...project('app', 300000),
    'app/node_modules/locked/index.js': 100000,
    'app/node_modules/locked/empty': null,
  });
  const locked = at('app/node_modules/locked');
  lock(locked, 0o555);

  const first = await removeProjectModules(found.app);
  assert.deepEqual(
    first.failures.map((failure) => [path.basename(failure.path), failure.message]).sort(),
    [
      ['empty', 'EACCES'],
      ['index.js', 'EACCES'],
    ]
  );
  assert.ok(!fs.existsSync(at('app/node_modules/dep')));
  const left = await measure(at('app/node_modules'));
  assert.ok(left >= 100000);
  assert.equal(first.freed, found.app.size - left);

  fs.chmodSync(locked, 0o755);
  const second = await removeProjectModules(found.app);
  assert.deepEqual(second, { freed: left, failures: [], wasGone: false });
  assert.ok(!fs.existsSync(at('app/node_modules')));
});

test('a file that has another name elsewhere frees nothing', async (t) => {
  const { at, found } = await prepare(t, project('app', 1000));
  createFiles(at('.'), { 'store/large': 800000, 'app/node_modules/dep/own': 200000 });
  const inside = (name) => at(`app/node_modules/dep/${name}`);
  fs.linkSync(at('store/large'), inside('from-store'));
  fs.linkSync(at('store/large'), inside('from-store-again'));
  fs.linkSync(inside('own'), inside('own-again'));
  const size = await measure(at('app/node_modules'));
  const { freed } = await removeProjectModules(found.app);
  assert.equal(fs.statSync(at('store/large')).size, 800000);
  assert.equal(freed, size - fs.statSync(at('store/large')).blocks * 512);
  assert.ok(freed >= 200000 && freed < 400000, `${freed} bytes`);
});

test('a volume mounted inside is left alone', async (t) => {
  const { at, found } = await prepare(t, { ...project('app'), 'app/node_modules/vol/data': 10 });
  mountAt(t, at('app/node_modules/vol'));
  const { failures } = await removeProjectModules(found.app);
  assert.deepEqual(failures, [{ path: at('app/node_modules/vol'), message: 'another volume' }]);
  assert.ok(fs.existsSync(at('app/node_modules/vol/data')));
  assert.ok(!fs.existsSync(at('app/node_modules/dep')));
});
