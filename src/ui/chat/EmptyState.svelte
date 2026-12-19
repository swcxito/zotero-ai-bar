<script lang="ts">
  import type { EmptyProps, Poem } from './contract';
  const { t, cursor, next, launch }: EmptyProps = $props();
  const breaks = new Set(['，', ',', '。', '.', '？', '?']);
  const endings = new Set([...breaks, '！', '!', '；', ';', '…']);
  let poem = $state.raw<Poem>();
  let label = $derived(t(poem ? 'chat-empty-next-poem' : 'chat-empty-retry-poem'));
  let lines = $derived(split(poem?.text ?? ''));

  export function update(value?: Poem) {
    poem = value;
  }

  // Keep the last two characters, trailing punctuation and cursor together.
  function split(text: string) {
    const chars = Array.from(text);
    const segments: string[] = [];
    let start = 0;
    for (let i = 1; i < chars.length - 1; i++) {
      if (i <= start || !breaks.has(chars[i]) || breaks.has(chars[i + 1])) continue;
      segments.push(chars.slice(start, i + 1).join(''));
      start = i + 1;
    }
    let end = chars.length;
    while (end > start && endings.has(chars[end - 1])) end--;
    const tail = Math.max(start, end - 2);
    return { segments, body: chars.slice(start, tail).join(''), tail: chars.slice(tail).join(''), punctuation: end < chars.length };
  }
</script>

<div class="chat-empty-content">
  <p class="chat-empty-greeting">{t('chat-empty-greeting')}</p>
  <button type="button" class="chat-empty-poem" data-zaibar-copy-ignore="true" title={label} aria-label={label} onclick={next}>
    <span class="chat-empty-poem-text">
      {#if poem?.text}
        {#each lines.segments as part}
          <span class="chat-empty-poem-segment">{part}</span><br hidden />
        {/each}
        <span class="chat-empty-poem-segment"
          >{lines.body}<span class="chat-empty-poem-ending"
            >{lines.tail}<img
              src={cursor}
              alt=""
              aria-hidden="true"
              class="chat-empty-cursor"
              class:chat-empty-cursor--overlap-punctuation={lines.punctuation}
              style="width:0.7em;height:auto"
            /></span
          ></span
        >
      {/if}
    </span>
  </button>
  <div class="chat-empty-source">
    <span hidden={!!poem?.sourceUrl}></span>
    <a
      data-zaibar-copy-ignore="true"
      hidden={!poem?.sourceUrl}
      href={poem?.sourceUrl}
      title={t('chat-empty-open-source')}
      onclick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (poem?.sourceUrl) launch(poem.sourceUrl);
      }}>{poem?.attribution}</a
    >
  </div>
</div>
