<script lang="ts">
  import type { Answer, Question } from './contract';
  import type { WindowServices } from '../shared/contract';
  import Icon from '../shared/Icon.svelte';
  import ChoiceControl from '../shared/ChoiceControl.svelte';
  import { onDestroy, untrack } from 'svelte';
  const {
    questions,
    t,
    submit,
    onCleanup,
  }: {
    questions: Question[];
    t: WindowServices['t'];
    submit: (answers: Answer[]) => void;
    onCleanup?: () => void;
  } = $props();
  const group = crypto.randomUUID();
  const answers = $state(
    Array.from(
      untrack(() => questions),
      () => ({ selected: [] as number[], custom: '' })
    )
  );
  onDestroy(() => onCleanup?.());
  function choose(i: number, j: number, checked: boolean) {
    const a = answers[i];
    if (!questions[i].multiple) {
      a.selected = [j];
      if (j !== questions[i].options?.length) a.custom = '';
    } else {
      a.selected = a.selected.filter((index) => index !== j);
      if (checked) a.selected.push(j);
    }
  }
  function send() {
    submit(
      Array.from(questions, (q, i) => {
        const a = answers[i];
        const options = q.options ?? [];
        const custom = q.options === null || (q.isOther && a.selected.includes(options.length));
        return {
          question: q.question,
          selectedOptions: Array.from(options)
            .filter((_, j) => a.selected.includes(j))
            .map((opt) => opt.label),
          customInput: custom && a.custom ? a.custom : undefined,
        };
      })
    );
  }
</script>

