'use strict';

const blessed = require('blessed');

const { fit, formatDate, formatSize, tableLine, widthOf } = require('./format');
const { removeProjectModules } = require('./remove');
const { measure, scan } = require('./scan');

const DOUBLE_PRESS_MS = 500;
const SETTLE_MS = 500;
const NOTICE_MS = 2000;
const LARGE_BYTES = 100 * 1024 * 1024;
const OLD_MS = 30 * 24 * 60 * 60 * 1000;

const COMPARE = {
  size: (a, b) => a.size - b.size,
  date: (a, b) => a.lastModified - b.lastModified,
  name: (a, b) => a.name.localeCompare(b.name),
  path: (a, b) => a.path.localeCompare(b.path),
};
const SORTS = [
  { label: 'Size (Largest First)', by: 'size', descending: true },
  { label: 'Size (Smallest First)', by: 'size', descending: false },
  { label: 'Date (Newest First)', by: 'date', descending: true },
  { label: 'Date (Oldest First)', by: 'date', descending: false },
  { label: 'Name (A-Z)', by: 'name', descending: false },
  { label: 'Name (Z-A)', by: 'name', descending: true },
  { label: 'Path (A-Z)', by: 'path', descending: false },
  { label: 'Path (Z-A)', by: 'path', descending: true },
];

const isPresent = (project) => project.status !== 'Deleted';
const FILTERS = [
  { label: 'All Modules', name: 'all', accepts: () => true },
  { label: 'Active Only', name: 'active', accepts: isPresent },
  { label: 'Deleted Only', name: 'deleted', accepts: (project) => !isPresent(project) },
  {
    label: 'Large Modules (>100MB)',
    name: 'large',
    accepts: (project) => isPresent(project) && project.size > LARGE_BYTES,
  },
  {
    label: 'Old Modules (>30 days)',
    name: 'old',
    accepts: (project) => isPresent(project) && Date.now() - project.lastModified > OLD_MS,
  },
];

const HEADING = {
  status: 'STATUS',
  project: 'PROJECT',
  path: 'PATH',
  size: 'SIZE',
  modified: 'MODIFIED',
};
const ROW_COLORS = { Deleted: 'red', Deleting: 'yellow', Error: '#ff6600' };

/**
 * The whole interface: a list of the node_modules folders below `roots`, with keys to scan, sort,
 * filter and delete.
 *
 * One rule keeps it safe: the row that is highlighted is the folder that a delete key deletes.
 * Rows are looked up in `shown`, which is always exactly what the list displays.
 */
