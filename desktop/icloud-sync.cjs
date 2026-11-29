const { createHash, randomUUID } = require('node:crypto');
const { mkdir, readFile, readdir, rename, rm, stat, writeFile } = require('node:fs/promises');
const { dirname, join } = require('node:path');
const { applyValues, changedValues, sameValue, syncValues, validSyncValue } = require('./sync-data.mjs');

const documentName = /^([a-f0-9-]{36})\.json$/;
const maxFileSize = 32 * 1024 * 1024;
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('base64url');

async function atomicWrite(file, data) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function readDocuments(folder) {
  const files = await readdir(folder, { withFileTypes: true });
  const documents = [];
  for (const file of files) {
    const match = documentName.exec(file.name);
    if (!match || !file.isFile()) continue;
    const location = join(folder, file.name);
    if ((await stat(location)).size > maxFileSize) throw new Error('An iCloud sync file is too large to read.');
    documents.push([match[1], await readFile(location, 'utf8')]);
  }
  const pending = files.some((file) => /^\.[a-f0-9-]{36}\.json\.icloud$/.test(file.name));
  return { documents, pending };
}

function mergeEntry(merged, key, incoming) {
  const current = merged.get(key);
  if (!current || incoming.at > current.at || (incoming.at === current.at && incoming.device > current.device)) {
    merged.set(key, incoming);
  }
}

function cloudDocument(device, raw) {
  const document = JSON.parse(raw);
  if (document.version !== 1 || document.device !== device || !Array.isArray(document.entries)) {
    throw new Error('An iCloud sync file could not be read by this version of Pocket Pet.');
  }
  return document.entries.map(([key, record]) => {
    if (!record || !Number.isSafeInteger(record.at) || !validSyncValue(key, record.value)) {
      throw new Error('An iCloud sync file contains an invalid item.');
    }
    return [key, { ...record, device }];
  });
}

function createICloudSync({ drive, file, readCloud = readDocuments, now = Date.now }) {
  const folder = join(drive, 'Pocket Pet', 'Sync v1');
  let state;
  let error;
  let completed;
  let waiting = false;
  const ready = readFile(file, 'utf8').then((raw) => {
    state = JSON.parse(raw);
  }).catch((error) => {
    if (error.code !== 'ENOENT') throw new Error('Could not read local iCloud sync settings.');
    state = { device: randomUUID(), active: false, entries: [], seen: [] };
  });
  let queue = ready;

  async function save(next) {
    await mkdir(dirname(file), { recursive: true });
    await atomicWrite(file, JSON.stringify(next));
    state = next;
  }

  function status() {
    return { active: state.active, completed, error, waiting };
  }

  async function sync(input) {
    if (!input?.snapshot || !input?.starter) throw new Error('Pocket Pet has no data to sync yet.');
    error = undefined;
    waiting = false;
    const { pending, documents } = await readCloud(folder);
    const merged = new Map(state.seen);
    let ownDocument;
    for (const [device, raw] of documents) {
      const entries = cloudDocument(device, raw);
      for (const [key, record] of entries) mergeEntry(merged, key, record);
      if (device === state.device) ownDocument = entries;
    }
    if (pending && !merged.size) {
      waiting = true;
      return status();
    }

    const { snapshot, base, starter } = input;
    const current = syncValues(snapshot);
    const defaults = syncValues(starter);
    const previous = new Map(base ?? []);
    const changed = new Map();
    if (base) {
      for (const [key, value] of current) if (fingerprint(value) !== previous.get(key)) changed.set(key, value);
      for (const key of previous.keys()) if (!current.has(key)) changed.set(key, null);
    }
    const own = new Map(state.entries);
    let clock = now();
    for (const record of merged.values()) clock = Math.max(clock, record.at);

    for (const [key, record] of own) mergeEntry(merged, key, { ...record, device: state.device });
    if (!base && changedValues(starter, snapshot).size) {
      for (const [key, value] of current) {
        if (!merged.has(key) && (!state.seen.length && !documents.length || !sameValue(value, defaults.get(key)))) {
          changed.set(key, value);
        }
      }
    }
    for (const [key, value] of changed) {
      const signature = fingerprint([previous.get(key), value]);
      if (own.get(key)?.signature === signature) continue;
      const at = base ? ++clock : -now();
      own.set(key, { at, value, signature });
      mergeEntry(merged, key, { at, device: state.device, value });
    }

    const entries = [...own];
    const seen = [...merged];
    if (!sameValue(entries, state.entries) || !sameValue(seen, state.seen)) await save({ ...state, entries, seen });
    if (entries.length) {
      const outgoing = entries.map(([key, { at, value }]) => [key, { at, value }]);
      const published = ownDocument?.map(([key, { at, value }]) => [key, { at, value }]);
      if (!sameValue(outgoing, published)) {
        const raw = JSON.stringify({ version: 1, device: state.device, entries: outgoing });
        if (Buffer.byteLength(raw) > maxFileSize) throw new Error('Your Pocket Pet data is too large to save to iCloud.');
        await atomicWrite(join(folder, state.device + '.json'), raw);
      }
    }
    waiting = pending;
    if (!pending) completed = now();
    if (!seen.length) return status();
    const snapshotAfterSync = applyValues(starter, seen.map(([key, { value }]) => [key, value]), true);
    return { ...status(), snapshot: snapshotAfterSync,
      base: [...syncValues(snapshotAfterSync)].map(([key, value]) => [key, fingerprint(value)]) };
  }

  function run(action, input) {
    const operation = queue.then(async () => {
      try {
        if (action === 'enable') {
          const available = await stat(drive).then((entry) => entry.isDirectory(), () => false);
          if (!available) throw new Error('Turn on iCloud Drive in System Settings and try again.');
          await mkdir(folder, { recursive: true });
          if (!state.active) await save({ ...state, active: true });
        }
        if (action === 'disable') {
          await save({ ...state, active: false });
          error = undefined;
          waiting = false;
        }
        if (state.active && ['enable', 'sync'].includes(action)) return await sync(input);
        return status();
      } catch (cause) {
        error = cause.code ? 'Could not access iCloud Drive. Pocket Pet will keep your changes on this Mac and retry.'
          : cause.message || 'Could not sync with iCloud Drive.';
        return status();
      }
    });
    queue = operation.catch(() => {});
    return operation;
  }

  return { run };
}

module.exports = { createICloudSync, readDocuments };
