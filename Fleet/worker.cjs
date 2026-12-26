const { workerData, parentPort } = require("node:worker_threads");
const { Store } = require("./store.cjs");
const { account, quota, scan } = require("./collector.cjs");
const { exchange, cloud, hubBookmark } = require("./sync.cjs");
const { report } = require("./report.cjs");
const { dir, config, nativeMenu } = workerData;
let store,
  current,
  cache,
  selection = workerData.device || "",
  days = workerData.days || 30,
  timer,
  active = false,
  force = false;
let status = {},
  lastAttempt = 0;
function publish(refresh = false) {
  if (!store) return;
  const zone = config.mode === "off" ? config.zone : store.get("zone", config.zone);
  const resets = config.mode === "hub" ? store.get(hubBookmark(config))?.resets : null;
  const key = [store.high(), zone, days, selection, resets, Math.floor(Date.now() / 60000)].join("/");
  if (refresh || cache?.key !== key) {
    const data = report(
      store,
      zone,
      selection,
      Date.now(),
      days,
      config.mode === "off",
      config.trustHome,
      nativeMenu,
      resets,
    );
    cache = { key, data };
  }
  const peers = config.mode === "off" ? {} : store.get("peers", {});
  peers[config.device] = Date.now();
  if (nativeMenu) {
    const state = JSON.stringify([Object.keys(peers), status.scan, status.syncError]);
    if (cache.sent === state && !refresh) return;
    cache.sent = state;
    parentPort.postMessage({ ...cache.data, status, peers, email: current.email });
  } else {
    parentPort.postMessage({ ...cache.data, status, peers, email: current.email });
  }
}
async function sync() {
  try {
    if (config.mode === "hub") await exchange(store, config);
    if (config.mode === "cloud") await cloud(store, config);
    status.syncError = "";
    status.synced = Date.now();
  } catch (e) {
    status.syncError =
      config.mode === "hub" && (e.message === "fetch failed" || e.name === "TimeoutError")
        ? "无法连接个人中心，请检查 Tailscale 和中心服务"
        : e.code || e.message;
  }
}
async function tick() {
  if (active) return;
  active = true;
  clearTimeout(timer);
  try {
    const user = account();
    if (config.scope && user.scope !== config.scope && config.mode === "hub")
      throw Error("已切换订阅，暂停同步，请重新配对");
    if (!store || user.scope !== store.scope) {
      store?.close();
      cache = null;
      status = {};
      current = user;
      store = new Store(dir, user.scope, config.device);
      lastAttempt = 0;
      publish();
    }
    const reload = force || Date.now() - lastAttempt > 120000;
    force = false;
    if (reload && !nativeMenu) {
      lastAttempt = Date.now();
      status.refreshing = true;
      publish();
      try {
        await quota(store);
        status.quotaError = "";
      } catch (e) {
        status.quotaError = e.message;
      }
      status.refreshing = false;
      publish(true);
    }
    status.scan = await scan(store, user, config, async (progress) => {
      status.scan = progress;
      publish();
    });
    await sync();
    publish();
    store.set("health", {
      at: Date.now(),
      records: store.high(),
      scan: status.scan,
      quotaOK: nativeMenu ? undefined : !status.quotaError,
      syncOK: !status.syncError,
      mode: config.mode,
    });
  } catch (e) {
    store?.close();
    store = null;
    parentPort.postMessage({ error: e.code === "ENOENT" ? "请先在 Codex 中登录 ChatGPT" : e.message });
  } finally {
    active = false;
    timer = setTimeout(tick, force ? 1 : 6000);
  }
}
parentPort.on("message", (msg) => {
  if (nativeMenu && msg.weekly) {
    const { at, reset, used } = msg.weekly;
    if (store && config.mode === "hub" && Number.isSafeInteger(at)) store.observe(at, [{ span: 10080, reset, used }]);
    return;
  }
  if (msg.refresh) {
    force = true;
    tick();
    return;
  }
  selection = msg.device || "";
  days = Number.isInteger(msg.days) && msg.days > 0 && msg.days <= 365 ? msg.days : 30;
  publish(Boolean(nativeMenu));
});
tick();