<div class="agent-ask-user my-2 w-full overflow-hidden rounded-skin-sm border border-skin-control bg-skin-surface text-skin-base">
  <div class="agent-ask-user-header flex items-center gap-2 border-b border-skin-line px-2.5 py-2">
    <span class="tool-call-icon flex size-5 shrink-0 items-center justify-center text-skin-base" aria-busy="true" data-anim-running="true">
      <Icon name="CircleQuestion" size={1} />
    </span>
    <span class="tool-call-name shrink-0 text-xs font-semibold leading-none text-skin-base" data-title-shimmer="true">
      {t('tool-call-status-pending')}
    </span>
  </div>

  <div class="agent-ask-user-body flex flex-col gap-3 p-3">
    {#each questions as q, i}
      {@const options = q.options ?? []}
      {@const type = q.multiple ? 'checkbox' : 'radio'}
      <div class="agent-ask-user-item">
        <fieldset class="agent-ask-user-question min-w-0 border-0 p-0">
          <legend class="mb-2 w-full text-[13px] font-medium leading-snug text-skin-base">{q.question}</legend>
          <div class="flex flex-col gap-1.5">
            {#each options as opt, j}
              {@const selected = answers[i].selected.includes(j)}
              <label class="agent-ask-user-option" data-selected={selected ? 'true' : undefined}>
                <ChoiceControl kind={type} name={group + i} value={opt.label} checked={selected} onchange={(next) => choose(i, j, next)} />
                <span class="flex min-w-0 flex-col gap-0.5">
                  <span class="agent-ask-user-option-label text-xs font-medium leading-snug">{opt.label}</span>
                  {#if opt.description}<span class="text-[11px] leading-snug text-skin-muted">{opt.description}</span>{/if}
                </span>
              </label>
            {/each}
            {#if !q.options || q.isOther}
              {@const placeholder = t(q.options ? 'tool-call-ask-user-custom-placeholder' : 'tool-call-ask-user-input-placeholder')}
              {@const customSelected = Boolean(q.options) && answers[i].selected.includes(options.length)}
              <div class="agent-ask-user-custom" class:agent-ask-user-option={Boolean(q.options)} data-selected={customSelected ? 'true' : undefined}>
                {#if q.options}
                  <ChoiceControl
                    kind={type}
                    name={group + i}
                    value="__custom__"
                    ariaLabel={placeholder}
                    checked={customSelected}
                    onchange={(next) => choose(i, options.length, next)}
                  />
                {/if}
                <input
                  type={q.isSecret ? 'password' : 'text'}
                  aria-label={q.question}
                  {placeholder}
                  autocomplete="off"
                  class="agent-ask-user-input min-w-0 flex-1 text-xs text-skin-base"
                  value={answers[i].custom}
                  onfocus={() => q.options && choose(i, options.length, true)}
                  oninput={(e) => {
                    answers[i].custom = e.currentTarget.value;
                    if (q.options) choose(i, options.length, true);
                  }}
                />
              </div>
            {/if}
          </div>
        </fieldset>
      </div>
    {/each}
  </div>

  <div class="agent-ask-user-footer flex items-center justify-end border-t border-skin-line px-3 py-2">
    <button type="button" class="agent-ask-user-submit" onclick={send}>{t('tool-call-ask-user-submit')}</button>
  </div>
</div>

<style>
  .agent-ask-user-item + .agent-ask-user-item {
    border-top: 1px solid var(--za-line);
    padding-top: 0.75rem;
  }

  .agent-ask-user-option {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.45rem 0.6rem;
    border-radius: var(--za-small-radius);
    border: 1px solid var(--za-line);
    background: var(--za-raised);
    color: var(--za-text);
    cursor: pointer;
    transition:
      background-color 150ms ease,
      border-color 150ms ease,
      color 150ms ease;
  }

  .agent-ask-user-option:hover {
    background: var(--za-soft);
    border-color: var(--za-control-line);
  }

  .agent-ask-user-option[data-selected='true'] {
    border-color: color-mix(in srgb, var(--za-accent) 46%, var(--za-control-line));
    background: var(--za-accent-soft);
  }

  .agent-ask-user-option[data-selected='true'] .agent-ask-user-option-label {
    color: var(--za-accent-soft-ink);
  }

  .agent-ask-user-custom {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .agent-ask-user-custom.agent-ask-user-option {
    align-items: center;
    padding: 0.35rem 0.6rem;
  }

  .agent-ask-user-input {
    border-radius: var(--za-small-radius);
    border: 1px solid var(--za-control-line);
    background: var(--za-raised);
    color: var(--za-text);
    box-shadow: var(--za-input-shadow);
    padding: 0.375rem 0.55rem;
    line-height: 1.4;
    transition:
      border-color 150ms ease,
      box-shadow 150ms ease,
      background-color 150ms ease;
  }

  .agent-ask-user-custom.agent-ask-user-option .agent-ask-user-input {
    border-color: transparent;
    background: transparent;
    box-shadow: none;
    padding: 0.1rem 0;
  }

  .agent-ask-user-input::placeholder {
    color: var(--za-muted);
  }

  .agent-ask-user-input:focus {
    outline: none;
    border-color: var(--za-accent);
    box-shadow: 0 0 0 2px var(--za-accent-soft);
  }

  .agent-ask-user-custom.agent-ask-user-option .agent-ask-user-input:focus {
    border-color: transparent;
    box-shadow: none;
  }

  .agent-ask-user-custom.agent-ask-user-option:focus-within {
    border-color: var(--za-accent);
    box-shadow: 0 0 0 2px var(--za-accent-soft);
  }

  .agent-ask-user-footer {
    background: color-mix(in srgb, var(--za-raised) 55%, var(--za-surface));
  }

  .agent-ask-user-submit {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0.375rem 0.85rem;
    border: 0;
    border-radius: var(--za-small-radius);
    background: var(--za-accent);
    color: var(--za-accent-ink);
    font-size: 12px;
    font-weight: 600;
    line-height: 1.25;
    cursor: pointer;
    clip-path: var(--za-control-clip-path);
    box-shadow: var(--za-control-shadow);
    transition:
      background-color 150ms ease,
      transform 120ms ease;
  }

  .agent-ask-user-submit:hover {
    background: var(--za-accent-hover);
  }

  .agent-ask-user-submit:active {
    box-shadow: var(--za-control-shadow-active);
    transform: translateY(0.5px);
  }

  @media (prefers-reduced-motion: reduce) {
    .agent-ask-user-option,
    .agent-ask-user-input,
    .agent-ask-user-submit {
      transition: none;
    }
  }
</style>
