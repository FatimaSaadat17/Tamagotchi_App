const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { createMacCalendar } = require('../desktop/mac-calendar.cjs');

test('reads only selected Mac calendars, restores the selection, and stops importing after disconnect', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pocket-pet-calendar-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calendars = [
    { id: 'work', name: 'Meetings', accountId: 'exchange', account: 'Exchange' },
    { id: 'personal', name: 'Family', accountId: 'google', account: 'Google' },
  ];
  const fixture = { id: 'meeting'.repeat(40), title: 'Review '.repeat(30), start: '2026-12-01T09:00:00Z', end: '2026-12-01T10:00:00Z' };
  const queries = [];
  let denied = false;
  let finishRead;
  const options = {
    file: join(directory, 'settings', 'mac-calendars.json'),
    load: async (_, args) => {
      if (args[0] === 'calendars') return { stdout: JSON.stringify(calendars) };
      queries.push(args);
      if (finishRead) await finishRead.promise;
      return { stdout: JSON.stringify(denied ? { error: 'Calendar access is off.' } : [fixture]) };
    },
  };
  const windows = [{ start: '2026-11-01', end: '2027-02-28' }, { start: '2026-12-01', end: '2027-01-01' }];
  const app = createMacCalendar(options);
  assert.deepEqual(await app.events({ windows }), { count: 0, events: [] });
  assert.deepEqual(await app.choices(), { selected: [], calendars });
  assert.equal(queries.length, 0);

  await app.select(['work']);
  const imported = await app.events({ windows });
  assert.equal(imported.count, 1);
  assert.equal(imported.events.length, 1);
  assert.equal(imported.events[0].title.length, 120);
  assert.match(imported.events[0].id, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(queries, windows.map(({ start, end }) => ['events', start, end, 'work']));
  await app.events({ windows });
  assert.equal(queries.length, 2);

  const restarted = createMacCalendar(options);
  assert.deepEqual(await restarted.choices(), { selected: ['work'], calendars });
  denied = true;
  assert.deepEqual(await restarted.events({ windows }), { count: 1, events: [], error: 'Calendar access is off.' });
  denied = false;
  finishRead = Promise.withResolvers();
  const reading = restarted.events({ windows, force: true });
  await new Promise(setImmediate);
  await restarted.select([]);
  finishRead.resolve();
  assert.deepEqual(await reading, { count: 0, events: [] });
  assert.deepEqual(await createMacCalendar(options).events({ windows }), { count: 0, events: [] });
});
