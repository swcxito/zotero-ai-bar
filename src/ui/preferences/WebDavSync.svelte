<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { WebDavSyncAction, WebDavSyncForm, WebDavSyncProps, WebDavSyncStatus } from './contract';

  const { prefix, initial, initialStatus, labels, loadPassword, saveField, savePassword, runAction, pendingStatus }: WebDavSyncProps = $props();

  let form = $state<WebDavSyncForm>({ ...untrack(() => initial) });
  let status = $state<WebDavSyncStatus>({ ...untrack(() => initialStatus) });
  let busy = $state(false);
  let passwordDirty = false;
  let disposed = false;

  const id = (suffix: string) => `${prefix}-${suffix}`;

  onMount(() => {
    void loadPassword()
      .then((savedPassword) => {
        if (!disposed && !passwordDirty) form.password = savedPassword;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  });

  export function syncForm(next: Partial<WebDavSyncForm>) {
    if (next.webdavUrl !== undefined) form.webdavUrl = next.webdavUrl;
    if (next.username !== undefined) form.username = next.username;
    if (next.remoteFolder !== undefined) form.remoteFolder = next.remoteFolder;
    if (next.autoSync !== undefined) form.autoSync = next.autoSync;
    if (next.includeActivity !== undefined) form.includeActivity = next.includeActivity;
    if (next.includeApiKeys !== undefined) form.includeApiKeys = next.includeApiKeys;
    if (next.password !== undefined) {
      form.password = next.password;
      passwordDirty = false;
    }
  }

  function updateField<K extends Exclude<keyof WebDavSyncForm, 'password'>>(key: K, value: WebDavSyncForm[K]) {
    form[key] = value;
    saveField(key, value);
  }

  function errorMessage(error: unknown): string {
    return (error as { message?: string } | null)?.message || String(error);
  }

  async function commitPassword() {
    try {
      await savePassword(form.password);
    } catch (error) {
      if (!disposed) {
        status = { text: errorMessage(error), isError: true };
      }
    }
  }

  async function trigger(action: WebDavSyncAction) {
    if (busy) return;
    busy = true;
    status = { text: pendingStatus(action), isError: false };
    try {
      const result = await runAction(action, { ...form });
      if (disposed) return;
      if (result.form) syncForm(result.form);
      status = { text: result.status, isError: false };
    } catch (error) {
      if (!disposed) {
        status = { text: errorMessage(error), isError: true };
      }
    } finally {
      if (!disposed) busy = false;
    }
  }
</script>

<div class="sync-panel">
  <div class="sync-row">
    <label class="field-label" for={id('sync-webdav-url')}>{labels.webdavUrl}</label>
    <input
      id={id('sync-webdav-url')}
      class="text-input grow"
      type="text"
      placeholder="https://dav.jianguoyun.com/dav/"
      value={form.webdavUrl}
      oninput={(event) => (form.webdavUrl = event.currentTarget.value)}
      onchange={(event) => updateField('webdavUrl', event.currentTarget.value)}
    />
  </div>

  <div class="sync-row">
    <label class="field-label" for={id('sync-username')}>{labels.username}</label>
    <input
      id={id('sync-username')}
      class="text-input grow"
      type="text"
      value={form.username}
      oninput={(event) => (form.username = event.currentTarget.value)}
      onchange={(event) => updateField('username', event.currentTarget.value)}
    />
    <label class="field-label remote-label" for={id('sync-remote-folder')}>{labels.remoteFolder}</label>
    <input
      id={id('sync-remote-folder')}
      class="text-input remote-input"
      type="text"
      placeholder="zotero-ai-bar"
      value={form.remoteFolder}
      oninput={(event) => (form.remoteFolder = event.currentTarget.value)}
      onchange={(event) => updateField('remoteFolder', event.currentTarget.value)}
    />
  </div>

  <div class="sync-row">
    <label class="field-label" for={id('sync-password')}>{labels.password}</label>
    <input
      id={id('sync-password')}
      class="text-input grow"
      type="password"
      value={form.password}
      oninput={(event) => {
        passwordDirty = true;
        form.password = event.currentTarget.value;
      }}
      onchange={commitPassword}
    />
  </div>

  <div class="sync-row checkbox-row">
    <label class="checkbox-label">
      <input
        id={id('sync-auto')}
        type="checkbox"
        checked={form.autoSync}
        onchange={(event) => updateField('autoSync', event.currentTarget.checked)}
      />
      <span>{labels.autoSync}</span>
    </label>
    <label class="checkbox-label">
      <input
        id={id('sync-include-keys')}
        type="checkbox"
        checked={form.includeApiKeys}
        onchange={(event) => updateField('includeApiKeys', event.currentTarget.checked)}
      />
      <span>{labels.includeApiKeys}</span>
    </label>
    <label class="checkbox-label">
      <input
        id={id('sync-include-activity')}
        type="checkbox"
        checked={form.includeActivity}
        onchange={(event) => updateField('includeActivity', event.currentTarget.checked)}
      />
      <span>{labels.includeActivity}</span>
    </label>
  </div>

  <div class="sync-row actions-row preferences-button-group">
    <button id={id('sync-test-btn')} type="button" disabled={busy} onclick={() => trigger('test')}>
      {labels.testConnection}
    </button>
    <button id={id('sync-now-btn')} type="button" disabled={busy} onclick={() => trigger('sync')}>
      {labels.syncNow}
    </button>
    <button id={id('sync-push-btn')} type="button" disabled={busy} onclick={() => trigger('push')}>
      {labels.push}
    </button>
    <button id={id('sync-pull-btn')} type="button" disabled={busy} onclick={() => trigger('pull')}>
      {labels.pull}
    </button>
  </div>

  <div class="sync-status-row">
    <span id={id('sync-status')} class="sync-status" class:is-error={status.isError} role="status" aria-live="polite">
      {status.text}
    </span>
  </div>
</div>

<style>
  .sync-panel {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 8px;
    width: 100%;
    min-width: 0;
  }
  .sync-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .field-label {
    width: 110px;
    flex-shrink: 0;
    margin: 0;
  }
  .remote-label {
    width: 80px;
    text-align: right;
  }
  .text-input {
    min-width: 0;
    margin: 0;
    box-sizing: border-box;
  }
  .grow {
    flex: 1;
  }
  .remote-input {
    width: 140px;
    flex-shrink: 0;
  }
  .checkbox-row {
    gap: 16px;
    flex-wrap: wrap;
  }
  .checkbox-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    cursor: pointer;
    user-select: none;
  }
  .checkbox-label input {
    margin: 0;
  }
  .actions-row {
    margin-top: 2px;
    flex-wrap: wrap;
  }
  .actions-row button {
    margin: 0;
  }
  .sync-status-row {
    display: flex;
    align-items: center;
  }
  .sync-status {
    font-size: 0.9em;
    color: var(--fill-secondary);
  }
  .sync-status.is-error {
    color: var(--color-invalid, #dc2626);
  }
</style>
