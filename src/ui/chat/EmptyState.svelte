<script lang="ts">
  import { flushSync, onMount } from 'svelte';
  import type { EmptyProps, EmptyDisplay, Poem } from './contract';
  const { t, cursor, next, launch, container, read }: EmptyProps = $props();
  const breaks = new Set(['，', ',', '。', '.', '？', '?']);
  const endings = new Set([...breaks, '！', '!', '；', ';', '…']);
  let poem = $state.raw<Poem>();
  let label = $derived(t(poem ? 'chat-empty-next-poem' : 'chat-empty-retry-poem'));
  let lines = $derived(split(poem?.text ?? ''));

  function setPoem(value?: Poem) {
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

  const POEM_MORPH_MS = 260;
  const MIN_POEM_FONT_SIZE_PX = 22;
  let root: HTMLDivElement;
  let content: HTMLDivElement;
  let poemButton: HTMLButtonElement;
  let poemText: HTMLSpanElement;
  let sourceRow: HTMLDivElement;
  let sourceText: HTMLSpanElement;
  let sourceLink: HTMLAnchorElement;
  let poemSegments: HTMLSpanElement[] = [];
  let poemBreaks: HTMLBRElement[] = [];
  let displayedPoemText = '';
  let displayedAttribution = '';
  let renderedLineCount = 0;
  let layoutAnimations: Animation[] = [];
  let transitionTarget: string | undefined;
  let exitTimer: number | undefined;
  let morphTimer: number | undefined;
  let finishTimer: number | undefined;
  let transitioning = $state(false);
  let display = $state.raw<EmptyDisplay>({ showPoem: false, pending: false, animate: false, bounce: false, reset: false });
  let latest: Poem | undefined;
  let key: string | undefined;
  let revision = 0;
  export function refresh() {
    const snapshot = read();
    root.hidden = !snapshot || snapshot.hasTurns || !!container.children.length;
    if (root.hidden || !snapshot) {
      key = undefined;
      update(undefined, { showPoem: false, pending: false, animate: false, bounce: false, reset: true });
      return;
    }
    const reset = key !== snapshot.key || snapshot.revision < revision;
    const animate = !reset && snapshot.revision > revision;
    key = snapshot.key;
    revision = snapshot.revision;
    update(snapshot.poem, { showPoem: snapshot.showPoem, pending: snapshot.pending, animate, bounce: snapshot.clicked, reset });
    if (snapshot.showPoem && !snapshot.pending && !snapshot.poem) next(false);
  }
  onMount(() => {
    const messages = new MutationObserver(refresh);
    messages.observe(container, { childList: true });
    const observer = new ResizeObserver(() => fitLayout(true));
    observer.observe(root);
    return () => {
      messages.disconnect();
      observer.disconnect();
      stopTransition();
    };
  });
  function update(value: Poem | undefined, options: EmptyDisplay) {
    latest = value;
    flushSync(() => {
      display = options;
      if (display.reset || !display.showPoem) stopTransition();
    });
    showCurrent();
  }
  function showCurrent() {
    if (!display.showPoem || transitionTarget) return;
    if (
      latest?.text &&
      !display.pending &&
      display.animate &&
      latest.text !== displayedPoemText &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      transitionToPoem(latest, display.bounce);
    } else applyPoem(latest);
  }
  function setPoemBreaks(indices: number[]): void {
    const breaks = new Set(indices);
    for (let i = 0; i < poemBreaks.length; i++) poemBreaks[i].hidden = !breaks.has(i);
  }

  function poemLineCount(): number {
    if (!poemSegments.length) return 0;
    const buttonStyle = root.ownerDocument.defaultView?.getComputedStyle(poemButton);
    const lineHeight = parseFloat(buttonStyle?.lineHeight || '0');
    const verticalPadding = parseFloat(buttonStyle?.paddingTop || '0') + parseFloat(buttonStyle?.paddingBottom || '0');
    return lineHeight ? Math.max(1, Math.round((poemButton.offsetHeight - verticalPadding) / lineHeight)) : 1;
  }

  function fitPoem(): void {
    if (root.hidden || poemButton.hidden) return;
    if (!displayedPoemText) {
      poemButton.style.removeProperty('font-size');
      poemButton.classList.remove('chat-empty-poem--single-line', 'chat-empty-poem--punctuation-break', 'chat-empty-poem--punctuation-wrap');
      return;
    }

    const view = root.ownerDocument.defaultView;
    if (!view) return;
    const previousWidth = content.style.width;
    const previousTransition = content.style.transition;
    content.style.transition = 'none';
    content.style.width = '100%';
    const availableWidth = content.getBoundingClientRect().width;
    content.style.width = previousWidth;
    content.style.transition = previousTransition;

    setPoemBreaks([]);
    poemButton.style.removeProperty('font-size');
    poemButton.classList.remove('chat-empty-poem--punctuation-break', 'chat-empty-poem--punctuation-wrap');
    poemButton.classList.add('chat-empty-poem--single-line');
    const buttonStyle = view.getComputedStyle(poemButton);
    if (!buttonStyle || !availableWidth) {
      poemButton.classList.remove('chat-empty-poem--single-line');
      return;
    }
    const padding = parseFloat(buttonStyle.paddingLeft) + parseFloat(buttonStyle.paddingRight);
    const baseSize = parseFloat(buttonStyle.fontSize);
    const fittedSize = () => {
      let lineWidth = 0;
      let maxWidth = 0;
      for (let i = 0; i < poemSegments.length; i++) {
        lineWidth += poemSegments[i].offsetWidth;
        if (poemBreaks[i]?.hidden === false || i === poemSegments.length - 1) {
          maxWidth = Math.max(maxWidth, lineWidth);
          lineWidth = 0;
        }
      }
      return maxWidth ? (baseSize * (availableWidth - padding - 2)) / maxWidth : 0;
    };
    const singleLineSize = fittedSize();

    if (singleLineSize >= MIN_POEM_FONT_SIZE_PX) {
      if (singleLineSize < baseSize) poemButton.style.fontSize = `${singleLineSize}px`;
      return;
    }

    poemButton.classList.remove('chat-empty-poem--single-line');
    if (!poemBreaks.length) {
      poemButton.style.fontSize = `${MIN_POEM_FONT_SIZE_PX}px`;
      poemButton.classList.add('chat-empty-poem--punctuation-wrap');
      return;
    }

    poemButton.classList.add('chat-empty-poem--punctuation-break');
    // For three segments, go from AB/C directly to A/B/C as width shrinks.
    const earliestTwoLineBreak = poemBreaks.length === 2 ? 1 : 0;
    for (let i = poemBreaks.length - 1; i >= earliestTwoLineBreak; i--) {
      setPoemBreaks([i]);
      const twoLineSize = fittedSize();
      if (twoLineSize < MIN_POEM_FONT_SIZE_PX) continue;
      if (twoLineSize < baseSize) poemButton.style.fontSize = `${twoLineSize}px`;
      return;
    }

    let breakIndices: number[] = [poemBreaks.length - 1];
    let bestScore = Infinity;
    let bestSize = 0;
    const boundaries: number[] = [];
    let length = 0;
    for (const segment of poemSegments) {
      length += Array.from(segment.textContent || '').length;
      boundaries.push(length);
    }
    for (let i = 0; i < poemBreaks.length; i++) {
      for (let j = i + 1; j < poemBreaks.length; j++) {
        setPoemBreaks([i, j]);
        const size = fittedSize();
        const score = Math.abs(boundaries[i] - length / 3) + Math.abs(boundaries[j] - (2 * length) / 3);
        if (size >= MIN_POEM_FONT_SIZE_PX && bestSize < MIN_POEM_FONT_SIZE_PX) {
          bestScore = Infinity;
        }
        if (size < MIN_POEM_FONT_SIZE_PX && bestSize >= MIN_POEM_FONT_SIZE_PX) continue;
        if (score < bestScore) {
          bestScore = score;
          bestSize = size;
          breakIndices = [i, j];
        }
      }
    }

    setPoemBreaks(breakIndices);
    const punctuationLineSize = fittedSize();
    if (punctuationLineSize >= MIN_POEM_FONT_SIZE_PX) {
      if (punctuationLineSize < baseSize) poemButton.style.fontSize = `${punctuationLineSize}px`;
    } else {
      poemButton.style.fontSize = `${MIN_POEM_FONT_SIZE_PX}px`;
      poemButton.classList.replace('chat-empty-poem--punctuation-break', 'chat-empty-poem--punctuation-wrap');
    }
  }

  function fitAttribution(): void {
    if (root.hidden || sourceRow.hidden) return;
    const text = sourceLink.hidden ? sourceText : sourceLink;
    text.textContent = displayedAttribution;
    sourceRow.classList.remove('chat-empty-source--author-break');
    if (!displayedAttribution) return;

    const view = root.ownerDocument.defaultView;
    if (!view) return;
    const rowStyle = view.getComputedStyle(sourceRow);
    if (!rowStyle) return;
    const availableWidth = sourceRow.clientWidth - parseFloat(rowStyle.paddingLeft) - parseFloat(rowStyle.paddingRight);
    const previousWhiteSpace = text.style.whiteSpace;
    text.style.whiteSpace = 'nowrap';
    const textWidth = text.getBoundingClientRect().width;
    text.style.whiteSpace = previousWhiteSpace;
    if (textWidth <= availableWidth) return;

    const titleStart = displayedAttribution.indexOf('「');
    if (titleStart <= 0) return;
    text.textContent = `${displayedAttribution.slice(0, titleStart)}\n${displayedAttribution.slice(titleStart)}`;
    sourceRow.classList.add('chat-empty-source--author-break');
  }

  function fitLayout(animateLineChange = false): void {
    const previousLineCount = renderedLineCount;
    const previousBreaks = poemBreaks.map((lineBreak) => !lineBreak.hidden).join(',');
    const previousContent = content.getBoundingClientRect();
    const previousSource = sourceRow.getBoundingClientRect();
    const previousSegments = poemSegments.map((segment) => segment.getBoundingClientRect());
    const view = root.ownerDocument.defaultView;
    const canAnimate =
      animateLineChange &&
      previousLineCount > 0 &&
      !root.hidden &&
      !poemButton.hidden &&
      !!displayedPoemText &&
      !transitionTarget &&
      !view?.matchMedia('(prefers-reduced-motion: reduce)')?.matches &&
      typeof content.animate === 'function';
    fitPoem();
    fitAttribution();
    if (root.hidden || poemButton.hidden || !displayedPoemText) {
      for (const animation of layoutAnimations) animation.cancel();
      layoutAnimations = [];
      renderedLineCount = 0;
      return;
    }

    const nextBreaks = poemBreaks.map((lineBreak) => !lineBreak.hidden).join(',');
    renderedLineCount = poemLineCount();
    if (!canAnimate) {
      for (const animation of layoutAnimations) animation.cancel();
      layoutAnimations = [];
      return;
    }
    if (previousLineCount === renderedLineCount && previousBreaks === nextBreaks) return;

    for (const animation of layoutAnimations) animation.cancel();
    layoutAnimations = [];
    const timing: KeyframeAnimationOptions = { duration: 180, easing: 'ease-in-out' };
    const nextContent = content.getBoundingClientRect();
    const nextSource = sourceRow.getBoundingClientRect();
    const nextSegments = poemSegments.map((segment) => segment.getBoundingClientRect());
    const contentShiftX = previousContent.left - nextContent.left;
    const contentShiftY = previousContent.top - nextContent.top;
    layoutAnimations.push(
      content.animate([{ transform: `translate(${contentShiftX}px, ${contentShiftY}px)` }, { transform: 'translate(0, 0)' }], timing)
    );
    for (let i = 0; i < poemSegments.length; i++) {
      const before = previousSegments[i];
      if (!before) continue;
      const after = nextSegments[i];
      const shiftX = before.left - after.left - contentShiftX;
      const shiftY = before.top - after.top - contentShiftY;
      const scale = after.width ? Math.max(0.5, Math.min(2, before.width / after.width)) : 1;
      if (Math.abs(shiftX) < 0.5 && Math.abs(shiftY) < 0.5 && Math.abs(scale - 1) < 0.005) continue;
      layoutAnimations.push(
        poemSegments[i].animate(
          [{ transform: `translate(${shiftX}px, ${shiftY}px) scale(${scale})` }, { transform: 'translate(0, 0) scale(1)' }],
          timing
        )
      );
    }
    if (!sourceRow.hidden) {
      const shiftX = previousSource.left - nextSource.left - contentShiftX;
      const shiftY = previousSource.top - nextSource.top - contentShiftY;
      layoutAnimations.push(sourceRow.animate([{ transform: `translate(${shiftX}px, ${shiftY}px)` }, { transform: 'translate(0, 0)' }], timing));
    }
    const animations = layoutAnimations;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (layoutAnimations === animations) layoutAnimations = [];
    });
  }

  function stopTransition(): void {
    for (const animation of layoutAnimations) animation.cancel();
    layoutAnimations = [];
    poemText.style.removeProperty('opacity');
    if (exitTimer) window.clearTimeout(exitTimer);
    if (morphTimer) window.clearTimeout(morphTimer);
    if (finishTimer) window.clearTimeout(finishTimer);
    exitTimer = undefined;
    morphTimer = undefined;
    finishTimer = undefined;
    transitionTarget = undefined;
    transitioning = false;
    root.removeAttribute('data-poem-transition');
    poemButton.removeAttribute('data-corner-bounce');
    content.style.removeProperty('transition');
    content.style.removeProperty('width');
    content.style.removeProperty('height');
  }

  function applyPoem(poem?: Poem): void {
    flushSync(() => setPoem(poem));
    if (displayedPoemText !== (poem?.text || '')) {
      poemSegments = Array.from(poemText.querySelectorAll<HTMLSpanElement>('.chat-empty-poem-segment'));
      poemBreaks = Array.from(poemText.querySelectorAll('br'));
    }
    displayedPoemText = poem?.text || '';
    displayedAttribution = poem?.attribution || '';

    fitLayout();
  }

  function transitionToPoem(poem: Poem, bounceCorner: boolean): void {
    transitionTarget = poem.text;
    transitioning = true;
    const before = content.getBoundingClientRect();
    content.style.width = `${before.width}px`;
    content.style.height = `${before.height}px`;
    root.setAttribute('data-poem-transition', 'exit');
    exitTimer = window.setTimeout(() => {
      exitTimer = undefined;
      if (root.hidden || !root.isConnected) {
        stopTransition();
        return;
      }
      root.setAttribute('data-poem-transition', 'morph');
      content.style.transition = 'none';
      content.style.width = 'fit-content';
      content.style.height = 'auto';
      applyPoem(poem);
      const after = content.getBoundingClientRect();
      content.style.width = `${before.width}px`;
      content.style.height = `${before.height}px`;
      void content.offsetWidth;
      content.style.removeProperty('transition');
      content.style.width = `${after.width}px`;
      content.style.height = `${after.height}px`;
      morphTimer = window.setTimeout(() => {
        morphTimer = undefined;
        if (root.hidden || !root.isConnected) {
          stopTransition();
          return;
        }
        content.style.removeProperty('width');
        content.style.removeProperty('height');
        root.setAttribute('data-poem-transition', 'reveal');
        if (bounceCorner) poemButton.setAttribute('data-corner-bounce', 'true');
        finishTimer = window.setTimeout(() => {
          stopTransition();
          showCurrent();
        }, 680);
      }, POEM_MORPH_MS);
    }, 170);
  }
