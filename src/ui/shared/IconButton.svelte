<script lang="ts">
  import type { WindowServices } from './contract';

  let {
    icon,
    name,
    label,
    onclick,
    class: classes,
  }: Pick<WindowServices, 'icon'> & {
    name: string;
    label: string;
    onclick: () => void;
    class: string;
  } = $props();
</script>

<button type="button" class={classes} title={label} aria-label={label} {onclick} use:icon={name}></button>
