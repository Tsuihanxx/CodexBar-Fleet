// Isolated visual smoke test. No user data, network, or account access.
const { app, nativeTheme } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { dayList } = require("./report.cjs");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function fixture() {
  const now = Date.now();
  const values = [
    1, 2, 5, 16, 26, 15, 42, 33, 59, 76, 75, 125, 1, 19, 2, 21, 56, 18, 0, 3, 7, 2, 0, 1, 7, 13, 0, 4, 1, 1,
  ];
  const zone = "Asia/Singapore";
  const daily = {};
  const total = { usd: 0, tokens: 0, count: 30, assumed: 0, unpriced: 0, input: 200000, cached: 120000, output: 15000 };
  dayList(now, zone, 30).forEach((day, i) => {
    const value = values[i];
    const row = { usd: value * 2.1, tokens: value * 2600000, count: value, unpriced: 0 };
    daily[day] = { ...row, models: { "GPT-5.4": row } };
    total.usd += row.usd;
    total.tokens += row.tokens;
  });
  const reset = now + 408000000,
    start = reset - 604800000;
  const windows = [{ span: 10080, used: 11, reset, start, usd: 7.09, tokens: 6700000, count: 6, unpriced: 0 }];
  const points = [0, 1, 2, 3, 4, 5, 6, 8, 11].map((used, i) => ({ minute: start + i * 24000000, used }));
  const past = [80, 90, 15, 78, 100, 94, 60, 43, 90, 92, 55, 70, 91, 98, 23, 74, 89, 85, 99, 54].map((used, i) => ({
    reset: start - (19 - i) * 604800000,
    used,
  }));
  return {
    zone,
    device: "",
    days: 30,
    daily,
    total,
    windows: [...windows, { ...windows[0], start: start - 604800000, reset: start, usd: 151.95, tokens: 256000000 }],
    history: { points, past },
    quota: { at: now, plan: "pro_lite", windows, credits: "0" },
    email: "demo@example.com",
    status: { synced: now },
    peers: { Mac: now, Windows: now },
    devices: {
      Mac: { ...total, tokens: total.tokens * 0.6, usd: total.usd * 0.6 },
      Windows: { ...total, tokens: total.tokens * 0.4, usd: total.usd * 0.4 },
    },
    conflicts: 0,
    projects: ["Numerics", "Paper", "CodexBar"].map((label, i) => ({
      label,
      path: "~/Projects/" + label,
      ...total,
      usd: total.usd / (i + 2),
    })),
    sessions: [{ ...total, id: "ab12437c", label: "CodexBar", device: "Mac", at: now }],
  };
}
async function capture(win, update) {
  const output = process.env.FLEET_PREVIEW || process.cwd();
  const js = (code) => win.webContents.executeJavaScript(code);
  try {
    win.webContents.on("console-message", (info) => {
      if (info.level === "error") console.error(info.message);
    });
    nativeTheme.themeSource = "dark";
    await js("config.mode='hub'; config.device='Mac'; config.paired=true");
    update(fixture());
    win.setBounds({ x: 10, y: 10, width: 621, height: 900 });
    win.showInactive();
    await delay(350);
    await js("document.body.classList.add('left')");
    for (const name of ["card", "plan", "cost", "devices", "settings", "light"]) {
      if (name === "light") nativeTheme.themeSource = "light";
      await js("document.querySelector('[data-act=" + (name === "light" ? "cost" : name) + "]').click()");
      await delay(230);
      const state = await js(
        `[document.querySelector('aside').hidden,document.querySelector('main').scrollHeight,document.querySelector('aside').scrollHeight,document.querySelector('main').scrollWidth]`,
      );
      console.log(name, ...state);
      if (state[0] || state[3] > 310) throw Error("layout");
      if (!(await js("document.querySelector('.quota small').textContent.startsWith('4 天')"))) throw Error("reset");
      const image = await win.webContents.capturePage({
        x: 0,
        y: 0,
        width: 621,
        height: Math.max(state[1], state[2]) + 2,
      });
      fs.writeFileSync(path.join(output, name + ".png"), image.toPNG());
    }
    await js("document.querySelector('[data-metric=usd]').click()");
    if (!(await js("document.querySelector('.chosen').textContent==='费用'"))) throw Error("chart");
    app.exit(0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
}
async function checkTray(win, tray, update, show) {
  const { screen } = require("electron");
  const report = {};
  try {
    const sample = fixture();
    sample.quota.windows[0].used = 13;
    update(sample);
    await delay(250);
    show(true);
    const display = screen.getDisplayMatching(win.getBounds());
    report.display = { bounds: display.bounds, area: display.workArea, dpi: display.scaleFactor };
    report.tray = tray.getBounds();
    report.panels = [];
    for (const name of ["main", "plan", "cost", "settings", "closed"]) {
      if (name !== "main") {
        const command =
          name === "closed" ? "closeDetail()" : "document.querySelector('[data-act=" + name + "]').click()";
        await win.webContents.executeJavaScript(command);
      }
      await delay(250);
      const rect = win.getBounds();
      const physical = screen.dipToScreenRect(win, rect);
      report.panels.push({ name, rect, physical });
      const bottom = display.bounds.y + display.bounds.height;
      const workBottom = display.workArea.y + display.workArea.height;
      const taskbarTop = bottom - workBottom < 8 ? bottom - 48 : workBottom;
      if (rect.y + rect.height > taskbarTop || rect.height < Math.min(720, display.workArea.height - 60))
        throw Error("Popup exceeds usable screen bounds or is unexpectedly short: " + name);
      if (name === "main" || name === "cost") {
        const image = await win.webContents.capturePage();
        fs.writeFileSync(name + ".png", image.toPNG());
      }
    }
    win.hide();
  } catch (error) {
    report.error = error.message;
  }
  fs.writeFileSync("bounds.json", JSON.stringify(report, null, 2));
  app.exit(report.error ? 1 : 0);
}
module.exports = { capture, checkTray };
