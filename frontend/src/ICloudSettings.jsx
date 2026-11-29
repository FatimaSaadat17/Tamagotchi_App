export default function ICloudSettings({ connection: { status, busy, sync } }) {
  if (!status || status.unavailable) return null;

  return <details className="paper icloud-settings">
    <summary>iCloud Sync{status.active && ' · On'}</summary>
    <p>Keep your Pocket Pet data in sync on Macs signed in to the same Apple Account.</p>
    {status.error && <small role="alert">{status.error}</small>}
    {status.waiting && <small role="status">Waiting for iCloud Drive to download your data…</small>}
    {status.completed && status.active && !status.error && !status.waiting &&
      <small>Last checked {new Date(status.completed).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small>}
    <div className="calendar-buttons">
      {status.active ? <>
        <button type="button" className="yellow" disabled={busy} onClick={() => void sync()}>{busy ? 'Checking…' : 'Sync now'}</button>
        <button type="button" disabled={busy} onClick={() => void sync('disable')}>Turn off on this Mac</button>
      </> : <button type="button" className="yellow" disabled={busy} onClick={() => void sync('enable')}>
        {busy ? 'Connecting…' : 'Turn on iCloud sync'}
      </button>}
    </div>
  </details>;
}
