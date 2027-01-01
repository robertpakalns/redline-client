import { DOMAINS, MODAL_THEMES, RENDERERS } from "../shared";

export type Section = "settings" | "customization" | "userscripts" | "swapper";
export type Requires = "restart" | "refresh";

interface BaseSetting {
  id?: string;
  name: string;
  description: string;
  section: Section;
  requires?: Requires | null;
  config: string;
}

export interface CheckboxSetting extends BaseSetting {
  type: "checkbox";
}

export interface SelectSetting extends BaseSetting {
  type: "select";
  select: string[];
}

export type Setting = CheckboxSetting | SelectSetting;

export const settings = [
  {
    name: "Adblocker",
    description: "Blocks all ads",
    type: "checkbox",
    config: "client.adblocker",
    section: "settings",
    requires: "refresh",
  },
  {
    name: "Fullscreen",
    description: "Open the client in the fullscreen mode",
    type: "checkbox",
    config: "client.fullscreen",
    section: "settings",
    requires: "restart",
  },
  {
    name: "Unlimited FPS",
    description:
      "Uncaps FPS for better performance. This feature is unstable and might worsen the user experience.",
    type: "checkbox",
    config: "client.fpsUncap",
    section: "settings",
    requires: "restart",
  },
  ...(process.platform === "linux"
    ? [
        {
          name: "Renderer",
          description: "Choose a graphics backend or let Chromium decide",
          type: "select",
          config: "client.renderer",
          section: "settings",
          requires: "restart",
          select: [...RENDERERS],
        } satisfies SelectSetting,
      ]
    : []),
  {
    id: "drpcJoinButton",
    name: "Toggle Discord RPC Join Button",
    description: "Allows players to join your game from your Discord profile",
    type: "checkbox",
    config: "discord.joinButton",
    section: "settings",
  },
  {
    id: "modalHint",
    name: "Toggle Modal Hint",
    description:
      "The hint to open the menu modal will be placed on the main menu",
    type: "checkbox",
    config: "interface.modalHint",
    section: "settings",
  },
  {
    name: "Proxy Domain",
    description:
      "Choose a proxy domain in case kirka.io is blocked in your region",
    type: "select",
    config: "client.domain",
    section: "settings",
    requires: "restart",
    select: [...DOMAINS],
  },
  {
    id: "modalTheme",
    name: "Modal Theme",
    description: "Choose a theme for the client settings modal",
    type: "select",
    config: "interface.modalTheme",
    section: "customization",
    select: [...MODAL_THEMES],
  },
  {
    id: "enableKeybinding",
    name: "Enable Custom Keybinding",
    description:
      "Setting multiple options to the same key might lead to unpredictable behavior",
    type: "checkbox",
    config: "keybinding.enable",
    section: "customization",
  },
  {
    id: "enableFastCSS",
    name: "Enable Fast CSS",
    description: "Fast CSS will allow you to customize the game via CSS",
    type: "checkbox",
    config: "fastCSS.enable",
    section: "customization",
  },
] satisfies Setting[];

export const swapperSetting = {
  id: "swapperEnabled",
  name: "Enable Resource Swapper",
  description:
    "Enables resource swapper which replaces game assets with local ones",
  type: "checkbox",
  config: "enabled",
  section: "swapper",
  requires: "refresh",
} as const satisfies CheckboxSetting;

export const userscriptsSettings = [
  {
    name: "Enable Userscripts",
    description: "Allows the userscripts from the scripts folder execute",
    type: "checkbox",
    config: "",
    section: "userscripts",
    requires: "refresh",
  },
  {
    name: "Enable Userstyles",
    description: "Applies the styles from the styles folder",
    type: "checkbox",
    config: "",
    section: "userscripts",
  },
] satisfies Setting[];
