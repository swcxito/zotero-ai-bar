<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import type { ModelSelectorBridge } from './contract';
  let { bridge, label = false, disabled = false }: { bridge: ModelSelectorBridge; label?: boolean; disabled?: boolean } = $props();
  let model = $state.raw(untrack(() => bridge.read()));
  function attach(anchor: HTMLButtonElement) {
    const destroy = bridge.bind(anchor, label, () => flushSync(() => (model = bridge.read())));
    return { destroy };
  }
  function draw(target: HTMLElement, markup: string) {
    bridge.draw(target, markup, label);
  }
</script>

<button
  type="button"
  id="ai-bar-model-info"
  use:attach
  {disabled}
  aria-haspopup="menu"
  aria-label={model.name}
  class={['model-info-container', label && 'is-label input-status-btn']}
  data-variant={label ? 'label' : 'badge'}
>
  {#key model.icon}<span style="display:contents" use:draw={model.icon}></span>{/key}
  {#if label}<span class="model-info-label-text">{model.name}</span>
  {:else}
    {#if model.version}<span class="model-info-version">{model.version}</span>{/if}
    {#if model.type}<span class="model-info-type">{model.type}</span>{/if}
  {/if}
</button>
