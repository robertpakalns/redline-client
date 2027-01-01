import { readFile, writeFile } from "fs/promises";
import {
  mkdirSync,
  readFileSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "fs";
import {
  DEFAULT_MENU_MODAL_KEY,
  DEFAULT_MODAL_THEME,
  MAIN_DOMAIN,
  RENDERERS,
} from "../constants/shared";
import { EventEmitter } from "events";
import { ipcMain } from "electron";
import { homedir } from "os";
import { join } from "path";

export interface IConfig {
  client: {
    adblocker: boolean;
    fpsUncap: boolean;
    renderer: (typeof RENDERERS)[number];
    fullscreen: boolean;
    domain: string;
  };
  interface: {
    modalHint: boolean;
    modalTheme: string;
  };
  discord: {
    joinButton: boolean;
  };
  fastCSS: {
    enable: boolean;
    url: string;
    value: string;
  };
  keybinding: {
    enable: boolean;
    content: {
      CloseModal: string;
      MenuModal: string;
      Reload: string;
      Fullscreen: string;
      DevTools: string;
    };
  };
}

export type ConfigValue = string | boolean;
export type ConfigType = string | object | boolean | undefined;

export interface ConfigChangeEvent {
  config: Readonly<IConfig>;
  prev: Readonly<IConfig>;
  changedKeys: string[];
}

export type ConfigChangeListener = (event: ConfigChangeEvent) => void;

export const defaultConfig: IConfig = {
  client: {
    adblocker: true,
    fpsUncap: false,
    renderer: "Automatic",
    fullscreen: false,
    domain: MAIN_DOMAIN,
  },
  interface: {
    modalHint: true,
    modalTheme: DEFAULT_MODAL_THEME,
  },
  discord: {
    joinButton: true,
  },
  fastCSS: {
    enable: false,
    url: "",
    value: "",
  },
  keybinding: {
    enable: false,
    content: {
      CloseModal: "Escape",
      MenuModal: DEFAULT_MENU_MODAL_KEY,
      Reload: "F5",
      Fullscreen: "F11",
      DevTools: "F12",
    },
  },
};

export const configDir: string = join(homedir(), "Documents/RedlineClient");
export const configPath: string = join(configDir, "config.json");

const normalizeConfig = (
  raw: unknown,
  schema: Record<string, any> = defaultConfig,
): IConfig => {
  const src =
    raw && typeof raw === "object" ? (raw as Record<string, any>) : {};
  const result: Record<string, any> = {};

  for (const key of Object.keys(schema)) {
    const def = schema[key];
    const val = src[key];

    if (typeof def === "object" && def !== null) {
      result[key] = normalizeConfig(val, def);
    } else if (typeof val === typeof def) {
      result[key] = val;
    } else {
      result[key] = def;
    }
  }

  if (schema === defaultConfig && !RENDERERS.includes(result.client.renderer)) {
    result.client.renderer = defaultConfig.client.renderer;
  }

  return result as IConfig;
};

const diffConfig = (
  prev: Record<string, any>,
  next: Record<string, any>,
  prefix = "",
): string[] => {
  const changed: string[] = [];

  for (const key of Object.keys(next)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const a = prev?.[key];
    const b = next[key];

    if (typeof b === "object" && b !== null) {
      changed.push(...diffConfig(a ?? {}, b, path));
    } else if (a !== b) {
      changed.push(path);
    }
  }

  return changed;
};

const getByPath = (obj: Record<string, any>, key: string): ConfigType => {
  let result: any = obj;
  for (const k of key.split(".")) {
    if (result == null || typeof result !== "object") return undefined;
    result = result[k];
  }

  return result as ConfigType;
};

export const matchesKey = (
  changedKeys: string[],
  keyOrPrefix: string,
): boolean =>
  changedKeys.some((k) => k === keyOrPrefix || k.startsWith(`${keyOrPrefix}.`));

export class Config {
  static file = configPath;
  private data: IConfig;
  private emitter = new EventEmitter();
  private writeQueue: Promise<void> = Promise.resolve();
  private lastWritten = "";
  private watcher: FSWatcher | null = null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    mkdirSync(configDir, { recursive: true });
    this.data = this.loadInitial();
  }

  private loadInitial(): IConfig {
    try {
      const raw = readFileSync(configPath, "utf8");
      const parsed = JSON.parse(raw);
      const normalized = normalizeConfig(parsed);
      const serialized = JSON.stringify(normalized, null, 2);

      if (JSON.stringify(parsed) !== JSON.stringify(normalized)) {
        writeFileSync(configPath, serialized);
      }
      this.lastWritten = serialized;
      return normalized;
    } catch {
      const initial = structuredClone(defaultConfig);
      const serialized = JSON.stringify(initial, null, 2);
      try {
        writeFileSync(configPath, serialized);
      } catch (err) {
        console.error("Failed to initialize config.json:", err);
      }
      this.lastWritten = serialized;

      return initial;
    }
  }

  private enqueueWrite(snapshot: IConfig): Promise<void> {
    const serialized = JSON.stringify(snapshot, null, 2);
    this.lastWritten = serialized;
    this.writeQueue = this.writeQueue
      .then(() => writeFile(configPath, serialized))
      .catch((err) => console.error("Failed to write config.json:", err));

    return this.writeQueue;
  }

  private emitChange(
    prev: IConfig,
    next: IConfig,
    changedKeys: string[],
  ): void {
    this.emitter.emit("change", {
      config: next,
      prev,
      changedKeys,
    } satisfies ConfigChangeEvent);
  }

  get(key: string): ConfigType {
    return getByPath(this.data, key);
  }

  getAll(): Readonly<IConfig> {
    return this.data;
  }

  set(key: string, value: ConfigValue): Promise<void> {
    const next = structuredClone(this.data);
    const keys = key.split(".");
    const lastKey = keys.pop();
    if (!lastKey) return Promise.resolve();

    let target: any = next;
    for (const k of keys) {
      if (typeof target[k] !== "object" || target[k] === null) target[k] = {};
      target = target[k];
    }
    target[lastKey] = value;

    const normalized = normalizeConfig(next);
    const changedKeys = diffConfig(this.data, normalized);
    if (changedKeys.length === 0) return Promise.resolve();

    const prev = this.data;
    this.data = normalized;
    this.emitChange(prev, normalized, changedKeys);

    return this.enqueueWrite(normalized);
  }

  default(): Promise<void> {
    const next = structuredClone(defaultConfig);
    const changedKeys = diffConfig(this.data, next);
    if (changedKeys.length === 0) return Promise.resolve();

    const prev = this.data;
    this.data = next;
    this.emitChange(prev, next, changedKeys);

    return this.enqueueWrite(next);
  }

  onChange(listener: ConfigChangeListener): () => void {
    this.emitter.on("change", listener);
    return () => this.emitter.off("change", listener);
  }

  subscribe(
    keyOrPrefix: string,
    listener: (value: ConfigType, event: ConfigChangeEvent) => void,
  ): () => void {
    const wrapped: ConfigChangeListener = (event) => {
      if (matchesKey(event.changedKeys, keyOrPrefix)) {
        listener(getByPath(event.config, keyOrPrefix), event);
      }
    };

    return this.onChange(wrapped);
  }

  startWatching(): void {
    if (this.watcher) return;

    try {
      this.watcher = watch(configDir, (_, filename) => {
        if (filename && filename !== "config.json") return;

        if (this.reloadTimer) clearTimeout(this.reloadTimer);
        this.reloadTimer = setTimeout(() => {
          this.reloadTimer = null;
          this.reloadFromDisk();
        }, 120);
      });
    } catch (err) {
      console.error("Failed to watch config directory:", err);
    }
  }

  stopWatching(): void {
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
    this.watcher?.close();
    this.watcher = null;
  }

  private async reloadFromDisk(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(configPath, "utf8");
    } catch {
      return;
    }

    if (raw === this.lastWritten) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Keep the last known valid config while the user is mid-edit
      return;
    }

    this.lastWritten = raw;
    const next = normalizeConfig(parsed);
    const changedKeys = diffConfig(this.data, next);
    if (changedKeys.length === 0) return;

    const prev = this.data;
    this.data = next;
    this.emitChange(prev, next, changedKeys);
  }
}

export const config = new Config();

export const registerConfigIPC = (): void => {
  ipcMain.handle("config-get-all", () => config.getAll());
  ipcMain.handle("config-set", (_, key: string, value: ConfigValue) =>
    config.set(key, value),
  );
};