function createApp({
  roots,
  rules,
  isGlobal = false,
  input,
  output,
  exit = (code) => process.exit(code),
}) {
  let projects = []; // everything the scan found
  let shown = []; // the rows of the list, from top to bottom
  let sort = SORTS[0];
  let filter = FILTERS[0];
  let freed = 0;
  let scanning = null; // the AbortController of the scan that is running
  let deletions = 0; // how many are running
  let isLeaving = false;
  let menu = null;
  let firstPress = null; // the first d of dd
  let movedAt = 0; // when the highlight last came to another row without a key
  let noticedAt = 0; // when a colored message last appeared

  const screen = blessed.screen({
    smartCSR: true,
    fullUnicode: true,
    title: isGlobal ? 'ModScan (Global)' : 'ModScan',
    input,
    output,
  });
  const wide = { parent: screen, left: 0, width: '100%' };
  const line = (options) => blessed.text({ ...wide, height: 1, wrap: false, ...options });

  const header = line({ top: 0, style: { bold: true } });
  const status = line({ top: 1, tags: true });
  const heading = line({ top: 2, style: { bold: true } });
  blessed.line({ ...wide, top: 3, orientation: 'horizontal' });
  const list = blessed.list({
    ...wide,
    top: 4,
    height: '100%-5',
    tags: true,
    keys: true,
    vi: true,
    mouse: true,
    scrollbar: { ch: '┃' },
    style: { selected: { bg: '#4a90e2', bold: true } },
  });
  line({
    bottom: 0,
    content: `↑/↓: Navigate | D: Delete | R: Rescan | S: Sort | F: Filter | Q: Quit | ${
      isGlobal ? 'GLOBAL' : 'LOCAL'
    }`,
  });

  // Drawing

  /** Shows a message; a path after it loses its beginning when there is no room for all of it. */
  const say = (message, { color, path = '' } = {}) => {
    if (color) noticedAt = Date.now();
    const room = Math.max(0, screen.width - widthOf(message));
    const text = blessed.escape(fit(message + fit(path, room, 'end'), screen.width));
    status.setContent(color ? `{${color}-fg}${text}{/}` : text);
    screen.render();
  };

  const rowFor = (project) => {
    const cells = {
      status: project.status,
      project: project.name,
      path: project.path,
      size: formatSize(project.size),
      modified: formatDate(project.lastModified),
    };
    // The last column of the window belongs to the scrollbar.
    const text = blessed.escape(tableLine(cells, screen.width - 1).trimEnd());
    const color = ROW_COLORS[project.status];
    return color ? `{${color}-fg}${text}{/}` : text;
  };

  const drawRow = (project) => {
    const index = shown.indexOf(project);
    if (index >= 0) list.setItem(index, rowFor(project));
  };

  const drawHeader = () => {
    const present = projects.filter(isPresent);
    const size = present.reduce((sum, project) => sum + project.size, 0);
    const stats =
      `NODE_MODULES: ${present.length} | Size: ${formatSize(size)} | ` +
      `Freed: ${formatSize(freed)}`;
    const order = `${sort.by}(${sort.descending ? '↓' : '↑'})`;
    // The figures always stay; the rest takes the longest form there is room for.
    const room = Math.max(0, screen.width - stats.length - 2);
    const title = [
      `MODSCAN${isGlobal ? ' (GLOBAL)' : ''} | Sort: ${order} | Filter: ${filter.name}`,
      `Sort: ${order} | Filter: ${filter.name}`,
      `${order} | ${filter.name}`,
      '',
    ].find((text) => text.length <= room);
    header.setContent(room > 0 ? `${fit(title, room)}  ${stats}` : fit(stats, screen.width));
  };

  const drawAll = () => {
    heading.setContent(tableLine(HEADING, screen.width - 1));
    shown.forEach(drawRow);
    drawHeader();
    screen.render();
  };

  /** Sorts and filters the rows again and highlights `project`, or else the first one. */
  const arrange = (project) => {
    const highlighted = shown[list.selected];
    const compare = COMPARE[sort.by];
    shown = projects.filter(filter.accepts).sort((a, b) => {
      const order = compare(a, b) || COMPARE.path(a, b);
      return sort.descending ? -order : order;
    });
    list.setItems(shown.map(rowFor));
    list.select(Math.max(0, shown.indexOf(project)));
    if (shown[list.selected] !== highlighted) movedAt = Date.now();
    drawHeader();
  };

  // Scanning

  const count = (number, noun) =>
    `${number.toLocaleString('en')} ${noun}${number === 1 ? '' : 's'}`;

  const startScan = async () => {
    if (deletions > 0) {
      say('Wait until the deletion has finished before you scan again.', { color: 'yellow' });
      return;
    }
    scanning?.abort();
    const controller = new AbortController();
    scanning = controller;
    projects = [];
    arrange();

    say('Scanning for node_modules folders...');

    const started = Date.now();
    const progress = {};
    const timer = setInterval(() => {
      if (controller.signal.aborted) return;
      drawHeader();
      // News, such as a deletion that failed, stays long enough to be read.
      if (Date.now() - noticedAt < NOTICE_MS) screen.render();
      else say(`Scanning: ${count(progress.folders, 'folder')} | `, { path: progress.current });
    }, 100);
    try {
      await scan({
        roots,
        rules,
        oneVolume: isGlobal,
        signal: controller.signal,
        progress,
        // New rows go to the end, so that nothing moves under the highlight.
        onFound(project) {
          projects.push(project);
          if (!filter.accepts(project)) return;
          shown.push(project);
          list.addItem(rowFor(project));
          if (shown.length === 1) movedAt = Date.now();
        },
      });
      if (controller.signal.aborted) return;

      // Whoever moved the highlight keeps it; otherwise it starts at the top of the sorted list.
      arrange(list.selected > 0 ? shown[list.selected] : undefined);
      const { skipped, unreadable } = progress;
      const seconds = ((Date.now() - started) / 1000).toFixed(2);
      let message = `Found ${count(projects.length, 'project')} in ${seconds}s`;
      if (skipped > 0) message += ` | Skipped ${count(skipped, 'folder')}`;
      if (unreadable > 0) message += ` | Could not read ${count(unreadable, 'folder')}`;
      say(message);
    } catch (error) {
      say(`The scan stopped: ${error.message}`, { color: 'red' });
    } finally {
      clearInterval(timer);
      if (scanning === controller) scanning = null;
    }
  };

  // Deleting

  const remove = async (project) => {
    project.status = 'Deleting';
    deletions += 1;
    drawRow(project);
    say('Deleting ', { color: 'red', path: project.path });

    let outcome;
    try {
      const { freed: bytes, failures, wasGone } = await removeProjectModules(project);
      freed += bytes;
      if (failures.length === 0) {
        project.status = 'Deleted';
        outcome = wasGone
          ? [`${project.name} was already gone`, { color: 'red' }]
          : [`Deleted ${project.name} (${formatSize(bytes)} freed)`, { color: 'red' }];
      } else {
        project.status = 'Error';
        project.size = await measure(project.path);
        const [first] = failures;
        outcome = [
          `${count(failures.length, 'item')} of ${project.name} not deleted, ${first.message}: `,
          { color: 'red', path: first.path },
        ];
      }
    } catch (error) {
      project.status = 'Error';
      outcome = [
        `Not deleted, ${error.message} (R scans again): `,
        { color: 'yellow', path: project.path },
      ];
    }
    deletions -= 1;
    drawRow(project);
    drawHeader();
    say(...outcome);
    if (isLeaving && deletions === 0) leave();
  };

  const deleteHighlighted = () => {
    const project = shown[list.selected];
    const hint = { color: 'yellow' };
    if (!project) {
      say('There is nothing to delete here.', hint);
    } else if (project.status === 'Deleted') {
      say(`${project.name} is already deleted.`, hint);
    } else if (Date.now() - movedAt < SETTLE_MS) {
      say(`The list just changed. Press again to delete ${project.name}.`, hint);
    } else if (project.status !== 'Deleting') {
      remove(project);
    }
  };

  // Menus

  const closeMenu = () => {
    if (!menu) return;
    const closing = menu;
    menu = null;
    closing.detach();
    list.focus();
    screen.render();
  };

  const openMenu = (label, color, choices, current, choose) => {
    menu = blessed.list({
      parent: screen,
      top: 'center',
      left: 'center',
      width: Math.min(30, screen.width),
      height: Math.min(choices.length + 3, screen.height), // the choices, Cancel and the border
      border: { type: 'line' },
      style: { border: { fg: color }, selected: { bg: color, fg: 'white' } },
      label: ` ${label} `,
      keys: true,
      vi: true,
      items: [...choices.map((choice) => choice.label), 'Cancel'],
    });
    menu.on('cancel', closeMenu);
    menu.on('select', (item, index) => {
      closeMenu();
      if (index >= choices.length) return;
      choose(choices[index]);
      arrange();
      say(`Showing ${shown.length} of ${count(projects.length, 'project')}`);
    });
    menu.select(choices.indexOf(current));
    menu.focus();
    screen.render();
  };
  // A click on the list behind the menu.
  list.on('focus', closeMenu);

  // Keys

  function leave() {
    scanning?.abort();
    exit(0);
  }

  const quit = () => {
    if (deletions === 0 || isLeaving) {
      leave();
      return;
    }
    // Half a node_modules folder is worse than a whole one or none.
    isLeaving = true;
    say('Finishing the deletion before quitting. Press again to quit now.', { color: 'yellow' });
  };

  const actions = {
    enter: startScan,
    linefeed: startScan,
    r: startScan,
    q: quit,
    escape: quit,
    s: () => openMenu('Sort By', 'blue', SORTS, sort, (choice) => (sort = choice)),
    f: () => openMenu('Filter', 'green', FILTERS, filter, (choice) => (filter = choice)),
  };

  screen.on('keypress', (character, key) => {
    const isSecondPress =
      firstPress !== null &&
      firstPress.project === shown[list.selected] &&
      Date.now() - firstPress.at < DOUBLE_PRESS_MS;
    firstPress = null; // whatever key this is, it ends a dd that was begun

    if (key.full === 'C-c') {
      quit();
    } else if (menu) {
      // The menu has the keyboard. Its own letter closes it again.
      if (!key.ctrl && !key.meta && (key.name === 's' || key.name === 'f')) closeMenu();
    } else if (key.full === 'S-d') {
      deleteHighlighted();
    } else if (key.full === 'd') {
      if (isSecondPress) deleteHighlighted();
      else firstPress = { project: shown[list.selected], at: Date.now() };
    } else if (!key.ctrl && !key.meta) {
      actions[key.name]?.();
    }
  });

  screen.on('resize', drawAll);
  list.focus();
  drawAll();
  say('Press ENTER to start scanning...');

  return {
    screen,
    get shown() {
      return shown;
    },
    get highlighted() {
      return shown[list.selected];
    },
    get freed() {
      return freed;
    },
    get isBusy() {
      return scanning !== null || deletions > 0;
    },
    get hasMenu() {
      return menu !== null;
    },
  };
}

module.exports = { createApp };
