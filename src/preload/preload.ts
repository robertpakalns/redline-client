import {
  getRedlineBadges,
  mainMenuBadge,
  profileMenuBadge,
  gameDMBadges,
  escGameBadges,
} from "./badges";
import {
  backToKirka,
  setVersions,
  setTrickoLink,
  changeSocLinks,
} from "./preloadUtils";
import { config } from "../preload/config";
import { createEl } from "../preload/preloadFunctions";
import { ipcRenderer, contextBridge, webFrame } from "electron";
import { manageFriendsPage } from "./friends";
import MenuModal from "../modals/menu/script";
import { DEFAULT_MENU_MODAL_KEY, DOMAINS } from "../constants/shared";
import { DOMWatcher } from "./domWatcher";

import modalStylesString from "../../js-dist/modalStyles.css?raw";
import clientStylesString from "../../js-dist/clientStyles.css?raw";

import rafYieldRaw from "../../js-dist/freezeBugFix.js?raw";

// With contextIsolation: true, window.appconsole is an alternative for window.console
contextBridge.exposeInMainWorld("appconsole", window.console);

webFrame.executeJavaScript(rafYieldRaw);

const appendStyles = (): void => {
  const modalStyles = createEl("style");
  modalStyles.innerHTML = modalStylesString;

  const clientStyles = createEl("style");
  clientStyles.innerHTML = clientStylesString;

  const fastCSSStyles = createEl("style", { id: "fastCSSStyles" });
  const fastCSSLink = createEl("link", {
    id: "fastCSSLink",
    rel: "stylesheet",
  }) as HTMLAnchorElement;

  const { enable, url, value } = config.get("fastCSS") as {
    enable: boolean;
    url: string;
    value: string;
  };

  if (enable) {
    fastCSSStyles.innerHTML = value;
    fastCSSLink.href = url;
    document.head.appendChild(fastCSSLink);
  }

  document.head.append(modalStyles, clientStyles, fastCSSStyles);
};

window.addEventListener("DOMContentLoaded", async () => {
  (window as any).trustedTypes.createPolicy("default", {
    createHTML: (html: string) => html,
  });

  await config.ready;

  backToKirka();
  appendStyles();

  config.subscribe("fastCSS", (val) => {
    const { enable, url, value } = val as {
      enable: boolean;
      url: string;
      value: string;
    };
    updateFastCSS(enable, url, value);
  });

  if (!DOMAINS.has(window.location.host)) return;

  const menuModal = new MenuModal();
  menuModal.work();

  const app: HTMLElement | null = document.getElementById("app");
  if (!app) return;

  const refreshMainMenuBadge = (): void => {
    const playerCont = app.querySelector<HTMLElement>(
      "#team-section > .player-cont",
    );
    if (playerCont) mainMenuBadge(playerCont);
  };

  getRedlineBadges().then((loaded) => {
    if (!loaded) return;

    refreshMainMenuBadge();

    const profileCont = app.querySelector<HTMLElement>(".profile-cont");
    if (profileCont) profileMenuBadge(profileCont);

    const friendsCont = app.querySelector<HTMLElement>(".container .friends");
    if (friendsCont) manageFriendsPage(friendsCont);

    const playersCont = app.querySelector<HTMLElement>(".players-cont");
    if (playersCont) gameDMBadges(playersCont);

    const parkourCont = app.querySelector<HTMLElement>(".tab-parkour-info");
    if (parkourCont) gameDMBadges(parkourCont);

    const escPlayersCont = app.querySelector<HTMLElement>(
      ".game-interface .left-container",
    );
    if (escPlayersCont) escGameBadges(escPlayersCont);
  });

  // Modal hint
  const getMenuModalKey = (): string =>
    config.get("keybinding.enable")
      ? (config.get("keybinding.content.MenuModal") as string)
      : DEFAULT_MENU_MODAL_KEY;

  const _hint = createEl("div", { id: "clientModalHint" }, "", [
    `Press ${getMenuModalKey()} to open menu`,
  ]);
  _hint.style.display = config.get("interface.modalHint") ? "block" : "none";

  config.subscribe("interface.modalHint", (val) => {
    _hint.style.display = val ? "block" : "none";
  });
  config.subscribe("keybinding", () => {
    _hint.textContent = `Press ${getMenuModalKey()} to open menu`;
  });

  // Observers: each container gets its own scoped observer
  new DOMWatcher(app)
    // Main menu
    .watch(".settings-and-socicons", changeSocLinks)
    .watch(
      "#left-icons",
      (el) => {
        if (!el.querySelector("#clientModalHint")) el.appendChild(_hint);
      },
      { childList: true },
    )
    .watch("#team-section > .player-cont", mainMenuBadge)
    .watch("#auth-user", refreshMainMenuBadge)
    // Profile & friends
    .watch(".profile-cont", (el) => {
      setTrickoLink(el);
      profileMenuBadge(el);
    })
    .watch(".container .friends", manageFriendsPage)
    // In-game
    .watch(".players-cont", gameDMBadges)
    .watch(".tab-parkour-info", gameDMBadges)
    .watch(".game-interface .left-container", escGameBadges)
    .start();

  const overlay = document.getElementById("overlay") as HTMLElement;
  let lastVersionState: boolean | null = null;
  const consoleObserver = new MutationObserver((mut) => {
    // Ping always has textContent
    const isNonEmpty = mut[5].target.textContent !== "";
    if (isNonEmpty === lastVersionState) return;

    lastVersionState = isNonEmpty;
    setVersions(overlay, isNonEmpty);
  });
  consoleObserver.observe(overlay!, { childList: true, subtree: true });
});

const updateFastCSS = (
  enable: boolean,
  url: string,
  value: string,
): void => {
  const fastCSSStyles = document.getElementById("fastCSSStyles");
  let fastCSSLink = document.getElementById(
    "fastCSSLink",
  ) as HTMLLinkElement | null;

  if (!enable) {
    fastCSSStyles!.innerHTML = "";
    if (fastCSSLink) {
      fastCSSLink.remove();
      fastCSSLink = null;
    }
    return;
  }

  fastCSSStyles!.innerHTML = value;

  if (url) {
    if (!fastCSSLink) {
      fastCSSLink = createEl("link", {
        id: "fastCSSLink",
        rel: "stylesheet",
      }) as HTMLLinkElement;
      document.head.appendChild(fastCSSLink!);
    }
    if (fastCSSLink) fastCSSLink.href = url;
  } else if (fastCSSLink) {
    fastCSSLink.remove();
    fastCSSLink = null;
  }
};

ipcRenderer.on("toggle-window", (_, modal) => {
  // Toggles modals on keybinds
  const openedModal = document.querySelector(".modalWrapper.open");

  // Not in-game
  if (document.querySelector("img.logo#logo")) {
    openedModal?.classList.toggle("open");
    if (openedModal?.id !== modal)
      document.getElementById(modal)?.classList.toggle("open");
    return;
  }

  if (openedModal) {
    openedModal.classList.toggle("open");
    if (modal === "null" || openedModal.id === modal)
      document.querySelector("canvas")?.requestPointerLock();
    else document.getElementById(modal)?.classList.toggle("open");
  } else if (modal !== "null") {
    document.getElementById(modal)?.classList.toggle("open");
    document.exitPointerLock();
  }
});
