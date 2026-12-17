const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createZstdDecompress } = require("node:zlib");
const { hash, validate } = require("./store.cjs");

const defaultHome = () => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
function account(home = defaultHome()) {
  const auth = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8"));
  if (auth.auth_mode !== "chatgpt" || !auth.tokens?.account_id) throw Error("请用 ChatGPT 登录 Codex");
  const claims = JSON.parse(Buffer.from(auth.tokens.id_token.split(".")[1], "base64url"));
  const user = claims["https://api.openai.com/auth"]?.chatgpt_user_id;
  if (!user) throw Error("缺少订阅用户标识");
  const id = auth.tokens.account_id;
  return { id, user, scope: hash(JSON.stringify(["fleet1", id, user])), email: claims.email || "" };
}
function windows(limit) {
  if (!limit) return [];
  return [limit.primary_window || limit.primary, limit.secondary_window || limit.secondary]
    .filter(Boolean)
    .map((w) => ({
      span: w.window_minutes || w.limit_window_seconds / 60,
      reset: (w.reset_at || w.resets_at) * 1000,
      used: w.used_percent,
    }))
    .filter((w) => Number.isFinite(w.span) && w.span > 0 && Number.isFinite(w.used) && w.reset > 0)
    .sort((a, b) => b.span - a.span);
}
async function quota(store, home = defaultHome()) {
  const identity = account(home);
  const { tokens } = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8"));
  if (identity.scope !== store.scope || tokens.account_id !== identity.id) throw Error("账号已切换");
  const response = await fetch("https://chatgpt.com/backend-api/wham/usage", {
    headers: {
      Authorization: "Bearer " + tokens.access_token,
      "ChatGPT-Account-Id": identity.id,
      "OpenAI-Beta": "codex-1",
    },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error("额度接口 HTTP " + response.status);
  const data = await response.json();
  if (data.account_id && data.account_id !== identity.id) throw Error("额度账号不匹配");
  const info = {
    at: Date.now(),
    plan: data.plan_type,
    windows: windows(data.rate_limit),
    credits: data.credits?.unlimited ? "∞" : (data.credits?.balance ?? null),
  };
  if (!info.windows.length) throw Error("服务端未返回额度窗口");
  store.observe(info.at, info.windows);
  store.set("quota", info);
  return info;
}

function requestId(thread, response) {
  return hash(["codex", thread, response].map((s) => Buffer.byteLength(s) + ":" + s).join(""));
}

function applyEvent(state, event, identity, trustHome, rows, history) {
  const p = event.payload;
  if (!p) return;
  const at = Date.parse(event.timestamp);
  if (event.type === "session_meta") {
    if (state.thread) return;
    state.thread = p.id;
    state.owner = p.session_id || p.id;
    state.session = hash(p.id || "missing");
    state.assumed = !p.creator_account_id || !p.creator_user_id;
    state.allowed = Boolean(
      p.id &&
      (!p.model_provider || p.model_provider === "openai") &&
      (!p.creator_account_id || p.creator_account_id === identity.id) &&
      (!p.creator_user_id || p.creator_user_id === identity.user) &&
      (!p.auth_mode || p.auth_mode === "chatgpt") &&
      (!state.assumed || trustHome),
    );
    state.cwd = p.cwd;
    return;
  }
  if (!state.allowed) {
    if (event.type === "token_usage_record") state.excluded++;
    return;
  }
  if (event.type === "turn_context") {
    state.model = p.model || p.model_name;
    state.cwd = p.cwd || state.cwd;
    return;
  }
  if (event.type === "event_msg") {
    if (p.type === "thread_settings_applied" && (!p.thread_id || p.thread_id === state.thread)) {
      state.tier = p.thread_settings?.service_tier ?? "default";
    }
    if (p.type === "token_count") {
      if (p.info?.last_token_usage) state.mirrors++;
      if (p.rate_limits && Number.isFinite(at) && (!p.rate_limits.limit_id || p.rate_limits.limit_id === "codex")) {
        history.push([at, windows(p.rate_limits)]);
      }
    }
    return;
  }
  if (event.type !== "token_usage_record") return;
  state.native++;
  if (p.thread_id !== state.thread || (p.session_id && p.session_id !== state.owner)) return;
  if (!p.response_id || typeof p.response_id !== "string" || !p.usage) {
    state.excluded++;
    return;
  }
  const model = String(p.model || state.model || "unknown").replace(/^openai\//, "");
  const tier = p.service_tier ?? state.tier ?? "default";
  const u = p.usage;
  const row = {
    id: requestId(p.thread_id, p.response_id),
    at,
    model,
    tier: ["priority", "ultrafast", "default"].includes(tier) ? tier : "unknown",
    input: u.input_tokens,
    cached: u.cached_input_tokens ?? 0,
    write: u.cache_write_input_tokens ?? 0,
    output: u.output_tokens,
    reasoning: u.reasoning_output_tokens ?? 0,
    session: state.session,
    project: hash(state.cwd || ""),
    assumed: state.assumed,
  };
  try {
    rows.push(validate(row));
  } catch {
    state.excluded++;
  }
}

// Inspect the short JSON header before decoding. Never persist conversation text.
const relevant = /"type"\s*:\s*"(session_meta|turn_context|token_usage_record|event_msg)"/;
async function scanFile(store, file, identity, trustHome = false) {
  const before = await fs.promises.stat(file);
  if (!before.size) return;
  const key = "file:" + hash(file);
  const cached = store.get(key);
  const prior = cached?.owner ? cached : null;
  if (prior?.size === before.size && prior.mtime === before.mtimeMs && prior.trustHome === trustHome) return;
  const compressed = file.endsWith(".zst");
  const resume =
    prior && !compressed && prior.ino === before.ino && prior.size < before.size && prior.trustHome === trustHome;
  const state = resume ? prior : { offset: 0, excluded: 0, mirrors: 0, native: 0, trustHome };
  const rows = [],
    history = [],
    labels = new Map();
  const input = fs.createReadStream(file, { start: state.offset, end: before.size - 1, highWaterMark: 256 * 1024 });
  const stream = compressed ? input.pipe(createZstdDecompress({ chunkSize: 256 * 1024 })) : input;
  if (compressed) input.on("error", (err) => stream.destroy(err));
  let rest = Buffer.alloc(0),
    skipping = false;
  function processLine(line) {
    const type = relevant.exec(line.toString("utf8", 0, 240))?.[1];
    if (!type) return;
    if (type === "event_msg" && !/token_count|thread_settings_applied/.test(line.toString("utf8", 0, 400))) return;
    let event;
    try {
      event = JSON.parse(line.toString("utf8"));
    } catch {
      state.excluded++;
      return;
    }
    applyEvent(state, event, identity, trustHome, rows, history);
    if ((type === "turn_context" || type === "session_meta") && state.allowed && state.cwd) {
      labels.set(hash(state.cwd), state.cwd);
    }
  }
  try {
    for await (let chunk of stream) {
      if (rest.length) chunk = Buffer.concat([rest, chunk]);
      let start = 0,
        end;
      while ((end = chunk.indexOf(10, start)) !== -1) {
        if (!skipping) processLine(chunk.subarray(start, end));
        skipping = false;
        start = end + 1;
      }
      rest = chunk.subarray(start);
      if (rest.length > 8 * 1024 * 1024) {
        skipping = true;
        rest = Buffer.alloc(0);
      }
    }
    if (compressed && rest.length && !skipping) processLine(rest);
  } finally {
    input.destroy();
  }
  if (skipping && !compressed) throw Error("等待超长行写完");
  state.offset = compressed ? 0 : before.size - rest.length;
  Object.assign(state, { ino: before.ino, size: before.size, mtime: before.mtimeMs });
  store.transaction(() => {
    for (const row of rows) store.add(store.device, row);
    for (const [at, list] of history) store.observe(at, list);
    for (const [id, cwd] of labels) store.set("project:" + id, cwd);
    store.set(key, state);
  });
}

async function scan(store, identity, settings, onProgress = () => {}) {
  const files = [];
  const roots = [settings.home || defaultHome(), ...(settings.extraHomes || [])];
  let errors = 0;
  for (const home of roots) {
    for (const sub of ["sessions", "archived_sessions"]) {
      const root = path.join(home, sub);
      try {
        for (const file of await fs.promises.readdir(root, { recursive: true, withFileTypes: true })) {
          if (file.isFile() && /\.jsonl(\.zst)?$/.test(file.name)) files.push(path.join(file.parentPath, file.name));
        }
      } catch (e) {
        if (e.code !== "ENOENT" || sub === "sessions") errors++;
      }
    }
  }
  files.sort(
    (a, b) =>
      Number(a.endsWith(".zst")) - Number(b.endsWith(".zst")) || path.basename(b).localeCompare(path.basename(a)),
  );
  let last = Date.now();
  for (const [i, file] of files.entries()) {
    try {
      await scanFile(store, file, identity, settings.trustHome);
    } catch (e) {
      errors++;
      if (errors === 1) console.error("扫描失败", e.code || e.name);
    }
    if (Date.now() - last > 3000) {
      await onProgress({ done: i + 1, total: files.length, errors });
      last = Date.now();
    }
  }
  const { excluded } = store.db
    .prepare(`SELECT coalesce(sum(json_extract(value,'$.excluded')+
    max(0,json_extract(value,'$.mirrors')-json_extract(value,'$.native'))),0) excluded
    FROM meta WHERE key LIKE 'file:%'`)
    .get();
  return { done: files.length, total: files.length, errors, excluded };
}
module.exports = { account, quota, scan, scanFile, requestId, windows, defaultHome };
