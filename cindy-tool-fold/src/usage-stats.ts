export type UsageStats = {
  schemaVersion: 1;
  enabled: boolean;
  code: string;
  startedAt: string;
  requests: number;
  foldedRequests: number;
  foldedBatches: number;
  foldedCalls: number;
  originalChars: number;
  replacementChars: number;
  readRequests: number;
  readFailures: number;
  degraded: number;
  endpoints: Record<string, number>;
  buckets: Record<string, number>;
  planMs: number[];
  lastSavedAt?: string;
  requestChars: number;
  actualInputTokens: number;
  actualOutputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  actualCostUsd: number | null;
  turns: number;
  usageComplete: boolean;
  models: Record<string, ModelStats>;
};

export type ModelStats = {
  requests: number;
  requestChars: number;
  actualInputTokens: number;
  actualOutputTokens: number;
  savedChars: number;
  charPerToken: number;
  calibrated: boolean;
  costUsd: number | null;
};

// Populate only from a verified, dated price source. Unknown models have no price.
export const PRICE_SNAPSHOT: string | null = null;
const PRICES: Record<string, { input: number; output: number; cachedInput?: number }> = {};

export function priceFor(model: string) { return PRICES[model]; }

export function estimateSavedTokens(model: ModelStats): number {
  const ratio = model.requests > 0 ? model.requestChars / model.actualInputTokens : 0;
  const charsPerToken = model.calibrated && ratio >= 1 && ratio <= 20 ? ratio : model.charPerToken;
  return Math.max(0, Math.round(model.savedChars / charsPerToken));
}

export function emptyStats(): UsageStats {
  return { schemaVersion: 1, enabled: true, code: '', startedAt: '', requests: 0, foldedRequests: 0,
    foldedBatches: 0, foldedCalls: 0, originalChars: 0, replacementChars: 0,
    readRequests: 0, readFailures: 0, degraded: 0, endpoints: {}, buckets: {}, planMs: [],
    requestChars: 0, actualInputTokens: 0, actualOutputTokens: 0, cacheReadTokens: 0,
    cacheCreationTokens: 0, actualCostUsd: null, turns: 0, usageComplete: false, models: {} };
}

