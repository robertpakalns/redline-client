import { BrowserWindow, dialog, net, protocol, WebContents } from "electron";
import { BLOCKED_DOMAINS } from "../constants/main";
import { SwapperStore } from "./swapperStore";
import { DOMAINS } from "../constants/shared";
import { config, configDir } from "./config";
import { fromRoot } from "./functions";
import { lstat } from "fs/promises";
import { resolve, sep } from "path";
import { pathToFileURL } from "url";

// Resolve the path and make sure it stays inside the allowed directory
export const resolveInside = (base: string, target: string): string | null => {
  const root = resolve(base);
  const full = resolve(root, target);
  return full.startsWith(root + sep) ? full : null;
};

const registerRedlineProtocol = (
  webContents: WebContents,
  store: SwapperStore,
): void => {
  // Only a new main document resets highlights. Ignore late responses from the old page.
  let page = 0;
  webContents.on("did-navigate", () => {
    page++;
    store.resetPageHits();
  });
  protocol.handle("redline", async ({ url }) => {
    const requestPage = page;
    const u = new URL(url);

    const assetName = u.searchParams.get("asset");
    const relPath = u.searchParams.get("path");

    let localPath: string | null;
    if (relPath)
      localPath = resolveInside(
        fromRoot("assets"),
        relPath.replace(/^assets[\/\\]/, ""),
      );
    else if (assetName && store.matches(assetName))
      localPath = resolveInside(store.folder, assetName);
    else return new Response(null, { status: 404 });

    if (!localPath) return new Response(null, { status: 403 });

    try {
      const response = await net.fetch(pathToFileURL(localPath).toString());
      if (
        !relPath &&
        assetName &&
        response.ok &&
        requestPage === page &&
        !webContents.isDestroyed() &&
        store.markPageHit(assetName)
      )
        webContents.send("swapper-hit", assetName);
      return response;
    } catch {
      return new Response(null, { status: 404 });
    }
  });
};

export const swapper = async (webContents: WebContents): Promise<void> => {
  const store = new SwapperStore(configDir, (state, refresh) => {
    if (!webContents.isDestroyed())
      webContents.send("swapper-changed", state, refresh);
  });
  registerRedlineProtocol(webContents, store);
  webContents.ipc.handle("swapper-get", () => store.state);
  webContents.ipc.handle("swapper-toggle", (_, name, enabled) =>
    store.toggle(name, enabled),
  );
  webContents.ipc.handle("swapper-add", async () => {
    const win = BrowserWindow.fromWebContents(webContents);
    const options = { properties: ["openFile" as const] };
    const { canceled, filePaths } = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (canceled || !filePaths.length) return false;
    await store.addFile(filePaths[0]);

    return true;
  });
  const { webRequest } = webContents.session;
  webContents.once("destroyed", () => {
    store.stop();
    protocol.unhandle("redline");
    webRequest.onBeforeRequest(null);
  });

  webRequest.onBeforeRequest(async ({ url }, callback): Promise<void> => {
    try {
      const { protocol, host, pathname } = new URL(url);

      if (protocol === "file:") return callback({});

      // Block ads and other scripts which are not Kirka related
      if (config.getAll().client.adblocker && BLOCKED_DOMAINS.has(host))
        return callback({ cancel: true });

      if (DOMAINS.has(host)) {
        const fileName = decodeURIComponent(pathname.split("/").pop()!);
        if (
          store.matches(fileName) &&
          (await lstat(resolve(store.folder, fileName))).isFile()
        )
          return callback({
            redirectURL: `redline://local?asset=${encodeURIComponent(fileName)}`,
          });
      }
    } catch (e) {
      console.error("Request hook error:", e);
    }

    callback({});
  });

  await store.start();
};
