import { createEl, popup } from "../../preload/preloadFunctions";
import { DEFAULT_MODAL_THEME } from "../../constants/shared";
import { getVersions } from "../../preload/preloadUtils";
import { config } from "../../preload/config";
import { ipcRenderer } from "electron";
import Modal from "../modal";

import menuModalHTML from "../../../js-dist/menu.html?raw";

import createCustomizationSection from "./customization";
import createUserscriptsSection from "./userscripts";
import { generateConfigs } from "./generateConfigs";
import createChangelogSection from "./changelog";
import createAnalyticsSection from "./analytics";
import createSettingsSection from "./settings";
import createSwapperSection from "./swapper";

class MenuModal extends Modal {
  constructor() {
    super(menuModalHTML, "menuModal");
  }

  async work() {
    const applyTheme = (theme: unknown): void => {
      const value =
        typeof theme === "string" && theme.trim()
          ? theme.trim().toLowerCase()
          : DEFAULT_MODAL_THEME.toLowerCase();
      this.cont.dataset.theme = value;
    };
    applyTheme(config.get("interface.modalTheme"));
    config.subscribe("interface.modalTheme", applyTheme);

    generateConfigs();
    createSwapperSection(this.cont.querySelector<HTMLElement>("#swapper")!);

    const _version = this.cont.querySelector("#clientVersion") as HTMLElement;
    _version!.textContent = (await getVersions()).REDLINE_CLIENT;

    // Open by default
    this.cont
      .querySelector(".mainContentBlock:first-child")!
      .classList.add("active");
    this.cont
      .querySelector(".sideBarItem:first-child")!
      .classList.add("active");

    const defaultSection = this.cont.querySelector(
      "#menuMainContent > div[name='settingsSection']",
    );
    createSettingsSection(defaultSection as HTMLElement);

    let wasOpen = this.cont.classList.contains("open");
    new MutationObserver(() => {
      const isOpen = this.cont.classList.contains("open");
      if (isOpen && !wasOpen) {
        const analyticsDiv = this.cont.querySelector(
          "#menuMainContent > div[name='analyticsSection'].active",
        ) as HTMLElement | null;
        if (analyticsDiv) createAnalyticsSection(analyticsDiv);
      }
      wasOpen = isOpen;
    }).observe(this.cont, { attributes: true, attributeFilter: ["class"] });

    for (const item of Array.from(this.cont.querySelectorAll(".sideBarItem")))
      item.addEventListener("click", (e) => {
        const activeDiv = this.cont.querySelector(".mainContentBlock.active");
        if (activeDiv) activeDiv.classList.remove("active");

        const activeBar = this.cont.querySelector(".sideBarItem.active");
        if (activeBar) activeBar.classList.remove("active");
        item.classList.add("active");

        const targetDiv = this.cont.querySelector(
          `#menuMainContent > div[name="${(e.target as HTMLElement)?.id}"]`,
        ) as HTMLElement;
        if (targetDiv) targetDiv.classList.add("active");

        // Load sections only when needed
        switch (targetDiv?.getAttribute("name")) {
          case "changelogSection":
            createChangelogSection();
            break;
          case "analyticsSection":
            createAnalyticsSection(targetDiv);
            break;
          case "settingsSection":
            createSettingsSection(targetDiv);
            break;
          case "customizationSection":
            createCustomizationSection(targetDiv);
            break;
          case "userscriptsSection":
            createUserscriptsSection();
            break;
        }
      });

    for (const el of Array.from(
      this.cont.querySelectorAll(".url"),
    ) as HTMLAnchorElement[])
      el.addEventListener("click", async (e) => {
        e.preventDefault();
        await ipcRenderer.invoke("shell-open-url", el.href);
      });

    for (const el of Array.from(this.cont.querySelectorAll(".copy")))
      el.addEventListener("click", (e) => {
        navigator.clipboard.writeText((e.target as HTMLElement).innerText);
        popup("rgb(206, 185, 45)", "Copied!");
      });

    // Update client
    ipcRenderer.on("client-update", (_, data) => {
      if (data === null) popup("rgb(45, 206, 72)", "Update available!");
      else if (data === "up-to-date") popup("rgb(45, 206, 72)", "Up to date.");
      else if (data?.error) popup("#e74c3c", data.error);
      else if (data === true) {
        const _updateButton = createEl(
          "button",
          { textContent: "Update!" },
          "clientUpdateButton",
        );
        _updateButton.addEventListener("click", () => {
          ipcRenderer.send("client-update", "update");
          _version!.innerText = "Updating...";
        });
        _version.innerText = "";
        _version.appendChild(_updateButton);
      } else _version.innerText = `Downloading... ${Math.round(data.percent)}%`;
    });

    // Open directories/files
    const openFromShell = {
      configFolder: "config.json",
      userscriptsFolder: "scripts",
      userstylesFolder: "styles",
      swapperFolder: "swapper",
      swapperFolderLink: "swapper",
    };

    for (const [key, value] of Object.entries(openFromShell))
      this.cont.querySelector(`#${key}`)?.addEventListener("click", (event) => {
        event.preventDefault();
        ipcRenderer.invoke("open-from-path", value);
      });
  }
}

export default MenuModal;
