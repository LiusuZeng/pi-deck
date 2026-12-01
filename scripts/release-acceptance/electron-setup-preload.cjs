const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("setup", {
  close: (runtimeId) => ipcRenderer.invoke("chat:closeSession", { runtimeId }),
  archive: (workspaceId) =>
    ipcRenderer.invoke("workspaces:archive", { workspaceId }),
});
