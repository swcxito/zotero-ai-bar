import type { AccountDetails, AppsData, ModelRow, Subscription, SubscriptionState } from '../ui/modelDialog/contract';
import type { SubscriptionConnectKey } from '../utils/subscriptionConnectState';
import { createSubscriptionRuntimeSettings } from './subscriptionRuntimeSettings';

export interface SubscriptionActionResult {
  status?: string;
  panelOpen?: boolean;
}

export interface SubscriptionDialogAdapter {
  key: SubscriptionConnectKey;
  providerId: string;
  name: string;
  iconUrl: string;
  initialPath: string;
  description: string;
  help?: 'codex-integration' | 'claude-code-integration';
  helpUrl?: string;
  allowCustom?: boolean;
  isPersisted(): boolean;
  isConnected(initialChecking: boolean): boolean;
  isVisible(initialChecking: boolean, setupVisible: boolean): boolean;
  isPending?(): boolean;
  headDetails(connected: boolean, initialChecking: boolean): AccountDetails;
  apps?(): AppsData | undefined;
  models(connected: boolean): ModelRow[];
  initialStatus?(): string;
  formatError(error: unknown): string;
  /** Silent background refresh triggered after the dialog mounts when already persisted. */
  refreshOnOpen(signal: AbortSignal): Promise<void>;
  /** User-triggered connect from the top subscription pill (defaults to checkLogin(initialPath)). */
  connect?(signal: AbortSignal): Promise<SubscriptionActionResult | void>;
  /** User-triggered check login from RuntimeSettings. */
  checkLogin(path: string, signal: AbortSignal): Promise<SubscriptionActionResult | void>;
  /** User-triggered refresh from the model list (defaults to checkLogin). */
  refreshModels?(path: string, signal: AbortSignal): Promise<SubscriptionActionResult | void>;
  install?(signal: AbortSignal): Promise<string | void>;
  /** Returns true when the toggle should trigger an immediate checkLogin with the current path. */
  onAllowCustom?(checked: boolean, path: string): boolean | void;
  disconnect(): Promise<void>;
  /** Extra cleanup when the user explicitly cancels an active connection (e.g. stopping a runtime). */
  onCancelUserAction?(): Promise<void> | void;
  /** External state notifications (e.g. Codex runtime/settings listeners). */
  subscribe?(onChange: (status?: string) => void): () => void;
}

export interface SubscriptionDialogController {
  initial(): Subscription;
  attach(dialogSignal: AbortSignal): void;
  connect(): void;
  dispose(): void;
}

function isAbortError(signal: AbortSignal, error: unknown): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError');
}

