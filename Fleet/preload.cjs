const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("fleet", {
  send: (action, value) => ipcRenderer.invoke("command", action, value),
  listen: (channel, fn) => {
    if (["data", "left", "reset"].includes(channel)) ipcRenderer.on(channel, (_, value) => fn(value));
  },
});
