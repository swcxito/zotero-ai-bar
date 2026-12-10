export interface ManagedModelDialog<TWindow extends object = Window> {
  readonly window: TWindow;
  isReady(): boolean;
  hasSaved(): boolean;
  isDiscarded(): boolean;
  markDiscarded(): void;
  saveForShutdown(): Promise<void>;
}

/**
 * Coordinates open model-dialog windows across normal closes and plugin reloads.
 *
 * `ztoolkit.unregisterAll()` removes every DOM element created with
 * `ztoolkit.UI.createElement()` (including every ProviderCard and CardModelRow).
 * Closing and saving active dialogs *before* `unregisterAll()` prevents a reload
 * from stripping the cards out of the DOM and letting a later `unload` persist
 * an empty provider configuration.
 */
export class ModelDialogLifecycle<TWindow extends object = Window> {
  private readonly windows = new Set<TWindow>();
  private readonly dialogs = new Set<ManagedModelDialog<TWindow>>();
  private shuttingDown = false;

  constructor(
    private readonly isWindowAlive: (win: TWindow) => boolean,
    private readonly closeWindow: (win: TWindow) => void
  ) {}

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  trackWindow(win: TWindow): void {
    this.windows.add(win);
  }

  getAliveWindow(): TWindow | undefined {
    for (const win of [...this.windows]) {
      if (this.isWindowAlive(win)) return win;
      this.windows.delete(win);
    }
    for (const dialog of [...this.dialogs]) {
      if (this.isWindowAlive(dialog.window)) return dialog.window;
      this.dialogs.delete(dialog);
    }
    return undefined;
  }

  register(dialog: ManagedModelDialog<TWindow>): void {
    this.windows.add(dialog.window);
    this.dialogs.add(dialog);
  }

  unregister(dialog: ManagedModelDialog<TWindow>): void {
    this.dialogs.delete(dialog);
    this.windows.delete(dialog.window);
  }

  canSaveOnUnload(dialog: ManagedModelDialog<TWindow>, addonAlive: boolean): boolean {
    return addonAlive && !this.shuttingDown && dialog.isReady() && !dialog.hasSaved() && !dialog.isDiscarded();
  }

  async closeAllForShutdown(isAddonAlive: () => boolean, permanent = true): Promise<void> {
    const previousShuttingDown = this.shuttingDown;
    this.shuttingDown = true;
    try {
      const dialogs = [...this.dialogs];
      const windows = new Set<TWindow>(this.windows);
      this.dialogs.clear();
      this.windows.clear();

      for (const dialog of dialogs) {
        windows.add(dialog.window);
        try {
          if (isAddonAlive() && this.isWindowAlive(dialog.window) && dialog.isReady() && !dialog.hasSaved() && !dialog.isDiscarded()) {
            await dialog.saveForShutdown();
          }
        } finally {
          dialog.markDiscarded();
        }
      }

      for (const win of windows) {
        if (!this.isWindowAlive(win)) continue;
        try {
          this.closeWindow(win);
        } catch {
          /* ignore window close failures during shutdown */
        }
      }
    } finally {
      if (!permanent) this.shuttingDown = previousShuttingDown;
    }
  }
}
