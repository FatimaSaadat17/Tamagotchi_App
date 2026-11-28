const assert = require('node:assert/strict');
const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { get } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createCalendarConnections } = require('../desktop/calendar-connections.cjs');
const { readCalendarConfig } = require('../desktop/calendar-config.cjs');

function callback(redirect, state, fields) {
  const url = new URL(redirect);
  url.search = new URLSearchParams({ state, ...fields });
  return new Promise((resolve, reject) => {
    get({ hostname: '127.0.0.1', port: url.port, path: url.pathname + url.search, headers: { Host: url.host } },
      (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
}

test('loads desktop registrations from private configuration with environment overrides', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'pocket-calendar-config-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, '.env');
  const installed = path.join(directory, 'calendar.env');
  await writeFile(project, 'POCKET_PET_GOOGLE_CLIENT_ID=project.apps.googleusercontent.com\nPOCKET_PET_GOOGLE_CLIENT_SECRET=desktop-secret\n');
  await writeFile(installed, 'POCKET_PET_GOOGLE_CLIENT_ID=installed.apps.googleusercontent.com\nPOCKET_PET_OUTLOOK_CLIENT_ID=someone@example.com\n');
  assert.deepEqual(readCalendarConfig([project, installed], {}), {
    google: { clientId: 'installed.apps.googleusercontent.com', clientSecret: 'desktop-secret' }, outlook: null,
  });
  assert.deepEqual(readCalendarConfig([project, installed], {
    POCKET_PET_GOOGLE_CLIENT_ID: 'environment.apps.googleusercontent.com',
    POCKET_PET_OUTLOOK_CLIENT_ID: '12345678-1234-4234-8234-123456789abc',
  }), {
    google: { clientId: 'environment.apps.googleusercontent.com', clientSecret: 'desktop-secret' },
    outlook: { clientId: '12345678-1234-4234-8234-123456789abc' },
  });
});

test('connects both read-only providers, follows calendar pages, refreshes, and restores the encrypted cache', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'pocket-calendar-test-'));
  const file = path.join(directory, 'calendars.enc');
  const key = randomBytes(32);
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    async encryptStringAsync(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(value), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    async decryptStringAsync(value) {
      const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      cipher.setAuthTag(value.subarray(12, 28));
      return { result: Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString() };
    },
  };
  const authorization = new Map();
  let copied;
  const refreshes = new Map();
  let retryGoogle = false;
  let revoked = false;
  let secondSync = false;
  let invalidNextPage = false;
  t.mock.method(global, 'fetch', async (href, options) => {
    const url = new URL(href);
    if (url.pathname.endsWith('/token')) {
      const form = options.body;
      const provider = url.hostname === 'oauth2.googleapis.com' ? 'google' : 'outlook';
      if (provider === 'google') assert.equal(form.get('client_secret'), 'test-desktop-secret');
      else assert(!form.has('client_secret'));
      if (form.get('grant_type') === 'authorization_code') {
        const auth = authorization.get(provider);
        assert.equal(form.get('redirect_uri'), auth.searchParams.get('redirect_uri'));
        assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), auth.searchParams.get('code_challenge'));
      } else {
        const previous = refreshes.get(provider) ?? 0;
        assert.equal(form.get('refresh_token'), provider + '-refresh-' + previous);
        if (provider === 'google' && revoked) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        refreshes.set(provider, previous + 1);
      }
      return Response.json({ access_token: provider + '-access', refresh_token: provider + '-refresh-' + (refreshes.get(provider) ?? 0),
        expires_in: 3600 });
    }
    assert.equal(options.method, undefined, 'Only reads from calendar and profile APIs');
    if (url.pathname.endsWith('/userinfo')) return Response.json({
      sub: 'google-user', email: 'google@example.com', email_verified: true,
    });
    if (url.pathname.endsWith('/me')) return Response.json({ id: 'outlook-user', mail: 'outlook@example.com' });
    if (url.pathname.endsWith('/calendarList')) {
      if (retryGoogle) {
        retryGoogle = false;
        return Response.json({}, { status: 401 });
      }
      return url.searchParams.has('pageToken')
        ? Response.json({ items: [{ id: 'classes', summary: 'Classes' }] })
        : Response.json({ items: [{ id: 'primary', summary: 'Personal' }], nextPageToken: 'classes-page' });
    }
    if (url.pathname.endsWith('/me/calendars')) return Response.json({ value: [{ id: 'work', name: 'University' }, { id: 'removed', name: 'Removed' }] });
    if (url.pathname.endsWith('/events')) {
      assert.equal(options.headers.Authorization, 'Bearer google-access');
      assert.equal(url.searchParams.get('singleEvents'), 'true');
      if (secondSync) return Response.json({ items: [] });
      if (url.pathname.includes('/classes/')) return Response.json({ items: [
        { id: 'secondary', summary: 'Google class', start: { dateTime: '2026-11-29T10:00:00+04:00' },
          end: { dateTime: '2026-11-29T11:00:00+04:00' } },
      ] });
      if (!url.searchParams.has('pageToken')) return Response.json({
        items: [{ id: 'repeat', summary: 'Google meeting', recurringEventId: 'series', description: '<b>Bring a draft</b>',
          location: 'Room 3', start: { dateTime: '2026-11-28T10:00:00+04:00' },
          end: { dateTime: '2026-11-28T11:00:00+04:00' } }], nextPageToken: 'two',
      });
      return Response.json({ items: [
        { id: 'holiday', summary: 'Google holiday', start: { date: '2026-11-28' }, end: { date: '2026-11-30' }, transparency: 'transparent' },
        { id: 'deleted', status: 'cancelled' },
      ] });
    }
    if (url.pathname.endsWith('/calendarView')) {
      assert.equal(options.headers.Authorization, 'Bearer outlook-access');
      if (url.pathname.includes('/removed/')) return Response.json({}, { status: 403 });
      if (url.searchParams.has('$skiptoken')) return Response.json({ value: [] });
      assert(url.searchParams.has('startDateTime'));
      assert.match(options.headers.Prefer, /outlook\.timezone="UTC"/);
      assert(url.searchParams.get('$select').includes('body'));
      return Response.json({
        value: [
          { id: 'appointment', subject: 'Outlook meeting', location: { displayName: 'University library' },
            body: { contentType: 'text', content: 'Read chapters 1 and 2' }, type: 'exception',
            start: { dateTime: '2026-11-28T06:00:00.0000000' }, end: { dateTime: '2026-11-28T07:00:00.0000000' }, showAs: 'busy' },
          { id: 'reading-week', subject: 'Reading week', isAllDay: true, originalStartTimeZone: 'Arabian Standard Time',
            start: { dateTime: '2026-11-28T20:00:00' }, end: { dateTime: '2026-11-30T20:00:00' } },
        ],
        '@odata.nextLink': invalidNextPage ? 'https://example.invalid/sink' :
          'https://graph.microsoft.com/v1.0/me/calendars/work/calendarView?$skiptoken=two',
      });
    }
    assert.fail('Unexpected provider URL ' + href);
  });
  const config = readCalendarConfig([], {
    POCKET_PET_GOOGLE_CLIENT_ID: 'test-google.apps.googleusercontent.com',
    POCKET_PET_GOOGLE_CLIENT_SECRET: 'test-desktop-secret',
    POCKET_PET_OUTLOOK_CLIENT_ID: '12345678-1234-4234-8234-123456789abc',
  });
  const options = { file, storage, config, copyText: (value) => { copied = value; }, openExternal: async (href) => {
    const url = new URL(href);
    const provider = url.hostname === 'accounts.google.com' ? 'google' : 'outlook';
    authorization.set(provider, url);
    const redirect = url.searchParams.get('redirect_uri');
    const scope = url.searchParams.get('scope');
    assert.doesNotMatch(scope, /ReadWrite|Mail\.Send|gmail\.send/);
    if (provider === 'outlook') {
      assert.match(scope, /Calendars\.Read\b/);
      assert.match(scope, /offline_access/);
      assert.match(redirect, /^http:\/\/localhost:\d+\/oauth\/callback$/);
      assert(url.pathname.startsWith('/common/'));
      throw new Error('Default browser unavailable');
    }
    assert.match(scope, /calendar\.events\.readonly/);
    assert.match(scope, /calendar\.calendarlist\.readonly/);
    assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(await callback(redirect, 'wrong-state', { code: 'ignored' }), 404);
    assert.equal(await callback(redirect, url.searchParams.get('state'), { code: 'test-code' }), 200);
  } };
  let calendar = createCalendarConnections(options);
  t.after(async () => {
    calendar.stop();
    await rm(directory, { recursive: true, force: true });
  });
  assert.deepEqual((await calendar.list()).configured, ['google', 'outlook']);
  await calendar.connect('google');
  const outlook = calendar.connect('outlook');
  for (let i = 0; i < 100 && !calendar.signInStatus()?.browserError; i++) await delay(5);
  assert.equal(calendar.signInStatus()?.browserError, true);
  calendar.copySignIn();
  assert.equal(copied, authorization.get('outlook').href);
  const link = new URL(copied);
  assert.equal(await callback(link.searchParams.get('redirect_uri'), link.searchParams.get('state'), { code: 'test-code' }), 200);
  await outlook;
  assert.equal(calendar.signInStatus(), null);
  assert.equal(refreshes.size, 0);
  let { accounts } = await calendar.list();
  assert.deepEqual(accounts.map(({ events }) => events.map(({ title }) => title)),
    [['Google holiday', 'Google meeting', 'Google class'], ['Outlook meeting', 'Reading week']]);
  assert.equal(accounts[0].events[0].blocksTime, false);
  const googleMeeting = accounts[0].events[1];
  assert.equal(googleMeeting.start, '2026-11-28T10:00:00+04:00');
  assert.equal(googleMeeting.recurring, true);
  assert.equal(googleMeeting.location, 'Room 3');
  assert.equal(googleMeeting.description, '<b>Bring a draft</b>');
  assert.match(accounts[1].events[0].start, /Z$/);
  assert.equal(accounts[1].events[0].description, 'Read chapters 1 and 2');
  assert.equal(accounts[1].events[0].location, 'University library');
  assert.equal(accounts[1].events[0].recurring, true);
  assert.equal(accounts[1].events[1].start, '2026-11-29');
  assert.equal(accounts[1].events[1].end, '2026-12-01');
  assert.match(accounts[1].error, /1 calendar was unavailable/);
  assert(!JSON.stringify(accounts).includes('-refresh'));
  const encrypted = await readFile(file);
  assert(!encrypted.includes(Buffer.from('Google meeting')));
  const { result } = await storage.decryptStringAsync(encrypted);
  assert(!result.includes('test-desktop-secret'));
  assert(!result.includes('-access'));

  invalidNextPage = true;
  await calendar.sync('outlook');
  ({ accounts } = await calendar.list());
  assert.equal(accounts[1].events[0].title, 'Outlook meeting');
  assert.match(accounts[1].error, /invalid calendar page/);

  retryGoogle = true;
  await calendar.sync('google');
  assert.equal(refreshes.get('google'), 1);
  assert.equal((await calendar.list()).accounts[0].events.length, 3);
  retryGoogle = true;
  revoked = true;
  await calendar.sync('google');
  assert.match((await calendar.list()).accounts[0].error, /expired/);
  assert.equal((await calendar.list()).accounts[0].events.length, 3);
  revoked = false;
  secondSync = true;
  await calendar.sync('google');
  assert.deepEqual((await calendar.list()).accounts[0].events, []);
  await calendar.disconnect('google');
  calendar.stop();
  calendar = createCalendarConnections(options);
  assert.deepEqual((await calendar.list()).accounts.map(({ email }) => email), ['outlook@example.com']);
});
