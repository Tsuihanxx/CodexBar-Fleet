const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { hash, deviceName, week, distinctResets } = require("./store.cjs");
const { gzipSync, gunzipSync } = require("node:zlib");

function seal(key, body) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  const data = cipher.update(gzipSync(JSON.stringify(body)));
  return Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()]);
}
function open(key, data) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(-16));
  const compressed = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
  return JSON.parse(gunzipSync(compressed, { maxOutputLength: 1024 * 1024 }));
}

function sharedResets(store, config, now) {
  const observations = config.clients.map((client) => store.get("weekly:" + client.device)).filter(Boolean);
  if (config.collect) observations.push(store.weeklyEvidence(now));
  const stable = observations.flatMap((obs) => obs.stable).filter((reset) => reset >= now - 6 * week);
  const live = Math.max(0, ...observations.map((obs) => obs.live || 0));
  if (live > now) stable.push(live);
  return distinctResets(stable);
}

function createHub(store, config) {
  const epoch = store.get("epoch") || crypto.randomUUID();
  store.set("epoch", epoch);
  const seen = new Map();
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || req.url !== "/v1/sync") throw Error();
      const keyId = req.headers["x-fleet-key"];
      const client = config.clients.find((c) => hash(c.key) === keyId);
      if (!client || !deviceName(client.device)) throw Error();
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 600000) throw Error();
        chunks.push(chunk);
      }
      const data = open(client.key, Buffer.concat(chunks));
      const now = Date.now();
      for (const [id, t] of seen) if (now - t > 120000) seen.delete(id);
      if (
        data.scope !== store.scope ||
        data.device !== client.device ||
        !Number.isSafeInteger(data.time) ||
        Math.abs(data.time - now) > 60000 ||
        seen.has(data.nonce) ||
        data.role !== "push" ||
        !Number.isSafeInteger(data.after) ||
        data.after < 0 ||
        !Array.isArray(data.rows) ||
        data.rows.length > 500
      )
        throw Error();
      seen.set(data.nonce, now);
      const peers = store.get("peers", {});
      peers[client.device] = now;
      if (config.collect) peers[store.device] = store.get("collected", 0);
      store.transaction(() => {
        if (data.weekly) {
          const { stable, live } = data.weekly;
          const valid = (reset) => Number.isSafeInteger(reset) && reset > 0 && reset <= now + week + 180000;
          if (!Array.isArray(stable) || stable.length > 8 || !stable.every(valid) || (live !== null && !valid(live)))
            throw Error("无效的窗口时间");
          store.set("weekly:" + client.device, { stable, live });
        }
        for (const row of data.rows) store.add(client.device, row);
        store.set("peers", peers);
      });
      const after = epoch === data.epoch ? data.after : 0;
      const reply = {
        nonce: data.nonce,
        role: "pull",
        epoch,
        peers,
        zone: config.zone,
        resets: sharedResets(store, config, now),
        ...store.batch(after),
        more: store.high(),
      };
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(seal(client.key, reply));
    } catch {
      res.writeHead(403);
      res.end();
    }
  });
  server.requestTimeout = 15000;
  return server;
}

function hubBookmark({ url, key, trustHome }) {
  return "hub:" + hash(url + key + (trustHome ? "" : "strict"));
}

