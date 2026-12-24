const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pilot", {
  level: (fn) => ipcRenderer.on("dashboard:level", (_, level) => fn(level)),
  transcript: (fn) => ipcRenderer.on("dashboard:transcript", (_, text) => fn(text)),
  send: (op, data) => ipcRenderer.invoke("dashboard:action", op, data),
  watch: (fn) => ipcRenderer.on("dashboard:event", (_, data) => fn(data)),
});
