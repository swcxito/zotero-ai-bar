<script lang="ts">
  import ImageThumbnail from './ImageThumbnail.svelte';
  import IconButton from '../shared/IconButton.svelte';
  import type { ImageStripData } from './contract';
  let { images, open, remove, t }: ImageStripData = $props();
  const height = $derived(images.length ? 'calc(4rem + 16px)' : '0');
</script>

<div
  class="image-preview-strip flex w-full items-center overflow-x-auto overflow-y-hidden transition-all duration-300 ease-in-out"
  style:height
  style:min-height={height}
  style:padding={images.length ? '4px 4px 8px' : '0'}
  style:overflow={images.length ? undefined : 'hidden'}
>
  {#each images as image, index}
    <div class="draft-image group relative shrink-0">
      <ImageThumbnail {image} open={() => open(index)} alt={t('chat-image-preview') + ' ' + (index + 1)} />
      <IconButton
        name="CloseCircle"
        class="absolute right-0.5 top-0.5 z-10 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-black/60 p-0 text-white opacity-0 transition-opacity duration-200 hover:bg-black/80 focus:opacity-100 group-hover:opacity-100"
        label={t('chat-image-remove')}
        onclick={() => remove(index)}
      />
    </div>
  {/each}
</div>

<style>
  .image-preview-strip {
    --image-gap: 0.5rem;
    gap: var(--image-gap);
  }
  .draft-image {
    max-width: 100%;
  }
  .draft-image:not(:only-child) {
    max-width: calc((100% - var(--image-gap)) / 2);
  }
</style>
