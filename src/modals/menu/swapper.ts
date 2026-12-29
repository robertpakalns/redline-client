import { createEl, popup } from "../../preload/preloadFunctions";
import { swapperSetting } from "../../constants/preload/settings";
import type { SwapperState } from "../../utils/swapperStore";
import { appendConfig } from "./generateConfigs";
import { ipcRenderer } from "electron";

const createSwapperSection = (panel: HTMLElement): void => {
  const master = document.createElement("input");
  master.id = swapperSetting.id;
  master.type = swapperSetting.type;
  master.disabled = true;
  appendConfig(swapperSetting, master);

  const addBtn = panel.querySelector<HTMLButtonElement>("#swapperAdd")!;
  const files = panel.querySelector<HTMLElement>("#swapperFiles")!;
  const warning = panel.querySelector<HTMLElement>("#swapperWarning")!;
  const error = panel.querySelector<HTMLElement>("#swapperError")!;
  const rowsByName = new Map<string, HTMLElement>();
  let loaded = false;

  master.onchange = () =>
    ipcRenderer.invoke("swapper-toggle", null, master.checked);

  addBtn.onclick = () => ipcRenderer.invoke("swapper-add");

  const render = (state: SwapperState) => {
    loaded = true;
    master.checked = state[swapperSetting.config];
    master.disabled = !!state.error;
    warning.hidden = !state.hasDirectories;
    error.hidden = !state.error;
    error.textContent = state.error;
    rowsByName.clear();

    const rows = Object.entries(state.files).map(([name, enabled]) => {
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.checked = enabled;
      toggle.disabled = !!state.error;
      toggle.onchange = () =>
        ipcRenderer.invoke("swapper-toggle", name, toggle.checked);

      const row = createEl("label", {}, "configCont", [
        createEl("span", {}, "resourceName", [name]),
        toggle,
      ]);
      row.classList.add("clickable");
      row.classList.toggle("pageHit", state.pageHits.has(name));

      rowsByName.set(name, row);
      return row;
    });

    files.replaceChildren(...rows);

    if (!rows.length)
      files.textContent =
        "No files yet. Add a replacement to the swapper folder to get started.";
  };

  ipcRenderer.on("swapper-hit", (_, name: string) => {
    rowsByName.get(name)?.classList.add("pageHit");
  });

  ipcRenderer.on(
    "swapper-changed",
    (_, state: SwapperState, changed: boolean) => {
      render(state);
      if (changed) {
        popup("#e89b0b", "Swapper changed. Refresh the page to apply changes.");
      }
    },
  );

  ipcRenderer.invoke("swapper-get").then((state: SwapperState) => {
    if (!loaded) render(state);
  });
};

export default createSwapperSection;
