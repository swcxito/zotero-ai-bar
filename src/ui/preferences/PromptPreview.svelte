<script lang="ts">
  import type { Readable } from 'svelte/store';
  import type { PromptPreviewData } from './contract';

  const { data }: { data: Readable<PromptPreviewData> } = $props();
</script>

<div class="zaibar-prompt-preview">
  {#if $data.items.length > 0}
    <table class="zaibar-prompt-table">
      <thead>
        <tr>
          <th scope="col" class="name-col">{$data.nameLabel}</th>
          <th scope="col" class="type-col">{$data.typeLabel}</th>
          <th scope="col">{$data.descriptionLabel}</th>
        </tr>
      </thead>
      <tbody>
        {#each $data.items as item, index (item.id || index)}
          <tr data-prompt-id={item.id}>
            <td class="name-cell">{item.name}</td>
            <td class="type-cell">{item.type}</td>
            <td class="desc-cell">{item.description}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <div class="empty-state">{$data.emptyText}</div>
  {/if}
</div>

<style>
  .zaibar-prompt-preview {
    width: 100%;
    max-height: 180px;
    overflow: auto;
    box-sizing: border-box;
    color: var(--fill-primary);
    background: var(--material-background);
    border: var(--material-panedivider, 1px solid var(--color-border));
    border-radius: 5px;
  }
  .zaibar-prompt-table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    font: inherit;
    color: inherit;
  }
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 5px 8px;
    text-align: start;
    font-weight: 600;
    color: var(--fill-secondary);
    background: var(--material-background);
    border-bottom: var(--material-border-quarternary, 1px solid var(--color-border));
  }
  .name-col {
    width: 30%;
  }
  .type-col {
    width: 16%;
  }
  tbody td {
    padding: 5px 8px;
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  tbody tr:nth-child(even) {
    background: var(--material-stripe, var(--color-stripe));
  }
  .name-cell {
    color: var(--fill-primary);
  }
  .type-cell {
    color: var(--fill-secondary);
    white-space: nowrap;
  }
  .desc-cell {
    color: var(--fill-secondary);
  }
  .empty-state {
    padding: 14px 10px;
    text-align: center;
    color: var(--fill-secondary);
  }
</style>
