// Provider-free Electron setup fixture. This is NOT the application under test.
const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
if (!process.env.PD_SETUP_HOME) throw new Error("Owned setup home required");
app.setPath("userData", process.env.PD_SETUP_HOME);
app.commandLine.appendSwitch("disable-background-networking");
globalThis.__setup = { closeCalls: [], archiveCalls: [] };
ipcMain.handle("chat:closeSession", async (_event, { runtimeId }) => {
  globalThis.__setup.closeCalls.push(runtimeId);
  return { ok: true, data: { runtimeId, fixture: "provider-free" } };
});
ipcMain.handle("workspaces:archive", async (_event, { workspaceId }) => {
  globalThis.__setup.archiveCalls.push(workspaceId);
  return { ok: true, data: { workspaceId, fixture: "provider-free" } };
});
app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "electron-setup-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  await window.loadURL(
    "data:text/html," +
      encodeURIComponent(
        `<title>Provider-free preload verification</title><p>No application or provider is loaded.</p><input id="keys" aria-label="Headless input"><div id="scroll" class="timeline-scroll" style="height:150px;width:400px;overflow:auto"><section role="region" aria-label="Parallel task sessions">${Array.from({ length: 12 }, (_, i) => `<article role="listitem" style="height:60px">Fixture row ${i + 1}</article>`).join("")}</section><div style="height:2000px">Native wheel target</div></div><script>window.inputReceipts=[];window.addEventListener('keydown',e=>window.inputReceipts.push({type:e.type,key:e.key,trusted:e.isTrusted}),true);document.querySelector('#scroll').addEventListener('wheel',e=>window.inputReceipts.push({type:e.type,deltaY:e.deltaY,trusted:e.isTrusted}),true);</script>`,
      ),
  );
});