</script>

<div bind:this={root} class="chat-empty-state" hidden>
  <div bind:this={content} class="chat-empty-content">
    <p hidden={display.showPoem} class="chat-empty-greeting">{t('chat-empty-greeting')}</p>
    <button
      bind:this={poemButton}
      hidden={!display.showPoem}
      disabled={display.pending || transitioning}
      type="button"
      class="chat-empty-poem"
      data-zaibar-copy-ignore="true"
      title={label}
      aria-label={label}
      onclick={() => next(true)}
    >
      <span bind:this={poemText} class="chat-empty-poem-text">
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
              /></span
            ></span
          >
        {/if}
      </span>
    </button>
    <div bind:this={sourceRow} hidden={!display.showPoem || !poem?.attribution} class="chat-empty-source">
      <span bind:this={sourceText} hidden={!!poem?.sourceUrl}>{poem?.attribution}</span>
      <a
        bind:this={sourceLink}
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
</div>

<style>
  .chat-empty-state {
    position: absolute;
    z-index: 1;
    inset: 0 0 calc(0px - var(--chat-input-growth, 0px));
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    place-items: center;
    padding: 1.5rem;
    pointer-events: none;
  }

  .chat-empty-state[hidden],
  .chat-empty-state [hidden] {
    display: none !important;
  }

  .chat-empty-content {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.05rem;
    width: fit-content;
    max-width: min(100%, 44rem);
    min-width: 0;
    justify-self: center;
    text-align: center;
    color: var(--za-text, #1e293b);
    font-family: var(--za-font, inherit);
    transition:
      width 260ms cubic-bezier(0.2, 0.65, 0.25, 1),
      height 260ms cubic-bezier(0.2, 0.65, 0.25, 1);
  }

  .chat-empty-greeting {
    margin: 0;
    font-family: var(--za-title-font, inherit);
    font-size: clamp(1.15rem, 2vw, 1.55rem);
    line-height: 1.7;
  }

  .chat-empty-poem {
    position: relative;
    display: inline-block;
    box-sizing: border-box;
    min-width: 0;
    max-width: 100%;
    flex-shrink: 0;
    padding: 0.1rem 0.55rem;
    border: 0;
    border-radius: var(--za-small-radius, 8px);
    background: transparent;
    color: inherit;
    font-family: 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'SimSun', Georgia, serif;
    font-size: clamp(1.6rem, 2.8vw, 2.3rem);
    font-weight: 650;
    line-height: 1.45;
    text-align: center;
    cursor: default;
    pointer-events: auto;
    user-select: none;
    overflow-wrap: anywhere;
    transition:
      color 180ms ease,
      background-color 180ms ease,
      transform 180ms ease;
  }

  .chat-empty-poem-text {
    position: relative;
    font-family: 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', 'Songti SC', serif;
  }

  .chat-empty-poem-segment {
    display: inline-block;
    white-space: nowrap;
    transform-origin: top left;
  }

  .chat-empty-poem:global(.chat-empty-poem--single-line) {
    white-space: nowrap;
  }

  .chat-empty-poem:global(.chat-empty-poem--punctuation-break) {
    white-space: nowrap;
  }

  .chat-empty-poem:global(.chat-empty-poem--punctuation-wrap) {
    white-space: normal;
  }

  .chat-empty-poem:global(.chat-empty-poem--punctuation-wrap) .chat-empty-poem-segment {
    max-width: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .chat-empty-poem-ending {
    display: inline-block;
    white-space: nowrap;
  }

  .chat-empty-poem::before,
  .chat-empty-poem::after {
    position: absolute;
    border-top: 2px solid var(--za-accent, #e11d48);
    border-left: 2px solid var(--za-accent, #e11d48);
    border-top-left-radius: var(--za-poem-corner-radius, 0);
    pointer-events: none;
    content: '';
    transform-origin: center;
    transition:
      border-color 180ms ease,
      opacity 180ms ease,
      filter 180ms ease;
  }

  .chat-empty-poem::before {
    top: -0.25rem;
    left: -0.25rem;
    width: 1rem;
    height: 1rem;
    opacity: 0.8;
  }

  .chat-empty-poem::after {
    top: var(--za-poem-inner-top, 0.08rem);
    left: var(--za-poem-inner-left, 0.08rem);
    width: var(--za-poem-inner-size, 0.62rem);
    height: var(--za-poem-inner-size, 0.62rem);
    border-top: var(--za-poem-inner-stroke, 2px solid var(--za-accent, #e11d48));
    border-left: var(--za-poem-inner-stroke, 2px solid var(--za-accent, #e11d48));
    border-right: 0;
    border-bottom: 0;
    border-radius: var(--za-poem-inner-radius, 0);
    background: var(--za-poem-inner-fill, transparent);
    opacity: 0.55;
    will-change: opacity;
    animation: chat-empty-corner-breathe 4.3s ease-in-out infinite;
  }

  .chat-empty-poem:hover {
    color: var(--za-accent, #e11d48);
    transform: translateY(-2px);
  }

  .chat-empty-poem:hover::before {
    opacity: 1;
  }

  .chat-empty-poem:hover::after {
    filter: brightness(1.2);
  }

  .chat-empty-poem:global([data-corner-bounce='true'])::before {
    animation: chat-empty-corner-bounce 620ms both;
  }

  .chat-empty-poem:global([data-corner-bounce='true'])::after {
    animation:
      chat-empty-corner-bounce 620ms both,
      chat-empty-corner-breathe 4.3s ease-in-out infinite;
  }

  .chat-empty-poem:disabled {
    cursor: default;
  }

  .chat-empty-poem:focus-visible,
  .chat-empty-source a:focus-visible {
    outline: 2px solid var(--za-accent, #e11d48);
    outline-offset: 3px;
  }

  .chat-empty-cursor {
    display: inline-block;
    width: 0.7em;
    height: auto;
    margin-left: 0.18em;
    vertical-align: text-bottom;
    opacity: 0.9;
    animation:
      chat-empty-cursor-breathe 4.3s ease-in-out infinite,
      chat-empty-cursor-double-blink 6.37s linear infinite;
  }

  .chat-empty-cursor--overlap-punctuation {
    position: relative;
    left: -0.15em;
    margin-left: -0.7em;
  }

  .chat-empty-source {
    color: var(--za-muted, #475569);
    font-size: 0.85rem;
    flex-shrink: 0;
    line-height: 1.5;
    padding-inline: 0.55rem;
    text-align: left;
    overflow-wrap: anywhere;
    user-select: none;
  }

  .chat-empty-source:global(.chat-empty-source--author-break) {
    white-space: pre-line;
  }

  .chat-empty-state:global([data-poem-transition='exit']) .chat-empty-poem-text,
  .chat-empty-state:global([data-poem-transition='morph']) .chat-empty-poem-text {
    opacity: 0;
    filter: blur(5px);
  }

  .chat-empty-state:global([data-poem-transition='exit']) .chat-empty-source,
  .chat-empty-state:global([data-poem-transition='morph']) .chat-empty-source {
    opacity: 0;
    filter: blur(4px);
  }

  .chat-empty-state:global([data-poem-transition='exit']) .chat-empty-source {
    transform: translateY(-7px);
  }

  .chat-empty-state:global([data-poem-transition='exit']) .chat-empty-poem-text,
  .chat-empty-state:global([data-poem-transition='exit']) .chat-empty-source {
    transition:
      opacity 150ms ease,
      filter 150ms ease,
      transform 150ms ease;
  }

  .chat-empty-state:global([data-poem-transition='reveal']) .chat-empty-poem-text {
    animation: chat-empty-ink-appear 520ms cubic-bezier(0.2, 0.65, 0.25, 1) both;
  }

  .chat-empty-state:global([data-poem-transition='reveal']) .chat-empty-source {
    animation: chat-empty-source-appear 520ms cubic-bezier(0.2, 0.65, 0.25, 1) 100ms both;
  }

  .chat-empty-source a {
    color: inherit;
    text-decoration: none;
    pointer-events: auto;
  }

  .chat-empty-source a:hover {
    color: var(--za-accent, #e11d48);
    text-decoration: underline;
  }

  @keyframes chat-empty-cursor-breathe {
    0%,
    100% {
      opacity: 0.98;
    }
    50% {
      opacity: 0.62;
    }
  }

  @keyframes chat-empty-corner-breathe {
    0%,
    100% {
      opacity: 0.5;
    }
    50% {
      opacity: 0.85;
    }
  }

  @keyframes chat-empty-cursor-double-blink {
    0%,
    69%,
    71%,
    74%,
    76%,
    100% {
      filter: opacity(1);
    }
    70%,
    75% {
      filter: opacity(0.18);
    }
  }

  @keyframes chat-empty-ink-appear {
    from {
      opacity: 0;
      filter: blur(6px);
      top: 6px;
    }
    to {
      opacity: 1;
      filter: blur(0);
      top: 0;
    }
  }

  @keyframes chat-empty-source-appear {
    from {
      opacity: 0;
      filter: blur(4px);
      transform: translateY(9px);
    }
    to {
      opacity: 1;
      filter: blur(0);
      transform: translateY(0);
    }
  }

  @keyframes chat-empty-corner-bounce {
    0% {
      transform: translate(0, 0);
      animation-timing-function: cubic-bezier(0.22, 1, 0.36, 1);
    }
    37% {
      transform: translate(-0.65rem, -0.65rem);
      animation-timing-function: cubic-bezier(0.68, 0, 1, 0.5);
    }
    63% {
      transform: translate(0.45rem, 0.45rem);
      animation-timing-function: cubic-bezier(0.18, 1, 0.3, 1);
    }
    80% {
      transform: translate(-0.15rem, -0.15rem);
      animation-timing-function: ease-out;
    }
    100% {
      transform: translate(0, 0);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .chat-empty-cursor {
      animation: none;
    }
    .chat-empty-poem::after {
      animation: none;
    }
    .chat-empty-state:global([data-poem-transition='reveal']) .chat-empty-poem-text,
    .chat-empty-state:global([data-poem-transition='reveal']) .chat-empty-source {
      animation: none;
    }
    .chat-empty-poem:global([data-corner-bounce='true'])::before,
    .chat-empty-poem:global([data-corner-bounce='true'])::after {
      animation: none;
    }
    .chat-empty-content,
    .chat-empty-source,
    .chat-empty-poem,
    .chat-empty-poem::before,
    .chat-empty-poem::after,
    .chat-empty-poem-text {
      transition: none;
    }
  }
</style>
