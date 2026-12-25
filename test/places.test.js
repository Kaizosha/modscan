'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const { createFiles, createSandbox, project, scanAll } = require('./helpers');
const { createRules, globalRoots, isNetworkDrive } = require('../lib/places');

test('system folders are recognized by their whole name', () => {
  const { isSystemFolder } = createRules({ home: '/Users/me', platform: 'darwin' });
  for (const folder of ['/dev', '/System', '/usr/lib', '/Users/me/Library']) {
    assert.ok(isSystemFolder(folder), folder);
  }
  for (const folder of ['/development', '/devices', '/usr/library', '/Users/me/Library2']) {
    assert.ok(!isSystemFolder(folder), folder);
  }
  assert.ok(
    !createRules({ home: '/home/me', platform: 'linux' }).isSystemFolder('/home/me/Library')
  );
});

test('system folders are recognized on every Windows drive', () => {
  const { isSystemFolder } = createRules({ home: 'C:\\Users\\me', platform: 'win32' });
  for (const folder of [
    'C:\\Windows',
    'd:\\windows',
    'C:\\Program Files',
    'C:\\Program Files (x86)',
    'C:\\ProgramData',
    'D:\\$Recycle.Bin',
    'C:\\Users\\me\\AppData',
  ]) {
    assert.ok(isSystemFolder(folder), folder);
  }
  for (const folder of ['C:\\WindowsApp', 'C:\\work\\Windows', 'C:\\Users\\me\\AppDataTool']) {
    assert.ok(!isSystemFolder(folder), folder);
  }
});

test('caches and installed apps hold no projects, but packages with such names do', () => {
  const { holdsNoProjects } = createRules({ home: '/home/me' });
  const check = (folder, ...names) => holdsNoProjects(folder, new Set(names));
  assert.ok(check('/work/cache', 'data'));
  assert.ok(check('/work/Tmp'));
  assert.ok(!check('/work/cache', 'package.json'));
  assert.ok(!check('/work/template'));
  assert.ok(check('/work/Editor.app', 'Contents'));
  assert.ok(!check('/work/website.app', 'package.json'));
  assert.ok(check('/work/editor', 'icudtl.dat', 'resources'));
});

test('a drive letter that stands for a server is not scanned', () => {
  assert.ok(isNetworkDrive('Z:\\', () => '\\\\server\\share'));
  assert.ok(!isNetworkDrive('D:\\', () => 'D:\\'));
  assert.ok(
    isNetworkDrive('Y:\\', () => {
      throw new Error('offline');
    })
  );
});

test('a global scan starts in each place only once', (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, {
    'home/Projects': null,
    opt: null,
    'link-to-opt': { link: 'opt' },
    'opt-tools': null,
    file: 1,
  });
  const at = (name) => path.join(sandbox, name);
  const shared = ['home/Projects', 'opt', 'link-to-opt', 'opt-tools', 'file', 'missing'].map(at);
  assert.deepEqual(globalRoots({ home: at('home'), shared }), ['home', 'opt', 'opt-tools'].map(at));
});

test('a global scan does not start on a volume that was mounted as a shared folder', (t) => {
  const sandbox = createSandbox(t);
  createFiles(sandbox, { home: null, opt: null, srv: null });
  const at = (name) => path.join(sandbox, name);
  const original = fs.statSync;
  t.mock.method(fs, 'statSync', (target, ...rest) => {
    const stats = original(target, ...rest);
    if (target === at('srv')) stats.dev += 1;
    return stats;
  });
  const places = { home: at('home'), shared: [at('opt'), at('srv')] };
  assert.deepEqual(globalRoots({ ...places, platform: 'linux' }), [at('home'), at('opt')]);
  // On Windows every drive is a volume of its own.
  assert.equal(globalRoots({ ...places, platform: 'win32' }).length, 3);
});

test('a global scan offers projects, and no parts of installed software', async (t) => {
  const sandbox = createSandbox(t);
  const tool = 'opt/tool/lib/node_modules/npm';
  createFiles(sandbox, {
    ...project('home/Projects/shop'),
    ...project('home/Projects/shop/node_modules/dep'),
    ...project('home/Library/Application Support/Chat/plugin'),
    ...project('home/Applications/Editor.app/Contents/Resources/app'),
    ...project('home/.hidden/extension'),
    ...project('opt/editor/resources/app'),
    'opt/editor/icudtl.dat': 1,
    ...project(tool),
  });
  const home = path.join(sandbox, 'home');
  const roots = globalRoots({
    home,
    platform: 'darwin',
    shared: [path.join(home, 'Projects'), path.join(sandbox, 'opt')],
  });
  const rules = createRules({ home, platform: 'darwin' });
  const { names } = await scanAll(sandbox, { roots, rules, oneVolume: true });
  assert.deepEqual(names, ['home/Projects/shop']);
});
