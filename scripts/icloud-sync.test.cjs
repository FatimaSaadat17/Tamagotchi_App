const assert = require('node:assert/strict');
const { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { createICloudSync } = require('../desktop/icloud-sync.cjs');
const { applyValues, changedValues } = require('../desktop/sync-data.mjs');

const day = '2026-11-29';
const task = (id, title) => ({ id, title, date: day, priority: 'High', importance: 'Important', minutes: 25, sessions: 0, done: false });
const starter = {
  tasks: [task('sample', 'Example')], events: [], goals: [], chat: [], entries: {}, plans: {},
  pet: { food: 3, health: 5, happiness: 4, apples: 1 }, hours: { start: '08:00', end: '18:00' }, focusMinutes: 25, rollover: true,
};

test('two Macs import existing data and merge offline edits, settings, chat, and deletions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pocket-icloud-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const drive = join(root, 'Drive');
  await mkdir(drive);
  const folder = join(drive, 'Pocket Pet', 'Sync v1');
  let time = 1000;
  const device = (name) => createICloudSync({ drive, file: join(root, name, 'settings.json'), now: () => time++ });
  const exchange = (mac, snapshot = starter, base = null, action = 'sync') => mac.run(action, { snapshot, base, starter });
  const first = device('first');
  let second = device('second');
  const userTask = task('mine', 'My task');
  const initial = { ...starter, tasks: [userTask], focusMinutes: 40, outlookToken: 'test-credential' };

  const before = await exchange(first);
  assert.equal(before.active, false);
  const a = await exchange(first, initial, null, 'enable');
  assert.deepEqual(a.snapshot.tasks, [userTask]);
  const [published] = await readdir(folder);
  assert(!(await readFile(join(folder, published), 'utf8')).includes('test-credential'));

  const placeholder = join(folder, '.' + published + '.icloud');
  await rename(join(folder, published), placeholder);
  const waiting = await exchange(second, starter, null, 'enable');
  assert.equal(waiting.waiting, true);
  assert.equal(waiting.snapshot, undefined);
  await rename(placeholder, join(folder, published));
  const b = await exchange(second);
  assert.deepEqual(b.snapshot.tasks, [userTask]);
  assert.equal(b.snapshot.focusMinutes, 40);
  assert.equal((await readdir(folder)).length, 1, 'a fresh Mac must not publish sample data');

  await rename(folder, folder + '.offline');
  const offline = await exchange(first, { ...a.snapshot, tasks: [] }, a.base);
  assert.match(offline.error, /keep your changes/);
  await rename(folder + '.offline', folder);

  const entry = { title: 'My diary', body: 'Offline edit', mood: 'Good' };
  const message = { id: 'chat-1', role: 'USER', content: 'Hello Pochita', sentAt: '2026-11-29T15:00:00Z' };
  const changedOnSecond = { ...b.snapshot, entries: { [day]: entry }, chat: [message] };
  const b2 = await exchange(second, changedOnSecond, b.base);
  assert.equal(b2.snapshot.chat.length, 1);
  const a2 = await exchange(first, { ...a.snapshot, tasks: [] }, a.base);
  assert.deepEqual(a2.snapshot.tasks, []);
  assert.deepEqual(a2.snapshot.entries[day], entry);
  assert.deepEqual(a2.snapshot.chat, [message]);

  second = device('second');
  const b3 = await exchange(second, changedOnSecond, b.base);
  assert.deepEqual(b3.snapshot.tasks, [], 'a retry from an older base must preserve the deletion');
  assert.deepEqual(b3.snapshot.entries[day], entry);
  assert.equal((await exchange(second, b3.snapshot, b3.base, 'disable')).active, false);
  assert.equal((await exchange(second, { ...b3.snapshot, focusMinutes: 60 }, b3.base)).snapshot, undefined);
  assert.equal((await exchange(first, a2.snapshot, a2.base)).snapshot.focusMinutes, 40);
});

test('changes made during a sync round can be applied over an incoming snapshot', () => {
  const before = { ...starter, tasks: [task('old', 'Original')] };
  const incoming = { ...before, tasks: [task('old', 'Updated remotely')] };
  const during = { ...before, tasks: [...before.tasks, task('new', 'Added locally')] };
  assert.deepEqual(applyValues(incoming, changedValues(before, during)).tasks.map(({ title }) => title),
    ['Updated remotely', 'Added locally']);
});
