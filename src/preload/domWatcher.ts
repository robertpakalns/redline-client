type Handler = (el: HTMLElement) => void;

interface Watcher {
  selector: string;
  handler: Handler;
  // false: run the handler once on mount, without a scoped observer
  init: MutationObserverInit | false;
  active: Map<HTMLElement, MutationObserver | null>;
}

const DEFAULT_INIT: MutationObserverInit = { childList: true, subtree: true };

// Splits DOM observation into small, scoped observers
export class DOMWatcher {
  private readonly root: HTMLElement;
  private readonly watchers: Watcher[] = [];
  private combinedSelector = "";
  private rootObserver: MutationObserver | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  watch(
    selector: string,
    handler: Handler,
    init: MutationObserverInit | false = DEFAULT_INIT,
  ): DOMWatcher {
    this.watchers.push({ selector, handler, init, active: new Map() });
    this.combinedSelector = this.watchers.map((w) => w.selector).join(", ");
    return this;
  }

  start(): void {
    if (this.rootObserver) return;

    this.scan(this.root);

    this.rootObserver = new MutationObserver((records) => {
      let hasRemovals = false;

      for (const record of records) {
        if (record.removedNodes.length) hasRemovals = true;

        const added = record.addedNodes;
        for (let i = 0; i < added.length; i++) {
          const node = added[i];
          if (node instanceof HTMLElement && node.isConnected) this.scan(node);
        }
      }

      if (hasRemovals) this.prune();
    });
    this.rootObserver.observe(this.root, { childList: true, subtree: true });
  }

  stop(): void {
    this.rootObserver?.disconnect();
    this.rootObserver = null;

    for (const w of this.watchers) {
      for (const obs of w.active.values()) obs?.disconnect();
      w.active.clear();
    }
  }

  // Finds watched containers in (and including) node
  private scan(node: HTMLElement): void {
    const isRoot = node === this.root;

    if (
      !(!isRoot && node.matches(this.combinedSelector)) &&
      !node.querySelector(this.combinedSelector)
    )
      return;

    for (const w of this.watchers) {
      if (!isRoot && node.matches(w.selector)) this.mount(w, node);

      const found = node.querySelectorAll<HTMLElement>(w.selector);
      for (let i = 0; i < found.length; i++) this.mount(w, found[i]);
    }
  }

  private mount(w: Watcher, el: HTMLElement): void {
    if (w.active.has(el)) return;

    const run = (): void => {
      try {
        w.handler(el);
      } catch (err) {
        console.error(`[DOMWatcher] "${w.selector}" handler failed:`, err);
      }
    };

    run();

    if (w.init === false) {
      w.active.set(el, null);
      return;
    }

    const obs = new MutationObserver(() => {
      run();
      // Drop mutations caused by the handler itself to avoid re-running
      obs.takeRecords();
    });
    obs.observe(el, w.init);
    w.active.set(el, obs);
  }

  private prune(): void {
    for (const w of this.watchers) {
      for (const [el, obs] of w.active) {
        if (el.isConnected) continue;
        obs?.disconnect();
        w.active.delete(el);
      }
    }
  }
}
