const { createHash, randomBytes } = require('node:crypto');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { supplemental } = require('cldr-core/supplemental/windowsZones.json');

const windowsTimeZones = new Map(supplemental.windowsZones.mapTimezones
  .map(({ mapZone }) => mapZone)
  .filter((zone) => zone._territory === '001')
  .map((zone) => [zone._other, zone._type]));

const providers = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    profile: 'https://openidconnect.googleapis.com/v1/userinfo',
    calendars: 'https://www.googleapis.com/calendar/v3/users/me/calendarList',
    events: (id) => 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(id) + '/events',
    scope: 'openid email https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    host: '127.0.0.1',
    callbackPath: '',
  },
  outlook: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    profile: 'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName',
    calendars: 'https://graph.microsoft.com/v1.0/me/calendars',
    events: (id) => 'https://graph.microsoft.com/v1.0/me/calendars/' + encodeURIComponent(id) + '/calendarView',
    scope: 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Calendars.Read',
    host: 'localhost',
    callbackPath: '/oauth/callback',
  },
};

class CalendarError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function authorizationError(code, description = '') {
  if (code === 'admin_consent_required' || code === 'consent_required' || /AADSTS(?:90094|65001|900941)\b/.test(description)) {
    return new CalendarError('Microsoft requires your organization to approve Pocket Pet. Ask your Microsoft 365 administrator to grant access, then reconnect.', 'consent');
  }
  if (/AADSTS(?:50105|53003|50020)\b/.test(description)) {
    return new CalendarError('Microsoft blocked this account under its organization policy. Try the correct account or contact your Microsoft 365 administrator.', 'consent');
  }
  if (code === 'invalid_client' || code === 'unauthorized_client' || /AADSTS(?:50011|700016)\b/.test(description)) {
    return new CalendarError('The provider rejected the app registration. Check the client ID, desktop app type, and redirect URI.', 'configuration');
  }
  return new CalendarError('Calendar access was declined or expired. Sign in and allow calendar access to reconnect.', 'reconnect');
}

function isAddress(text) {
  return typeof text === 'string' && text.length <= 254 &&
    /^[\w!#$%&'*+\-/=?^\x60{|}~.]+@[\w-]+(?:\.[\w-]+)+$/.test(text);
}

async function request(url, options = {}) {
  try {
    return await fetch(url, { ...options, redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(25000), ...(options.signal ? [options.signal] : [])]) });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new CalendarError('Could not reach the calendar provider. Check your connection and try again.', 'network');
  }
}

function authorizationCode(provider, config, onSignInUrl, signal) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
  const callbackPath = provider.callbackPath || '/';

  return new Promise((resolve, reject) => {
    let redirect;
    const server = createServer({ requestTimeout: 10000 }, (req, res) => {
      if (!redirect || req.method !== 'GET' || !req.url?.startsWith(callbackPath + '?')) {
        res.writeHead(404).end();
        return;
      }
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.searchParams.get('state') !== state || req.headers.host !== new URL(redirect).host) {
        res.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(code ? 'Return to Pocket Pet to finish connecting your account.' : 'Return to Pocket Pet to see the sign-in result.');
      onSignInUrl(null);
      finish(code ? null : authorizationError(url.searchParams.get('error'), url.searchParams.get('error_description') ?? ''), code);
    });
    function cancel() {
      finish(new Error(signal.aborted ? 'Sign-in cancelled.' : 'Sign-in expired. Try connecting again.'));
    }
    function finish(error, code) {
      deadline.removeEventListener('abort', cancel);
      const successfulRedirect = redirect;
      redirect = null;
      server.close();
      if (error) reject(error);
      else resolve({ code, verifier, redirect: successfulRedirect });
    }

    deadline.addEventListener('abort', cancel, { once: true });
    if (deadline.aborted) { cancel(); return; }
    server.listen(0, '127.0.0.1');
    void once(server, 'listening').then(() => {
      if (deadline.aborted) return;
      redirect = 'http://' + provider.host + ':' + server.address().port + provider.callbackPath;
      const url = new URL(provider.authorize);
      url.search = new URLSearchParams({
        client_id: config.clientId, response_type: 'code', redirect_uri: redirect,
        scope: provider.scope, state, code_challenge: challenge, code_challenge_method: 'S256',
        ...(provider === providers.google ? { access_type: 'offline', prompt: 'consent select_account' } : { prompt: 'select_account' }),
      });
      onSignInUrl(url.href);
    }).catch(() => finish(new Error('Could not start the local sign-in callback.')));
  });
}

