<script lang="ts">
  import { BUTTON_VARIANTS } from '../../components/buttons/buttonVariants';
  import type { WindowServices } from './contract';

  let {
    icon,
    name = 'Add',
    label,
    onclick,
    id,
    disabled = false,
    class: classes = BUTTON_VARIANTS.inline.join(' '),
  }: Pick<WindowServices, 'icon'> & {
    name?: 'Add' | 'Redo';
    label: string;
    onclick: () => void;
    id?: string;
    disabled?: boolean;
    class?: string;
  } = $props();
</script>

<button type="button" class={classes} {id} {disabled} {onclick}>
  <span class="inline-flex" aria-hidden="true" use:icon={name}></span>
  <span class="inline-button-label">{label}</span>
</button>
