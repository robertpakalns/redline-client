import { protocol, net, WebContents } from "electron";
import { mkdir, readdir, access } from "fs/promises";
import { BLOCKED_DOMAINS } from "../constants/main";
import { DOMAINS } from "../constants/shared";
import { config, configDir } from "./config";
import { watch, type FSWatcher } from "fs";
import { join, resolve, sep } from "path";
import { fromRoot } from "./functions";
import { pathToFileURL } from "url";

// Resolve the path and make sure it stays inside the allowed directory
export const resolveInside = (base: string, target: string): string | null => {
  const root = resolve(base);
  const full = resolve(root, target);
  return full.startsWith(root + sep) ? full : null;
};

const swapperFolder = join(configDir, "swapper");

export const registerRedlineProtocol = (): void => {
  protocol.handle("redline", async ({ url }) => {
    const u = new URL(url);

    const assetName = u.searchParams.get("asset");
    const relPath = u.searchParams.get("path");

    let localPath: string | null;
    if (relPath)
      localPath = resolveInside(
        fromRoot("assets"),
        relPath.replace(/^assets[\/\\]/, ""),
      );
    else if (assetName) localPath = resolveInside(swapperFolder, assetName);
    else return new Response(null, { status: 404 });

    if (!localPath) return new Response(null, { status: 403 });

    try {
      await access(localPath);
      return net.fetch(pathToFileURL(localPath).toString());
    } catch {
      return new Response(null, { status: 404 });
    }
  });
};

// Watches the swapper folder and caches available filenames
const createSwapper = () => {
  let files = new Set<string>();
  let watcher: FSWatcher | null = null;
  let reloadTimer: NodeJS.Timeout | null = null;

  const refreshFiles = async (): Promise<void> => {
    try {
      await mkdir(swapperFolder, { recursive: true });
      files = new Set<string>(await readdir(swapperFolder));
    } catch (e) {
      console.error("Swapper: failed to read swapper folder", e);
    }
  };

  const start = async (): Promise<void> => {
    await refreshFiles();
    if (watcher) return;

    try {
      watcher = watch(swapperFolder, () => {
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          reloadTimer = null;
          void refreshFiles();
        }, 120);
      });
    } catch (e) {
      console.error("Swapper: failed to watch swapper folder", e);
    }
  };

  const stop = (): void => {
    if (reloadTimer) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    }
    watcher?.close();
    watcher = null;
    files.clear();
  };

  const hasFile = async (name: string): Promise<boolean> => {
    if (!files.has(name)) return false;
    try {
      await access(join(swapperFolder, name));
      return true;
    } catch {
      return false;
    }
  };

  return { start, stop, hasFile };
};

// Adblocker: independent of the swapper; never depends on filesystem state
const isBlocked = (host: string): boolean => BLOCKED_DOMAINS.has(host);

export const swapper = async (webContents: WebContents): Promise<void> => {
  let adblockerEnabled = config.get("client.adblocker") as boolean;
  let swapperEnabled = config.get("client.swapper") as boolean;

  const swapperStore = createSwapper();
  const init = swapperEnabled ? swapperStore.start() : Promise.resolve();

  const unsubAdblocker = config.subscribe("client.adblocker", (enabled) => {
    adblockerEnabled = enabled as boolean;
  });
  const unsubSwapper = config.subscribe("client.swapper", (enabled) => {
    swapperEnabled = enabled as boolean;
    if (swapperEnabled) swapperStore.start();
    else swapperStore.stop();
  });

  webContents.once("destroyed", () => {
    unsubAdblocker();
    unsubSwapper();
    swapperStore.stop();
  });

  webContents.session.webRequest.onBeforeRequest(
    async ({ url }, callback): Promise<void> => {
      try {
        const { protocol, host, pathname } = new URL(url);

        if (protocol === "file:") return callback({});

        // Block ads and other scripts which are not Kirka related
        if (adblockerEnabled && isBlocked(host))
          return callback({ cancel: true });

        if (swapperEnabled && DOMAINS.has(host)) {
          const fileName = pathname.split("/").pop();
          if (fileName && (await swapperStore.hasFile(fileName)))
            return callback({
              redirectURL: `redline://local?asset=${encodeURIComponent(fileName)}`,
            });
        }
      } catch (e) {
        console.error("Request hook error:", e);
      }

      callback({});
    },
  );

  await init;
};
