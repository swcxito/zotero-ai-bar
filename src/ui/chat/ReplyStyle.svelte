<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import MenuTrigger from '../shared/MenuTrigger.svelte';
  import Icon from '../shared/Icon.svelte';
  import type { MenuOptions, WindowServices } from '../shared/contract';
  import type { ComposerProps } from './contract';
  const { t, bridge }: WindowServices & { bridge: ComposerProps['replyStyle'] } = $props();
  let active = $state.raw(untrack(() => bridge.read()));

  function watch() {
    return bridge.subscribe(() => {
      const next = bridge.read();
      if (active?.id !== next?.id || active?.name !== next?.name) flushSync(() => (active = next));
    });
  }
  function options(): MenuOptions {
    return {
      menuId: 'reply-style-dropdown',
      dropUp: true,
      align: 'left',
      presentation: {
        menu: 'chat-mode-dropdown reply-style-dropdown rounded-skin-sm pb-[3px] text-xs',
        title: 'chat-mode-dropdown-title pt-2 px-2.5 pb-2 text-[10px] font-semibold uppercase select-none',
        item: 'chat-mode-dropdown-item flex items-center gap-2 py-2 px-2.5 cursor-pointer whitespace-nowrap text-left w-full',
        list: 'flex flex-col',
        minWidth: '96px',
      },
      groups: [
        {
          title: t('reply-style-title'),
          items: [
            { id: '', label: t('reply-style-none'), selected: !active, onClick: () => bridge.select('') },
            ...bridge.list().map(({ id, name, description }) => ({
              id,
              label: name.length > 40 ? name.slice(0, 39) + '…' : name,
              title: description?.trim() || undefined,
              selected: active?.id === id,
              onClick: () => bridge.select(id),
            })),
          ],
        },
        { items: [{ id: 'manage', label: t('reply-style-manage'), onClick: bridge.manage }] },
      ],
    };
  }
</script>

<MenuTrigger
  {watch}
  {options}
  title={active ? t('input-reply-style-active', { args: { name: active.name } }) : t('input-reply-style-tooltip')}
  data-accent-active={String(!!active)}
  class={[
    'input-reply-style-btn input-status-btn relative flex min-w-0 items-center gap-1 rounded-skin-sm px-1.5 py-0.5 text-xs transition-colors',
    active ? 'text-skin-accent-soft-ink' : 'text-skin-muted',
  ]}
>
  <span class="inline-flex shrink-0" aria-hidden="true"><Icon name="ReplyStyle" size={0.875} /></span>
  <span class="max-w-28 truncate">{active?.name ?? t('input-reply-style-none-label')}</span>
</MenuTrigger>
