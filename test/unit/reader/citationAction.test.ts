import { assert } from 'chai';
import { ensureAttachmentFile, openAttachment, openCitation } from '../../../src/modules/citationAction';

function patch<T extends object, K extends keyof T>(target: T, key: K, value: T[K], cleanups: Array<() => void>): void {
  const existed = key in target;
  const original = target[key];
  target[key] = value;
  cleanups.push(() => {
    if (existed) target[key] = original;
    else delete target[key];
  });
}

describe('citation and attachment opening', function () {
  const scope = globalThis as any;
  let cleanups: Array<() => void>;

  beforeEach(function () {
    cleanups = [];
    if (!scope.Zotero) {
      scope.Zotero = {};
      cleanups.push(() => {
        delete scope.Zotero;
      });
    }
    const zotero = scope.Zotero;
    if (!zotero.debug) patch(zotero, 'debug', () => undefined, cleanups);
    if (!zotero.Attachments) patch(zotero, 'Attachments', { LINK_MODE_LINKED_URL: 3 }, cleanups);
    if (!zotero.Items) patch(zotero, 'Items', { get: () => null }, cleanups);
    if (!zotero.Reader) patch(zotero, 'Reader', { _readers: [], open: async () => undefined }, cleanups);
    if (!zotero.Notifier) patch(zotero, 'Notifier', { trigger: () => undefined }, cleanups);
    if (!zotero.Sync) {
      patch(
        zotero,
        'Sync',
        {
          Storage: {
            Local: {
              SYNC_STATE_TO_DOWNLOAD: 1,
              SYNC_STATE_FORCE_DOWNLOAD: 4,
              getEnabledForLibrary: () => false,
            },
          },
          Runner: {
            downloadFile: async () => undefined,
            alert: () => undefined,
          },
        },
        cleanups
      );
    }
  });

  afterEach(function () {
    while (cleanups.length) cleanups.pop()!();
  });

  function makeAttachment(overrides: Record<string, any> = {}) {
    return {
      id: 942,
      libraryID: 1,
      parentID: 908,
      attachmentReaderType: 'pdf',
      attachmentContentType: 'application/pdf',
      attachmentLinkMode: 0,
      attachmentSyncState: 2,
      isAttachment: () => true,
      isRegularItem: () => false,
      isStoredFileAttachment: () => true,
      getFilePath: () => '/storage/ABC/paper.pdf',
      getFilePathAsync: async () => '/storage/ABC/paper.pdf',
      ...overrides,
    } as any;
  }

  it('downloads uncached WebDAV attachments before calling Zotero.Reader.open', async function () {
    let cachedOnDisk = false;
    let downloads = 0;
    let redraws = 0;
    const readerOpened: any[] = [];
    const attachment = makeAttachment({
      getFilePathAsync: async () => (cachedOnDisk ? '/storage/ABC/paper.pdf' : false),
    });
    const parent = {
      id: 908,
      isAttachment: () => false,
      isRegularItem: () => true,
      getAttachments: () => [942],
      getBestAttachment: async () => attachment,
    };

    patch(scope.Zotero.Items, 'get', (id: number) => (id === 908 ? parent : id === 942 ? attachment : null), cleanups);
    patch(scope.Zotero.Reader, '_readers', [], cleanups);
    patch(
      scope.Zotero.Reader,
      'open',
      async (...args: any[]) => {
        assert.isTrue(cachedOnDisk, 'file must be downloaded before opening the reader');
        readerOpened.push(args);
      },
      cleanups
    );
    patch(
      scope.Zotero.Notifier,
      'trigger',
      (action: string) => {
        if (action === 'redraw') redraws++;
      },
      cleanups
    );
    patch(scope.Zotero.Sync.Storage.Local, 'getEnabledForLibrary', () => true, cleanups);
    patch(
      scope.Zotero.Sync.Runner,
      'downloadFile',
      async () => {
        downloads++;
        cachedOnDisk = true;
      },
      cleanups
    );

    await openCitation(908, 3);

    assert.equal(downloads, 1);
    assert.equal(redraws, 1);
    assert.deepEqual(readerOpened, [[942, { pageIndex: 2 }, { allowDuplicate: false }]]);
  });

  it('deduplicates concurrent WebDAV downloads and skips opening a blank reader on failure', async function () {
    let downloads = 0;
    let releaseDownload!: () => void;
    const downloadGate = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    const readerOpened: any[] = [];
    const notFoundDialogs: any[] = [];
    const attachment = makeAttachment({ getFilePathAsync: async () => false });

    patch(scope.Zotero.Reader, '_readers', [], cleanups);
    patch(scope.Zotero.Reader, 'open', async (...args: any[]) => readerOpened.push(args), cleanups);
    patch(scope.Zotero.Sync.Storage.Local, 'getEnabledForLibrary', () => true, cleanups);
    patch(
      scope.Zotero.Sync.Runner,
      'downloadFile',
      async () => {
        downloads++;
        await downloadGate;
      },
      cleanups
    );
    patch(
      scope.Zotero,
      'getActiveZoteroPane',
      () => ({
        collectionsView: { editable: true },
        showAttachmentNotFoundDialog: (...args: any[]) => notFoundDialogs.push(args),
      }),
      cleanups
    );

    const backgroundCheck = ensureAttachmentFile(attachment);
    const userOpen = openAttachment(attachment, { pageIndex: 1 });
    releaseDownload();

    assert.isFalse(await backgroundCheck);
    await userOpen;
    assert.equal(downloads, 1, 'concurrent callers share one in-flight download');
    assert.lengthOf(readerOpened, 0, 'missing files must not open a blank reader window');
    assert.lengthOf(notFoundDialogs, 1, 'user-triggered open reports missing file once');
  });

  it('alerts on WebDAV download errors without opening a blank reader window', async function () {
    const alerts: any[] = [];
    const readerOpened: any[] = [];
    const attachment = makeAttachment({ getFilePathAsync: async () => false });

    patch(scope.Zotero.Reader, '_readers', [], cleanups);
    patch(scope.Zotero.Reader, 'open', async (...args: any[]) => readerOpened.push(args), cleanups);
    patch(scope.Zotero.Sync.Storage.Local, 'getEnabledForLibrary', () => true, cleanups);
    patch(
      scope.Zotero.Sync.Runner,
      'downloadFile',
      async () => {
        throw new Error('WebDAV offline');
      },
      cleanups
    );
    patch(scope.Zotero.Sync.Runner, 'alert', (err: unknown) => alerts.push(err), cleanups);

    await openAttachment(attachment, { pageIndex: 0 });

    assert.lengthOf(alerts, 1);
    assert.lengthOf(readerOpened, 0);
  });

  it('navigates an already-open reader directly without checking or downloading from WebDAV', async function () {
    let downloads = 0;
    const readerOpened: any[] = [];
    const attachment = makeAttachment({ getFilePathAsync: async () => false });

    patch(scope.Zotero.Reader, '_readers', [{ itemID: 942, _isTabClosed: false, _isReaderInitialized: true }], cleanups);
    patch(scope.Zotero.Reader, 'open', async (...args: any[]) => readerOpened.push(args), cleanups);
    patch(scope.Zotero.Sync.Storage.Local, 'getEnabledForLibrary', () => true, cleanups);
    patch(
      scope.Zotero.Sync.Runner,
      'downloadFile',
      async () => {
        downloads++;
      },
      cleanups
    );

    await openAttachment(attachment, { pageIndex: 4 });

    assert.equal(downloads, 0);
    assert.deepEqual(readerOpened, [[942, { pageIndex: 4 }, { allowDuplicate: false }]]);
  });

  it('redownloads stored files queued for download before opening', async function () {
    let downloads = 0;
    const attachment = makeAttachment({ attachmentSyncState: scope.Zotero.Sync.Storage.Local.SYNC_STATE_TO_DOWNLOAD });

    patch(scope.Zotero.Sync.Storage.Local, 'getEnabledForLibrary', () => true, cleanups);
    patch(
      scope.Zotero.Sync.Runner,
      'downloadFile',
      async () => {
        downloads++;
      },
      cleanups
    );

    assert.isTrue(await ensureAttachmentFile(attachment));
    assert.equal(downloads, 1);
  });
});
