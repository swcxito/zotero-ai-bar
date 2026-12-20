<script lang="ts">
  import MessageAction from './MessageAction.svelte';
  import type { CodeHeaderProps } from './contract';
  const { language, icon, t, copy }: CodeHeaderProps = $props();
</script>

<span class="chat-code-language">{language}</span>
<span class="chat-code-copy-slot" data-zaibar-copy-ignore="true">
  <MessageAction {icon} name="Copy" title={t('chat-copy-text')} code copiedLabel={t('chat-selection-copy-copied')} run={copy} />
</span>
