const $ = (s) => document.querySelector(s);
const menu = $("#menu"),
  detail = $("#detail"),
  panel = $("aside");
const { send, listen } = window.fleet;
const money = (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const token = (n) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const usd = (t) => (t.unpriced === t.count && t.count ? "未定价" : (t.unpriced ? "≥ " : "") + money(t.usd));
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const clip = (s) => '<span class="clip" title="' + esc(s) + '">' + esc(s) + "</span>";
let data,
  config,
  view = "",
  metric = "tokens",
  selectedDay = "",
  hover,
  settingsOpen = false;
const arrow = '<span class="arrow">›</span>';
function formatTime(at, clock = true) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: data.zone,
    month: "numeric",
    day: "numeric",
    ...(clock ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
  }).format(at);
}
function ago(at) {
  if (!at) return "等待同步";
  const minutes = Math.floor((Date.now() - at) / 60000);
  return minutes < 1
    ? "刚刚更新"
    : minutes < 60
      ? minutes + " 分钟前"
      : minutes < 1440
        ? Math.floor(minutes / 60) + " 小时前"
        : Math.floor(minutes / 1440) + " 天前";
}
function duration(ms) {
  const mins = Math.ceil(ms / 60000);
  if (mins <= 0) return "等待重置";
  if (mins < 60) return mins + " 分钟后重置";
  const hours = Math.floor(mins / 60);
  return (
    (hours < 24 ? hours + " 小时 " + (mins % 60) + " 分钟" : Math.floor(hours / 24) + " 天 " + (hours % 24) + " 小时") +
    "后重置"
  );
}
function row(label, action, trail = "") {
  return (
    '<button class="row ' +
    (action === view ? "active" : "") +
    '" data-act="' +
    action +
    '">' +
    label +
    (trail === ">" ? arrow : "<span>" + trail + "</span>") +
    "</button>"
  );
}
function allowance(w) {
  const remaining = Math.max(0, Math.round(100 - w.used));
  const expected = Math.max(0, Math.min(100, (w.reset - Date.now()) / (w.span * 600)));
  const delta = Math.round(remaining - expected);
  const pace = expected > 0 && remaining > 0 ? (remaining / expected).toFixed(1) + " 倍余量" : "";
  const progress = [20, 50, 80].map((x) => '<em style="left:' + x + '%"></em>').join("");
  return (
    '<div class="quota"><div class="split"><span class="strong">' +
    (w.span === 10080 ? "每周" : w.span === 300 ? "5 小时" : w.span / 60 + " 小时") +
    " 剩余 " +
    remaining +
    "%</span><small>" +
    duration(w.reset - Date.now()) +
    "</small></div>" +
    '<div class="meter"><i style="width:' +
    remaining +
    '%"></i>' +
    progress +
    '<em class="current" style="left:' +
    expected +
    '%"></em></div>' +
    "<p>" +
    (delta >= 0 ? "余量 " + delta + "% · 持续到重置" : "比均匀用量快 " + -delta + "%") +
    (pace ? " · " + pace : "") +
    "</p></div>"
  );
}
function bars(field, large = false) {
  const entries = Object.entries(data.daily);
  const max = Math.max(0, ...entries.map(([, day]) => day[field]));
  const label = field === "tokens" ? token : money;
  const columns = entries
    .map(([key, d]) => {
      const ratio = max ? d[field] / max : 0;
      const height = d[field] ? Math.max(2, ratio * 100) : 0;
      const title = key + " · " + usd(d) + " · " + token(d.tokens);
      return (
        '<button title="' +
        title +
        '" class="bar ' +
        (large && key === selectedDay ? "selected" : "") +
        '" data-day="' +
        key +
        '"><i style="height:' +
        height +
        "%;opacity:" +
        (large ? 1 : 0.44 + 0.56 * ratio) +
        '"></i></button>'
      );
    })
    .join("");
  const plot =
    '<div class="bars" style="gap:' + (data.days > 90 ? "0" : data.days > 30 ? "1" : "2") + 'px">' + columns + "</div>";
  if (!large) return '<div class="plot"><label>' + money(max).split(".")[0] + "</label>" + plot + "</div>";
  return (
    '<div class="chart"><div class="axis"><span>' +
    label(max) +
    "</span><span>" +
    label(max / 2) +
    "</span><span>0</span></div><div>" +
    plot +
    '<div class="split minor"><span>' +
    entries[0][0].slice(5) +
    "</span><span>" +
    entries.at(-1)[0].slice(5) +
    "</span></div></div></div>"
  );
}
function summary() {
  const { quota, total, days, windows, status } = data;
  const today = Object.values(data.daily).at(-1);
  const win = windows[0];
  const item = (title, num) => "<div><p>" + title + "</p><b>" + num + "</b></div>";
  const stats =
    item("今日", usd(today)) +
    item("估算：当前窗口", win ? usd(win) : "—") +
    item("最近 token 用量", token(today.tokens)) +
    item("估算：当前窗口 token 用量", win ? token(win.tokens) : "—") +
    item(days + "d", usd(total)) +
    item("近 " + days + " 天 token 用量", token(total.tokens));
  const recent = windows
    .slice(0, 2)
    .map(
      (w, i) =>
        '<div class="recent"><div class="split"><span>' +
        (i ? "上个观测窗口" : "当前窗口") +
        "</span><b>" +
        usd(w) +
        " · " +
        token(w.tokens) +
        "</b></div><p>估算：" +
        formatTime(w.start) +
        " – " +
        formatTime(w.reset) +
        "</p></div>",
    )
    .join("");
  const plan = String(quota?.plan || "")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (s) => s.toUpperCase());
  return (
    '<section tabindex="0" class="card ' +
    (view === "card" ? "active" : "") +
    '" data-act="card"><header class="split"><strong>Codex</strong>' +
    clip(data.email) +
    arrow +
    '</header><div class="split minor"><span>' +
    (status.refreshing ? "正在刷新" : quota ? ago(quota.at) : "等待额度") +
    "</span><span>" +
    esc(plan) +
    "</span></div><hr>" +
    (quota?.windows || []).map(allowance).join("") +
    (status.quotaError ? '<p class="warn">' + esc(status.quotaError) + " · 显示上次结果</p>" : "") +
    '<div class="grid">' +
    stats +
    "</div>" +
    bars("usd") +
    (recent ? "<p>最近窗口</p>" + recent : "") +
    '<div class="footnote">已记录 Token 小计' +
    (total.unpriced ? " · " + total.unpriced + " 条未定价" : "") +
    (data.conflicts ? " · " + data.conflicts + " 条冲突" : "") +
    "<br>根据 Token 用量估算 · 不是订阅账单</div></section>"
  );
}
function render() {
  const mod = navigator.platform.includes("Mac") ? "⌘ " : "Ctrl+";
  const bottom =
    "<hr>" +
    row("刷新", "refresh", mod + "R") +
    row("设置…", "settings", mod + ",") +
    row("关于 CodexBar Fleet (v" + esc(config.version) + ")", "about") +
    row("退出", "quit", mod + "Q");
  if (!data || data.error) {
    menu.innerHTML =
      '<section class="card"><h2>Codex</h2><p>' + esc(data?.error || "正在读取本机用量…") + "</p></section>" + bottom;
    return;
  }
  const { quota, status, peers } = data;
  const balance = quota?.credits;
  const sync = status.syncError
    ? "同步未完成"
    : status.scan?.done < status.scan?.total
      ? "索引 " + status.scan.done + " / " + status.scan.total
      : config.mode === "off"
        ? "未开启同步"
        : Object.keys(peers).length + " 台设备 · " + ago(status.synced);
  menu.innerHTML =
    summary() +
    '<hr><div class="credits"><h2>额度</h2><div class="meter"></div><p>' +
    (balance === null || balance === undefined ? "暂无余额数据" : esc(balance) + " 剩余") +
    "</p></div>" +
    row("购买额度…", "usage") +
    "<hr>" +
    row("套餐用量", "plan", ">") +
    row("费用", "cost", ">") +
    "<hr>" +
    row(
      "<b>" + esc(data.device || (config.mode === "off" ? "本机" : "全部设备")) + "</b><small>" + sync + "</small>",
      "devices",
      ">",
    ) +
    row("System Account", "account", ">") +
    row("用量仪表盘", "usage") +
    row("状态页", "status", ">") +
    bottom;
}
function costs() {
  if (!data.daily[selectedDay]) selectedDay = Object.keys(data.daily).at(-1);
  const periods = [7, 30, 90, 180, 365]
    .map((n) => "<option " + (n === data.days ? "selected" : "") + ' value="' + n + '">近 ' + n + " 天</option>")
    .join("");
  const segment = (id, s) =>
    '<button class="' + (metric === id ? "chosen" : "") + '" data-metric="' + id + '">' + s + "</button>";
  const projects = data.projects
    .map(
      (p) =>
        '<div class="entry"><div class="split">' +
        clip(p.label) +
        "<span>" +
        usd(p) +
        " · " +
        token(p.tokens) +
        ' token</span></div><small class="clip">' +
        esc(p.path) +
        "</small></div>",
    )
    .join("");
  detail.innerHTML =
    bars(metric, true) +
    '<div class="split"><select style="width:108px" id="period">' +
    periods +
    '</select><div class="segments">' +
    segment("tokens", "token") +
    segment("usd", "费用") +
    '</div></div><div id="models"></div>' +
    "<p>估算总计（近 " +
    data.days +
    " 天）：" +
    usd(data.total) +
    "</p><p>根据 Token 用量估算 · 不是订阅账单</p><section><p>项目</p>" +
    projects +
    '</section><div class="split"><p>会话（近 ' +
    data.days +
    " 天）</p><p>" +
    data.sessions.length +
    "</p></div>" +
    '<input id="search" placeholder="搜索项目、设备或会话编号"><div id="sessions"></div>';
  function list() {
    const search = $("#search").value.trim().toLowerCase();
    $("#sessions").innerHTML = data.sessions
      .filter((s) => [s.label, s.id, s.device].join(" ").toLowerCase().includes(search))
      .map(
        (s) =>
          '<div class="entry"><div class="split">' +
          clip(s.label) +
          "<span>" +
          usd(s) +
          "</span></div><small>" +
          esc(s.device) +
          " · " +
          formatTime(s.at) +
          " · " +
          s.id +
          "</small><small>" +
          token(s.input) +
          " input · " +
          token(s.cached) +
          " cached · " +
          token(s.output) +
          " output</small></div>",
      )
      .join("");
  }
  $("#period").onchange = (e) => send("query", { device: data.device, days: +e.target.value });
  $("#search").oninput = list;
  list();
  selectDay(selectedDay);
}
function selectDay(key) {
  selectedDay = key;
  const day = data.daily[key];
  if (!day || !$("#models")) return;
  detail.querySelectorAll(".bar").forEach((b) => b.classList.toggle("selected", b.dataset.day === key));
  $("#models").innerHTML =
    "<p>" +
    key +
    " · " +
    usd(day) +
    " · " +
    token(day.tokens) +
    " tokens</p>" +
    Object.entries(day.models)
      .sort((a, b) => b[1][metric] - a[1][metric])
      .map(
        ([name, m]) =>
          '<div class="model">' + esc(name) + "<small>" + usd(m) + " · " + token(m.tokens) + "</small></div>",
      )
      .join("");
}
function plan() {
  const w = data.quota?.windows[0];
  if (!w) {
    detail.textContent = "暂无套餐额度数据";
    return;
  }
  const start = w.reset - w.span * 60000;
  const points = data.history.points.map((p) => [
    Math.max(0, ((p.minute - start) / (w.reset - start)) * 246),
    p.used * 1.29,
  ]);
  const path = points.map(([x, y], i) => (i ? "H" + x + "V" : "M" + x + " ") + y).join(" ");
  const last = points.at(-1);
  const graph =
    '<svg viewBox="0 0 277 137">' +
    [0, 50, 100]
      .map(
        (x) =>
          '<path stroke="var(--stroke)" d="M0 ' +
          (x * 1.29 + 3) +
          'h250"/><text x="276" text-anchor="end" y="' +
          (x * 1.29 + 6) +
          '">' +
          (100 - x) +
          "</text>",
      )
      .join("") +
    '<path d="M0 3L250 132" stroke="var(--muted)" stroke-dasharray="4 4"/>' +
    (last
      ? '<g transform="translate(0,3)"><path fill="none" stroke="var(--accent)" stroke-width="2" d="' +
        path +
        '"/><circle cx="' +
        last[0] +
        '" cy="' +
        last[1] +
        '" r="3.5" fill="var(--accent)"/></g>'
      : "") +
    "</svg>";
  detail.innerHTML =
    graph +
    '<div class="split minor"><span>' +
    formatTime(start) +
    "</span><span>" +
    formatTime(w.reset) +
    "</span></div>" +
    "<section><p>" +
    Math.round(100 - w.used) +
    "% 剩余用量</p><p>" +
    ago(data.quota.at) +
    " · 虚线表示均匀使用</p></section><hr><p>历史窗口 · 已用比例</p>" +
    '<div class="planbars">' +
    data.history.past
      .map((p, i) => '<button data-plan="' + i + '"><i style="height:' + p.used + '%"></i></button>')
      .join("") +
    '</div><p id="planHint"></p>';
  planHint(data.history.past.length - 1);
}
function planHint(i) {
  const item = data.history.past[i];
  $("#planHint").textContent = item
    ? formatTime(item.reset) + " 重置 · 观测到已用 " + Math.round(item.used) + "%"
    : "暂无历史窗口";
}
function devices() {
  const { status, peers } = data;
  const names = new Set([...Object.keys(peers), ...Object.keys(data.devices)]);
  detail.innerHTML =
    "<h2>设备用量 · 近 " +
    data.days +
    " 天</h2>" +
    ["", ...names]
      .map((name) => {
        const total = data.devices[name];
        return (
          '<button class="row ' +
          (name === data.device ? "active" : "") +
          '" data-device="' +
          esc(name) +
          '">' +
          clip(name || "全部设备") +
          "<span>" +
          (!name ? "" : total ? token(total.tokens) + " · " + usd(total) : "0") +
          "</span></button>" +
          (name
            ? '<p class="statusnote">' +
              (name === config.device ? "本机" : peers[name] ? ago(peers[name]) : "未确定执行设备") +
              "</p>"
            : "")
        );
      })
      .join("") +
    "<hr><p>" +
    esc(data.zone) +
    " · " +
    (config.mode === "hub" ? "个人中心" : config.mode === "cloud" ? "iCloud Drive" : "仅本机") +
    '</p><p class="warn">' +
    esc(status.syncError) +
    "</p><p>本机扫描 " +
    (status.scan?.done || 0) +
    " 个文件，读取失败 " +
    (status.scan?.errors || 0) +
    " 个。全历史另有 " +
    (status.scan?.excluded || 0) +
    " 条旧记录或非本订阅记录未计入。</p><p>所选期间按目录归属 " +
    data.total.assumed +
    " 条，冲突 " +
    data.conflicts +
    " 条。</p>" +
    row("同步设置…", "settings");
}
function settings() {
  settingsOpen = true;
  const field = (name, title, type = "text", value = config[name]) =>
    "<label>" + title + '<input type="' + type + '" name="' + name + '" value="' + esc(value) + '"></label>';
  detail.innerHTML =
    '<h2>设置</h2><form><label>同步方式<select name="mode"><option value="off">仅本机</option><option value="hub">个人中心</option><option value="cloud">iCloud Drive</option></select></label>' +
    field("device", "设备名称") +
    '<section id="hub">' +
    field("url", "中心地址") +
    field("key", config.paired ? "配对密钥（留空保留）" : "配对密钥", "password", "") +
    "</section>" +
    '<section id="cloud">' +
    field("folder", "共享文件夹") +
    '<button type="button" class="button" id="choose">选择文件夹…</button><p>两台 Mac 选择同一个 iCloud Drive 文件夹，使用不同的设备名称。</p></section>' +
    field("zone", "统计时区（组内采用中心或首台设备设置）") +
    field("extra", "额外 Codex 目录（可选，如 WSL）", "text", config.extraHomes?.[0] || "") +
    '<label><input name="trust" type="checkbox" ' +
    (config.trustHome ? "checked" : "") +
    "> 仅此订阅使用上述目录，计入无账号标识的旧请求</label>" +
    '<label><input name="login" type="checkbox" ' +
    (config.login ? "checked" : "") +
    "> 登录时启动</label>" +
    '<p class="warn" id="saveError"></p><button class="button primary">保存</button></form>';
  const form = $("form"),
    fields = form.elements;
  fields.mode.value = config.mode;
  fields.mode.onchange = () => {
    $("#hub").hidden = fields.mode.value !== "hub";
    $("#cloud").hidden = fields.mode.value !== "cloud";
  };
  fields.mode.onchange();
  $("#choose").onclick = async () => {
    const dir = await send("folder");
    if (dir) fields.folder.value = dir;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const value = Object.fromEntries(new FormData(form));
    value.trustHome = fields.trust.checked;
    value.login = fields.login.checked;
    value.extraHomes = value.extra ? [value.extra] : [];
    const saved = await send("save", value);
    if (saved.error) {
      $("#saveError").textContent = saved.error;
      return;
    }
    config = saved.config;
    closeDetail();
  };
}
function layout() {
  send("layout", {
    side: !panel.hidden,
    height: Math.max(menu.offsetHeight + 2, panel.hidden ? 0 : Math.min(850, detail.offsetHeight + 2)),
  });
}
function closeDetail() {
  clearTimeout(hover);
  settingsOpen = false;
  panel.hidden = true;
  detail.replaceChildren();
  view = "";
  render();
  layout();
}
function openDetail(name) {
  if (!data?.total && !["settings", "about"].includes(name)) return;
  if (view === name && settingsOpen) return;
  settingsOpen = false;
  view = name;
  panel.hidden = false;
  panel.scrollTop = 0;
  render();
  if (name === "cost" || name === "card") costs();
  if (name === "plan") plan();
  if (name === "devices") devices();
  if (name === "settings") settings();
  if (name === "account")
    detail.innerHTML =
      "<h2>System Account</h2><p>" +
      esc(data.email) +
      "</p><p>跟随本机 Codex 的 ChatGPT 登录状态。请在 Codex 中切换账号。</p>" +
      row("打开 Codex", "login");
  if (name === "about")
    detail.innerHTML =
      "<h2>CodexBar Fleet</h2><p>v" + esc(config.version) + " · 基于 CodexBar · MIT</p>" + row("项目主页", "github");
  layout();
}
const subs = ["cost", "plan", "devices", "account", "card"];
function action(name) {
  clearTimeout(hover);
  if (subs.includes(name) || ["settings", "about"].includes(name)) openDetail(name);
  else if (name === "refresh") send("query", { refresh: true });
  else if (name === "quit") send("quit");
  else if (name) send("open", name);
}
menu.onmouseover = (e) => {
  if (settingsOpen) return;
  const name = e.target.closest("[data-act]")?.dataset.act;
  clearTimeout(hover);
  if (name && name !== view) hover = setTimeout(() => (subs.includes(name) ? openDetail(name) : closeDetail()), 180);
};
menu.onmouseleave = () => clearTimeout(hover);
document.onclick = (e) => {
  const el = e.target.closest("[data-act],button");
  if (!el) return;
  if (el.dataset.metric) {
    metric = el.dataset.metric;
    costs();
  } else if (el.dataset.device !== undefined) {
    send("query", { device: el.dataset.device, days: data.days });
    closeDetail();
  } else action(el.dataset.act);
};
detail.onmouseover = (e) => {
  const button = e.target.closest("button");
  if (button?.dataset.day) selectDay(button.dataset.day);
  if (button?.dataset.plan) planHint(+button.dataset.plan);
};
document.onkeydown = (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  const name = { r: "refresh", ",": "settings", q: "quit" }[e.key.toLowerCase()];
  if (name) {
    e.preventDefault();
    action(name);
  }
};
function update(next) {
  const change = !data || !next?.total || data.days !== next.days || data.device !== next.device;
  if (next?.error && data?.total) selectedDay = "";
  data = next;
  if (!config) return;
  render();
  layout();
  if (view && !settingsOpen && !$("#search")?.value && document.activeElement !== $("#search")) {
    if (!data?.total) closeDetail();
    else if (change || panel.scrollTop === 0) openDetail(view);
  }
}
listen("reset", () => {
  if (config) {
    closeDetail();
    $("main").scrollTop = 0;
  }
});
listen("position", ({ left, bottom, compact }) => {
  document.body.classList.toggle("compact", compact);
  document.body.classList.toggle("left", left);
  document.body.classList.toggle("bottom", bottom);
});
listen("data", update);
send("init").then((result) => {
  config = result.config;
  update(data || result.latest);
  new ResizeObserver(layout).observe(menu);
  new ResizeObserver(layout).observe(detail);
});
