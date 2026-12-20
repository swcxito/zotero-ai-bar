<script lang="ts">
  import { BUTTON_VARIANTS } from './buttonVariants';
  import Icon from './Icon.svelte';

  let {
    name = 'Add',
    label,
    onclick,
    id,
    disabled = false,
    class: classes = BUTTON_VARIANTS.inline.join(' '),
  }: {
    name?: 'Add' | 'Redo';
    label: string;
    onclick: () => void;
    id?: string;
    disabled?: boolean;
    class?: string;
  } = $props();
</script>

<button type="button" class={classes} {id} {disabled} {onclick}>
  <span class="inline-flex" aria-hidden="true"><Icon {name} /></span>
  <span class="inline-button-label">{label}</span>
</button>
