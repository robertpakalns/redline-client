import { app, BrowserWindow, ipcMain } from "electron";
import { config, defaultConfig } from "./config";

const resolveKeybinds = () => {
  const enabled = (config.get("keybinding.enable") as boolean) ?? false;
  return {
    ...(enabled
      ? (config.get(
          "keybinding.content",
        ) as typeof defaultConfig.keybinding.content)
      : defaultConfig.keybinding.content),
  };
};

const keybinding = (mainWindow: BrowserWindow): void => {
  const { webContents } = mainWindow;

  let k = resolveKeybinds();

  const newSet = () =>
    new Set<string>([
      k.CloseModal,
      k.MenuModal,
      k.Reload,
      k.Fullscreen,
      k.DevTools,
    ]);

  let keySet = newSet();
  const justChanged = new Set<string>();
  let listeningForKeybind = false;

  const onJustChanged = (_: Electron.IpcMainEvent, code: string) => {
    justChanged.add(code);
  };
  const onListening = (_: Electron.IpcMainEvent, listening: boolean) => {
    listeningForKeybind = listening;
  };
  ipcMain.on("keybind-just-changed", onJustChanged);
  ipcMain.on("keybind-listening", onListening);

  const unsubscribe = config.subscribe("keybinding", () => {
    k = resolveKeybinds();
    keySet = newSet();
  });

  mainWindow.on("closed", () => {
    unsubscribe();
    ipcMain.off("keybind-just-changed", onJustChanged);
    ipcMain.off("keybind-listening", onListening);
  });

  webContents.on("before-input-event", (e, input) => {
    if (listeningForKeybind) return;

    if (keySet.has(input.code)) e.preventDefault();

    if (justChanged.has(input.code)) {
      if (input.type === "keyUp") justChanged.delete(input.code);
      return;
    }

    if (input.code === "F4" && input.alt) {
      e.preventDefault();
      app.quit();
    }

    // Ctrl + Shift + C
    if (
      input.type === "keyDown" &&
      input.control &&
      input.shift &&
      input.key.toLowerCase() === "c"
    ) {
      e.preventDefault();
      webContents.toggleDevTools();
    }

    const isKeyDown = input.type === "keyDown";

    switch (input.code) {
      case k.CloseModal:
        // Escape is handled on keyUp (pointer lock); other keys on keyDown,
        // since a suppressed keyDown may prevent the keyUp from arriving
        if (input.type === (input.code === "Escape" ? "keyUp" : "keyDown"))
          webContents.send("toggle-window", "null");
        break;
      case k.MenuModal:
        if (isKeyDown) webContents.send("toggle-window", "menuModal");
        break;
      case k.Reload:
        if (isKeyDown) webContents.reload();
        break;
      case k.Fullscreen:
        if (isKeyDown) mainWindow.setFullScreen(!mainWindow.isFullScreen());
        break;
      case k.DevTools:
        if (isKeyDown) webContents.toggleDevTools();
        break;
    }
  });
};

export default keybinding;
