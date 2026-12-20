<script lang="ts" generics="T extends string">
  import type { WindowServices, MenuOptions } from '../shared/contract';
  import MenuTrigger from '../shared/MenuTrigger.svelte';
  let {
    kind,
    icon,
    title,
    tooltip,
    values,
    value,
    label,
    glyph,
    adjustable = true,
    select,
  }: Pick<WindowServices, 'icon'> & {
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
      icon,
      presentation: {
        menu: name + ' rounded-lg pb-[3px] text-xs',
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
  class={[
    kind === 'chat-mode' ? 'input-chat-mode-btn' : 'input-thinking-btn',
    'input-status-btn relative flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs transition-colors',
    kind === 'chat-mode' && value !== 'normal' ? 'text-rose-500 dark:text-rose-400' : 'text-slate-500 dark:text-neutral-400',
  ]}
>
  {#key glyph(value)}<span class="inline-flex" aria-hidden="true" use:icon={glyph(value)}></span>{/key}
  <span>{label(value)}</span>
</MenuTrigger>
