<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import MenuTrigger from '../shared/MenuTrigger.svelte';
  import Icon from '../shared/Icon.svelte';
  import type { DropdownMenuGroup, WindowServices, MenuOptions } from '../shared/contract';
  import type { ModelSelectorBridge } from './contract';
  let {
    bridge,
    t,
    label = false,
    disabled = false,
    changed,
  }: Pick<WindowServices, 't'> & { bridge: ModelSelectorBridge; label?: boolean; disabled?: boolean; changed?: () => void } = $props();
  let menu: ReturnType<typeof MenuTrigger>;
  let model = $state.raw(untrack(() => bridge.read()));
  function format(part: string) {
    const value = part.trim();
    return /^[A-Z0-9]+$/.test(value) ? value : value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
  }
  const version = $derived([model.version, ...model.variants].map(format).filter(Boolean).join(' '));
  const type = $derived(model.types.map(format).filter(Boolean).join(' '));
  const name = $derived(model.name || t('model-dialog-add-model'));
  function watch(anchor: HTMLButtonElement) {
    return bridge.subscribe(anchor, () => {
      menu.close();
      flushSync(() => (model = bridge.read()));
      changed?.();
    });
  }
  function options(): MenuOptions {
    const groups = new Map<string, DropdownMenuGroup>();
    for (const item of bridge.list()) {
      const group = groups.get(item.providerId) ?? { title: item.provider, items: [] };
      group.items.push({
        id: item.providerId + '::' + item.id,
        label: item.name,
        modelIcon: item.icon,
        selected: item.selected,
        onClick: () => bridge.select(item.providerId, item.id),
      });
      groups.set(item.providerId, group);
    }
    return {
      menuId: 'ai-bar-model-dropdown',
      groups: [...groups.values()],
      dropUp: label,
      emptyText: t('no-models-available'),
      footer: { label: t('model-dialog-add-model'), action: bridge.add },
    };
  }
</script>

<MenuTrigger
  bind:this={menu}
  id="ai-bar-model-info"
  {watch}
  {options}
  {disabled}
  aria-label={name}
  class={['model-info-container', label && 'is-label input-status-btn']}
  data-variant={label ? 'label' : 'badge'}
>
  <Icon model={model.icon} size={label ? 0.875 : 1.5} class={label ? 'model-info-label-icon' : 'model-info-icon'} />
  {#if label}<span class="model-info-label-text">{name}</span>
  {:else}
    {#if version}<span class="model-info-version">{version}</span>{/if}
    {#if type}<span class="model-info-type">{type}</span>{/if}
  {/if}
</MenuTrigger>

<style>
  :global(.model-info-container) {
    border: none;
    background-color: transparent;
    color: inherit;
    position: relative;
    min-width: 32px;
    min-height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    overflow: visible;
    border-radius: 4px;
    cursor: pointer;
    transition: all 0.2s;
    padding: 4px;
  }

  :global(.model-info-icon) {
    width: 100%;
    height: 100%;
    object-fit: contain;
    pointer-events: none;
  }

  .model-info-version,
  .model-info-type {
    position: absolute;
    font-size: 11px;
    font-weight: 600;
    padding: 1px 3px;
    border-radius: 2px;
    line-height: 1.2;
    text-align: right;
    white-space: nowrap;
    pointer-events: none;
    text-shadow:
      -1px -1px 0 rgba(0, 0, 0, 0.5),
      1px -1px 0 rgba(0, 0, 0, 0.5),
      -1px 1px 0 rgba(0, 0, 0, 0.5),
      1px 1px 0 rgba(0, 0, 0, 0.5);
  }

  .model-info-version {
    top: -2px;
    right: -6px;
  }

  .model-info-type {
    bottom: -2px;
    right: -6px;
  }

  @media (prefers-color-scheme: light) {
    .model-info-version,
    .model-info-type {
      color: rgba(255, 255, 255, 0.95);
      text-shadow:
        -1px -1px 0 rgba(0, 0, 0, 0.7),
        1px -1px 0 rgba(0, 0, 0, 0.7),
        -1px 1px 0 rgba(0, 0, 0, 0.7),
        1px 1px 0 rgba(0, 0, 0, 0.7);
    }
  }

  @media (prefers-color-scheme: dark) {
    .model-info-version,
    .model-info-type {
      color: rgba(255, 255, 255, 0.95);
      text-shadow:
        -1px -1px 0 rgba(0, 0, 0, 0.8),
        1px -1px 0 rgba(0, 0, 0, 0.8),
        -1px 1px 0 rgba(0, 0, 0, 0.8),
        1px 1px 0 rgba(0, 0, 0, 0.8);
    }
  }

  /* Inline label variant (chat input status row) */
  :global(.model-info-container.is-label) {
    min-width: 0;
    min-height: 0;
    flex-shrink: 1;
    gap: 5px;
    padding: 2px 6px;
    border-radius: 6px;
    font-size: 12px;
    line-height: 16px;
    white-space: nowrap;
  }

  :global(.model-info-label-icon) {
    pointer-events: none;
  }

  .model-info-label-text {
    min-width: 0;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  :global(.model-info-container:hover) {
    background-color: var(--za-soft, rgba(0, 0, 0, 0.08));
  }

  @media (prefers-color-scheme: dark) {
    :global(.model-info-container:hover) {
      background-color: var(--za-soft, rgba(255, 255, 255, 0.1));
    }
  }
</style>
