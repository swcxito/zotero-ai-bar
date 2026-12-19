import type { AccountDetails } from '../ui/modelDialog/contract';
import { codexString } from '../modules/codex/i18n';

export function maskAccountEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  const local = Array.from(email.slice(0, at));
  return `${local[0]}***${local.length > 4 ? local.at(-1) : ''}${email.slice(at)}`;
}

export function codexHeaderDetails(email: string, plan: string | undefined, runtime: string): AccountDetails {
  const tiers: Record<string, [string, string[]]> = {
    free: [codexString('codex-plan-free', 'Free'), ['border-zinc-400', 'text-zinc-600', 'dark:text-zinc-300']],
    go: [codexString('codex-plan-go', 'Go'), ['border-cyan-500', 'text-cyan-700', 'dark:text-cyan-300']],
    plus: [codexString('codex-plan-plus', 'Plus'), ['border-blue-500', 'text-blue-700', 'dark:text-blue-300']],
    pro: [codexString('codex-plan-pro', 'Pro'), ['border-purple-500', 'text-purple-700', 'dark:text-purple-300']],
    team: [codexString('codex-plan-team', 'Team'), ['border-amber-500', 'text-amber-700', 'dark:text-amber-300']],
    business: [codexString('codex-plan-business', 'Business'), ['border-emerald-500', 'text-emerald-700', 'dark:text-emerald-300']],
    enterprise: [codexString('codex-plan-enterprise', 'Enterprise'), ['border-rose-500', 'text-rose-700', 'dark:text-rose-300']],
    edu: [codexString('codex-plan-edu', 'Edu'), ['border-teal-500', 'text-teal-700', 'dark:text-teal-300']],
  };
  const [label, colors] = tiers[plan?.toLowerCase() || ''] || [
    plan || codexString('codex-plan-unknown', 'Unknown plan'),
    ['border-zinc-400', 'text-zinc-600', 'dark:text-zinc-300'],
  ];
  return { email: maskAccountEmail(email), plan: label, colors, runtime };
}
