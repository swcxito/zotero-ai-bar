<script lang="ts">
  import type { ImageStripData } from './contract';
  let { images, open, remove, icon, t }: ImageStripData = $props();
</script>

<div
  class="image-preview-strip flex w-full items-center gap-2 overflow-x-auto overflow-y-hidden transition-all duration-300 ease-in-out"
  style:height={images.length ? '80px' : '0'}
  style:min-height={images.length ? '80px' : '0'}
  style:padding={images.length ? '4px 4px 8px' : '0'}
  style:overflow={images.length ? undefined : 'hidden'}
>
  {#each images as src, index}
    <div class="group relative flex-shrink-0 overflow-hidden rounded-lg" style="width:64px;height:64px">
      <button type="button" class="h-full w-full cursor-pointer border-0 p-0" onclick={() => open(index)}>
        <img {src} class="pointer-events-none h-full w-full rounded-lg object-cover" alt={t('chat-image-preview') + ' ' + (index + 1)} />
      </button>
      <button
        type="button"
        class="absolute right-0.5 top-0.5 z-10 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-black/60 p-0 text-white opacity-0 transition-opacity duration-200 hover:bg-black/80 focus:opacity-100 group-hover:opacity-100"
        title={t('chat-image-remove')}
        aria-label={t('chat-image-remove')}
        onclick={() => remove(index)}
      >
        <span use:icon={'CloseCircle'}></span>
      </button>
    </div>
  {/each}
</div>
