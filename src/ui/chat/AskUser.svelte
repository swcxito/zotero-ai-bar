<script lang="ts">
  import type { Answer, Question } from './contract';
  import type { WindowServices } from '../shared/contract';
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

<div class="agent-ask-user my-2 rounded-skin-sm border border-skin-control bg-skin-surface p-3 text-skin-base">
  {#each questions as q, i}
    {@const options = q.options ?? []}
    {@const type = q.multiple ? 'checkbox' : 'radio'}
    <fieldset class="agent-ask-user-question mb-3 min-w-0">
      <legend class="mb-2 text-sm font-medium text-skin-base">{q.question}</legend>
      {#each options as opt, j}
        <label class="mb-2 flex cursor-pointer items-start gap-2 text-sm text-skin-base">
          <input
            {type}
            name={group + i}
            value={opt.label}
            class="mt-0.5 shrink-0 accent-skin-accent"
            checked={answers[i].selected.includes(j)}
            onchange={(e) => choose(i, j, e.currentTarget.checked)}
          />
          <span class="flex min-w-0 flex-col"
            ><span class="font-medium">{opt.label}</span>
            {#if opt.description}<span class="text-xs text-skin-muted">{opt.description}</span>{/if}
          </span>
        </label>
      {/each}
      {#if !q.options || q.isOther}
        {@const placeholder = t(q.options ? 'tool-call-ask-user-custom-placeholder' : 'tool-call-ask-user-input-placeholder')}
        <div class="mb-1 flex items-center gap-2">
          {#if q.options}<input
              {type}
              name={group + i}
              value="__custom__"
              aria-label={placeholder}
              class="accent-skin-accent"
              checked={answers[i].selected.includes(options.length)}
              onchange={(e) => choose(i, options.length, e.currentTarget.checked)}
            />{/if}
          <input
            type={q.isSecret ? 'password' : 'text'}
            aria-label={q.question}
            {placeholder}
            autocomplete="off"
            class="min-w-0 flex-1 rounded-skin-sm border border-skin-control bg-skin-raised px-2 py-1 text-sm text-skin-base"
            value={answers[i].custom}
            onfocus={() => q.options && choose(i, options.length, true)}
            oninput={(e) => {
              answers[i].custom = e.currentTarget.value;
              if (q.options) choose(i, options.length, true);
            }}
          />
        </div>
      {/if}
    </fieldset>
  {/each}
  <div class="flex justify-end">
    <button
      type="button"
      class="rounded-skin-sm bg-skin-accent px-3 py-1.5 text-sm font-medium text-skin-accent-ink transition-colors hover:bg-skin-accent-hover"
      onclick={send}>{t('tool-call-ask-user-submit')}</button
    >
  </div>
</div>
