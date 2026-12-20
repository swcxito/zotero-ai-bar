<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import MenuTrigger from '../shared/MenuTrigger.svelte';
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
      icon: bridge.menuIcon,
      emptyText: t('no-models-available'),
      footer: { label: t('model-dialog-add-model'), action: bridge.add },
    };
  }
  function draw(target: HTMLElement, markup: string) {
    bridge.draw(target, markup, label);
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
  {#key model.icon}<span style="display:contents" use:draw={model.icon}></span>{/key}
  {#if label}<span class="model-info-label-text">{name}</span>
  {:else}
    {#if version}<span class="model-info-version">{version}</span>{/if}
    {#if type}<span class="model-info-type">{type}</span>{/if}
  {/if}
</MenuTrigger>