async function exchange(store, config) {
  const { key, url } = config;
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error("配对密钥格式错误");
  const endpoint = new URL("/v1/sync", url);
  if (!["http:", "https:"].includes(endpoint.protocol)) throw Error("地址错误");
  const bookmark = hubBookmark(config);
  const weekly = store.weeklyEvidence();
  let pointer = store.get(bookmark, { push: 0, pull: 0 });
  for (let page = 0; page < 1024; page++) {
    const local = store.batch(pointer.push, store.device, Boolean(config.trustHome));
    const nonce = crypto.randomUUID();
    const body = seal(key, {
      role: "push",
      nonce,
      time: Date.now(),
      device: store.device,
      scope: store.scope,
      epoch: pointer.epoch,
      after: pointer.pull,
      weekly,
      rows: local.items.map((x) => x.row),
    });
    const response = await fetch(endpoint, {
      method: "POST",
      body,
      redirect: "error",
      headers: { "X-Fleet-Key": hash(key) },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw Error("中心拒绝连接，请检查账号、配对和系统时间");
    const result = open(key, Buffer.from(await response.arrayBuffer()));
    if (result.nonce !== nonce || result.role !== "pull") throw Error("响应校验失败");
    const reset = pointer.epoch && pointer.epoch !== result.epoch;
    pointer = { push: reset ? 0 : local.end, pull: result.end, epoch: result.epoch, resets: result.resets };
    store.transaction(() => {
      for (const { device, row } of result.items) store.add(device, row);
      store.set(bookmark, pointer);
      store.set("peers", result.peers);
      store.set("zone", result.zone);
    });
    if (!reset && local.items.length < 500 && result.end >= result.more) return;
  }
  throw Error("历史量较大，下轮继续同步");
}

async function cloud(store, config) {
  const dir = path.join(config.folder, "CodexBar Fleet", store.scope);
  const namespace = "cloud:" + hash(dir);
  const id = store.get(namespace) || crypto.randomUUID();
  store.set(namespace, id);
  const own = path.join(dir, id);
  await fs.mkdir(own, { recursive: true });
  const stamp = namespace + ":sent";
  let cursor = store.get(stamp, { seq: 0, batch: 0 });
  if (config.trustHome && !cursor.trusted) cursor.seq = 0;
  const zoneFile = path.join(dir, "timezone.txt");
  try {
    await fs.writeFile(zoneFile, config.zone, { flag: "wx" });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  const zone = (await fs.readFile(zoneFile, "utf8")).trim();
  new Intl.DateTimeFormat("en", { timeZone: zone });
  store.set("zone", zone);
  for (;;) {
    const batch = store.batch(cursor.seq, store.device, Boolean(config.trustHome));
    if (!batch.items.length && cursor.batch) break;
    const number = cursor.batch + 1;
    const body = gzipSync(
      JSON.stringify({
        version: 1,
        scope: store.scope,
        device: store.device,
        number,
        rows: batch.items.map((item) => item.row),
      }),
    );
    const target = path.join(own, number + ".json.gz");
    const temp = target + "." + crypto.randomUUID() + ".tmp";
    await fs.writeFile(temp, body);
    await fs.rename(temp, target);
    cursor = { seq: batch.end, batch: number, trusted: Boolean(config.trustHome) };
    store.set(stamp, cursor);
    if (batch.items.length < 500) break;
  }
  const peers = store.get("peers", {});
  peers[store.device] = Date.now();
  let missing = false;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === id || !/^[0-9a-f-]{36}$/.test(entry.name)) continue;
    const other = path.join(dir, entry.name);
    const bookmark = namespace + ":" + entry.name;
    let last = store.get(bookmark, 0);
    const files = (await fs.readdir(other))
      .filter((f) => /^\d+\.json\.gz$/.test(f))
      .map((f) => parseInt(f, 10))
      .sort((a, b) => a - b);
    for (const n of files) {
      if (n <= last) continue;
      if (n !== last + 1) {
        missing = true;
        break;
      }
      const filename = path.join(other, n + ".json.gz");
      const stat = await fs.lstat(filename);
      if (!stat.isFile() || stat.size > 600000) throw Error("同步文件异常");
      const data = JSON.parse(gunzipSync(await fs.readFile(filename), { maxOutputLength: 1024 * 1024 }));
      if (
        data.version !== 1 ||
        data.scope !== store.scope ||
        data.number !== n ||
        !deviceName(data.device) ||
        !Array.isArray(data.rows) ||
        data.rows.length > 500
      )
        throw Error("同步文件不匹配");
      if (data.device === store.device) throw Error("两台设备请使用不同名称");
      store.transaction(() => {
        for (const row of data.rows) store.add(data.device, row);
        peers[data.device] = stat.mtimeMs;
        store.set("peers", peers);
        store.set(bookmark, n);
      });
      last = n;
    }
  }
  store.set("peers", peers);
  if (missing) throw Error("等待 iCloud 补齐缺失的批次");
}
module.exports = { createHub, exchange, cloud, hubBookmark };
