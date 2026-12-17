const { app, BrowserWindow, screen, Tray, nativeImage, ipcMain, shell, dialog } = require("electron");
const { Worker } = require("node:worker_threads");
const path = require("node:path");
const fs = require("node:fs");
const { deviceName } = require("./store.cjs");
const mac = process.platform === "darwin";
const preview = process.argv.includes("--fixture-ui");
const root = mac
  ? path.join(app.getPath("appData"), "CodexBarFleet")
  : path.join(process.env.LOCALAPPDATA, "CodexBarFleet", "data");
const dir = preview ? fs.mkdtempSync(path.join(app.getPath("temp"), "fleet-ui-")) : root;
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
app.setPath("userData", dir);
app.setName("CodexBar Fleet");
const file = path.join(dir, "settings.json");
const defaults = {
  device: (mac ? "Mac" : "Windows") + " " + require("node:crypto").randomBytes(2).toString("hex"),
  mode: "off",
  trustHome: false,
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};
let config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : defaults;
if (!preview && !fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
let verify = process.argv.includes("--verify-ui");
let win,
  tray,
  worker,
  anchor,
  latest,
  side = false,
  height = 870,
  opening = 0,
  choosing = false;
const width = 310;
function icon(limits = []) {
  const size = 36,
    bitmap = Buffer.alloc(size * size * 4);
  const bars = limits.length > 1 ? [limits[1], limits[0]] : [limits[0], limits[0]];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const lane = y < 18 ? 0 : 1;
      const edge = Math.hypot(Math.max(0, Math.abs(x - 17.5) - 11), y - (lane ? 25 : 11));
      if (edge > 5) continue;
      const level = bars[lane] ? 1 - bars[lane].used / 100 : 0;
      const alpha = x < 2 + 32 * level ? 255 : 100;
      const index = (y * size + x) * 4;
      bitmap[index] = alpha;
      bitmap[index + 1] = mac ? alpha : Math.floor(alpha * 0.85);
      bitmap[index + 2] = mac ? alpha : Math.floor(alpha * 0.29);
      bitmap[index + 3] = alpha;
    }
  const img = nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: 2 });
  if (mac) img.setTemplateImage(true);
  return img;
}
function bounds() {
  if (!anchor) return;
  const area = screen.getDisplayNearestPoint(anchor).workArea;
  const maxH = Math.min(height, area.height - 8);
  const w = Math.min(area.width, side ? 2 * width + 1 : width);
  const left = anchor.x - area.x > area.width / 2;
  let x = Math.round(anchor.x - width / 2);
  if (side && left) x -= width + 1;
  x = Math.max(area.x, Math.min(area.x + area.width - w, x));
  const y = anchor.y < area.y + area.height / 2 ? area.y + 3 : area.y + area.height - maxH - 3;
  const rect = { x, y, width: w, height: maxH };
  if (JSON.stringify(rect) !== JSON.stringify(win.getBounds())) win.setBounds(rect);
  win.webContents.send("left", left);
}
function show(force = false) {
  if (win.isVisible() && !force) {
    win.hide();
    return;
  }
  const t = tray.getBounds();
  anchor = t.width
    ? { x: Math.round(t.x + t.width / 2), y: Math.round(t.y + t.height / 2) }
    : screen.getCursorScreenPoint();
  side = false;
  opening = Date.now();
  bounds();
  win.webContents.send("reset");
  win.show();
  win.focus();
}
function update(data) {
  latest = data;
  const limits = data.quota?.windows;
  tray.setImage(icon(limits));
  tray.setToolTip(
    limits?.length
      ? "Codex · 剩余 " + (100 - limits[0].used).toFixed(0) + "% · " + (data.total.tokens / 1e6).toFixed(1) + "M"
      : "CodexBar Fleet",
  );
  if (mac) tray.setTitle(limits?.length ? Math.round(100 - limits[0].used) + "%" : "");
  win.webContents.send("data", data);
  if (verify && data.status?.synced && data.quota && !data.status.syncError) {
    verify = false;
    setTimeout(async () => {
      const rendered = await win.webContents.executeJavaScript(`({
        bars:document.querySelectorAll('main .bar').length,
        quota:!!document.querySelector('main .quota'),
        devices:!!document.querySelector('[data-act="devices"]'),
        scrollWidth:document.querySelector('main').scrollWidth
      })`);
      fs.writeFileSync(
        path.join(dir, "ui-check.json"),
        JSON.stringify({
          ...rendered,
          at: Date.now(),
          tray: !tray.isDestroyed(),
          login: app.getLoginItemSettings().openAtLogin,
        }),
      );
    }, 500);
  }
}
async function start() {
  if (worker) await worker.terminate();
  worker = new Worker(path.join(__dirname, "worker.cjs"), { workerData: { dir, config } });
  worker.on("message", update);
  worker.on("error", (error) => update({ error: "采集失败 · " + error.message }));
}
const links = {
  usage: "https://chatgpt.com/codex/settings/usage",
  status: "https://status.openai.com/",
  login: "https://chatgpt.com/codex",
  github: "https://github.com/Tsuihanxx/CodexBar",
};
function settings() {
  const { key, scope: _scope, ...visible } = config;
  return { ...visible, paired: Boolean(key), login: app.getLoginItemSettings().openAtLogin, version: app.getVersion() };
}
ipcMain.handle("command", async (event, action, value) => {
  if (event.sender !== win.webContents) return;
  switch (action) {
    case "init":
      return { config: settings(), latest };
    case "layout":
      side = Boolean(value.side);
      height = Math.max(300, Math.min(1600, Math.ceil(value.height)));
      bounds();
      break;
    case "query":
      worker?.postMessage(value);
      break;
    case "open":
      if (Object.hasOwn(links, value)) await shell.openExternal(links[value]);
      break;
    case "quit":
      app.quit();
      break;
    case "hide":
      win.hide();
      break;
    case "folder": {
      choosing = true;
      try {
        const result = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
        return result.filePaths[0];
      } finally {
        choosing = false;
      }
    }
    case "save": {
      if (!deviceName(value.device)) return { error: "设备名请用文字、数字、空格或短横线" };
      if (!["off", "cloud", "hub"].includes(value.mode)) return { error: "请选择同步方式" };
      if (value.mode === "cloud" && !path.isAbsolute(value.folder)) return { error: "请选择同步文件夹" };
      const key = value.key || config.key;
      if (value.mode === "hub" && (!/^[a-f0-9]{64}$/.test(key) || !/^https?:\/\//.test(value.url)))
        return { error: "请填写服务地址和 64 位配对密钥" };
      try {
        new Intl.DateTimeFormat("en", { timeZone: value.zone });
      } catch {
        return { error: "时区格式无效" };
      }
      const next = {
        device: value.device,
        mode: value.mode,
        zone: value.zone,
        folder: value.folder,
        url: value.url,
        extraHomes: value.extraHomes.filter((p) => path.isAbsolute(p)),
        trustHome: Boolean(value.trustHome),
        key,
        scope: key === config.key ? config.scope : undefined,
      };
      if (config.device !== next.device && (config.mode !== "off" || config.pairedOnce))
        return { error: "已配对的设备不能直接更名" };
      next.pairedOnce = Boolean(config.pairedOnce || config.mode !== "off" || next.mode !== "off");
      next.onboarded = true;
      if (config.device !== next.device && !preview) {
        if (worker) {
          await worker.terminate();
          worker = null;
        }
        const { Store } = require("./store.cjs");
        const { account } = require("./collector.cjs");
        const store = new Store(dir, account().scope, config.device);
        store.db.prepare("UPDATE records SET device=? WHERE device=?").run(next.device, config.device);
        store.close();
      }
      fs.writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(file + ".tmp", file);
      config = next;
      app.setLoginItemSettings({ openAtLogin: value.login });
      await start();
      return { config: settings() };
    }
  }
});
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (win) show(true);
  });
  app.whenReady().then(async () => {
    app.dock?.hide();
    if (!preview && process.argv.includes("--enable-login")) app.setLoginItemSettings({ openAtLogin: true });
    tray = new Tray(icon());
    tray.setToolTip("CodexBar Fleet");
    win = new BrowserWindow({
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: true,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.on("blur", () => {
      if (!choosing && !preview && Date.now() - opening > 250 && !win.getChildWindows().length) win.hide();
    });
    win.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") win.hide();
    });
    await win.loadFile(path.join(__dirname, "index.html"));
    tray.on("click", () => show());
    tray.on("right-click", () => show(true));
    if (preview) await require("./fixture.cjs").capture(win, update);
    else {
      await start();
      if (process.argv.includes("--show") || (!config.onboarded && !config.scope)) show(true);
    }
  });
}
