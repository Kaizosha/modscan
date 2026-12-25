'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const { engines, version } = require('../package.json');

/** Runs the command without a terminal, so that it can never get as far as a scan. */
const run = (...args) =>
  spawnSync(process.execPath, [path.join(__dirname, '../index.js'), ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

test('--help and --version answer', () => {
  for (const option of ['-h', '--help']) {
    const { status, stdout } = run(option);
    assert.equal(status, 0);
    assert.match(stdout, /USAGE:[\s\S]*--global[\s\S]*KEYBOARD SHORTCUTS:/);
  }
  for (const option of ['-v', '--version']) assert.equal(run(option).stdout, `${version}\n`);
});

test('an unknown argument is an error, and not a scan of the wrong folder', () => {
  for (const argument of ['../elsewhere', '--globl', '-x', 'toString']) {
    const { status, stdout, stderr } = run(argument);
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(`"${argument}" is not an option`), stderr);
  }
});

test('without a terminal it says so instead of writing escape codes', () => {
  const { status, stdout, stderr } = run();
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /needs a terminal/);
});

test('the README and package.json ask for the same Node', () => {
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  assert.ok(readme.includes(`Node.js ${engines.node.replace('>=', '>= ')}`), engines.node);
});
