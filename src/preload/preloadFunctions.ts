// DOM
export const createEl = (
  tag: string,
  attrs: Record<string, string | boolean> = {},
  className: string = "",
  append: (HTMLElement | string)[] = [],
): HTMLElement => {
  const element: HTMLElement = document.createElement(tag);
  if (className) element.classList.add(className);
  for (const attr of Object.keys(attrs)) (element as any)[attr] = attrs[attr];
  element.append(...append);
  return element;
};

export const popup = (color: string, text: string): void => {
  document.getElementById("clientPopup")?.remove();

  const icon = createEl("div", {}, "popupIcon", [
    createEl("img", { src: "redline://local?path=assets/icons/bell.svg" }),
  ]);
  const message = createEl("span", { textContent: text }, "popupText");
  const progress = createEl("div", {}, "popupProgress");
  const _popup = createEl("div", { id: "clientPopup" }, "", [
    icon,
    message,
    progress,
  ]);
  _popup.setAttribute("role", "status");
  _popup.style.setProperty("--popup-accent", color);

  const audio = new Audio("redline://local?path=assets/sounds/pop.mp3");
  audio.volume = 0.3;
  audio.play().catch(() => {});

  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  const closePopup = (): void => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    _popup.classList.add("closing");
    setTimeout(() => _popup.remove(), 220);
  };

  _popup.addEventListener("click", closePopup);
  timer = setTimeout(closePopup, 5000);

  document.body.appendChild(_popup);
};

export const restartMessage = (): void =>
  popup("#e74c3c", "Restart the client to apply this setting.");

// Assets
export const getAsset = (path: string): string =>
  `https://raw.githubusercontent.com/robertpakalns/tricko-assets/main/${path}`;

export const sessionFetch = async (url: string): Promise<any> => {
  const cached = sessionStorage.getItem(url);
  if (cached) return JSON.parse(cached);

  const response = await fetch(url);
  const data = await response.json();
  sessionStorage.setItem(url, JSON.stringify(data));
  return data;
};

// Output
export const isNum = (aVal: string, bVal: string): number => {
  const a = parseInt(aVal);
  const b = parseInt(bVal);

  if (isNaN(a) || isNaN(b) || b === 0) return a;

  return Math.round((a / b) * 100) / 100;
};

export const output = (v: string | number, e: string): string => {
  const n = parseFloat(v.toString());
  return `${n} ${n !== 1 ? e + "s" : e}`;
};

export const formatDuration = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);

  const units = [
    { name: "year", value: 31536000 },
    { name: "month", value: 2592000 },
    { name: "week", value: 604800 },
    { name: "day", value: 86400 },
    { name: "hour", value: 3600 },
    { name: "minute", value: 60 },
    { name: "second", value: 1 },
  ];

  for (const { name, value } of units) {
    if (seconds >= value) {
      const count = Math.floor(seconds / value);
      return output(count, name);
    }
  }

  return "No Data";
};