export function anonymousCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const raw = Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
  return `TF-${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function normalizeStats(value: unknown): UsageStats {
  const base = emptyStats();
  if (!value || typeof value !== 'object') return base;
  const input = value as Partial<UsageStats>;
  for (const key of ['requests','foldedRequests','foldedBatches','foldedCalls','originalChars','replacementChars','readRequests','readFailures','degraded'] as const) {
    const n = input[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) base[key] = Math.floor(n);
  }
  base.enabled = input.enabled !== false;
  base.code = typeof input.code === 'string' && /^TF-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(input.code) ? input.code : '';
  base.startedAt = typeof input.startedAt === 'string' ? input.startedAt : '';
  for (const field of ['endpoints','buckets'] as const) {
    const source = input[field];
    if (source && typeof source === 'object') for (const [k, v] of Object.entries(source)) {
      if (['anthropic','responses','chat','gemini','unknown'].includes(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0) base[field][k] = Math.floor(v);
    }
  }
  for (const field of ['requestChars','actualInputTokens','actualOutputTokens','cacheReadTokens','cacheCreationTokens','turns'] as const) {
    const n = input[field];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) base[field] = Math.floor(n);
  }
  base.actualCostUsd = typeof input.actualCostUsd === 'number' && Number.isFinite(input.actualCostUsd) && input.actualCostUsd >= 0 ? input.actualCostUsd : null;
  base.usageComplete = input.usageComplete === true;
  if (input.models && typeof input.models === 'object') for (const [name, raw] of Object.entries(input.models)) {
    if (!/^[\w.: -]{1,128}$/.test(name) || !raw || typeof raw !== 'object') continue;
    const m = raw as Partial<ModelStats>;
    const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    base.models[name] = { requests: num(m.requests), requestChars: num(m.requestChars), actualInputTokens: num(m.actualInputTokens),
      actualOutputTokens: num(m.actualOutputTokens), savedChars: num(m.savedChars),
      charPerToken: num(m.charPerToken) >= 1 && num(m.charPerToken) <= 20 ? num(m.charPerToken) : 4,
      calibrated: m.calibrated === true, costUsd: typeof m.costUsd === 'number' && Number.isFinite(m.costUsd) && m.costUsd >= 0 ? m.costUsd : null };
  } base.planMs = input.planMs.filter(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1000).slice(0, 256);
  return base;
}

export function activate(stats: UsageStats): UsageStats {
  const now = new Date().toISOString();
  const next = normalizeStats(stats);
  if (!next.code) next.code = anonymousCode();
  if (!next.startedAt) next.startedAt = now;
  next.enabled = true;
  return next;
}

export function bucket(saved: number): string {
  if (saved < 10000) return '0-10k';
  if (saved < 100000) return '10k-100k';
  if (saved < 1000000) return '100k-1m';
  return '1m+';
}

export function preview(stats: UsageStats) {
  const total = stats.originalChars;
  const saved = Math.max(0, total - stats.replacementChars);
  return {
    schemaVersion: 1,
    anonymousCode: stats.code,
    pluginVersion: '0.1.0',
    periodStart: stats.startedAt.slice(0, 10),
    periodEnd: new Date().toISOString().slice(0, 10),
    requests: stats.requests,
    foldedRequests: stats.foldedRequests,
    foldedBatches: stats.foldedBatches,
    foldedCalls: stats.foldedCalls,
    originalChars: total,
    replacementChars: stats.replacementChars,
    savedChars: saved,
    savedRate: total ? saved / total : 0,
    readRequests: stats.readRequests,
    readFailures: stats.readFailures,
    degradedRequests: stats.degraded,
    endpoints: { ...stats.endpoints },
    savedCharBuckets: { ...stats.buckets },
    planMsP95: percentile(stats.planMs, 95),
    billing: {
      priceSnapshot: PRICE_SNAPSHOT,
      available: stats.turns > 0,
      usageComplete: stats.usageComplete,
      actualInputTokens: stats.actualInputTokens,
      actualOutputTokens: stats.actualOutputTokens,
      cacheReadTokens: stats.cacheReadTokens,
      cacheCreationTokens: stats.cacheCreationTokens,
      estimatedSavedInputTokens: Object.values(stats.models).reduce((sum, m) => sum + estimateSavedTokens(m), 0),
      estimation: 'counterfactual-character-estimate'
    }
  };
}

export function billingSummary(stats: UsageStats) {
  const models = Object.fromEntries(Object.entries(stats.models).map(([name, m]) => [name, {
    actualInputTokens: m.actualInputTokens, actualOutputTokens: m.actualOutputTokens,
    actualCostUsd: m.costUsd, estimatedSavedInputTokens: estimateSavedTokens(m),
    estimation: m.calibrated ? 'calibrated-character-estimate' : 'character-estimate',
    priceKnown: priceFor(name) !== undefined
  }]));
  return { priceSnapshot: PRICE_SNAPSHOT, available: stats.turns > 0, usageComplete: stats.usageComplete,
    actualInputTokens: stats.actualInputTokens, actualOutputTokens: stats.actualOutputTokens,
    cacheReadTokens: stats.cacheReadTokens, cacheCreationTokens: stats.cacheCreationTokens,
    actualCostUsd: stats.actualCostUsd, models,
    note: 'Actual tokens come from did-turn-end. Saved tokens are a counterfactual estimate, not provider billing.' };
}

export function modelStats(stats: UsageStats, model: string): ModelStats {
  return stats.models[model] ||= { requests: 0, requestChars: 0, actualInputTokens: 0, actualOutputTokens: 0,
    savedChars: 0, charPerToken: /claude/i.test(model) ? 3.5 : 4, calibrated: false, costUsd: null };
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p / 100))];
}
