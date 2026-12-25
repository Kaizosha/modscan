'use strict';

const fs = require('fs');
const path = require('path');

const { EXACT, bytesOnDisk, drain, identityOf } = require('./scan');

const isGone = (error) => error.code === 'ENOENT' || error.code === 'ENOTDIR';

/**
 * True when the path still holds the folder that was scanned. Some network file systems number
 * their folders anew, so an unchanged modification time counts as well.
 */
function isUnchanged(stats, identity) {
  return (
    stats.isDirectory() &&
    ((stats.dev === identity.dev && stats.ino === identity.ino) ||
      stats.mtimeNs === identity.mtimeNs)
  );
}

/**
 * Deletes the node_modules folder that a scan found, and nothing else.
 *
 * It refuses when the path has come to hold something else since the scan, such as a link to
 * another folder. Links inside are removed and never followed, and a volume mounted inside is left
 * alone. Whatever cannot be deleted is reported while the rest still goes.
 *
 * `freed` counts what the disk really gets back: a file that has another name somewhere else, as
 * in pnpm's store, gives back nothing.
 */
async function removeProjectModules(project) {
  const top = project.path;
  if (path.basename(top) !== 'node_modules') throw new Error('this is not a node_modules folder');

  let stats;
  try {
    stats = await fs.promises.lstat(top, EXACT);
  } catch (error) {
    if (isGone(error)) return { freed: 0, failures: [], wasGone: true };
    throw error;
  }
  if (!isUnchanged(stats, project.identity)) throw new Error('it was replaced after the scan');

  const failures = [];
  const fail = (target, error) => {
    if (!isGone(error)) failures.push({ path: target, message: error.code || error.message });
  };
  const levels = []; // folders by depth, because a folder can only go after what is in it
  const shared = new Map(); // files with several names
  let freed = 0;

  const removeFile = async (target, file) => {
    await fs.promises.unlink(target);
    if (file.nlink <= 1n) {
      freed += bytesOnDisk(file);
      return;
    }
    const names = shared.get(identityOf(file)) || { all: 0n, removed: 0n, bytes: 0 };
    names.all = file.nlink > names.all ? file.nlink : names.all;
    names.removed += 1n;
    names.bytes = bytesOnDisk(file);
    shared.set(identityOf(file), names);
  };

  await drain([{ folder: top, depth: 0, bytes: bytesOnDisk(stats) }], async (item, stack) => {
    (levels[item.depth] ??= []).push(item);
    let names;
    try {
      names = await fs.promises.readdir(item.folder);
    } catch (error) {
      fail(item.folder, error);
      return;
    }
    await Promise.all(
      names.map(async (name) => {
        const target = path.join(item.folder, name);
        try {
          const entry = await fs.promises.lstat(target, EXACT);
          if (!entry.isDirectory()) await removeFile(target, entry);
          else if (entry.dev !== stats.dev) fail(target, new Error('another volume'));
          else stack.push({ folder: target, depth: item.depth + 1, bytes: bytesOnDisk(entry) });
        } catch (error) {
          fail(target, error);
        }
      })
    );
  });

  for (const level of levels.reverse()) {
    await Promise.all(
      level.map(async ({ folder, bytes }) => {
        try {
          await fs.promises.rmdir(folder);
          freed += bytes;
        } catch (error) {
          // A folder that stays because of something already reported adds nothing to know.
          if (error.code !== 'ENOTEMPTY' || failures.length === 0) fail(folder, error);
        }
      })
    );
  }

  for (const { all, removed, bytes } of shared.values()) if (removed >= all) freed += bytes;
  return { freed, failures, wasGone: false };
}

module.exports = { removeProjectModules };
