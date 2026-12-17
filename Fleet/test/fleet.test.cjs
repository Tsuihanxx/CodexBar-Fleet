const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const zlib = require("node:zlib");
const { once } = require("node:events");
const { Store, hash } = require("../store.cjs");
const { report } = require("../report.cjs");
const { price } = require("../pricing.cjs");
const { scanFile, requestId } = require("../collector.cjs");
const { createHub, exchange, cloud } = require("../sync.cjs");

const zone = "Asia/Singapore";
const at = Date.parse("2026-01-15T15:59:30Z");
const row = (id, input = 100) => ({
  id: hash(id),
  at,
  input,
  output: 0,
  reasoning: 0,
  cached: 0,
  write: 0,
  tier: "default",
  model: "gpt-5.4",
  project: hash("project"),
  session: hash("session"),
  assumed: false,
});
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-test-"));
  const stores = ["Mac", "Win", "Hub"].map((name) => new Store(path.join(root, name), hash("team"), name));
  t.after(() => {
    for (const s of stores) s.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, a: stores[0], b: stores[1], hub: stores[2] };
}
const summary = (store) => report(store, zone, "", at + 60000);

test("native subagent session ID differs from its owning thread; copied parent is not charged", async (t) => {
  const { root, a } = setup(t);
  const file = path.join(root, "log.jsonl");
  const id = { id: "account", user: "user" };
  const header = {
    type: "session_meta",
    payload: {
      id: "child",
      session_id: "parent",
      creator_user_id: "user",
      creator_account_id: "account",
      model_provider: "openai",
      cwd: "/private/project",
    },
  };
  const request = {
    type: "token_usage_record",
    timestamp: new Date(at).toISOString(),
    payload: {
      session_id: "parent",
      thread_id: "child",
      response_id: "r",
      model: "gpt-5.4",
      usage: {
        input_tokens: 120,
        cached_input_tokens: 20,
        output_tokens: 30,
        reasoning_output_tokens: 10,
      },
    },
  };
  const parent = { ...request, payload: { ...request.payload, thread_id: "parent" } };
  const prefix =
    [
      header,
      parent,
      { type: "event_msg", payload: { type: "token_count", info: { last_token_usage: request.payload.usage } } },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n";
  const line = JSON.stringify(request) + "\n";
  fs.writeFileSync(file, prefix + line.slice(0, 55));
  await scanFile(a, file, id);
  assert.equal(a.high(), 0);
  fs.appendFileSync(file, line.slice(55));
  await scanFile(a, file, id);
  assert.equal(a.high(), 1);
  fs.writeFileSync(file + ".zst", zlib.zstdCompressSync(prefix + line));
  await scanFile(a, file + ".zst", id);
  assert.equal(summary(a).total.tokens, 150);
  assert.equal(summary(a).daily["2026-01-15"].tokens, 150);
  assert.equal(summary(a).daily["2026-01-16"].tokens, 0);
  const batch = a.batch(0);
  assert.equal(batch.items[0].row.id, requestId("child", "r"));
  assert.doesNotMatch(JSON.stringify(batch), /private|parent|child|account|user/);
  assert.equal(price(batch.items[0].row), (100 * 2.5 + 20 * 0.25 + 30 * 15) / 1e6);
});
test("explicit API keys, foreign accounts and unrelated routes excluded even with directory attribution", async (t) => {
  const { root, a } = setup(t);
  const configs = [{ auth_mode: "apikey" }, { creator_account_id: "another" }, { model_provider: "gateway" }, {}];
  for (const [i, fields] of configs.entries()) {
    const file = path.join(root, "file" + i);
    const s = { type: "session_meta", payload: { id: "t", ...fields } };
    const r = {
      type: "token_usage_record",
      timestamp: new Date(at).toISOString(),
      payload: {
        thread_id: "t",
        response_id: String(i),
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    };
    fs.writeFileSync(file, JSON.stringify(s) + "\n" + JSON.stringify(r) + "\n");
    await scanFile(a, file, { id: "account", user: "u" });
    assert.equal(a.high(), 0);
    await scanFile(a, file, { id: "account", user: "u" }, true);
  }
  assert.equal(summary(a).total.assumed, 1);
  assert.equal(summary(a).total.unpriced, 1);
});
test("daily values, per-device union, inconsistent token and price evidence", (t) => {
  const { a } = setup(t);
  a.add("Mac", row("A"));
  a.add("Mac", row("B", 200));
  a.add("Win", row("B", 200));
  a.add("Win", row("C", 300));
  assert.equal(summary(a).total.tokens, 600);
  assert.equal(summary(a).devices["设备未确定"].tokens, 200);
  assert.equal(report(a, zone, "Mac", at).total.tokens, 100);
  assert.equal(report(a, zone, "", at, 30, true).total.tokens, 300);
  a.add("Win", { ...row("B", 200), tier: "priority" });
  assert.equal(summary(a).total.unpriced, 1);
  a.add("Win", row("B", 210));
  a.add("Win", row("B", 200));
  assert.equal(summary(a).total.tokens, 400);
  assert.equal(summary(a).conflicts, 1);
  assert.throws(() => a.add("Win", { ...row("D"), cached: 101 }));
});
test("Fast, long context, dated rates and unpriced models", () => {
  const x = { ...row("x", 300000), model: "gpt-6.3-astra", output: 10000, tier: "priority" };
  assert.equal(price(x), 10.8);
  assert.equal(price({ ...x, model: "gpt-5.4" }), null);
  assert.equal(price({ ...x, model: "unknown" }), null);
  const standard = { ...row("x", 1e6), model: "gpt-5.6-sol" };
  assert.equal(price(standard), 10);
  assert.equal(price({ ...standard, at: 1787270400000 }), 8);
});
test("paired hub survives retries, disconnection, out-of-order collection, rejects other keys and accounts", async (t) => {
  const { a, b, hub } = setup(t);
  const clients = [a, b].map((s) => ({ device: s.device, key: hash("key" + s.device) }));
  const server = createHub(hub, { clients, zone });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = "http://127.0.0.1:" + server.address().port;
  const [first, second] = clients.map((c) => ({ ...c, url }));
  a.add("Mac", row("A"));
  b.add("Win", row("A"));
  b.add("Win", row("B", 200));
  await assert.rejects(exchange(a, second));
  await assert.rejects(exchange(a, { key: hash("bad"), url }));
  await assert.rejects(exchange(hub, first));
  await exchange(a, first);
  await exchange(b, second);
  await exchange(a, first);
  assert.equal(summary(a).total.tokens, 300);
  b.add("Win", row("C", 300));
  await assert.rejects(exchange(b, { ...second, url: "http://127.0.0.1:1" }));
  assert.equal(summary(b).total.tokens, 600);
  await exchange(b, second);
  await exchange(a, first);
  await exchange(a, first);
  assert.deepEqual(summary(a).daily, summary(b).daily);
  assert.equal(summary(hub).total.tokens, 600);
  assert.equal(hub.high(), 4);
});
test("two independent Mac databases converge after iCloud file gap and duplicate delivery", async (t) => {
  const { root, a, b } = setup(t);
  const config = { zone, folder: root };
  a.add("Mac", row("first"));
  await cloud(a, config);
  a.add("Mac", row("second", 200));
  await cloud(a, config);
  const dir = path.join(root, "CodexBar Fleet", a.scope);
  const file = path.join(
    dir,
    fs.readdirSync(dir).find((n) => !n.endsWith(".txt")),
    "1.json.gz",
  );
  fs.renameSync(file, file + ".pending");
  b.add("Win", row("first"));
  b.add("Win", row("third", 300));
  await assert.rejects(cloud(b, config), /补齐/);
  fs.renameSync(file + ".pending", file);
  await cloud(b, config);
  await cloud(a, config);
  await cloud(a, config);
  assert.deepEqual(summary(a).daily, summary(b).daily);
  assert.equal(summary(a).total.tokens, 600);
});
