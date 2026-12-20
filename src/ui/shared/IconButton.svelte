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
    onclick: (event: MouseEvent & { currentTarget: HTMLButtonElement }) => void;
    class: string;
  } = $props();
</script>

<button type="button" data-zaibar-copy-ignore="true" class={classes} title={label} aria-label={label} {onclick}>
  {#key name}<span class="inline-flex" aria-hidden="true" use:icon={name}></span>{/key}
</button>