async function token(provider, config, params, signal) {
  const body = new URLSearchParams({ client_id: config.clientId, ...params });
  if (provider === providers.google) body.set('client_secret', config.clientSecret);
  const response = await request(provider.token, { method: 'POST', body, signal });
  const tokens = await response.json().catch(() => ({}));
  if (response.status === 429 || response.status >= 500) {
    throw new CalendarError('The calendar provider is temporarily unavailable. Try Sync now in a few minutes.', 'network');
  }
  if (!response.ok) throw authorizationError(tokens.error, tokens.error_description);
  if (!tokens.access_token) throw new Error('The provider did not return an access token.');
  return tokens;
}

async function connectAccount(kind, config, onSignInUrl, signal) {
  const provider = providers[kind];
  const { code, verifier, redirect } = await authorizationCode(provider, config, onSignInUrl, signal);
  const tokens = await token(provider, config, {
    grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect,
  }, signal);
  if (!tokens.refresh_token) throw new Error('The provider did not grant offline access. Reconnect and approve the requested permissions.');

  const response = await request(provider.profile, { headers: { Authorization: 'Bearer ' + tokens.access_token }, signal });
  if (!response.ok) throw apiError(response.status);
  const profile = await response.json();
  const email = kind === 'google' ? profile.email : profile.mail || profile.userPrincipalName;
  const identity = kind === 'google' ? profile.sub : profile.id;
  if (typeof identity !== 'string' || !isAddress(email) || (kind === 'google' && profile.email_verified !== true)) {
    throw new Error('The signed-in account does not have a verified mail address.');
  }
  return { identity, email, tokens };
}

function refreshAccount(kind, config, refreshToken, signal) {
  return token(providers[kind], config, { grant_type: 'refresh_token', refresh_token: refreshToken }, signal);
}

function graphDate(value) {
  if (typeof value !== 'string') return null;
  return /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : value + 'Z';
}

function allDayGraphDate(instant, zone) {
  if (/T00:00:00(?:\.0+)?Z$/i.test(instant) || !zone) return instant.slice(0, 10);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: windowsTimeZones.get(zone) ?? zone,
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(instant));
  } catch {
    return instant.slice(0, 10);
  }
}

const boundedText = (value, maxLength) => typeof value === 'string' ? value.trim().slice(0, maxLength).toWellFormed() : '';

function normalizeEvent(kind, calendar, event) {
  if (typeof event.id !== 'string' || event.status === 'cancelled' || event.isCancelled ||
    event.responseStatus?.response === 'declined' ||
    event.attendees?.some((attendee) => attendee.self && attendee.responseStatus === 'declined')) return null;
  const google = kind === 'google';
  const allDay = google ? Boolean(event.start?.date) : event.isAllDay === true;
  let start = google ? event.start?.date ?? event.start?.dateTime : graphDate(event.start?.dateTime);
  let end = google ? event.end?.date ?? event.end?.dateTime : graphDate(event.end?.dateTime);
  if (typeof start !== 'string' || typeof end !== 'string' ||
      !Number.isFinite(Date.parse(start)) || !(Date.parse(end) > Date.parse(start))) return null;
  if (!google && allDay) {
    start = allDayGraphDate(start, event.originalStartTimeZone);
    end = allDayGraphDate(end, event.originalEndTimeZone ?? event.originalStartTimeZone);
  }
  return {
    id: createHash('sha256').update(JSON.stringify([calendar.id, event.id])).digest('base64url'),
    title: boundedText(google ? event.summary : event.subject, 1000) || 'Untitled event',
    calendarName: boundedText(google ? calendar.summaryOverride || calendar.summary : calendar.name, 200),
    location: boundedText(google ? event.location : event.location?.displayName, 1000),
    description: boundedText(google ? event.description : event.body?.content, 50000),
    descriptionFormat: google || event.body?.contentType?.toLowerCase() === 'html' ? 'html' : 'text',
    recurring: google ? Boolean(event.recurringEventId) : event.type === 'occurrence' || event.type === 'exception',
    start, end, allDay,
    blocksTime: google ? event.transparency !== 'transparent' : event.showAs !== 'free',
  };
}

