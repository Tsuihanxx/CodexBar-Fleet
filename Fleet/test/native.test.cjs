const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { account } = require("../collector.cjs");
const { Store, hash } = require("../store.cjs");

test(
  "native menu selects a single device, restores the union and receives exact quota slices",
  { timeout: 15000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-menu-"));
    const claims = Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_user_id: "fixture" } }),
    ).toString("base64url");
    fs.mkdirSync(path.join(root, "sessions"));
    fs.writeFileSync(
      path.join(root, "auth.json"),
      JSON.stringify({ auth_mode: "chatgpt", tokens: { account_id: "sample", id_token: "." + claims + "." } }),
    );
    fs.writeFileSync(
      path.join(root, "settings.json"),
      JSON.stringify({ device: "Mac", mode: "cloud", folder: root, zone: "Asia/Singapore" }),
    );
    const db = new Store(root, account(root).scope, "Mac");
    const at = Date.now() - 10000;
    for (const [device, input] of [
      ["Mac", 100],
      ["Windows", 200],
    ]) {
      db.add(device, {
        at,
        id: hash(device),
        input,
        cached: 10,
        output: 10,
        reasoning: 5,
        write: 0,
        model: "gpt-5.4",
        tier: "default",
        assumed: false,
        session: hash(device),
        project: hash("sample"),
      });
    }
    db.close();
    const child = spawn(process.execPath, [path.join(__dirname, "../native.cjs"), root, "", "30"], {
      env: { ...process.env, CODEX_HOME: root },
      stdio: ["pipe", "pipe", "inherit"],
    });
    t.after(() => {
      if (child.exitCode === null) child.kill();
      fs.rmSync(root, { recursive: true, force: true });
    });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const snapshot = async (device) => {
      for (;;) {
        const { value, done } = await lines.next();
        assert.equal(done, false);
        const result = JSON.parse(value);
        assert.equal(result.error, undefined);
        if (result.device === device && result.status.synced) return result;
      }
    };
    const all = await snapshot("");
    assert.equal(all.total.tokens, 320);
    assert.equal(all.slices.length, 2);
    assert.equal(all.slices[0][0], at);
    assert.equal(all.sessions[0].models["gpt-5.4"].count, 1);
    child.stdin.write(JSON.stringify({ device: "Windows", days: 7 }) + "\n");
    const selected = await snapshot("Windows");
    assert.equal(selected.total.tokens, 210);
    assert.equal(Object.keys(selected.daily).length, 7);
    child.stdin.write(JSON.stringify({ device: "", days: 30 }) + "\n");
    assert.deepEqual((await snapshot("")).total, all.total);
    child.stdin.end();
    assert.equal((await once(child, "exit"))[0], 0);
  },
);
