const { price } = require("./pricing.cjs");
const { week } = require("./store.cjs");
const dayMs = 86400000;
const newTotal = () => ({ tokens: 0, usd: 0, count: 0, unpriced: 0, assumed: 0, input: 0, cached: 0, output: 0 });
function add(total, row, amount) {
  total.count++;
  total.tokens += row.input + row.output;
  total.input += row.input;
  total.cached += row.cached;
  total.output += row.output;
  if (row.assumed) total.assumed++;
  if (amount === null) total.unpriced++;
  else total.usd += amount;
}
function bucket(dict, key) {
  if (!Object.hasOwn(dict, key)) dict[key] = newTotal();
  return dict[key];
}
function dayList(now, zone, count) {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(now);
  const start = Date.parse(day);
  return Array.from({ length: count }, (_, i) => new Date(start - (count - i - 1) * dayMs).toISOString().slice(0, 10));
}
function planHistory(store, window, now) {
  if (!window) return { points: [], past: [] };
  const { reset, span } = window;
  const start = reset - span * 60000;
  const points = store.db
    .prepare(`SELECT minute,used FROM history
    WHERE span=? AND abs(reset-?)<120000 AND minute>=? AND minute<=? ORDER BY minute`)
    .all(span, reset, start, now);
  const previous = store.db
    .prepare(`SELECT reset,max(used) used FROM history WHERE span=? AND reset<=?
    GROUP BY reset ORDER BY reset DESC LIMIT 500`)
    .all(span, start + 120000);
  const past = [];
  for (const row of previous) {
    if (!past.length || past.at(-1).reset - row.reset > span * 30000) past.push(row);
    else past.at(-1).used = Math.max(past.at(-1).used, row.used);
    if (past.length === 20) break;
  }
  return { points, past: past.reverse() };
}
function combine(rows, strictDevice) {
  const combined = new Map();
  for (const { device, data } of rows) {
    const row = JSON.parse(data);
    if (device === strictDevice && row.assumed) continue;
    const previous = combined.get(row.id);
    if (!previous) {
      combined.set(row.id, { ...row, device });
      continue;
    }
    if (previous.device !== device) previous.device = "设备未确定";
    if (["input", "output", "cached", "write", "reasoning", "at"].some((k) => row[k] !== previous[k]))
      previous.conflict = true;
    if (previous.model !== row.model || previous.tier !== row.tier) previous.tier = "unknown";
    if (previous.project !== row.project) previous.project = "unknown";
    previous.assumed = previous.assumed && row.assumed;
  }
  return combined;
}

function usageWindows(resets, now) {
  if (!resets?.length || resets[0] <= now) return [];
  // Each forecast establishes a start, even when the planned end was cancelled.
  // A replacement window closes its predecessor early. Never count the overlap twice.
  return resets.slice(0, 2).map((reset, i) => ({
    ...newTotal(),
    start: reset - week,
    reset: i === 0 ? reset : Math.min(reset, resets[i - 1] - week),
  }));
}

function report(
  store,
  zone,
  device = "",
  now = Date.now(),
  days = 30,
  localOnly = false,
  trustHome = true,
  nativeMenu = false,
  resets = null,
) {
  const keys = dayList(now, zone, days);
  const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
  const daily = Object.fromEntries(keys.map((k) => [k, { ...newTotal(), models: {} }]));
  const quota = store.get("quota");
  const window = quota?.windows[0];
  const history = planHistory(store, window, now);
  const shared = usageWindows(resets, now);
  const windows = shared.length
    ? shared
    : !nativeMenu && window
      ? [window, ...history.past.slice(-3).reverse()].map((w) => ({
          ...newTotal(),
          reset: w.reset,
          start: w.reset - window.span * 60000,
        }))
      : [];
  const start = Math.min(Date.parse(keys[0]) - dayMs, ...windows.map((w) => w.start));
  const records = localOnly
    ? store.db
        .prepare("SELECT device,data FROM records WHERE at>=? AND at<=? AND device=?")
        .iterate(start, now, store.device)
    : store.db.prepare("SELECT device,data FROM records WHERE at>=? AND at<=?").iterate(start, now);
  const devices = {},
    projects = {},
    sessions = {},
    total = newTotal();
  const slices = nativeMenu ? [] : undefined;
  let conflicts = 0;
  for (const row of combine(records, trustHome ? null : store.device).values()) {
    if (row.conflict) {
      conflicts++;
      continue;
    }
    const amount = price(row);
    const day = daily[calendar.format(row.at)];
    if (day) add(bucket(devices, row.device), row, amount);
    if (device && device !== row.device) continue;
    for (const w of windows) if (row.at >= w.start && row.at < w.reset) add(w, row, amount);
    if (!day) continue;
    add(total, row, amount);
    add(day, row, amount);
    add(bucket(day.models, row.model), row, amount);
    add(bucket(projects, row.project), row, amount);
    const session = bucket(sessions, row.session);
    add(session, row, amount);
    if (nativeMenu) {
      // The original AppKit projection remains available without a paired hub.
      slices.push([row.at, row.input + row.output, amount]);
      add(bucket((session.models ??= {}), row.model), row, amount);
    }
    session.at = Math.max(session.at || 0, row.at);
    session.project = row.project;
    session.device = row.device;
  }
  for (const [id, item] of Object.entries(projects)) {
    item.path = store.get("project:" + id, "");
    item.label = item.path.split(/[\\/]/).pop() || "远程项目 · " + id.slice(0, 7);
  }
  const threads = Object.entries(sessions).map(([id, s]) => ({
    ...s,
    id: nativeMenu ? id : id.slice(0, 8),
    label: projects[s.project].label,
  }));
  return {
    slices,
    days,
    zone,
    device,
    quota,
    history,
    windows,
    daily,
    total,
    devices,
    conflicts,
    projects: Object.values(projects).sort((a, b) => b.usd - a.usd),
    sessions: threads.sort((a, b) => b.at - a.at),
  };
}
module.exports = { report, combine, dayList };
