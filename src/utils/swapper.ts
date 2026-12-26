import { protocol, net, WebContents } from "electron";
import { mkdir, readdir, access } from "fs/promises";
import { BLOCKED_DOMAINS } from "../constants/main";
import { DOMAINS } from "../constants/shared";
import { Config, configDir } from "./config";
import { join, resolve, sep } from "path";
import { fromRoot } from "./functions";
import { pathToFileURL } from "url";

const config = new Config();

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

// Swapper: returns a checker for files placed in the swapper folder
const createSwapper = async (): Promise<(name: string) => Promise<boolean>> => {
  let files = new Set<string>();
  try {
    await mkdir(swapperFolder, { recursive: true });
    files = new Set<string>(await readdir(swapperFolder));
  } catch (e) {
    console.error("Swapper: failed to read swapper folder", e);
  }

  return async (name) => {
    if (!files.has(name)) return false;
    try {
      await access(join(swapperFolder, name));
      return true;
    } catch {
      return false;
    }
  };
};

// Adblocker: independent of the swapper; never depends on filesystem state
const isBlocked = (host: string): boolean => BLOCKED_DOMAINS.has(host);

export const swapper = async (webContents: WebContents): Promise<void> => {
  const { adblocker, swapper } = config.get("client") as {
    adblocker: boolean;
    swapper: boolean;
  };

  let hasSwapFile: (name: string) => Promise<boolean> = async () => false;

  webContents.session.webRequest.onBeforeRequest(
    async ({ url }, callback): Promise<void> => {
      try {
        const { protocol, host, pathname } = new URL(url);

        if (protocol === "file:") return callback({});

        // Block ads and other scripts which are not Kirka related
        if (adblocker && isBlocked(host)) return callback({ cancel: true });

        if (swapper && DOMAINS.has(host)) {
          const fileName = pathname.split("/").pop();
          if (fileName && (await hasSwapFile(fileName)))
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

  if (swapper) hasSwapFile = await createSwapper();
};
