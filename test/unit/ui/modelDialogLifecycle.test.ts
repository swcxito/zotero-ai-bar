import { assert } from 'chai';
import { ModelDialogLifecycle, type ManagedModelDialog } from '../../../src/utils/modelDialogLifecycle';

interface FakeWindow {
  closed: boolean;
  onUnload?: () => void;
  close(): void;
}

function createFakeWindow(): FakeWindow {
  const win: FakeWindow = {
    closed: false,
    close() {
      if (win.closed) return;
      win.closed = true;
      win.onUnload?.();
    },
  };
  return win;
}

describe('modelDialogLifecycle', function () {
  it('saves once before unregisterAll removes cards and skips subsequent unload saves on plugin reload', async function () {
    const lifecycle = new ModelDialogLifecycle<FakeWindow>(
      (win) => !win.closed,
      (win) => win.close()
    );
    const win = createFakeWindow();
    const events: string[] = [];
    let domCardsPresent = true;
    const ready = true;
    let saved = false;
    let discarded = false;
    let addonAlive = true;

    const dialog: ManagedModelDialog<FakeWindow> = {
      window: win,
      isReady: () => ready,
      hasSaved: () => saved,
      isDiscarded: () => discarded,
      markDiscarded: () => {
        discarded = true;
      },
      async saveForShutdown() {
        saved = true;
        events.push(domCardsPresent ? 'save:with-cards' : 'save:empty-dom');
      },
    };

    win.onUnload = () => {
      lifecycle.unregister(dialog);
      if (lifecycle.canSaveOnUnload(dialog, addonAlive)) {
        saved = true;
        events.push(domCardsPresent ? 'unload-save:with-cards' : 'unload-save:empty-dom');
      }
    };

    lifecycle.trackWindow(win);
    lifecycle.register(dialog);

    // Simulate onShutdown(): save & close model dialogs BEFORE ztoolkit.unregisterAll()
    await lifecycle.closeAllForShutdown(() => addonAlive, true);
    domCardsPresent = false; // ztoolkit.unregisterAll() removes created cards
    addonAlive = false;

    // Even if a late unload fires after DOM cards are gone, it must never overwrite settings.
    win.onUnload();

    assert.isTrue(win.closed);
    assert.isTrue(discarded);
    assert.deepEqual(events, ['save:with-cards']);
  });

  it('closes an uninitialized dialog during reload without saving empty state', async function () {
    const lifecycle = new ModelDialogLifecycle<FakeWindow>(
      (win) => !win.closed,
      (win) => win.close()
    );
    const win = createFakeWindow();
    let saveCalls = 0;
    let discarded = false;

    const dialog: ManagedModelDialog<FakeWindow> = {
      window: win,
      isReady: () => false,
      hasSaved: () => false,
      isDiscarded: () => discarded,
      markDiscarded: () => {
        discarded = true;
      },
      async saveForShutdown() {
        saveCalls++;
      },
    };

    win.onUnload = () => {
      if (lifecycle.canSaveOnUnload(dialog, true)) saveCalls++;
    };

    lifecycle.register(dialog);
    await lifecycle.closeAllForShutdown(() => true, true);

    assert.isTrue(win.closed);
    assert.equal(saveCalls, 0);
  });

  it('allows normal close saving and deduplicates open windows', async function () {
    const lifecycle = new ModelDialogLifecycle<FakeWindow>(
      (win) => !win.closed,
      (win) => win.close()
    );
    const win = createFakeWindow();
    let saved = false;
    let discarded = false;
    let saveCalls = 0;

    const dialog: ManagedModelDialog<FakeWindow> = {
      window: win,
      isReady: () => true,
      hasSaved: () => saved,
      isDiscarded: () => discarded,
      markDiscarded: () => {
        discarded = true;
      },
      async saveForShutdown() {
        saved = true;
        saveCalls++;
      },
    };

    lifecycle.trackWindow(win);
    lifecycle.register(dialog);
    assert.strictEqual(lifecycle.getAliveWindow(), win);

    // Non-permanent window unload keeps lifecycle usable for future dialogs.
    await lifecycle.closeAllForShutdown(() => true, false);
    assert.equal(saveCalls, 1);
    assert.isFalse(lifecycle.isShuttingDown);
    assert.isUndefined(lifecycle.getAliveWindow());

    // A newly opened dialog saves normally on user close.
    const nextWin = createFakeWindow();
    let nextSaved = false;
    let nextDiscarded = false;
    const nextDialog: ManagedModelDialog<FakeWindow> = {
      window: nextWin,
      isReady: () => true,
      hasSaved: () => nextSaved,
      isDiscarded: () => nextDiscarded,
      markDiscarded: () => {
        nextDiscarded = true;
      },
      async saveForShutdown() {
        nextSaved = true;
      },
    };
    lifecycle.register(nextDialog);
    assert.isTrue(lifecycle.canSaveOnUnload(nextDialog, true));
    assert.isFalse(lifecycle.canSaveOnUnload(nextDialog, false));
  });
});
