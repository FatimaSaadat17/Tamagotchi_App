import { useEffect, useState } from 'react';
import { calendarNames } from './calendarConnections';
import MacCalendarSettings from './MacCalendarSettings';

export default function CalendarConnections({ connections: { api, accounts, configured, configError, error, refresh }, macCalendar }) {
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState('');
  const [signIn, setSignIn] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (busy !== 'connect') {
      setSignIn(null);
      return;
    }
    let stopped = false;
    async function update() {
      try {
        const status = await api.signInStatus();
        if (!stopped) setSignIn(status.data);
      } catch {
        if (!stopped) setActionError('Could not check the sign-in link.');
      }
    }
    void update();
    const timer = setInterval(update, 300);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, busy]);

  async function run(method, input) {
    setBusy(method);
    setActionError('');
    setCopied(false);
    try {
      const result = await api[method](input);
      if (result.error) setActionError(result.error);
    } catch {
      setActionError('Could not complete that calendar action.');
    } finally {
      await refresh();
      setBusy('');
    }
  }

  async function signInAction(method) {
    try {
      const result = await api[method]();
      if (result.error) setActionError(result.error);
      else if (method === 'copySignIn') setCopied(true);
    } catch {
      setActionError('Could not complete that browser action.');
    }
  }

  const hasMacCalendar = Boolean(macCalendar.calendar);
  const count = accounts.length + (macCalendar.calendar?.count || 0);
  return <details className="paper calendar-connections">
    <summary>{count ? 'Connected calendars · ' + count : 'Connect Google or Outlook'}</summary>
    {!api ? <p>Open the Pocket Pet desktop app to connect calendars.</p> : <>
      {['google', 'outlook'].map((provider) => {
        const name = calendarNames[provider];
        const account = accounts.find((item) => item.provider === provider);
        return <section className="calendar-account" key={provider}>
          <strong>{name}</strong>
          {account && <small>{account.email}</small>}
          {account?.syncedAt && <small>Synced {new Date(account.syncedAt).toLocaleString()}</small>}
          {account?.error && <small role="alert">{account.error}</small>}
          {configured && !configured.includes(provider) && <small>Setup required. See the calendar section of the README.</small>}
          <div className="calendar-buttons">
            <button type="button" className={account ? undefined : 'yellow'} disabled={Boolean(busy)}
              onClick={() => void run('connect', provider)}>{account ? 'Reconnect' : 'Connect ' + name}</button>
            {account && <>
              <button type="button" disabled={Boolean(busy) || account.syncing} onClick={() => void run('sync', provider)}>
                {account.syncing || busy === 'sync' ? 'Syncing…' : 'Sync now'}</button>
              <button type="button" disabled={Boolean(busy)} onClick={() => void run('disconnect', provider)}>Disconnect</button>
            </>}
          </div>
        </section>;
      })}
      {busy === 'connect' && <div className="calendar-fields">
        <small role="status">{signIn?.finishing ? 'Finishing sign-in…' : signIn?.browserError
          ? 'The browser could not open automatically. Copy the sign-in link and paste it into your browser.'
          : signIn?.browserReady ? 'Finish sign-in in your browser.' : 'Preparing the sign-in link…'}</small>
        <div className="calendar-buttons">
          {signIn?.browserReady && <>
            <button type="button" onClick={() => void signInAction('openSignIn')}>Open browser</button>
            <button type="button" onClick={() => void signInAction('copySignIn')}>{copied ? 'Link copied' : 'Copy sign-in link'}</button>
          </>}
          <button type="button" onClick={() => void signInAction('cancelConnect')}>Cancel sign-in</button>
        </div>
      </div>}
      {(actionError || configError || error) && <small role="alert">{actionError || configError || error}</small>}
    </>}
    {hasMacCalendar && <details className="calendar-advanced">
      <summary>Use calendars already on this Mac</summary>
      <MacCalendarSettings connection={macCalendar} />
    </details>}
  </details>;
}
