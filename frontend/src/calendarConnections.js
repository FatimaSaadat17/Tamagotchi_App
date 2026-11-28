import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dateKey, fromKey, offsetDate, timeLabel } from './model';

export const calendarNames = { google: 'Google Calendar', outlook: 'Outlook', mac: 'Mac Calendar' };

function recentWindow(today) {
  return { start: offsetDate(today, -30), end: offsetDate(today, 91) };
}

export function calendarWindows(today, calendarDate, planDate) {
  const day = fromKey(calendarDate);
  const month = day.getMonth();
  const year = day.getFullYear();
  const windows = [
    recentWindow(today),
    { start: dateKey(new Date(year, month, -5)), end: dateKey(new Date(year, month + 1, 7)) },
    { start: planDate, end: offsetDate(planDate, 1) },
  ];
  return windows.filter((window, index) => index === 0 || window.start < windows[0].start || window.end > windows[0].end);
}

export function useMacCalendar(today, calendarDate, planDate) {
  const api = window.pet?.macCalendar;
  const windows = useMemo(() => calendarWindows(today, calendarDate, planDate), [today, calendarDate, planDate]);
  const [calendar, setCalendar] = useState(null);
  const sequence = useRef(0);
  const refresh = useCallback(async (force = false) => {
    if (!api) return;
    const version = ++sequence.current;
    const response = await api.events({ windows, force }).catch(() => ({ error: 'Could not load Mac Calendar.' }));
    if (version !== sequence.current || response.unavailable) return;
    if (response.error) setCalendar({ events: [], error: response.error });
    else setCalendar(response.data);
  }, [api, windows]);

  useEffect(() => {
    if (!api) return;
    const update = () => void refresh();
    update();
    const timer = setInterval(update, 30000);
    window.addEventListener('focus', update);
    return () => {
      sequence.current++;
      clearInterval(timer);
      window.removeEventListener('focus', update);
    };
  }, [api, refresh]);

  return { api, calendar, windows, refresh };
}

export function useCalendarConnections() {
  const api = window.pet?.calendars;
  const [connection, setConnection] = useState({ accounts: [], configured: null });
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++sequence.current;
    try {
      const response = await api.list();
      if (version !== sequence.current) return;
      if (response.data) {
        setConnection(response.data);
        setError('');
      } else setError(response.error);
    } catch {
      if (version === sequence.current) setError('Could not open calendar connections.');
    }
  }, [api]);

  useEffect(() => {
    if (!api) return;
    void refresh();
    const timer = setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [api, refresh]);

  return { api, ...connection, error, refresh };
}

const localMidnight = (date) => new Date(date + 'T00:00:00');
const minute = (date) => date.getHours() * 60 + date.getMinutes();

function allDayDate(value) {
  // Calendar dates and UTC midnight placeholders represent whole days, not instants.
  return value.length === 10 || /T00:00:00(?:\.0+)?Z?$/.test(value)
    ? value.slice(0, 10) : dateKey(new Date(value));
}

export function importedEvents(accounts, today, windows = [recentWindow(today)]) {
  const results = new Map();
  for (const { provider, events } of accounts) {
    for (const event of events) {
      const { allDay } = event;
      const start = allDay ? localMidnight(allDayDate(event.start)) : new Date(event.start);
      const end = allDay ? localMidnight(allDayDate(event.end)) : new Date(event.end);
      if (!(end > start)) continue;
      const first = dateKey(start);
      for (const window of windows) {
        for (let date = first < window.start ? window.start : first; date < window.end; date = offsetDate(date, 1)) {
          if (localMidnight(date) >= end) break;
          const from = date === first ? minute(start) : 0;
          const to = end >= localMidnight(offsetDate(date, 1)) ? 1440 :
            Math.min(1440, minute(end) + (end.getSeconds() || end.getMilliseconds() ? 1 : 0));
          if (from >= to) continue;
          const id = provider + ':' + event.id + ':' + date;
          results.set(id, {
            id, date, title: event.title, start: timeLabel(from), end: timeLabel(to),
            priority: 'Medium', importance: 'Routine', provider, allDay, calendarName: event.calendarName,
            location: event.location, description: event.description, descriptionFormat: event.descriptionFormat,
            recurring: event.recurring,
            continues: date !== first, blocksTime: event.blocksTime,
          });
        }
      }
    }
  }
  return [...results.values()];
}
