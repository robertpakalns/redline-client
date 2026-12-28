import { appendConfig, Setting, sendNotification } from "./generateConfigs";
import { userscriptsSettings } from "../../constants/preload/settings";
import type { IUserscripts, ScriptMeta } from "../../utils/userscripts";
import { createEl } from "../../preload/preloadFunctions";
import { ipcRenderer } from "electron";

const data: Setting[] = userscriptsSettings;

const testCont = (
  className: string,
  children: (HTMLElement | string | null | undefined)[],
): HTMLElement | null => {
  const valid = children.filter(Boolean);
  return valid.length
    ? createEl("div", {}, className, valid as (HTMLElement | string)[])
    : null;
};

const appendUserscriptConfig = (
  meta: ScriptMeta,
  configCont: HTMLElement,
  sh: string,
  parentCont: HTMLElement,
  requiresRefresh = true,
): void => {
  const name = createEl("div", {}, "name", [meta.name]);
  const description = meta.description
    ? createEl("div", {}, "subText", [meta.description])
    : null;
  const authors = meta.authors
    ? createEl("div", {}, "subText", [`by ${meta.authors}`])
    : null;
  const category = meta.category
    ? createEl("div", {}, "category", [meta.category])
    : null;

  const open = createEl("button", { type: "button" }, "", ["Open"]);
  open.addEventListener("click", () =>
    ipcRenderer.invoke("open-from-path", `${sh}/${meta.file}`),
  );

  const requires = requiresRefresh
    ? createEl("div", {}, "refresh", ["Requires page refresh"])
    : null;

  const upCont = testCont("upCont", [name, requires, category]);
  const downCont = testCont("downCont", [description, authors]);

  const leftCont = testCont("leftCont", [upCont, downCont]);
  const controls = createEl("div", {}, "userscriptControls", [
    open,
    configCont,
  ]);
  const cont = createEl("div", {}, "configCont", [leftCont!, controls]);

  if (
    configCont instanceof HTMLInputElement &&
    configCont.type === "checkbox"
  ) {
    cont.classList.add("clickable");
    cont.addEventListener("click", (e) => {
      if (
        e.target === configCont ||
        configCont.disabled ||
        (e.target as HTMLElement).closest("a, button, input, select, textarea")
      )
        return;

      configCont.click();
    });
  }

  parentCont?.appendChild(cont);
};

let loaded = false;
let current: IUserscripts | undefined;

ipcRenderer.on(
  "userscripts-config-changed",
  (_, config: IUserscripts, scriptsChanged: boolean) => {
    if (scriptsChanged) sendNotification("refresh");
    if (!loaded || JSON.stringify(current) === JSON.stringify(config)) return;
    current = config;
    renderUserscripts(config);
  },
);

const createUserscriptsSection = async () => {
  if (loaded) return;
  loaded = true;

  const raw = await ipcRenderer.invoke("read-userscripts-config");
  if (current) return;
  current = JSON.parse(raw) as IUserscripts;
  renderUserscripts(current);
};

const renderUserscripts = (userScriptsConfig: IUserscripts): void => {
  document
    .querySelector('div[name="userscriptsSection"] .settingsCont')!
    .replaceChildren();
  document.querySelector("#userscriptsCont")!.replaceChildren();
  document.querySelector("#userstylesCont")!.replaceChildren();

  const updateConfig = async (): Promise<void> => {
    await ipcRenderer.invoke("update-userscripts-config", userScriptsConfig);
  };

  const { scripts, styles } = userScriptsConfig;
  userScriptsConfig.enableScripts ??= true;
  userScriptsConfig.enableStyles ??= true;

  const userscriptsInit = (arr: ScriptMeta[]): void => {
    const cont = document.querySelector(`#userscriptsCont`) as HTMLElement;

    if (arr.length === 0) {
      cont!.innerText = "No .js files found";
      return;
    }

    for (const el of arr) {
      const _checkbox = createEl("input", {
        type: "checkbox",
        checked: el.enabled,
      });
      _checkbox.addEventListener("change", async (e) => {
        el.enabled = (e.target as HTMLInputElement).checked;
        await updateConfig();
      });

      appendUserscriptConfig(el, _checkbox, "scripts", cont);
    }
  };

  const userstylesInit = (obj: Record<string, boolean>): void => {
    const cont = document.querySelector(`#userstylesCont`) as HTMLElement;

    if (Object.keys(obj).length === 0) {
      cont!.innerText = "No .css files found";
      return;
    }

    for (const key in obj) {
      const meta: ScriptMeta = {
        file: key,
        name: key,
        description: "",
        authors: "",
        category: "",
        enabled: obj[key],
      };

      const checkbox = createEl("input", {
        type: "checkbox",
        checked: obj[key],
      });
      checkbox.addEventListener("change", async (e) => {
        obj[key] = (e.target as HTMLInputElement).checked;
        await updateConfig();
      });

      appendUserscriptConfig(meta, checkbox, "styles", cont, false);
    }
  };

  userscriptsInit(scripts);
  userstylesInit(styles);

  const setupToggle = (
    setting: Setting,
    key: "enableScripts" | "enableStyles",
    contSelector: string,
  ): void => {
    const checkbox = createEl(
      "input",
      { type: "checkbox" },
      "",
      [],
    ) as HTMLInputElement;
    checkbox.checked = userScriptsConfig[key];

    const apply = (): void => {
      document
        .querySelector(contSelector)
        ?.classList.toggle("disabled", !checkbox.checked);
      for (const item of Array.from(
        document.querySelector(contSelector)!.querySelectorAll("input"),
      ))
        item.disabled = !checkbox.checked;
    };

    checkbox.addEventListener("change", async () => {
      apply();
      userScriptsConfig[key] = checkbox.checked;
      await updateConfig();
    });

    appendConfig(setting, checkbox);
    apply();
  };

  setupToggle(data[0], "enableScripts", "#userscriptsCont");
  setupToggle(data[1], "enableStyles", "#userstylesCont");
};

export default createUserscriptsSection;
