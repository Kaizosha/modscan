'use strict';

const fs = require('fs');
const path = require('path');

// Exact file numbers: on Windows they are too large for an ordinary number.
const EXACT = { bigint: true };
const FOLDERS_AT_ONCE = 16;

/** Tells two folders or files apart, whatever they are called. */
const identityOf = (stats) => `${stats.dev}:${stats.ino}`;

/** The space a file takes on disk, which is what deleting it gives back. */
const bytesOnDisk = (stats) => Number(stats.blocks) * 512;

/**
 * Calls `visit(item, stack)` for every item of a stack that `visit` may add to, a limited number
 * at a time. Aborting starts nothing new and waits for what has begun.
 */
function drain(stack, visit, signal) {
  return new Promise((resolve, reject) => {
    let running = 0;
    const next = () => {
      while (running < FOLDERS_AT_ONCE && stack.length > 0 && !signal?.aborted) {
        running += 1;
        visit(stack.pop(), stack).then(() => {
          running -= 1;
          next();
        }, reject);
      }
      if (running === 0) resolve();
    };
    next();
  });
}

/**
 * The space a folder takes on disk, counted as `du` counts it: links are not followed, a file
 * with several names counts once, and other volumes mounted inside are left out.
 */
async function measure(folder, signal) {
  const counted = new Set();
  let size = 0;
  let device;

  const add = async (target, stack) => {
    let stats;
    try {
      stats = await fs.promises.lstat(target, EXACT);
    } catch {
      return; // gone, or not ours to see: the rest still counts
    }
    device ??= stats.dev;
    if (stats.isDirectory()) {
      if (stats.dev !== device) return;
      stack.push(target);
    } else if (stats.nlink > 1n) {
      const identity = identityOf(stats);
      if (counted.has(identity)) return;
      counted.add(identity);
    }
    size += bytesOnDisk(stats);
  };

  const stack = [];
  await add(folder, stack);
  await drain(
    stack,
    async (current) => {
      const names = await fs.promises.readdir(current).catch(() => []);
      await Promise.all(names.map((name) => add(path.join(current, name), stack)));
    },
    signal
  );
  return size;
}

/** What package.json calls the project, or else the name of its folder. */
async function projectName(folder) {
  try {
    const text = await fs.promises.readFile(path.join(folder, 'package.json'), 'utf8');
    const { name } = JSON.parse(text.replace(/^\u{feff}/u, ''));
    if (typeof name === 'string' && name.trim() !== '') return name;
  } catch {
    // Not readable or not JSON.
  }
  return path.basename(folder);
}

/**
 * Finds the node_modules folder of every project below `roots` and calls `onFound` with each one
 * as soon as it is measured.
 *
 * Only a folder that lies beside a package.json is offered, because that is what can be installed
 * again. Nothing inside a node_modules folder is: it belongs to the installed packages and goes
 * with them, so a scan cannot start in there either. Links are never followed. With `oneVolume`
 * the scan also stays out of everything mounted below its roots, such as network drives.
 *
 * `progress` is updated while the scan runs.
 */
async function scan({ roots, rules, oneVolume = false, signal, progress = {}, onFound }) {
  Object.assign(progress, { current: '', folders: 0, found: 0, skipped: 0, unreadable: 0 });
  if (roots.some((root) => root.split(path.sep).includes('node_modules'))) {
    throw new Error('this folder is inside node_modules, so start above it');
  }
  const seen = new Set();

  const offer = async (project) => {
    const target = path.join(project, 'node_modules');
    const [around, stats] = await Promise.all([
      fs.promises.lstat(project, EXACT),
      fs.promises.lstat(target, EXACT),
    ]);
    if (!stats.isDirectory() || seen.has(identityOf(stats))) return;
    seen.add(identityOf(stats));
    if (stats.dev !== around.dev) {
      progress.skipped += 1; // a mounted volume cannot be deleted
      return;
    }
    const [size, name] = await Promise.all([measure(target, signal), projectName(project)]);
    if (signal?.aborted) return;
    progress.found += 1;
    onFound({
      path: target,
      name,
      size,
      lastModified: new Date(Number(stats.mtimeMs)),
      status: 'Available',
      identity: { dev: stats.dev, ino: stats.ino, mtimeNs: stats.mtimeNs },
    });
  };

  const visit = async ({ folder, isRoot, volume }, stack) => {
    if (!isRoot && rules.isSystemFolder(folder)) {
      progress.skipped += 1;
      return;
    }
    progress.current = folder;
    if (oneVolume) {
      const { dev } = await fs.promises.lstat(folder, EXACT);
      if (isRoot) volume = dev;
      if (dev !== volume) {
        progress.skipped += 1;
        return;
      }
    }
    const entries = await fs.promises.readdir(folder, { withFileTypes: true });
    const names = new Set(entries.map((entry) => entry.name));
    if (!isRoot && rules.holdsNoProjects(folder, names)) {
      progress.skipped += 1;
      return;
    }
    progress.folders += 1;
    for (const entry of entries) {
      // A link says that it is one, and not a folder, whatever it points to.
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') {
        continue;
      }
      stack.push({ folder: path.join(folder, entry.name), volume });
    }
    if (names.has('node_modules') && names.has('package.json')) await offer(folder);
  };

  await drain(
    roots.map((folder) => ({ folder, isRoot: true })),
    (item, stack) =>
      visit(item, stack).catch((error) => {
        if (!error.syscall) throw error; // a mistake in here, and nothing about the folder
        progress.unreadable += 1; // one closed folder does not end the scan
      }),
    signal
  );
  return progress;
}

module.exports = { EXACT, bytesOnDisk, drain, identityOf, measure, scan };
