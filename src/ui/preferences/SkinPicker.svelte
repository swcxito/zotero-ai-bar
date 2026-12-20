<script lang="ts">
  import type { Readable } from 'svelte/store';
  import type { SkinPickerData } from './contract';

  const { data }: { data: Readable<SkinPickerData> } = $props();
</script>

<div id={$data.id} class="zaibar-skin-grid" role="radiogroup" aria-labelledby={$data.labelledBy}>
  {#each $data.options as option (option.id)}
    {@const active = option.id === $data.selected}
    <label class="zaibar-skin-choice" data-zaibar-skin={option.id} data-selected={String(active)}>
      <input
        class="zaibar-skin-choice-input"
        type="radio"
        name={$data.name}
        value={option.id}
        checked={active}
        onchange={() => $data.select(option.id)}
      />
      <span>{option.label}</span>
    </label>
  {/each}
</div>

<style>
  .zaibar-skin-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    width: 100%;
    min-width: 0;
    padding: 5px 4px 9px;
    box-sizing: border-box;
  }
  .zaibar-skin-choice {
    position: relative;
    display: inline-flex;
    flex: 1 1 100px;
    min-width: 0;
    align-items: center;
    justify-content: center;
    min-height: 38px;
    margin: 0;
    padding: 6px 8px;
    box-sizing: border-box;
    overflow-wrap: anywhere;
    cursor: pointer;
    user-select: none;
    font: 600 12px var(--za-font);
    color: var(--za-accent-soft-ink);
    background: var(--za-accent-soft);
    border: var(--za-border-width, 1px) solid var(--za-line);
    border-radius: var(--za-radius);
    box-shadow: var(--za-card-shadow);
    transition:
      border-color 150ms ease,
      box-shadow 150ms ease,
      transform 150ms ease;
  }
  .zaibar-skin-choice:hover {
    border-color: var(--za-accent);
    transform: translateY(-1px);
  }
  .zaibar-skin-choice[data-zaibar-skin='contrast'] {
    background: var(--za-page);
  }
  .zaibar-skin-choice[data-selected='true'] {
    border-color: var(--za-accent);
    box-shadow:
      0 0 0 2px var(--za-accent-soft),
      var(--za-card-shadow);
  }
  .zaibar-skin-choice[data-zaibar-skin='contrast'][data-selected='true'] {
    box-shadow:
      0 0 0 2px var(--za-accent),
      var(--za-card-shadow);
  }
  .zaibar-skin-choice:focus-within {
    outline: 2px solid var(--za-accent);
    outline-offset: 2px;
  }
  .zaibar-skin-choice-input {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    opacity: 0;
    pointer-events: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .zaibar-skin-choice {
      transition: none;
    }
  }
</style>
