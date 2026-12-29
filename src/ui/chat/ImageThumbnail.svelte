<script lang="ts">
  import type { ChatImage } from '../../utils/chatImages';
  let { image, alt, open, compact = false }: { image: ChatImage; alt: string; open: () => void; compact?: boolean } = $props();
  let ratio = $state(1);

  function sizeThumbnail({ currentTarget }: Event) {
    const { naturalWidth, naturalHeight } = currentTarget as HTMLImageElement;
    ratio = naturalHeight ? Math.min(3, Math.max(1, naturalWidth / naturalHeight)) : 1;
  }
</script>

<button type="button" class="chat-image-thumbnail" class:compact style:--ratio={ratio} onclick={open} title={image.caption}>
  <img src={image.src} {alt} onload={sizeThumbnail} />
  {#if image.caption}
    <span class="image-caption">{image.caption}</span>
  {/if}
</button>

<style>
  .chat-image-thumbnail {
    --size: 4rem;
    position: relative;
    display: block;
    width: calc(var(--size) * var(--ratio));
    height: auto;
    /* Zotero's native button height limit would clip the image above its caption. */
    max-height: none;
    max-width: 100%;
    overflow: hidden;
    padding: 0;
    border: none;
    border-radius: var(--za-small-radius, 8px);
    cursor: pointer;
    background: transparent;
  }
  .compact {
    --size: 3.5rem;
  }
  img {
    display: block;
    width: 100%;
    height: auto;
    aspect-ratio: var(--ratio);
    object-fit: cover;
    pointer-events: none;
  }
  .image-caption {
    position: absolute;
    inset: auto 0 0;
    box-sizing: border-box;
    display: block;
    width: 100%;
    padding: 2px 6px;
    line-height: 15px;
    color: white;
    background: rgba(17, 24, 39, 0.68);
    text-align: left;
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chat-image-thumbnail:hover,
  .chat-image-thumbnail:focus-visible,
  :global(.draft-image:hover) > .chat-image-thumbnail {
    box-shadow: 0 0 0 2px var(--za-accent);
  }
</style>
