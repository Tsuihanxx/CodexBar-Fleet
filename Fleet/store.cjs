const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const week = 7 * 86400000;
const resetTolerance = 120000;

// Prefer the most frequently observed second when forecasts jitter slightly.
function distinctResets(values) {
  const resets = [];
  for (const reset of values) {
    if (!resets.some((other) => Math.abs(reset - other) < resetTolerance)) resets.push(reset);
  }
  return resets.sort((a, b) => b - a).slice(0, 8);
}

const hash = (value) => createHash("sha256").update(value).digest("hex");
const digest = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const count = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1e10;
const deviceName = (name) =>
  typeof name === "string" && /^[\p{L}\p{N} ._()-]{1,40}$/u.test(name) && name.trim().length > 0;
const fields = [
  "id",
  "at",
  "input",
  "cached",
  "write",
  "output",
  "reasoning",
  "tier",
  "model",
  "assumed",
  "project",
  "session",
];
function validate(row) {
  if (
    !row ||
    !digest(row.id) ||
    !digest(row.project) ||
    !digest(row.session) ||
    !Number.isSafeInteger(row.at) ||
    row.at < 1e12 ||
    row.at > Date.now() + 86400000 ||
    ![row.input, row.output, row.cached, row.write, row.reasoning].every(count) ||
    row.cached + row.write > row.input ||
    row.reasoning > row.output ||
    !["default", "priority", "ultrafast", "unknown"].includes(row.tier) ||
    typeof row.assumed !== "boolean" ||
    typeof row.model !== "string" ||
    !/^[a-zA-Z0-9_.:-]{1,100}$/.test(row.model)
  )
    throw Error("无效的请求用量");
  return Object.fromEntries(fields.map((key) => [key, row[key]]));
}

class Store {
  constructor(dir, scope, device) {
    if (!digest(scope) || !deviceName(device)) throw Error("统计组或设备名无效");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.scope = scope;
    this.device = device;
    this.db = new DatabaseSync(path.join(dir, scope + ".sqlite"));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS records(
        seq INTEGER PRIMARY KEY, device TEXT, id TEXT, at INTEGER, data TEXT, UNIQUE(device,id,data));
      CREATE INDEX IF NOT EXISTS by_time ON records(at);
      CREATE INDEX IF NOT EXISTS by_device ON records(device,seq);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS history(reset INTEGER, span INTEGER, minute INTEGER, used REAL,
        PRIMARY KEY(reset,span,minute));
    `);
    this.insert = this.db.prepare("INSERT OR IGNORE INTO records(device,id,at,data) VALUES (?,?,?,?)");
    this.read = this.db.prepare("SELECT value FROM meta WHERE key=?");
    this.write = this.db.prepare("INSERT OR REPLACE INTO meta VALUES (?,?)");
    this.point = this.db.prepare("INSERT OR REPLACE INTO history VALUES (?,?,?,?)");
  }
  get(key, otherwise = null) {
    const row = this.read.get(key);
    return row ? JSON.parse(row.value) : otherwise;
  }
  set(key, value) {
    this.write.run(key, JSON.stringify(value));
  }
  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  add(device, row) {
    if (!deviceName(device)) throw Error("无效设备");
    return this.insert.run(device, row.id, row.at, JSON.stringify(validate(row))).changes;
  }
  high() {
    return this.db.prepare("SELECT coalesce(max(seq),0) n FROM records").get().n;
  }
  batch(after, device = null, trustHome = true) {
    const rows = device
      ? this.db
          .prepare(
            `SELECT seq,device,data FROM records WHERE device=? AND seq>? AND (?=1 OR json_extract(data,'$.assumed')=0) ORDER BY seq LIMIT 500`,
          )
          .all(device, after, Number(trustHome))
      : this.db.prepare("SELECT seq,device,data FROM records WHERE seq>? ORDER BY seq LIMIT 500").all(after);
    return { end: rows.at(-1)?.seq ?? after, items: rows.map((r) => ({ device: r.device, row: JSON.parse(r.data) })) };
  }
  observe(at, windows) {
    for (const w of windows) {
      if (!w || !Number.isFinite(w.used) || !Number.isFinite(w.reset) || !w.span || w.used < 0 || w.used > 100)
        continue;
      this.point.run(w.reset, w.span, Math.floor(at / 60000) * 60000, w.used);
    }
  }
  weeklyEvidence(now = Date.now()) {
    // A zero-use forecast can slide forward on every poll until the first request.
    // Keep it for the current window only, not as a series of tiny past windows.
    const samples = this.db
      .prepare(`
      SELECT reset, count(*) AS samples, max(used) AS peak
      FROM history WHERE span=10080 AND reset BETWEEN ? AND ? AND minute<=?
      GROUP BY reset ORDER BY samples DESC, reset ASC
    `)
      .all(now - 6 * week, now + week + resetTolerance, now);
    const stable = samples.filter((row) => row.peak > 0 || row.samples >= 2);
    const live = samples.reduce((latest, row) => Math.max(latest, row.reset), 0);
    return { stable: distinctResets(stable.map((row) => row.reset)), live: live > now ? live : null };
  }
  close() {
    this.db.close();
  }
}
module.exports = { Store, hash, validate, deviceName, digest, week, distinctResets };
