import {
  confirmAction,
  openDialogModal,
  saveDialogModal,
  errorModal,
} from "./utils/dialogs";
import {
  config,
  configPath,
  configDir,
  registerConfigIPC,
} from "./utils/config";
import { app, BrowserWindow, ipcMain, shell, protocol } from "electron";
import { fromRoot, getIcon, getHost } from "./utils/functions";
import { APP_INFO, CLIENT_VERSION } from "./constants/main";
import { writeFile, readFile } from "fs/promises";
import electronUpdater from "electron-updater";

// JavaScript modules
import { userscripts } from "./utils/userscripts";
import keybinding from "./utils/keybinding";
import { swapper, resolveInside } from "./utils/swapper";

// Rust modules
import analytics from "../src-rust/analytics/index";
import drpc from "../src-rust/drpc/index";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "redline",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      bypassCSP: true,
      stream: true,
    },
  },
]);

const { autoUpdater } = electronUpdater;
let mainWindow: BrowserWindow | null = null;

const handleURL = (url: string): void => {
  drpc.setStatus(url);
  analytics.setEntry(url);
};

registerConfigIPC();
ipcMain.handle("open-from-path", (_, path: string) => {
  const target = resolveInside(configDir, path);
  return target ? shell.openPath(target) : "Invalid path";
});
ipcMain.handle("shell-open-url", (_, url: string) => {
  try {
    if (new URL(url).protocol === "https:") shell.openExternal(url);
  } catch {}
});
ipcMain.handle("get-app-info", () => APP_INFO);
ipcMain.handle("get-analytics-data", () => analytics.getAllData());

const createWindow = (initialURL: string): void => {
  mainWindow = new BrowserWindow({
    title: "Redline Client",
    icon: getIcon(),
    webPreferences: {
      preload: fromRoot("js-dist/preload.js"),
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  mainWindow.maximize();
  mainWindow.setMenu(null);
  mainWindow.setFullScreen(config.get("client.fullscreen") as boolean);
  mainWindow.on("page-title-updated", (e) => e.preventDefault());

  ipcMain.on("join-game", (_, url: string) => mainWindow!.loadURL(url));

  const { webContents } = mainWindow;
  ipcMain.on("update-url", (e) => e.reply("update-url", webContents.getURL()));
  webContents.on("will-prevent-unload", (e) => e.preventDefault());
  webContents.on("did-navigate-in-page", (_, url, isMainFrame) => {
    if (!isMainFrame) return;
    webContents.send("update-url", url);
    handleURL(url);
  });
  webContents.on("did-navigate", (_, url) => handleURL(url));
  webContents.on("did-fail-load", (_, code, __, ___, isMainFrame) => {
    if (isMainFrame && code === -105) errorModal(code); // ERR_NAME_NOT_RESOLVED
  });

  userscripts(webContents);
  keybinding(mainWindow);
  swapper(webContents)
    .catch((e) => console.error("Swapper error:", e))
    .then(() => {
      if (!webContents.isDestroyed()) webContents.loadURL(initialURL);
    });
};

if (process.platform === "linux") {
  const renderer = config.get("client.renderer");
  if (renderer === "OpenGL") app.commandLine.appendSwitch("use-angle", "gl");
  if (renderer === "Vulkan") app.commandLine.appendSwitch("use-angle", "vulkan");
}

if (config.get("client.fpsUncap")) {
  app.commandLine.appendSwitch("disable-frame-rate-limit");
  app.commandLine.appendSwitch("disable-gpu-vsync");
}

if (!app.requestSingleInstanceLock()) app.quit();

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.on("ready", () => {
  app.setAsDefaultProtocolClient("redline");

  let deeplinkURL: string | null = null;
  const deeplink = process.argv.find((arg) => arg.startsWith("redline:"));
  if (deeplink) {
    const { searchParams, hash } = new URL(deeplink);
    const queryPath = searchParams.get("url");
    const cleanPath = queryPath
      ? queryPath.replace(/^\/+/, "").replace(/\/+$/, "")
      : "";
    deeplinkURL = queryPath ? `https://${getHost()}/${cleanPath}${hash}` : null;
  }

  analytics.setTimeOffset(-new Date().getTimezoneOffset());

  drpc.init(
    config.get("discord.joinButton") as boolean,
    deeplinkURL || `https://${getHost()}`,
    CLIENT_VERSION,
  );

  createWindow(deeplinkURL || `https://${getHost()}`);

  const webContents = mainWindow!.webContents;

  // Updater
  let manualUpdateCheck = false;
  const sendUpdateError = (err?: Error) => {
    if (!manualUpdateCheck) return;
    manualUpdateCheck = false;
    webContents.send("client-update", {
      error: err?.message || "Failed to check for updates.",
    });
  };
  webContents.once("did-finish-load", () => {
    autoUpdater.checkForUpdates().catch(() => {});
  });
  autoUpdater.on("update-available", () => {
    manualUpdateCheck = false;
    webContents.send("client-update", null);
  });
  autoUpdater.on("update-not-available", () => {
    if (manualUpdateCheck) {
      manualUpdateCheck = false;
      webContents.send("client-update", "up-to-date");
    }
  });
  autoUpdater.on("error", (err) => sendUpdateError(err));
  autoUpdater.on("download-progress", (value) =>
    webContents.send("client-update", value),
  );
  autoUpdater.on("update-downloaded", () =>
    webContents.send("client-update", true),
  );
  ipcMain.on("client-update", (_, data) => {
    if (data === "update") autoUpdater.quitAndInstall();
  });
  ipcMain.on("check-for-updates", () => {
    manualUpdateCheck = true;
    autoUpdater.checkForUpdates().catch((err) => sendUpdateError(err));
  });

  ipcMain.on("relaunch", () =>
    confirmAction("Are you sure you want to relaunch the application?", () => {
      config.stopWatching();
      try {
        analytics.setLastEntry();
      } catch {}
      app.relaunch();
      app.exit(0);
    }),
  );

  ipcMain.on("default-settings", () =>
    confirmAction(
      "Are you sure you want to reset all settings to default?",
      () => config.default(),
    ),
  );

  config.startWatching();
  config.subscribe("discord.joinButton", (toggle) =>
    drpc.setJoinButton(toggle),
  );
  config.onChange(({ config: next, changedKeys }) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("config-changed", {
        config: next,
        changedKeys,
      });
    }
  });

  // Import/export settings
  ipcMain.on("import-client-settings", () =>
    openDialogModal(async (file) =>
      writeFile(configPath, await readFile(file, "utf8")),
    ),
  );
  ipcMain.on("export-client-settings", () =>
    saveDialogModal(async (file) =>
      writeFile(file, await readFile(configPath)),
    ),
  );
});

app.on("before-quit", () => {
  config.stopWatching();
  analytics.setLastEntry();
});
