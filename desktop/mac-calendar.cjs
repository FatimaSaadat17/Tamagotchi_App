const { execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { mkdir, readFile, rename, rm, writeFile } = require('node:fs/promises');
const { dirname } = require('node:path');
const { promisify } = require('node:util');

const runFile = promisify(execFile);
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;

function createMacCalendar({ executable, file, load = runFile }) {
  let selected = [];
  let transaction = Promise.resolve();
  const cache = new Map();
  const ready = readFile(file, 'utf8').then((data) => {
    const ids = JSON.parse(data);
    if (Array.isArray(ids)) selected = ids.filter((id) => typeof id === 'string' && id.length > 0);
  }).catch((error) => {
    if (error.code !== 'ENOENT') throw new Error('Could not load your Mac calendar selection.');
  });
  void ready.catch(() => {});

  async function query(args, timeout = 15000) {
    let result;
    try {
      const { stdout } = await load(executable, args, { timeout, maxBuffer: 8 * 1024 * 1024 });
      result = JSON.parse(stdout);
    } catch {
      throw new Error('Could not read Mac calendars. Check calendar access in System Settings and try again.');
    }
    if (result.error) throw new Error(result.error);
    return result;
  }

  async function choices() {
    await ready;
    return { selected, calendars: await query(['calendars'], 120000) };
  }

  function select(ids) {
    if (!Array.isArray(ids) || ids.length > 250 ||
        ids.some((id) => typeof id !== 'string' || !id || id.length > 512 || id.includes('\0'))) {
      throw new Error('Invalid calendar selection.');
    }
    const next = [...new Set(ids)];
    const operation = transaction.then(async () => {
      await ready;
      const temporary = file + '.' + randomUUID();
      try {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
      selected = next;
      cache.clear();
    });
    transaction = operation.catch(() => {});
    return operation;
  }

  function readRange(start, end, force) {
    const key = start + '/' + end;
    const existing = cache.get(key);
    if (existing && (!existing.finishedAt || (!force && Date.now() - existing.finishedAt < 60000))) {
      return existing.events;
    }
    const entry = { events: query(['events', start, end, ...selected]) };
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > 8) cache.delete(cache.keys().next().value);
    void entry.events.then(() => { entry.finishedAt = Date.now(); }, () => {
      if (cache.get(key) === entry) cache.delete(key);
    });
    return entry.events;
  }

  async function events(input) {
    const { windows, force } = input ?? {};
    if (!Array.isArray(windows) || windows.length > 3 || windows.some((window) =>
      !dateFormat.test(window?.start) || !dateFormat.test(window?.end) || window.end <= window.start ||
      Date.parse(window.end) - Date.parse(window.start) > 122 * 86400000)) {
      throw new Error('Invalid calendar dates.');
    }
    await ready;
    await transaction;
    const selection = selected;
    if (!selection.length) return { count: 0, events: [] };
    try {
      const ranges = await Promise.all(windows.map(({ start, end }) => readRange(start, end, force === true)));
      if (selection !== selected) return events(input);
      const unique = new Map(ranges.flat().map((event) => [event.id, event]));
      const projected = [...unique.values()].map((event) => ({
        ...event,
        id: createHash('sha256').update(event.id).digest('base64url'),
        title: event.title.trim().slice(0, 120).toWellFormed() || 'Untitled event',
      }));
      return { count: selection.length, events: projected };
    } catch (error) {
      if (selection !== selected) return events(input);
      return { count: selection.length, events: [], error: error.message };
    }
  }

  return { choices, select, events, invalidate: () => cache.clear() };
}

module.exports = { createMacCalendar };
