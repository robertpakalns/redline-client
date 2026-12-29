import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  writeFile,
} from "fs/promises";
import { watch, type FSWatcher } from "fs";
import { basename, join, resolve } from "path";

interface SwapperConfig {
  enabled: boolean;
  files: Record<string, boolean>;
}

const defaultConfig: SwapperConfig = { enabled: false, files: {} };

export interface SwapperState extends SwapperConfig {
  hasDirectories: boolean;
  pageHits: Set<string>;
  error: string | null;
}

type Toggle = { name: string | null; enabled: boolean };

export class SwapperStore {
  readonly folder: string;
  private path: string;
  private watchers: FSWatcher[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private folderChanged = false;
  private queue = Promise.resolve();
  private config = defaultConfig;
  private pageHits = new Set<string>();
  private hasDirectories = false;
  private error: string | null = null;

  constructor(
    private dir: string,
    private notify: (state: SwapperState, refresh: boolean) => void,
  ) {
    this.folder = join(dir, "swapper");
    this.path = join(dir, "swapper.json");
  }

  get state(): SwapperState {
    return {
      ...this.config,
      pageHits: new Set(this.pageHits),
      hasDirectories: this.hasDirectories,
      error: this.error,
    };
  }

  matches(name: string): boolean {
    return this.config.enabled && this.config.files[name] === true;
  }

  resetPageHits(): void {
    this.pageHits.clear();
  }

  markPageHit(name: string): boolean {
    if (this.pageHits.has(name) || !Object.hasOwn(this.config.files, name))
      return false;
    this.pageHits.add(name);

    return true;
  }

  async start(): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    const schedule = (folder: boolean) => {
      this.folderChanged ||= folder;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        void this.sync(this.folderChanged);
        this.folderChanged = false;
      }, 120);
    };

    const watchError = (error: Error) => {
      console.error("Swapper watcher failed", error);
      this.error =
        "Unable to watch the swapper folder. Restart the client to retry.";
      this.notify(this.state, false);
    };
    this.watchers.push(
      watch(this.folder, () => schedule(true)).on("error", watchError),
    );
    // Watch the parent so editor saves that replace the JSON file still work.
    this.watchers.push(
      watch(this.dir, (_, name) => {
        if (!name || name === "swapper.json") schedule(false);
      }).on("error", watchError),
    );
    await this.sync(false, undefined, true);
  }

  stop(): void {
    clearTimeout(this.timer);
    for (const watcher of this.watchers) watcher.close();
  }

  toggle(name: string | null, enabled: boolean): Promise<void> {
    if (
      (name !== null && typeof name !== "string") ||
      typeof enabled !== "boolean"
    )
      throw new TypeError("Invalid swapper toggle");

    return this.sync(false, { name, enabled });
  }

  async addFile(sourcePath: string): Promise<void> {
    try {
      const dest = join(this.folder, basename(sourcePath));
      if (resolve(sourcePath) !== resolve(dest)) {
        await mkdir(this.folder, { recursive: true });
        await copyFile(sourcePath, dest);
      }
      clearTimeout(this.timer);
      this.folderChanged = false;
      await this.sync(true);
    } catch (err) {
      console.error("Failed to add swapper file", err);
      this.error = "Could not add file to the swapper folder.";
      this.notify(this.state, false);
    }
  }

  private sync(folderChanged: boolean, toggle?: Toggle, initial = false) {
    this.queue = this.queue.then(async () => {
      try {
        const entries = await readdir(this.folder, { withFileTypes: true });
        const raw = await readFile(this.path, "utf8").catch((error) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        const parsed = raw === null ? {} : JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          throw new Error("Invalid swapper.json");

        const disk: SwapperConfig = { ...defaultConfig, ...parsed };
        if (
          typeof disk.enabled !== "boolean" ||
          !disk.files ||
          typeof disk.files !== "object" ||
          Array.isArray(disk.files) ||
          Object.values(disk.files).some((value) => typeof value !== "boolean")
        )
          throw new Error("Invalid swapper.json");

        const names = entries
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name)
          .sort();
        const files = Object.fromEntries(
          names.map((name) => [
            name,
            Object.hasOwn(disk.files, name) ? disk.files[name] : true,
          ]),
        );
        const next: SwapperConfig = { enabled: disk.enabled, files };
        if (toggle) {
          if (toggle.name === null) next.enabled = toggle.enabled;
          else if (Object.hasOwn(files, toggle.name))
            files[toggle.name] = toggle.enabled;
        }
        const serialized = JSON.stringify(next);
        if (serialized !== JSON.stringify(parsed)) {
          const temp = this.path + "." + process.pid + ".tmp";
          await writeFile(temp, JSON.stringify(next, null, 2));
          await rename(temp, this.path);
        }

        const changed =
          folderChanged ||
          raw === null ||
          serialized !== JSON.stringify(this.config);
        const hasDirectories = entries.some((entry) => entry.isDirectory());
        const update =
          changed || this.error || hasDirectories !== this.hasDirectories;
        this.error = null;
        this.hasDirectories = hasDirectories;
        this.config = next;
        for (const name of this.pageHits) {
          if (!Object.hasOwn(next.files, name)) this.pageHits.delete(name);
        }
        if (!initial && update) this.notify(this.state, changed);
      } catch (error) {
        // Never overwrite an incomplete edit with defaults.
        if (!(error instanceof SyntaxError))
          console.error("Failed to sync swapper", error);
        this.error =
          "Could not sync resources. Check swapper.json and folder permissions.";
        this.notify(this.state, false);
      }
    });

    return this.queue;
  }
}
