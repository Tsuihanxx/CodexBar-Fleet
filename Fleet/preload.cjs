const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("fleet", {
  send: (action, value) => ipcRenderer.invoke("command", action, value),
  listen: (channel, fn) => {
    if (["data", "position", "reset"].includes(channel)) ipcRenderer.on(channel, (_, value) => fn(value));
  },
});

// Windows gives each tray entry a single square. Draw the actual numbers
// at high resolution so Explorer can resample them for the monitor DPI.
ipcRenderer.on("tray-meter", (_event, { session, weekly, value, dark }) => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d");
  // Transparent taskbars can show a light wallpaper even in dark mode.
  ctx.fillStyle = dark ? "rgba(16,20,26,.83)" : "rgba(250,250,250,.86)";
  ctx.beginPath();
  ctx.roundRect(0, 0, 64, 64, 10);
  ctx.fill();
  ctx.fillStyle = dark ? "#ffffff" : "#111317";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  function line(label, number, y) {
    ctx.font = '600 25px "Segoe UI",sans-serif';
    ctx.fillText(label, 10, y, 19);
    ctx.font = 'bold 34px "Segoe UI",sans-serif';
    ctx.fillText(String(number), 43, y, 41);
  }
  if (session !== null && weekly !== null) {
    line("S", session, 28);
    line("W", weekly, 61);
  } else {
    ctx.font = 'bold 51px "Segoe UI",sans-serif';
    ctx.fillText(value === null ? "–" : String(value), value === null ? 32 : 22, 44, value === null ? 54 : 42);
    if (value !== null) {
      ctx.font = 'bold 31px "Segoe UI",sans-serif';
      ctx.fillText("%", 53, 43, 19);
    }
    ctx.beginPath();
    ctx.roundRect(4, 51, 56, 9, 4.5);
    ctx.clip();
    ctx.globalAlpha = 0.35;
    ctx.fillRect(0, 51, 64, 9);
    ctx.globalAlpha = 1;
    ctx.fillRect(4, 51, (56 * (value ?? 0)) / 100, 9);
  }
  ipcRenderer.send("tray-image", canvas.toDataURL());
});
