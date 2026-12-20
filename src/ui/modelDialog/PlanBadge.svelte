<script lang="ts">
  import type { Subscription, DialogProps } from './contract';
  let { provider, plan, t }: { provider: Subscription['key']; plan: string; t: DialogProps['t'] } = $props();
  const colors = {
    free: 'border-zinc-400 text-zinc-600 dark:text-zinc-300',
    go: 'border-cyan-500 text-cyan-700 dark:text-cyan-300',
    plus: 'border-blue-500 text-blue-700 dark:text-blue-300',
    pro: 'border-purple-500 text-purple-700 dark:text-purple-300',
    team: 'border-amber-500 text-amber-700 dark:text-amber-300',
    business: 'border-emerald-500 text-emerald-700 dark:text-emerald-300',
    enterprise: 'border-rose-500 text-rose-700 dark:text-rose-300',
    edu: 'border-teal-500 text-teal-700 dark:text-teal-300',
  };
  const key = $derived(plan.toLowerCase());
  const tier = $derived.by(() => {
    if (provider === 'codex') return Object.hasOwn(colors, key) ? (key as keyof typeof colors) : undefined;
    if (key.includes('ultra') || key.includes('enterprise') || (provider === 'claude-code' && key.includes('max'))) return 'enterprise';
    if (key.includes('pro')) return 'pro';
    if (key.includes('business') || key.includes('team')) return 'business';
    if (provider === 'agy' && key.includes('plus')) return 'plus';
    return undefined;
  });
  const label = $derived(provider === 'codex' && (tier || key === 'unknown') ? t(`codex-plan-${tier ?? 'unknown'}`) : plan);
</script>

<span class={['box-border inline-flex h-4 shrink-0 items-center rounded-full border px-2 text-xs font-medium leading-none', colors[tier ?? 'free']]}
  >{label}</span
>
