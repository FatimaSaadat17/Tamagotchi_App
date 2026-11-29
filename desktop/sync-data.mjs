const lists = ['tasks', 'events', 'goals', 'chat'];
const maps = ['entries', 'plans'];
const settings = ['pet', 'hours', 'focusMinutes', 'rollover'];
const deleted = null;
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const date = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '');
const clockTime = (value) => /^\d{2}:\d{2}$/.test(value ?? '');
const text = (value) => typeof value === 'string';
const number = (value) => Number.isFinite(value);

const validators = {
  tasks: (item) => date(item.date) && text(item.title) && text(item.priority) && text(item.importance) &&
    number(item.minutes) && number(item.sessions) && typeof item.done === 'boolean',
  events: (item) => date(item.date) && text(item.title) && clockTime(item.start) && clockTime(item.end) &&
    text(item.priority) && text(item.importance) && !item.provider,
  goals: (item) => text(item.title) && text(item.period) && number(item.progress) && number(item.target),
  chat: (item) => ['USER', 'ASSISTANT'].includes(item.role) && text(item.content) && Number.isFinite(Date.parse(item.sentAt)),
  entries: (item) => text(item.title) && text(item.body) && (item.mood === null || text(item.mood)),
  plans: (item) => object(item.draft) && Array.isArray(item.draft.blocks) && item.draft.blocks.every((block) =>
    object(block) && text(block.type) && number(block.from) && number(block.to)),
  pet: (item) => ['health', 'food', 'happiness', 'apples'].every((field) => number(item[field])),
  hours: (item) => clockTime(item.start) && clockTime(item.end),
  focusMinutes: (item) => Number.isInteger(item) && item >= 1 && item <= 60,
  rollover: (item) => typeof item === 'boolean',
};

export function validSyncValue(key, value) {
  let parts;
  try { parts = JSON.parse(key); } catch { return false; }
  if (!Array.isArray(parts)) return false;
  const [kind, id] = parts;
  if (settings.includes(kind)) {
    return parts.length === 1 && (!['pet', 'hours'].includes(kind) || object(value)) && validators[kind](value);
  }
  if (parts.length !== 2 || !text(id) || !id || id.length > 250) return false;
  if (lists.includes(kind)) return value === deleted || (object(value) && String(value.id) === id && validators[kind](value));
  return maps.includes(kind) && date(id) && (value === deleted || (object(value) && validators[kind](value)));
}

export function syncValues(data) {
  const values = new Map();
  function put(parts, value) {
    const key = JSON.stringify(parts);
    if (validSyncValue(key, value)) values.set(key, value);
  }
  for (const kind of lists) for (const item of data?.[kind] ?? []) put([kind, String(item.id)], item);
  for (const kind of maps) for (const [id, item] of Object.entries(data?.[kind] ?? {})) put([kind, id], item);
  for (const kind of settings) put([kind], data?.[kind]);
  return values;
}

export function sameValue(a, b) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export function changedValues(previous, current) {
  const before = syncValues(previous);
  const after = syncValues(current);
  const changes = new Map();
  for (const [key, value] of after) if (!sameValue(value, before.get(key))) changes.set(key, value);
  for (const key of before.keys()) if (!after.has(key)) changes.set(key, deleted);
  return changes;
}

export function applyValues(base, values, resetCollections = false) {
  const state = { ...base };
  for (const kind of lists) state[kind] = resetCollections ? [] : [...(base[kind] ?? [])];
  for (const kind of maps) state[kind] = resetCollections ? {} : { ...base[kind] };
  const indexed = Object.fromEntries(lists.map((kind) => [kind, new Map(state[kind].map((item) => [String(item.id), item]))]));
  for (const [key, value] of values) {
    const [kind, id] = JSON.parse(key);
    if (Object.hasOwn(indexed, kind)) {
      if (value === deleted) indexed[kind].delete(id);
      else indexed[kind].set(id, value);
    } else if (maps.includes(kind)) {
      if (value === deleted) delete state[kind][id];
      else state[kind][id] = value;
    } else state[kind] = value;
  }
  for (const kind of lists) state[kind] = [...indexed[kind].values()];
  return state;
}
