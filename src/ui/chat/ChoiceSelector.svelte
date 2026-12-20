<script lang="ts" generics="T extends string">
  import type { MenuOptions } from '../shared/contract';
  import MenuTrigger from '../shared/MenuTrigger.svelte';
  import Icon from '../shared/Icon.svelte';
  let {
    kind,
    title,
    tooltip,
    values,
    value,
    label,
    glyph,
    adjustable = true,
    select,
  }: {
    kind: 'chat-mode' | 'thinking-effort';
    title: string;
    tooltip: string;
    values: readonly T[];
    value: T | undefined;
    label: (key: T | undefined) => string;
    glyph: (key: T | undefined) => string;
    adjustable?: boolean;
    select: (value: T) => void;
  } = $props();
  let menu: ReturnType<typeof MenuTrigger>;
  export function close() {
    menu.close();
  }
  function options(): MenuOptions | undefined {
    if (!values.length) return;
    const name = kind + '-dropdown';
    const mode = kind === 'chat-mode';
    return {
      menuId: name,
      dropUp: true,
      align: mode ? 'left' : 'right',
      presentation: {
        menu: name + ' rounded-skin-sm pb-[3px] text-xs',
        title: name + '-title pt-2 px-2.5 pb-2 text-[10px] font-semibold uppercase select-none',
        item: name + '-item flex items-center gap-2 py-2 px-2.5 cursor-pointer whitespace-nowrap text-left w-full',
        list: 'flex flex-col',
        minWidth: mode ? '96px' : '104px',
      },
      groups: [
        {
          title,
          items: values.map((key) => ({
            id: key,
            label: label(key),
            selected: value === key,
            disabled: !adjustable,
            iconMarkup: mode ? glyph(key) : undefined,
            onClick: () => select(key),
          })),
        },
      ],
    };
  }
</script>

<MenuTrigger
  bind:this={menu}
  {options}
  title={tooltip}
  style={values.length ? '' : 'display:none'}
  data-accent-active={String(kind === 'chat-mode' && value !== 'normal')}
  class={[
    kind === 'chat-mode' ? 'input-chat-mode-btn' : 'input-thinking-btn',
    'input-status-btn relative flex shrink-0 items-center gap-1 rounded-skin-sm px-1.5 py-0.5 text-xs transition-colors',
    kind === 'chat-mode' && value !== 'normal' ? 'text-skin-accent-soft-ink' : 'text-skin-muted',
  ]}
>
  <span class="inline-flex" aria-hidden="true"><Icon name={glyph(value)} /></span>
  <span>{label(value)}</span>
</MenuTrigger>

<style>
  /* Dropdowns are portaled by MenuTrigger/Dropdown into the host container. */
  :global(.thinking-effort-dropdown),
  :global(.chat-mode-dropdown) {
    border: var(--za-border-width, 1px) solid var(--za-control-line, #e5e7eb);
    background: var(--za-surface, #ffffff);
    color: var(--za-text, #1f2937);
    font-family: var(--za-font, sans-serif);
    box-shadow: var(--za-shadow, 0 4px 12px rgba(0, 0, 0, 0.12));
  }

  :global(.thinking-effort-dropdown-title),
  :global(.chat-mode-dropdown-title) {
    border-bottom: 1px solid var(--za-line, #e5e7eb);
    background: var(--za-raised, #f9fafb);
    color: var(--za-muted, #4b5563);
  }

  :global(.thinking-effort-dropdown-item),
  :global(.chat-mode-dropdown-item) {
    color: var(--za-text, #1f2937);
  }

  :global(.thinking-effort-dropdown-item.is-hover),
  :global(.chat-mode-dropdown-item.is-hover) {
    background: var(--za-soft, #f3f4f6);
    color: var(--za-accent-soft-ink, #e11d48);
  }

  :global(.thinking-effort-dropdown-item.is-selected),
  :global(.chat-mode-dropdown-item.is-selected) {
    background: var(--za-accent-soft, rgba(244, 63, 94, 0.1));
    color: var(--za-accent-soft-ink, inherit);
  }

  :global(.thinking-effort-dropdown-item.is-selected.is-hover),
  :global(.chat-mode-dropdown-item.is-selected.is-hover) {
    color: var(--za-accent-soft-ink, #e11d48);
  }
</style>
