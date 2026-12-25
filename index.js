#!/usr/bin/env node
'use strict';

const { version } = require('./package.json');

const HELP = `
ModScan - Find and manage node_modules directories

USAGE:
  modscan [OPTIONS]

OPTIONS:
  -g, --global     Scan your home folder and the shared folders of this computer
  -h, --help       Display this help message
  -v, --version    Display the version

EXAMPLES:
  modscan          Scan the current directory and its subdirectories
  modscan -g       Scan everywhere projects are usually kept

KEYBOARD SHORTCUTS:
  ↑/↓              Navigate between entries
  ENTER or R       Start/restart scanning
  D or dd          Delete the selected node_modules directory
  S                Sort modules by size, date, name, or path
  F                Filter modules (all, active, deleted, large, old)
  Q or ESC         Quit the application, or close a menu
`;

const OPTIONS = {
  '-g': 'global',
  '--global': 'global',
  '-h': 'help',
  '--help': 'help',
  '-v': 'version',
  '--version': 'version',
};

function main(args) {
  const unknown = args.find((argument) => !Object.hasOwn(OPTIONS, argument));
  if (unknown !== undefined) {
    // Scanning the current folder instead of the one that was asked for would be a trap.
    console.error(`modscan: "${unknown}" is not an option. Run modscan inside the folder to scan.`);
    return 2;
  }
  const chosen = new Set(args.map((argument) => OPTIONS[argument]));
  if (chosen.has('help')) {
    console.log(HELP);
    return 0;
  }
  if (chosen.has('version')) {
    console.log(version);
    return 0;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('modscan: this needs a terminal to show its list in.');
    return 1;
  }

  const { createApp } = require('./lib/app');
  const { createRules, globalRoots } = require('./lib/places');
  const isGlobal = chosen.has('global');
  createApp({
    roots: isGlobal ? globalRoots() : [process.cwd()],
    rules: createRules(),
    isGlobal,
  });
  return undefined; // it runs until someone quits
}

process.exitCode = main(process.argv.slice(2));
