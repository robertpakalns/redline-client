import { createEl, popup } from "../../preload/preloadFunctions";
import {
  settings,
  type Requires,
  type Setting,
} from "../../constants/preload/settings";
import { config } from "../../preload/config";

type RequiresType = Requires | null | undefined;

export type { Setting };

const data: Setting[] = settings;

export const sendNotification = (requires: RequiresType): void => {
  if (requires === "restart")
    popup("#e74c3c", "Settings changed. Restart the client to apply changes.");
  else if (requires === "refresh")
    popup("#e89b0bff", "Settings changed. Refresh the page to apply changes.");
};

export const appendConfig = (data: Setting, configCont: HTMLElement): void => {
  const parentCont = document.querySelector(
    `div[name=${data.section}Section] div.settingsCont`,
  );

  const name = createEl("div", {}, "name", [data.name]);
  const description = createEl("div", {}, "subText", [data.description]);
  const requiresLabel =
    data.requires === "restart"
      ? "Requires client restart"
      : data.requires === "refresh"
        ? "Requires page refresh"
        : "";
  const requires = createEl(
    "div",
    {},
    data.requires === "restart"
      ? "restart"
      : data.requires === "refresh"
        ? "refresh"
        : "",
    [requiresLabel],
  );

  const upCont = createEl("div", {}, "upCont", [name, requires]);
  const downCont = createEl("div", {}, "downCont", [description]);

  const leftCont = createEl("div", {}, "leftCont", [upCont, downCont]);
  const cont = createEl("div", {}, "configCont", [leftCont, configCont]);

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

export const generateConfigs = async (): Promise<void> => {
  // Both modal edits and config.json saves arrive here as one change event
  config.onChange(({ changedKeys }) => {
    const requirements = data
      .filter((setting) => changedKeys.includes(setting.config))
      .map((setting) => setting.requires);

    if (requirements.includes("restart")) sendNotification("restart");
    else if (requirements.includes("refresh")) sendNotification("refresh");
  });

  for (const el of data) {
    let configCont;
    if (el.type === "checkbox") {
      configCont = createEl(
        "input",
        { type: "checkbox", ...(el.id ? { id: el.id } : {}) },
        "",
        [],
      ) as HTMLInputElement;
      configCont.checked = config.get(el.config) as boolean;
      configCont.addEventListener("change", async (e) => {
        await config.set(el.config, (e.target as HTMLInputElement).checked);
      });
      const checkbox = configCont;
      config.subscribe(el.config, (val) => {
        checkbox.checked = val as boolean;
      });
    } else if (el.type === "select") {
      configCont = createEl(
        "select",
        el.id ? { id: el.id } : {},
        "",
        [],
      ) as HTMLSelectElement;
      configCont.addEventListener("change", async (e) => {
        await config.set(el.config, (e.target as HTMLOptionElement).value);
      });

      for (const i of el.select) {
        const option = createEl("option", { value: i }, "", [i]);
        configCont.appendChild(option);
      }

      configCont.value = config.get(el.config) as string;
      const select = configCont;
      config.subscribe(el.config, (val) => {
        select.value = val as string;
      });
    } else {
      configCont = createEl("div", {}, "", []);
    }

    appendConfig(el, configCont);
  }
};
