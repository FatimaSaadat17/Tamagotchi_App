import { useCallback, useEffect, useRef, useState } from 'react';
import { applyValues, changedValues, sameValue } from '../../desktop/sync-data.mjs';
import { dateKey, readData, readICloudBase, rollOverTasks, saveData, starterForSync } from './model';

export function useAppData(today) {
  const api = window.pet?.syncICloud;
  const [data, renderData] = useState(() => readData(today));
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(data);
  const baseline = useRef(undefined);
  if (baseline.current === undefined) baseline.current = readICloudBase();
  const inFlight = useRef(null);
  const dirty = useRef(false);

  useEffect(() => { saveData(latest.current, baseline.current); }, []);

  const setData = useCallback((update) => {
    const next = update(latest.current);
    if (latest.current === next) return;
    saveData(next, baseline.current);
    dirty.current = true;
    latest.current = next;
    renderData(next);
  }, []);

  const sync = useCallback((action = 'sync') => {
    if (!api || inFlight.current) return inFlight.current;
    const snapshot = latest.current;
    const starter = starterForSync(snapshot, dateKey(new Date()));
    setBusy(true);
    const operation = (async () => {
      try {
        const { snapshot: incoming, base, ...details } = await api(action, { snapshot, base: baseline.current, starter });
        if (incoming) {
          const pending = changedValues(snapshot, latest.current);
          const combined = pending.size ? applyValues(incoming, pending) : incoming;
          const next = rollOverTasks(combined, dateKey(new Date()));
          const updated = !sameValue(next, latest.current);
          if (updated || !sameValue(baseline.current, base)) saveData(next, base);
          dirty.current = pending.size > 0 || next !== combined;
          baseline.current = base;
          if (updated) {
            latest.current = next;
            renderData(next);
          }
        }
        setStatus(details);
      } catch {
        setStatus((current) => ({ ...current, error: 'Could not sync with iCloud Drive.' }));
      } finally {
        setBusy(false);
        inFlight.current = null;
      }
    })();
    inFlight.current = operation;
    return operation;
  }, [api]);

  useEffect(() => {
    if (!api) return;
    const syncOnFocus = () => { void sync(); };
    syncOnFocus();
    const timer = setInterval(syncOnFocus, 10000);
    window.addEventListener('focus', syncOnFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', syncOnFocus);
    };
  }, [api, sync]);

  useEffect(() => {
    if (!status?.active || inFlight.current || !dirty.current) return;
    const timer = setTimeout(() => { void sync(); }, 1200);
    return () => clearTimeout(timer);
  }, [data, status?.active, sync]);

  return { data, setData, iCloud: { status, busy, sync } };
}
