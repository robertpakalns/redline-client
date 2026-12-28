import { createEl } from "../../preload/preloadFunctions";
import { config } from "../../preload/config";
import { ipcRenderer } from "electron";

let loaded = false;
const createCustomizationSection = async (cont: HTMLElement): Promise<void> => {
  if (loaded) return;
  loaded = true;

  // Fast CSS
  const fastCSSURL = cont.querySelector("#fastCSSURL") as HTMLInputElement;
  fastCSSURL.addEventListener("change", (e) =>
    config.set("fastCSS.url", (e.target as HTMLInputElement).value),
  );

  const fastCSSValue = cont.querySelector(
    "#fastCSSValue",
  ) as HTMLTextAreaElement;
  fastCSSValue.addEventListener("input", (e) =>
    config.set("fastCSS.value", (e.target as HTMLTextAreaElement).value),
  );

  const enableFastCSS = cont.querySelector(
    "#enableFastCSS",
  ) as HTMLInputElement;

  const syncFastCSS = () => {
    const { enable, url, value } = config.get("fastCSS") as {
      enable: boolean;
      url: string;
      value: string;
    };
    enableFastCSS.checked = enable;
    if (document.activeElement !== fastCSSURL) fastCSSURL.value = url;
    if (document.activeElement !== fastCSSValue) fastCSSValue.value = value;
    fastCSSURL.disabled = !enable;
    fastCSSValue.disabled = !enable;
    fastCSSURL.classList.toggle("disabled", !enable);
    fastCSSValue.classList.toggle("disabled", !enable);
  };

  syncFastCSS();
  config.subscribe("fastCSS", syncFastCSS);

  // Keybinding
  const keybindingCont = cont.querySelector("#keybindingBody") as HTMLElement;
  const keybindingInputs = new Map<string, HTMLInputElement>();

  const keybindingRow = (name: string, key: string): void => {
    const _inputChild = createEl("input", {
      type: "text",
      value: key,
      readOnly: true,
    }) as HTMLInputElement;
    _inputChild.addEventListener("focus", () => {
      ipcRenderer.send("keybind-listening", true);
    });
    _inputChild.addEventListener("blur", () => {
      ipcRenderer.send("keybind-listening", false);
    });
    _inputChild.addEventListener("keydown", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      _inputChild.value = e.code;
      ipcRenderer.send("keybind-just-changed", e.code);
      _inputChild.blur();
      await config.set(`keybinding.content.${name}`, e.code);
    });

    keybindingInputs.set(name, _inputChild);

    const _name = createEl("td", { textContent: name });
    const _input = createEl("td", {}, "", [_inputChild]);
    const tr = createEl("tr", {}, "", [_name, _input]);
    tr.addEventListener("click", (e) => {
      if (e.target === _inputChild || _inputChild.disabled) return;
      _inputChild.focus();
    });

    keybindingCont.appendChild(tr);
  };

  const { content: c2 } = config.get("keybinding") as {
    content: Record<string, string>;
  };
  if (keybindingCont.children.length === 0)
    for (const key in c2) keybindingRow(key, c2[key]);

  const _enableKeybinding = cont.querySelector(
    "#enableKeybinding",
  ) as HTMLInputElement;
  const _keybindingTable = cont.querySelector(
    "#keybindingTable",
  ) as HTMLElement;

  const syncKeybinding = () => {
    const { enable, content } = config.get("keybinding") as {
      enable: boolean;
      content: Record<string, string>;
    };
    _enableKeybinding.checked = enable;
    _keybindingTable.classList.toggle("disabled", !enable);
    for (const [name, input] of keybindingInputs) {
      if (name in content) input.value = content[name];
      input.disabled = !enable;
    }
  };

  syncKeybinding();
  config.subscribe("keybinding", syncKeybinding);
};

export default createCustomizationSection;
