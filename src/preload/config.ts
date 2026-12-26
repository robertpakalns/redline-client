import type { IConfig, ConfigType, ConfigValue } from "../utils/config";
import { ipcRenderer } from "electron";

export interface RendererConfigChange {
  config: Readonly<IConfig>;
  changedKeys: string[];
}

type ChangeListener = (event: RendererConfigChange) => void;

let cache: IConfig;
const listeners = new Set<ChangeListener>();

const getByPath = (
  obj: Record<string, any> | undefined,
  key: string,
): ConfigType => key.split(".").reduce((acc: any, k) => acc?.[k], obj);

const matchesKey = (changedKeys: string[], keyOrPrefix: string): boolean =>
  changedKeys.some((k) => k === keyOrPrefix || k.startsWith(`${keyOrPrefix}.`));

const ready: Promise<Readonly<IConfig>> = ipcRenderer
  .invoke("config-get-all")
  .then((initial: IConfig) => {
    cache = initial;
    return cache;
  });

ipcRenderer.on(
  "config-changed",
  (_, payload: { config: IConfig; changedKeys: string[] }) => {
    cache = payload.config;
    for (const listener of listeners) {
      listener(payload);
    }
  },
);

const get = (key: string): ConfigType => getByPath(cache, key);

const getAll = (): Readonly<IConfig> => cache;

const set = async (key: string, value: ConfigValue): Promise<void> => {
  await ipcRenderer.invoke("config-set", key, value);
};

const onChange = (listener: ChangeListener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const subscribe = (
  keyOrPrefix: string,
  listener: (value: ConfigType, event: RendererConfigChange) => void,
): (() => void) => {
  const wrapped: ChangeListener = (event) => {
    if (matchesKey(event.changedKeys, keyOrPrefix)) {
      listener(getByPath(event.config, keyOrPrefix), event);
    }
  };

  return onChange(wrapped);
};

export const config = {
  ready,
  get,
  getAll,
  set,
  onChange,
  subscribe,
};
