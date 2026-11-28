const { randomUUID } = require('node:crypto');
const { mkdir, readFile, rename, rm, writeFile } = require('node:fs/promises');
const { dirname } = require('node:path');
const { providers, connectAccount, refreshAccount, listEvents } = require('./calendar-provider.cjs');

function createCalendarConnections({ file, storage, openExternal, copyText, config = {}, configError }) {
  let accounts = {};
  let transaction = Promise.resolve();
  let connecting;
  let stopped = false;
  const pending = new Map();
  const errors = new Map();
  const access = new Map();

  async function requireEncryption() {
    if (!await storage.isAsyncEncryptionAvailable() ||
        (process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('Unlock your system keychain or secret store before connecting calendars.');
    }
  }

  const ready = (async () => {
    const bytes = await readFile(file).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!bytes) return;
    await requireEncryption();
    try {
      accounts = JSON.parse((await storage.decryptStringAsync(bytes)).result);
    } catch {
      throw new Error('Could not unlock connected calendars. Check your keychain and reopen Pocket Pet.');
    }
  })();
  void ready.catch(() => {});

  function change(update) {
    const operation = transaction.then(async () => {
      await ready;
      const next = structuredClone(accounts);
      if (update(next) === false || stopped) return;
      await requireEncryption();
      const content = await storage.encryptStringAsync(JSON.stringify(next));
      await mkdir(dirname(file), { recursive: true });
      const temporary = file + '.' + randomUUID();
      try {
        await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
      accounts = next;
    });
    transaction = operation.catch(() => {});
    return operation;
  }

  async function list() {
    await ready;
    return {
      configured: Object.keys(providers).filter((provider) => config[provider]),
      configError,
      accounts: Object.entries(accounts).map(([provider, { email, events, syncedAt }]) => ({
        provider, email, events, syncedAt, error: errors.get(provider)?.message, syncing: pending.has(provider),
      })),
    };
  }

  function validateProvider(provider) {
    if (!Object.hasOwn(providers, provider)) throw new Error('Choose Google Calendar or Outlook.');
  }

  function signInStatus() {
    if (!connecting) return null;
    return { browserReady: Boolean(connecting.url), browserError: connecting.browserError, finishing: connecting.finishing };
  }

  async function openSignIn() {
    const attempt = connecting;
    if (!attempt?.url) throw new Error('Start sign-in to get a browser link.');
    try {
      await openExternal(attempt.url);
      attempt.browserError = false;
    } catch {
      attempt.browserError = true;
    }
  }

  function copySignIn() {
    if (!connecting?.url) throw new Error('Start sign-in to get a browser link.');
    copyText(connecting.url);
  }

  function rememberAccess(provider, connectionId, tokens) {
    const seconds = Number(tokens.expires_in);
    const expiresAt = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 0) * 1000;
    access.set(provider, { connectionId, token: tokens.access_token, expiresAt });
  }

  async function connect(provider) {
    await ready;
    validateProvider(provider);
    const registration = config[provider];
    if (!registration) throw new Error(configError || 'Set up this provider in the calendar environment file, then restart Pocket Pet. See the calendar setup in the README.');
    if (connecting) throw new Error('Finish or cancel the current sign-in first.');
    const controller = new AbortController();
    const attempt = { controller, url: null, browserError: false, finishing: false };
    connecting = attempt;
    try {
      const { identity, email, tokens } = await connectAccount(provider, registration, (url) => {
        attempt.url = url;
        attempt.finishing = url === null;
        if (url) void openSignIn();
      }, controller.signal);
      const connectionId = randomUUID();
      await change((next) => {
        controller.signal.throwIfAborted();
        const previous = next[provider]?.identity === identity ? next[provider] : null;
        next[provider] = { identity, email, clientId: registration.clientId, refreshToken: tokens.refresh_token,
          connectionId, events: previous?.events ?? [],
          syncedAt: previous?.syncedAt ?? null };
      });
      if (stopped) return;
      pending.get(provider)?.controller.abort();
      rememberAccess(provider, connectionId, tokens);
    } finally {
      connecting = null;
    }
    await sync(provider);
  }

  async function disconnect(provider) {
    validateProvider(provider);
    const current = pending.get(provider);
    await change((next) => { delete next[provider]; });
    current?.controller.abort();
    access.delete(provider);
    errors.delete(provider);
  }

  async function sync(provider, background = false) {
    await ready;
    if (stopped) return;
    validateProvider(provider);
    const account = accounts[provider];
    if (!account) return;
    const current = pending.get(provider);
    if (current?.connectionId === account.connectionId) return current.operation;
    if (background && ['reconnect', 'configuration', 'consent', 'forbidden'].includes(errors.get(provider)?.code)) return;
    errors.delete(provider);
    const controller = new AbortController();
    const { signal } = controller;

    async function updateAccess(registration) {
      signal.throwIfAborted();
      const refreshToken = accounts[provider]?.refreshToken;
      const tokens = await refreshAccount(provider, registration, refreshToken, signal);
      signal.throwIfAborted();
      if (tokens.refresh_token && tokens.refresh_token !== refreshToken) {
        await change((next) => {
          if (signal.aborted || next[provider]?.connectionId !== account.connectionId) return false;
          next[provider].refreshToken = tokens.refresh_token;
          delete next[provider].clientSecret;
        });
      }
      if (accounts[provider]?.connectionId === account.connectionId) rememberAccess(provider, account.connectionId, tokens);
      return tokens.access_token;
    }

    async function pull() {
      try {
        const registration = config[provider];
        if (!registration || registration.clientId !== account.clientId) {
          errors.set(provider, { code: 'configuration',
            message: 'Set up this provider in the calendar environment file and reconnect the account.' });
          return;
        }
        const cached = access.get(provider);
        const valid = cached?.connectionId === account.connectionId && cached.expiresAt > Date.now() + 60000;
        const bearer = valid ? cached.token : await updateAccess(registration);
        signal.throwIfAborted();
        const from = new Date();
        from.setHours(0, 0, 0, 0);
        from.setDate(from.getDate() - 30);
        const to = new Date(from);
        to.setDate(to.getDate() + 121);
        const readEvents = (token) => listEvents(provider, token, from.toISOString(), to.toISOString(), signal);
        const { events, skipped } = await readEvents(bearer).catch(async (error) => {
          if (error.code !== 'unauthorized') throw error;
          return readEvents(await updateAccess(registration));
        });
        await change((next) => {
          if (signal.aborted || next[provider]?.connectionId !== account.connectionId) return false;
          next[provider].events = events;
          next[provider].syncedAt = Date.now();
          delete next[provider].clientSecret;
        });
        if (skipped && accounts[provider]?.connectionId === account.connectionId) {
          errors.set(provider, { message: skipped + (skipped === 1 ? ' calendar was' : ' calendars were') + ' unavailable to this account.' });
        }
      } catch (error) {
        if (!signal.aborted && accounts[provider]?.connectionId === account.connectionId) {
          const code = error.code === 'unauthorized' ? 'reconnect' : error.code;
          errors.set(provider, { code, message: error.message || 'Calendar sync failed.' });
        }
      }
    }

    const operation = pull().finally(() => {
      if (pending.get(provider)?.operation === operation) pending.delete(provider);
    });
    pending.set(provider, { connectionId: account.connectionId, operation, controller });
    return operation;
  }

  async function check() {
    await ready;
    await Promise.all(Object.keys(accounts).map((provider) => sync(provider, true)));
  }

  const backgroundSync = () => void check().catch(() => {});
  const timer = setInterval(backgroundSync, 10 * 60 * 1000);
  timer.unref();
  backgroundSync();
  return {
    list, connect, disconnect, sync, backgroundSync, signInStatus, openSignIn, copySignIn,
    cancelConnect() { connecting?.controller.abort(); },
    stop() {
      stopped = true;
      connecting?.controller.abort();
      for (const current of pending.values()) current.controller.abort();
      access.clear();
      clearInterval(timer);
    },
  };
}

module.exports = { createCalendarConnections };
