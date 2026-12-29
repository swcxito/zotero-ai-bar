<script lang="ts">
  import type { Subscription, DialogProps } from './contract';
  let { provider, plan, t }: { provider: Subscription['key']; plan: string; t: DialogProps['t'] } = $props();
  const accentTier = 'border-skin-accent bg-skin-accent-soft text-skin-accent-soft-ink';
  const tiers = {
    free: 'border-skin-control bg-skin-soft text-skin-muted',
    go: accentTier,
    plus: accentTier,
    pro: accentTier,
    team: accentTier,
    business: accentTier,
    enterprise: 'border-skin-accent bg-skin-accent text-skin-accent-ink',
    edu: accentTier,
  };
  const key = $derived(plan.toLowerCase());
  const tier = $derived.by(() => {
    if (provider === 'codex') return Object.hasOwn(tiers, key) ? (key as keyof typeof tiers) : undefined;
    if (key.includes('ultra') || key.includes('enterprise') || (provider === 'claude-code' && key.includes('max'))) return 'enterprise';
    if (key.includes('pro')) return 'pro';
    if (key.includes('business') || key.includes('team')) return 'business';
    if (provider === 'agy' && key.includes('plus')) return 'plus';
    return undefined;
  });
  const resolvedTier = $derived(tier ?? 'free');
  const label = $derived(provider === 'codex' && (tier || key === 'unknown') ? t(`codex-plan-${tier ?? 'unknown'}`) : plan);
</script>

<span
  data-plan-tier={resolvedTier}
  class={[
    'plan-badge box-border inline-flex h-4 shrink-0 items-center rounded-full border px-2 text-xs font-medium leading-none',
    tiers[resolvedTier],
  ]}>{label}</span
>
