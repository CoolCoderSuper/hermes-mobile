import type { ModelCapabilities, ModelChoice, ModelProvider } from './gateway';

export type Speed = 'normal' | 'fast' | 'ultrafast';

export function speedFrom(value: unknown, fast?: unknown): Speed | undefined {
  if (value === 'fast' || value === 'priority') return 'fast';
  if (value === 'ultrafast') return 'ultrafast';
  if (typeof value === 'string' || typeof fast === 'boolean') {
    return typeof value !== 'string' && fast === true ? 'fast' : 'normal';
  }
}

export function providerMatches(provider: ModelProvider, name: string) {
  return provider.slug === name || provider.name === name || provider.aliases?.includes(name);
}

function modelId(entries: string[], name: string) {
  if (entries.includes(name)) return name;
  // Rune accepts a vendor-qualified ID only when it has one match in the provider.
  const matches = entries.filter(candidate => {
    const left = candidate.indexOf('/');
    const right = name.indexOf('/');
    return left === -1 ? right >= 0 && candidate === name.slice(right + 1) :
      right === -1 && candidate.slice(left + 1) === name;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function filterModels(providers: ModelProvider[], current: ModelChoice | undefined, query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = [];
  for (const provider of providers) {
    const selected = current && (!current.provider || providerMatches(provider, current.provider))
      ? modelId(provider.models, current.model) : undefined;
    const providerText = (provider.slug + ' ' + provider.name).toLowerCase();
    const remaining = words.filter(word => !providerText.includes(word));
    for (const model of provider.models) {
      if (remaining.length && !remaining.every(word => model.toLowerCase().includes(word))) continue;
      rows.push({ model, provider, selected: model === selected });
    }
  }
  return rows.sort((a, b) => Number(b.selected) - Number(a.selected));
}

export function capabilitiesFor(provider: ModelProvider | undefined, model: string) {
  const capabilities = provider?.capabilities;
  const key = capabilities && modelId(Object.keys(capabilities), model);
  return key && capabilities ? capabilities[key] : undefined;
}

export function modelVariant(provider: ModelProvider | undefined, model: string, suffix: '-fast' | '-900k') {
  if (!provider) return;
  const active = modelId(provider.models, model);
  if (!active) return;
  const enabled = active.endsWith(suffix);
  let base = enabled ? active.slice(0, -suffix.length) : active;
  if (suffix === '-900k' && base.endsWith('-fast')) base = base.slice(0, -'-fast'.length);
  const sibling = base + suffix;
  if (!provider.models.includes(base) || !provider.models.includes(sibling)) return;
  return {
    enabled,
    choice: { model: enabled ? base : sibling, provider: provider.slug },
    contextWindow: capabilitiesFor(provider, sibling)?.context_window,
  };
}

const effortLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const effortNames: Record<string, string> = { none: 'Off', xhigh: 'Extra high' };

export function effortName(effort?: string | null) {
  return effort ? effortNames[effort] ?? (effort.charAt(0).toUpperCase() + effort.slice(1)) : 'Profile default';
}

export function modelEfforts(capabilities?: ModelCapabilities) {
  if (capabilities?.reasoning === false) return;
  const declared = capabilities?.reasoning_efforts;
  return {
    levels: declared?.length ? effortLevels.filter(level => declared.includes(level)) : effortLevels,
    canDisable: capabilities?.can_disable_reasoning !== false,
  };
}
