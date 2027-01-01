<script lang="ts">
  import Icon from './Icon.svelte';

  let {
    kind = 'checkbox',
    checked = false,
    disabled = false,
    id,
    name,
    value,
    ariaLabel,
    class: classes,
    onchange,
  }: {
    kind?: 'checkbox' | 'radio';
    checked?: boolean;
    disabled?: boolean;
    id?: string;
    name?: string;
    value?: string;
    ariaLabel?: string;
    class?: string;
    onchange?: (checked: boolean, event: Event & { currentTarget: HTMLInputElement }) => void;
  } = $props();
</script>

<span class={['zaibar-choice-control', classes]} data-disabled={disabled ? 'true' : undefined}>
  <input
    type={kind}
    {id}
    {name}
    {value}
    aria-label={ariaLabel}
    {checked}
    {disabled}
    class="zaibar-choice-native"
    onchange={(e) => onchange?.(e.currentTarget.checked, e)}
  />
  <span class="zaibar-choice-indicator" data-kind={kind} data-checked={checked ? 'true' : undefined} aria-hidden="true">
    {#if kind === 'checkbox'}
      <span class="zaibar-choice-check" data-checked={checked ? 'true' : undefined}><Icon name="Check" size={0.625} /></span>
    {/if}
  </span>
</span>

<style>
  .zaibar-choice-control {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 15px;
    height: 15px;
    flex-shrink: 0;
    cursor: pointer;
  }

  .zaibar-choice-control[data-disabled='true'] {
    opacity: 0.48;
    cursor: not-allowed;
  }

  .zaibar-choice-native {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  .zaibar-choice-native:disabled {
    cursor: not-allowed;
  }

  .zaibar-choice-indicator {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 15px;
    height: 15px;
    box-sizing: border-box;
    border: 1.5px solid var(--za-control-line);
    background: var(--za-surface);
    color: var(--za-accent-ink);
    pointer-events: none;
    transition:
      border-color 110ms ease,
      background-color 110ms ease,
      box-shadow 110ms ease;
  }

  .zaibar-choice-indicator[data-kind='radio'] {
    border-radius: 9999px;
    transition:
      border-width 140ms ease,
      border-color 140ms ease,
      background-color 140ms ease,
      box-shadow 140ms ease;
  }

  .zaibar-choice-indicator[data-kind='checkbox'] {
    border-radius: min(4px, var(--za-small-radius));
  }

  .zaibar-choice-check {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    opacity: 0;
    transform: scale(0.7);
    transition:
      opacity 100ms ease,
      transform 110ms ease;
  }

  .zaibar-choice-check[data-checked='true'] {
    opacity: 1;
    transform: scale(1);
  }

  .zaibar-choice-control:not([data-disabled='true']):hover .zaibar-choice-indicator:not([data-checked='true']),
  :global(label:hover) .zaibar-choice-control:not([data-disabled='true']) .zaibar-choice-indicator:not([data-checked='true']) {
    border-color: color-mix(in srgb, var(--za-accent) 55%, var(--za-control-line));
  }

  .zaibar-choice-indicator[data-kind='radio'][data-checked='true'] {
    border: 4.5px solid var(--za-accent);
    background: var(--za-accent-ink);
  }

  .zaibar-choice-indicator[data-kind='checkbox'][data-checked='true'] {
    border-color: var(--za-accent);
    background: var(--za-accent);
  }

  .zaibar-choice-native:focus-visible + .zaibar-choice-indicator {
    outline: 2px solid var(--za-accent);
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    .zaibar-choice-indicator,
    .zaibar-choice-check {
      transition: none;
    }
  }
</style>