function apiError(status) {
  if (status === 401) return new CalendarError('Your calendar session expired. Reconnect your account.', 'unauthorized');
  if (status === 403) return new CalendarError('Calendar access was denied. Reconnect and approve calendar permissions, or contact your account administrator.', 'forbidden');
  if (status === 404) return new CalendarError('This calendar is no longer available.', 'missing');
  if (status === 429 || status >= 500) return new CalendarError('The calendar provider is temporarily unavailable. Try Sync now in a few minutes.', 'network');
  return new CalendarError('Calendar access failed (HTTP ' + status + '). Check your account settings.', 'api');
}

async function listPages(kind, endpoint, headers, signal) {
  const google = kind === 'google';
  let next = endpoint;
  const items = [];
  const visited = new Set();
  while (next) {
    if (next.origin !== endpoint.origin || next.username || next.password || visited.has(next.href)) {
      throw new Error('The provider returned an invalid calendar page.');
    }
    visited.add(next.href);
    const response = await request(next.href, { headers, signal });
    if (!response.ok) throw apiError(response.status);
    const page = await response.json();
    items.push(...(google ? page.items ?? [] : page.value ?? []));
    next = null;
    if (google && page.nextPageToken) {
      next = new URL(endpoint);
      next.searchParams.set('pageToken', page.nextPageToken);
    } else if (!google && page['@odata.nextLink']) {
      next = new URL(page['@odata.nextLink']);
    }
  }
  return items;
}

async function listEvents(kind, accessToken, from, to, signal) {
  const provider = providers[kind];
  const google = kind === 'google';
  const headers = { Authorization: 'Bearer ' + accessToken };
  const calendarsUrl = new URL(provider.calendars);
  calendarsUrl.search = new URLSearchParams(google
    ? { fields: 'nextPageToken,items(id,summary,summaryOverride,accessRole,deleted)', minAccessRole: 'reader' }
    : { $select: 'id,name', $top: '100' });
  const calendars = (await listPages(kind, calendarsUrl, headers, signal))
    .filter((calendar) => typeof calendar.id === 'string' && calendar.id && !calendar.deleted);
  const events = new Map();
  const unavailable = [];
  async function fetchCalendar(calendar) {
    const endpoint = new URL(provider.events(calendar.id));
    endpoint.search = new URLSearchParams(google ? {
      timeMin: from, timeMax: to, singleEvents: 'true', showDeleted: 'false', maxResults: '250',
      fields: 'nextPageToken,items(id,summary,location,description,start,end,status,transparency,recurringEventId,attendees(self,responseStatus))',
    } : {
      startDateTime: from, endDateTime: to, $top: '100',
      $select: 'id,subject,location,body,start,end,isAllDay,isCancelled,showAs,type,originalStartTimeZone,originalEndTimeZone,responseStatus',
    });
    const eventHeaders = google ? headers : { ...headers, Prefer: 'outlook.timezone="UTC", outlook.body-content-type="text", IdType="ImmutableId"' };
    try {
      for (const raw of await listPages(kind, endpoint, eventHeaders, signal)) {
        const event = normalizeEvent(kind, calendar, raw);
        if (event) events.set(event.id, event);
      }
    } catch (error) {
      if (error.code !== 'forbidden' && error.code !== 'missing') throw error;
      unavailable.push(error);
    }
  }
  for (let index = 0; index < calendars.length; index += 4) {
    await Promise.all(calendars.slice(index, index + 4).map(fetchCalendar));
  }
  if (unavailable.length && unavailable.length === calendars.length) throw unavailable[0];
  const sorted = [...events.values()].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  return { events: sorted, skipped: unavailable.length };
}

module.exports = { providers, connectAccount, refreshAccount, listEvents };
