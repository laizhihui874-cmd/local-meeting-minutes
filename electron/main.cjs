const { app, BrowserWindow, Menu, dialog, shell } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let mainWindow = null;
let backendModule = null;

const legacyUserDataPath = path.join(app.getPath("appData"), "本地会议纪要助手");
app.setName("MeetQuill");
app.setPath("userData", legacyUserDataPath);

async function createWindow() {
  const serverUrl = await startBackend();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 680,
    title: "MeetQuill",
    backgroundColor: "#f6f5f2",
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  await mainWindow.loadURL(serverUrl);
}

async function startBackend() {
  const appRoot = path.resolve(__dirname, "..");
  process.env.NODE_ENV = "production";
  process.env.PORT = "0";
  process.env.MEETING_MINUTES_APP_ROOT = appRoot;
  process.env.MEETING_MINUTES_HOME = app.getPath("userData");

  const serverPath = path.join(appRoot, "src", "server.js");
  backendModule = await import(pathToFileURL(serverPath).href);
  const server = backendModule.server;

  if (!server.listening) {
    await new Promise((resolve) => server.once("listening", resolve));
  }

  return backendModule.getLocalServerUrl();
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  try {
    await createWindow();
  } catch (error) {
    dialog.showErrorBox("应用启动失败", error?.message || String(error));
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow().catch((error) => {
      dialog.showErrorBox("应用启动失败", error?.message || String(error));
    });
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  backendModule?.server?.close();
});
