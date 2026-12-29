import { mkdir, readFile, writeFile, readdir, access } from "fs/promises";
import { watch, type FSWatcher } from "fs";
import { WebContents } from "electron";
import { configDir } from "./config";
import { join } from "path";

export interface ScriptMeta {
  file: string;
  name: string;
  description: string;
  authors: string;
  category: string;
  enabled: boolean;
}

export interface IUserscripts {
  enableScripts: boolean;
  enableStyles: boolean;
  scripts: ScriptMeta[];
  styles: Record<string, boolean>;
}

const defaultConfig: IUserscripts = {
  enableScripts: true,
  enableStyles: true,
  scripts: [],
  styles: {},
};

let userScripts: string[] = [];
let userStyles: string[] = [];

const BLOCK_REGEX =
  /^[ \t]*\/\/[ \t]*==RedlineClientPlugin==[ \t]*\r?\n([\s\S]*?)^[ \t]*\/\/[ \t]*==\/?RedlineClientPlugin==/m;
const ATTR_REGEX = /^\/\/[ \t]*@([\w-]+)(?:[ \t]+(.*))?$/;

export const parseHeader = (content: string): Record<string, string[]> => {
  const attrs: Record<string, string[]> = {};
  const match = content.replace(/^\uFEFF/, "").match(BLOCK_REGEX);
  if (!match) return attrs;

  for (const line of match[1].split(/\r?\n/)) {
    const m = line.trim().match(ATTR_REGEX);
    if (!m) continue;

    const value = (m[2] ?? "").trim();
    if (!value) continue;

    (attrs[m[1].toLowerCase()] ??= []).push(value);
  }

  return attrs;
};

const extractMetadata = (content: string, file: string): ScriptMeta => {
  const meta: ScriptMeta = {
    file,
    name: file,
    description: "",
    authors: "",
    category: "",
    enabled: true,
  };

  const attrs = parseHeader(content);

  meta.name = attrs.name?.[0] ?? meta.name;
  meta.description = attrs.description?.[0] ?? meta.description;
  meta.authors = attrs.authors?.[0] ?? meta.authors;
  meta.category = attrs.category?.[0] ?? meta.category;

  return meta;
};

const handleConfig = (data: any): IUserscripts => ({
  enableScripts:
    typeof data.enableScripts === "boolean"
      ? data.enableScripts
      : defaultConfig.enableScripts,
  enableStyles:
    typeof data.enableStyles === "boolean"
      ? data.enableStyles
      : defaultConfig.enableStyles,
  scripts: Array.isArray(data.scripts) ? data.scripts : [],
  styles: typeof data.styles === "object" && data.styles ? data.styles : {},
});

const handleObject = (obj: Record<string, boolean>, array: string[]): void => {
  for (const key of array) if (!(key in obj)) obj[key] = true;

  const keySet = new Set(array);
  for (const key in obj) if (!keySet.has(key)) delete obj[key];
};

export const userScriptsPath = join(configDir, "userscripts.json");

const ensureConfigFile = async (): Promise<void> => {
  try {
    await access(userScriptsPath);
  } catch {
    await writeFile(userScriptsPath, JSON.stringify(defaultConfig, null, 2));
  }
};

const userscriptsFolder = join(configDir, "scripts");
const userstylesFolder = join(configDir, "styles");

const prepareDirs = async (): Promise<void> => {
  await mkdir(userscriptsFolder, { recursive: true });
  await mkdir(userstylesFolder, { recursive: true });
};

const getUserScriptsFiles = async (): Promise<void> => {
  let raw: any = null;
  let data: IUserscripts;
  try {
    raw = JSON.parse(await readFile(userScriptsPath, "utf8"));
    data = handleConfig(raw);
  } catch {
    data = JSON.parse(JSON.stringify(defaultConfig));
    raw = JSON.parse(JSON.stringify(defaultConfig));
    await writeFile(userScriptsPath, JSON.stringify(defaultConfig, null, 2));
  }

  const { enableScripts, enableStyles, scripts, styles } = data;

  userScripts = (await readdir(userscriptsFolder)).filter((s) =>
    s.endsWith(".js"),
  );
  userStyles = (await readdir(userstylesFolder)).filter((s) =>
    s.endsWith(".css"),
  );

  const newScripts: ScriptMeta[] = [];
  for (const file of userScripts) {
    const path = join(userscriptsFolder, file);
    try {
      await access(path);
      const content = await readFile(path, "utf8");
      const meta = extractMetadata(content, file);

      const existing = scripts.find((s) => s.file === file);
      if (existing) meta.enabled = existing.enabled;

      newScripts.push(meta);
    } catch {}
  }

  handleObject(styles, userStyles);

  const next: IUserscripts = {
    enableScripts,
    enableStyles,
    scripts: newScripts,
    styles,
  };

  if (JSON.stringify(raw) !== JSON.stringify(next)) {
    await writeFile(userScriptsPath, JSON.stringify(next, null, 2));
  }
};

const scriptState = ({ enableScripts, scripts }: IUserscripts): string =>
  JSON.stringify([
    enableScripts,
    scripts
      .filter((s) => s?.enabled)
      .map((s) => s.file)
      .sort(),
  ]);

