<script lang="ts">
  import Icon from './Icon.svelte';

  let {
    name,
    label,
    onclick,
    class: classes,
  }: {
    name: string;
    label: string;
    onclick: (event: MouseEvent & { currentTarget: HTMLButtonElement }) => void;
    class: string;
  } = $props();
</script>

<button type="button" data-zaibar-copy-ignore="true" class={classes} title={label} aria-label={label} {onclick}>
  <span class="inline-flex" aria-hidden="true"><Icon {name} /></span>
</button>