export function createSubscriptionDialogController(
  win: Window,
  adapter: SubscriptionDialogAdapter,
  callbacks: {
    update: (patch: Partial<SubscriptionState>) => void;
    onHide: () => void;
  }
): SubscriptionDialogController {
  let disposed = false;
  let setupVisible = false;
  let initialChecking = adapter.isPersisted();
  let bgController: AbortController | undefined;
  let userController: AbortController | undefined;
  let unsubscribe: (() => void) | undefined;

  const isAlive = () => !disposed && !win.closed;

  const update = (patch: Partial<SubscriptionState>) => {
    if (!isAlive()) return;
    callbacks.update(patch);
  };

  const snapshot = (): Omit<SubscriptionState, 'status' | 'panelOpen' | 'collapsed'> => {
    const connected = adapter.isConnected(initialChecking);
    const visible = adapter.isVisible(initialChecking, setupVisible);
    const pending = adapter.isPending?.() ?? false;
    return {
      details: adapter.headDetails(connected, initialChecking),
      apps: adapter.apps?.(),
      visible,
      connected,
      busy: !!userController || pending,
      refreshing: !!bgController,
      pending,
      models: adapter.models(connected),
    };
  };

  const sync = (status?: string) => {
    if (!isAlive()) return;
    callbacks.update(status === undefined ? snapshot() : { ...snapshot(), status });
  };

  const abortBackground = () => {
    if (!bgController) return;
    const current = bgController;
    bgController = undefined;
    initialChecking = false;
    current.abort();
  };

  const runUserAction = async (
    action: (signal: AbortSignal) => Promise<SubscriptionActionResult | void>,
    options: { revealOnError?: boolean; clearStatus?: boolean } = {}
  ) => {
    abortBackground();
    if (userController || !isAlive()) return;
    const controller = new AbortController();
    const { signal } = controller;
    userController = controller;
    let stopping: Promise<void> | undefined;
    const cancel = () => {
      const stop = adapter.onCancelUserAction?.();
      if (stop) stopping = Promise.resolve(stop);
    };
    (controller as AbortController & { __cancel?: () => void }).__cancel = cancel;
    update(options.clearStatus === false ? snapshot() : { status: '', ...snapshot() });
    let failed = false;
    try {
      const result = await action(signal);
      if (!signal.aborted && isAlive() && result) {
        const patch: Partial<SubscriptionState> = {};
        if (result.status !== undefined) patch.status = result.status;
        if (result.panelOpen !== undefined) patch.panelOpen = result.panelOpen;
        if (Object.keys(patch).length) update(patch);
      }
    } catch (error) {
      if (!isAbortError(signal, error) && isAlive()) {
        failed = true;
        update({ status: adapter.formatError(error) });
      }
    } finally {
      await stopping;
      if (userController === controller) userController = undefined;
      if (isAlive()) {
        sync();
        if (failed && options.revealOnError !== false) {
          update({ panelOpen: true, collapsed: false });
        }
      }
    }
  };

  const startCheckLogin = (path: string) => {
    setupVisible = true;
    void runUserAction(async (signal) => {
      const result = await adapter.checkLogin(path, signal);
      if (!signal.aborted && adapter.isConnected(false)) setupVisible = false;
      return result;
    });
  };

  const startRefreshModels = (path: string) => {
    void runUserAction((signal) => (adapter.refreshModels ? adapter.refreshModels(path, signal) : adapter.checkLogin(path, signal)), {
      revealOnError: true,
    });
  };

  const disconnectOrCancel = () => {
    abortBackground();
    if (adapter.isConnected(initialChecking)) {
      void runUserAction(
        async () => {
          await adapter.disconnect();
          setupVisible = false;
          return { panelOpen: false, status: '' };
        },
        { revealOnError: true }
      ).then(() => {
        if (isAlive() && !adapter.isConnected(false)) callbacks.onHide();
      });
      return;
    }
    setupVisible = false;
    const active = userController as (AbortController & { __cancel?: () => void }) | undefined;
    active?.__cancel?.();
    active?.abort();
    update({ panelOpen: false, status: '', ...snapshot() });
    callbacks.onHide();
  };

  const helpOptions = adapter.helpUrl ? { helpUrl: adapter.helpUrl } : { help: adapter.help! };
  const settings = createSubscriptionRuntimeSettings(win, {
    ...helpOptions,
    path: adapter.initialPath,
    description: adapter.description,
    ...(adapter.allowCustom === undefined ? {} : { allowCustom: adapter.allowCustom }),
    ...(adapter.onAllowCustom
      ? {
          onAllowCustom(checked: boolean, path: string) {
            if (adapter.onAllowCustom?.(checked, path)) startCheckLogin(path);
          },
        }
      : {}),
    checkLogin: startCheckLogin,
    ...(adapter.install
      ? {
          install: () =>
            void runUserAction(async (signal) => {
              const status = await adapter.install!(signal);
              return status ? { status } : undefined;
            }),
        }
      : {}),
    disconnectOrCancel,
  });

  return {
    initial(): Subscription {
      return {
        key: adapter.key,
        providerId: adapter.providerId,
        name: adapter.name,
        iconUrl: adapter.iconUrl,
        settings,
        refresh: startRefreshModels,
        status: adapter.initialStatus?.() ?? '',
        panelOpen: false,
        collapsed: true,
        ...snapshot(),
      };
    },
    attach(dialogSignal: AbortSignal) {
      if (disposed || dialogSignal.aborted) return;
      unsubscribe = adapter.subscribe?.((status) => sync(status));
      if (!adapter.isPersisted()) {
        initialChecking = false;
        return;
      }
      const controller = new AbortController();
      bgController = controller;
      const onDialogAbort = () => controller.abort(dialogSignal.reason);
      dialogSignal.addEventListener('abort', onDialogAbort, { once: true });
      sync();
      void (async () => {
        try {
          await adapter.refreshOnOpen(controller.signal);
        } catch (error) {
          if (!isAbortError(controller.signal, error) && isAlive()) {
            update({ status: adapter.formatError(error) });
          }
        } finally {
          dialogSignal.removeEventListener('abort', onDialogAbort);
          if (bgController === controller) bgController = undefined;
          initialChecking = false;
          if (isAlive()) sync();
        }
      })();
    },
    connect() {
      setupVisible = true;
      void runUserAction(async (signal) => {
        const result = adapter.connect ? await adapter.connect(signal) : await adapter.checkLogin(settings.path.trim(), signal);
        if (!signal.aborted && adapter.isConnected(false)) setupVisible = false;
        return result;
      });
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      unsubscribe = undefined;
      abortBackground();
      // Abort in-flight user probes via signal without invoking explicit cancel cleanup (e.g. keep Codex app-server alive).
      const active = userController;
      userController = undefined;
      active?.abort();
    },
  };
}
