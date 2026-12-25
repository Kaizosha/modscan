'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Kept by the operating system or a package manager. Nobody's project lives in them, and what
// does live there belongs to installed software.
const SYSTEM_FOLDERS = new Set([
  '/Applications',
  '/Library',
  '/System',
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/home/linuxbrew',
  '/lib',
  '/lib64',
  '/nix',
  '/opt/homebrew',
  '/opt/local',
  '/private',
  '/proc',
  '/run',
  '/sbin',
  '/snap',
  '/sys',
  '/tmp',
  '/usr/bin',
  '/usr/lib',
  '/usr/lib64',
  '/usr/libexec',
  '/usr/local/Caskroom',
  '/usr/local/Cellar',
  '/usr/sbin',
  '/usr/share',
  '/var/cache',
  '/var/lib',
  '/var/log',
  '/var/run',
  '/var/tmp',
]);
const WINDOWS_SYSTEM_FOLDER =
  /^[a-z]:\\(windows|program files( \(x86\))?|programdata|\$recycle\.bin|system volume information)$/i;
const WINDOWS_APP_DATA = /^[a-z]:\\users\\[^\\]+\\appdata$/i;

const THROWAWAY_NAMES = new Set(['cache', 'temp', 'tmp']);

/** The path without links, or the path itself when it cannot be resolved. */
function resolved(folder) {
  try {
    return fs.realpathSync(folder);
  } catch {
    return folder;
  }
}

/**
 * The folders a scan passes by. They only apply below the folder a scan starts in: starting
 * inside one of them is a choice, and it is respected.
 */
function createRules({ home = os.homedir(), platform = process.platform } = {}) {
  const library = platform === 'darwin' ? path.join(resolved(home), 'Library') : null;

  return {
    /** Known by its path alone, so it is never even opened. */
    isSystemFolder(folder) {
      if (platform === 'win32') {
        return WINDOWS_SYSTEM_FOLDER.test(folder) || WINDOWS_APP_DATA.test(folder);
      }
      return folder === library || SYSTEM_FOLDERS.has(folder);
    },

    /** Known by its name and what it holds. `names` is a Set of the names inside it. */
    holdsNoProjects(folder, names) {
      const name = path.basename(folder).toLowerCase();
      // A folder called cache is a cache, unless it is a package called cache.
      if (THROWAWAY_NAMES.has(name)) return !names.has('package.json');
      // An installed app needs its node_modules. A folder named example.app may be a website, so
      // only a real Mac bundle counts; icudtl.dat lies beside every Electron executable.
      return (name.endsWith('.app') && names.has('Contents')) || names.has('icudtl.dat');
    },
  };
}

/** True for a drive letter that stands for a server. Drives that do not answer count as one. */
function isNetworkDrive(drive, realpath = fs.realpathSync.native) {
  try {
    return realpath(drive).startsWith('\\\\');
  } catch {
    return true;
  }
}

function sharedFolders(platform) {
  if (platform !== 'win32') return ['/usr/local/lib', '/opt', '/var/www', '/srv'];
  return Array.from('CDEFGHIJKLMNOPQRSTUVWXYZ', (letter) => `${letter}:\\`).filter(
    (drive) => !isNetworkDrive(drive)
  );
}

/** The volume that a folder is on, or null when there is no such folder. */
function volumeOf(folder) {
  try {
    const stats = fs.statSync(folder);
    return stats.isDirectory() ? stats.dev : null;
  } catch {
    return null;
  }
}

/**
 * Where a global scan starts: the home folder and the shared ones, each place only once. A shared
 * folder on a volume of its own may be a server's, so it is left out. On Windows every drive is a
 * volume of its own, and those of servers are gone from the list already.
 */
function globalRoots({
  home = os.homedir(),
  platform = process.platform,
  shared = sharedFolders(platform),
} = {}) {
  const local = [volumeOf(home), volumeOf('/')];
  const folders = [home, ...shared].map(resolved).filter((folder) => {
    const volume = volumeOf(folder);
    return volume !== null && (platform === 'win32' || local.includes(volume));
  });
  const isWithin = (folder, other) => {
    const relative = path.relative(other, folder);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  };
  return [...new Set(folders)].filter(
    (folder) => !folders.some((other) => isWithin(folder, other))
  );
}

module.exports = { createRules, globalRoots, isNetworkDrive };
