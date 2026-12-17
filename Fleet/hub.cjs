const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { account, scan } = require("./collector.cjs");
const { Store, deviceName, digest } = require("./store.cjs");
const { createHub } = require("./sync.cjs");

const root = path.resolve(process.argv[2] || ".");
const file = path.join(root, "server.json");
if (process.argv[3] === "init") {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const clients = process.argv.slice(5).map((device) => ({ device, key: crypto.randomBytes(32).toString("hex") }));
  if (!clients.length || clients.some((c) => !deviceName(c.device))) throw Error("请指定设备名称");
  const config = {
    listen: process.argv[4] || "127.0.0.1",
    port: 47361,
    zone: "Asia/Singapore",
    scope: account().scope,
    collect: true,
    trustHome: true,
    clients,
  };
  fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600, flag: "wx" });
  process.exit(0);
}
const config = JSON.parse(fs.readFileSync(file));
if (
  !digest(config.scope) ||
  config.clients.some((c) => !digest(c.key)) ||
  !/^(127\.0\.0\.1|100\.(6[4-9]|[789]\d|1[01]\d|12[0-7])\.\d+\.\d+|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)$/.test(
    config.listen,
  )
)
  throw Error("请配置私网地址和独立设备密钥");
const store = new Store(root, config.scope, "Mac mini");
const server = createHub(store, config);
server.listen(config.port, config.listen);
async function collect() {
  try {
    const user = account();
    if (user.scope !== store.scope) throw Error("中心本机账号不匹配");
    const status = await scan(store, user, config);
    store.set("stats", status);
    if (!status.errors) store.set("collected", Date.now());
  } catch (e) {
    console.error("中心本机扫描未完成", e.code || e.name);
  }
  setTimeout(collect, 8000);
}
if (config.collect) collect();
