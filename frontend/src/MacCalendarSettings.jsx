import { useState } from 'react';

export default function MacCalendarSettings({ connection: { api, calendar, refresh } }) {
  const [choices, setChoices] = useState(null);
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const count = calendar.count || 0;

  async function run(method, input) {
    setBusy(method);
    setError('');
    try {
      const result = await api[method](input);
      if (result.error) {
        setError(result.error);
        return;
      }
      if (method === 'choices') {
        setChoices(result.data.calendars);
        const available = new Set(result.data.calendars.map(({ id }) => id));
        setSelected(result.data.selected.filter((id) => available.has(id)));
      }
      if (method === 'select') {
        setChoices(null);
        await refresh(true);
      }
    } catch {
      setError('Could not complete the Mac calendar action.');
    } finally {
      setBusy('');
    }
  }

  async function sync() {
    setBusy('sync');
    setError('');
    await refresh(true);
    setBusy('');
  }

  return <section className="calendar-account">
    <button type="button" className="yellow" disabled={Boolean(busy)} onClick={() => void run('openAccounts')}>
      Sign in to Google or Outlook
    </button>
    <small>In Internet Accounts, add Google or Microsoft Exchange and turn on Calendars. Then return here to choose what Pocket Pet can show.</small>
    <div className="calendar-buttons">
      <button type="button" disabled={Boolean(busy)} onClick={() => void run('choices')}>
        {busy === 'choices' ? 'Opening calendars…' : count ? 'Change calendars' : 'Choose calendars'}
      </button>
      {count > 0 && <>
        <button type="button" disabled={Boolean(busy)} onClick={() => void sync()}>{busy === 'sync' ? 'Syncing…' : 'Sync now'}</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => void run('select', [])}>Disconnect</button>
      </>}
    </div>
    {count > 0 && !calendar.error && <small role="status">{count} {count === 1 ? 'calendar' : 'calendars'} connected</small>}
    {choices?.length === 0 && <small role="status">No calendars found. Check that Calendars is enabled for your account and your events appear in the Mac Calendar app.</small>}
    {choices?.length > 0 && <form className="calendar-fields" onSubmit={(event) => {
      event.preventDefault();
      void run('select', selected);
    }}>
      {[...Map.groupBy(choices, (choice) => choice.accountId)].map(([id, account]) => {
        const ids = account.map((choice) => choice.id);
        return <fieldset className="calendar-choices" key={id} disabled={Boolean(busy)}>
          <legend>{account[0].account}</legend>
          <button type="button" onClick={() => setSelected((current) => [...new Set([...current, ...ids])])}>Select all</button>
          {account.map((choice) => <label key={choice.id}>
            <input type="checkbox" checked={selected.includes(choice.id)} onChange={(event) => {
              const checked = event.target.checked;
              setSelected((current) => checked ? [...current, choice.id] : current.filter((id) => id !== choice.id));
            }} />
            {choice.name}
          </label>)}
        </fieldset>;
      })}
      <div className="calendar-buttons">
        <button type="submit" className="yellow" disabled={Boolean(busy) || !selected.length}>Show selected calendars</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => setChoices(null)}>Cancel</button>
      </div>
    </form>}
    {(error || calendar.error) && <>
      <small role="alert">{error || calendar.error}</small>
      <button type="button" disabled={Boolean(busy)} onClick={() => void run('openPrivacy')}>Open Calendar privacy settings</button>
    </>}
  </section>;
}