let lastScriptState: string;

const setUserscripts = async (webContents: WebContents): Promise<void> => {
  let data: IUserscripts;
  try {
    data = JSON.parse(await readFile(userScriptsPath, "utf8"));
  } catch {
    data = JSON.parse(JSON.stringify(defaultConfig));
    await writeFile(userScriptsPath, JSON.stringify(defaultConfig, null, 2));
  }

  const config = handleConfig(data);
  lastScriptState = scriptState(config);
  const { enableScripts, scripts } = config;
  if (!enableScripts) return;

  for (const el of userScripts) {
    const meta = scripts.find((s) => s.file === el);
    if (!meta?.enabled) continue;

    const scriptPath = join(userscriptsFolder, el);
    try {
      await access(scriptPath);
      const script = await readFile(scriptPath, "utf8");
      const content = new Function(script);
      webContents.executeJavaScript(`(${content.toString()})()`);
    } catch {}
  }
};

interface AppliedStyle {
  key: string;
  content: string;
}

const appliedStyles = new Map<string, AppliedStyle>();
let pageReady = false;

let queue: Promise<void> = Promise.resolve();
const enqueue = (task: () => Promise<void>): Promise<void> => {
  queue = queue.then(task).catch(() => {});
  return queue;
};

const readConfigStrict = async (): Promise<IUserscripts | null> => {
  try {
    return handleConfig(JSON.parse(await readFile(userScriptsPath, "utf8")));
  } catch {
    return null;
  }
};

const removeStyle = async (
  webContents: WebContents,
  file: string,
): Promise<void> => {
  const applied = appliedStyles.get(file);
  if (!applied) return;
  appliedStyles.delete(file);
  try {
    await webContents.removeInsertedCSS(applied.key);
  } catch {}
};

const reconcileStyles = async (webContents: WebContents): Promise<void> => {
  if (!pageReady || webContents.isDestroyed()) return;

  const data = await readConfigStrict();
  if (!data) return;

  let files: string[];
  try {
    files = (await readdir(userstylesFolder)).filter((s) => s.endsWith(".css"));
  } catch {
    files = [];
  }
  userStyles = files;

  const before = JSON.stringify(data.styles);
  handleObject(data.styles, files);
  if (before !== JSON.stringify(data.styles)) {
    await writeFile(userScriptsPath, JSON.stringify(data, null, 2));
  }

  if (!pageReady || webContents.isDestroyed()) return;
  const state = scriptState(data);
  const scriptsChanged = state !== lastScriptState;
  lastScriptState = state;
  webContents.send("userscripts-config-changed", data, scriptsChanged);

  const desired = new Set(
    data.enableStyles ? files.filter((f) => data.styles[f] !== false) : [],
  );

  for (const file of [...appliedStyles.keys()])
    if (!desired.has(file)) await removeStyle(webContents, file);

  for (const file of desired) {
    let content: string;
    try {
      content = await readFile(join(userstylesFolder, file), "utf8");
    } catch {
      await removeStyle(webContents, file);
      continue;
    }

    const applied = appliedStyles.get(file);
    if (applied?.content === content) continue;

    await removeStyle(webContents, file);
    if (!pageReady || webContents.isDestroyed()) return;
    try {
      const key = await webContents.insertCSS(content);
      appliedStyles.set(file, { key, content });
    } catch {}
  }
};

const watchStyles = (webContents: WebContents): void => {
  let timer: NodeJS.Timeout | null = null;
  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      enqueue(() => reconcileStyles(webContents));
    }, 100);
  };

  const watchers: FSWatcher[] = [];
  const add = (path: string, filter?: string): void => {
    try {
      const w = watch(path, (_, filename) => {
        if (filter && filename !== filter) return;
        if (!filter && filename && !filename.endsWith(".css")) return;
        schedule();
      });
      w.on("error", () => {});
      watchers.push(w);
    } catch {}
  };

  add(userstylesFolder);
  add(configDir, "userscripts.json");

  webContents.once("destroyed", () => {
    if (timer) clearTimeout(timer);
    for (const w of watchers) w.close();
  });
};

export const userscripts = (webContents: WebContents): void => {
  webContents.ipc.handle(
    "read-userscripts-config",
    async (): Promise<string> => await readFile(userScriptsPath, "utf8"),
  );
  webContents.ipc.handle("update-userscripts-config", (_, content: string) =>
    writeFile(userScriptsPath, JSON.stringify(content, null, 2)),
  );

  enqueue(async () => {
    await ensureConfigFile();
    await prepareDirs();
    if (!webContents.isDestroyed()) watchStyles(webContents);
  });

  webContents.on("did-start-navigation", ({ isSameDocument, isMainFrame }) => {
    if (!isMainFrame || isSameDocument) return;
    pageReady = false;
    appliedStyles.clear();
    enqueue(async () => {
      await getUserScriptsFiles();
      await setUserscripts(webContents);
    });
  });

  webContents.on("did-finish-load", () => {
    pageReady = true;
    enqueue(() => reconcileStyles(webContents));
  });
};
