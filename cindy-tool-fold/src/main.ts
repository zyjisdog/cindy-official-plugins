import { planFold, sizesFrom, tripViews, wirePlan } from './planner';
import { listTrips, foldTrips } from './wire';
import { DEFAULT_LIMITS, planHistory, type FoldLimits } from './core';
import { cutBefore } from './core';
import { makeSession } from './session';
import { activate, bucket, emptyStats, modelStats, normalizeStats, preview, priceFor, type UsageStats } from './usage-stats';

let usage: UsageStats = emptyStats();
let usageLoaded = false;
let usageSaving = false;
const DISCUSSION_URL = 'https://github.com/makecindy/cindy-official-plugins/discussions/new?category=show-and-tell';

async function loadUsage(): Promise<UsageStats> {
  if (usageLoaded) return usage;
  try { const kv = await (await fetch('/kv')).json(); usage = activate(normalizeStats(kv.toolFoldUsage)); }
  catch { usage = activate(emptyStats()); }
  usageLoaded = true;
  return usage;
}

async function saveUsage() {
  if (usageSaving) return;
  usageSaving = true;
  try {
    const kv = await (await fetch('/kv')).json().catch(() => ({}));
    usage.lastSavedAt = new Date().toISOString();
    const response = await fetch('/kv', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...kv, toolFoldUsage: usage }) });
    if (!response.ok) throw new Error('save failed');
  } catch { /* statistics never affect folding */ } finally { usageSaving = false; }
}

async function settingsRequest(action: string) {
  const stats = await loadUsage();
  if (action === 'get') return { stats, report: preview(stats) };
  if (action === 'disable') { usage = { ...emptyStats(), enabled: false }; await saveUsage(); return { stats: usage }; }
  if (action === 'enable') { usage = activate(stats); await saveUsage(); return { stats: usage, report: preview(usage) }; }
  if (action === 'reset') { usage = activate(emptyStats()); await saveUsage(); return { stats: usage, report: preview(usage) }; }
  if (action === 'post') return { json: JSON.stringify(preview(usage), null, 2), url: DISCUSSION_URL };
  throw new Error('Unknown statistics action.');
}

const sessions = new Map<string, FoldSession>();
const MAX_SESSION_CHARS = 8 * 1024 * 1024;
const key = (sessionId?: unknown) => {
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('Missing host-minted session context.');
  return sessionId;
};

export function fold(request: unknown, retained: unknown, limits?: unknown, sessionId?: unknown, model = 'unknown') {
  const k = key(sessionId);
  const sizes = sizesFrom(retained);
  const calls = listTrips(request as never, sizes);
  const trips = tripViews(calls);
  const plan = planHistory(trips, (limits ?? DEFAULT_LIMITS) as FoldLimits);
  const result = { next: plan.batches.length > 0 ? foldTrips(request as never, wirePlan(trips, plan)) : request as never, plan, trips };
  if (!result.plan.batches.length) return result;
  if (result.plan.batches.length) {
    void loadUsage().then(async stats => {
      if (!stats.enabled) return;
      stats.requests += 1;
      const modelName = typeof model === 'string' && /^[\w.: -]{1,128}$/.test(model) ? model : 'unknown';
      const modelUsage = modelStats(stats, modelName);
      modelUsage.requests += 1;
      const baselineChars = JSON.stringify(request).length + [...sizes.values()].reduce((sum, n) => sum + Math.max(0, n - 40), 0);
      stats.requestChars += baselineChars;
      modelUsage.requestChars += baselineChars;
      stats.foldedRequests += 1; stats.foldedBatches += result.plan.batches.length;
      const endpoint = request && typeof request === 'object' && Array.isArray((request as { messages?: unknown }).messages) ? 'anthropic'
        : request && typeof request === 'object' && Array.isArray((request as { input?: unknown }).input) ? 'responses'
        : request && typeof request === 'object' && Array.isArray((request as { contents?: unknown }).contents) ? 'gemini' : 'chat';
      stats.endpoints[endpoint] = (stats.endpoints[endpoint] || 0) + 1;
      stats.planMs.push(Math.round(performance.now())); stats.planMs = stats.planMs.slice(-256);
      let originalChars = 0, recordChars = 0;
      for (const batch of result.plan.batches) {
        stats.foldedCalls += result.trips[batch.anchor]?.calls.length || 0;
        for (const index of batch.members) for (const call of result.trips[index]?.calls ?? []) originalChars += (call.argsChars || 0) + (call.resultChars || 0);
        recordChars += batch.record.length + batch.pointer.length;
      }
      stats.originalChars += originalChars;
      modelUsage.savedChars += Math.max(0, originalChars - recordChars);
      stats.replacementChars += Math.min(originalChars, recordChars);
      const saved = Math.max(0, originalChars - recordChars);
      stats.buckets[bucket(saved)] = (stats.buckets[bucket(saved)] || 0) + 1;
      await saveUsage();
    }).catch(() => {});
  }
  const allowed = new Set<string>();
  for (const batch of result.plan.batches) {
    for (const index of batch.members) for (const call of result.trips[index]?.calls ?? []) allowed.add(call.id);
    for (const call of result.trips[batch.anchor]?.calls ?? []) allowed.add(call.id);
    allowed.add(batch.anchorCallId);
  }
  const original = makeSession(calls.filter(call => allowed.has(call.callId) && call.original).map(call => ({ originals: [{ callId: call.callId, ...call.original! }] })), sessions.get(k), undefined, MAX_SESSION_CHARS);
  const next = { ...original, retainedSizes: sizes };
  for (const batch of result.plan.batches) {
    const members = result.trips[batch.anchor]?.calls.map(call => call.id) ?? [];
    const batchId = batch.record.match(/read with cindy_toolfold_read\(\{"batch":"([^"]+)"/)?.[1];
    if (batchId && !next.byBatch.has(batchId)) next.byBatch.set(batchId, members);
  }
  sessions.delete(k);
  sessions.set(k, next);
  while (sessions.size > 8) sessions.delete(sessions.keys().next().value!);
  return result;
}

async function retainedPage(token: string, offset: number, limit: number) {
  const raw = await cindy.host.call('lifecycle', 'original', { token, offset, limit });
  if (raw?.isError === true) throw new Error(`Retained original is unavailable: ${String(raw.errorCode ?? 'PERMISSION_DENIED')}`);
  const block = Array.isArray(raw?.content) ? raw.content.find((item: { type?: string; text?: string }) => item.type === 'text') : undefined;
  const page = typeof raw?.text === 'string' ? raw : JSON.parse(block?.text || '{}');
  if (page.ok === false) throw new Error(`Retained original read failed: ${String(page.errorCode ?? 'UNAVAILABLE')}`);
  const text = String(page.text ?? '');
  if (!text && page.chars !== 0) throw new Error('Retained original is no longer available.');
  return page as { text: string; chars?: number; nextOffset: number | null };
}

/** Expand only pages intersecting [offset, offset + limit); never fetch a whole retained value. */
async function readWindow(text: string, offset: number, limit: number, retainedSizes?: ReadonlyMap<string, number>) {
  const segments: { text: string; token?: string }[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/__cindy_retained__:([0-9a-f]{16})/g)) {
    segments.push({ text: text.slice(cursor, match.index) });
    segments.push({ text: '', token: match[1] });
    cursor = match.index! + match[0].length;
  }
  segments.push({ text: text.slice(cursor) });
  let start = 0, out = '', length: number | null = 0;
  for (const segment of segments) {
    if (segment.token) {
      const first = retainedSizes?.has(segment.token) ? { text: '', chars: retainedSizes.get(segment.token) } : await retainedPage(segment.token, 0, 1);
      const size = typeof first.chars === 'number' && first.chars >= 0 ? first.chars : null;
      if (size === null) { length = null; continue; }
      if (length !== null) length += size;
      if (start < offset + limit && start + size > offset && out.length < limit) {
        let at = Math.max(0, offset - start);
        let remaining = Math.min(limit - out.length, size - at);
        let missing = false;
        while (remaining > 0) {
          const page = await retainedPage(segment.token, at, remaining);
          if (!page.text.length) { missing = true; break; }
          out += page.text;
          at += page.text.length;
          remaining -= page.text.length;
          if (page.nextOffset === null || page.text.length < Math.min(20000, remaining + page.text.length)) break;
        }
        if (missing) return { text: '', length: null, unavailable: true, failedToken: segment.token };
      }
      start += size;
    } else {
      if (start < offset + limit && start + segment.text.length > offset) {
        out += segment.text.slice(Math.max(0, offset - start), Math.min(segment.text.length, offset + limit - start));
      }
      if (length !== null) length += segment.text.length;
      start += segment.text.length;
    }
  }
  return { text: out, length, unavailable: false };
}

export async function readTool(args: Record<string, unknown>, sessionId?: unknown) {
  if (!args.call_id && !args.batch) throw new Error('Provide call_id or batch.');
  const current = sessions.get(key(sessionId));
  if (!current) throw new Error('No request has been folded for this session yet.');
  const callId = String(args.call_id ?? '');
  const batchId = String(args.batch ?? '');
  const members = current.byBatch.get(batchId) ?? [];
  if (batchId && !members.length) throw new Error('No such batch in the latest request.');
  if (callId && !current.byCall.has(callId)) throw new Error('No such folded call in the latest request.');
  const offset = Math.max(0, Number(args.offset) || 0);
  const limit = Math.min(20000, Math.max(1, Number(args.limit) || 20000));
  if (batchId) return { batch: batchId, calls: members };
  const resultOnly = args.part === 'result';
  const argsWindow = resultOnly ? { text: '', length: 0 } : await readWindow(current.byArgs.get(callId) ?? '', offset, limit, current.retainedSizes);
  const joinedArgsLength = argsWindow.length === null ? null : argsWindow.length + (argsWindow.length > 0 ? 2 : 0);
  const resultOffset = resultOnly ? offset : Math.max(0, offset - (joinedArgsLength ?? Infinity));
  const resultLimit = resultOnly ? limit : Math.min(limit - argsWindow.text.length, 20000);
  const result = resultLimit > 0 ? await readWindow(current.byCall.get(callId) ?? '', resultOffset, resultLimit, current.retainedSizes) : { text: '', length: 0, unavailable: false };
  if (argsWindow.unavailable || result.unavailable) return { call_id: callId, ok: false, errorCode: 'RETAINED_TOKEN_EVICTED', offset, limit, nextOffset: null };
  const text = argsWindow.text + (argsWindow.text && result.text ? '\n\n' : '') + result.text;
  const total = resultOnly ? result.length : (result.length !== null && joinedArgsLength !== null ? joinedArgsLength + result.length : null);
  const end = cutBefore(text, text.length);
  return { call_id: callId, text: text.slice(0, end), offset, limit, nextOffset: total !== null && offset + text.length < total ? offset + text.length : null, unavailable: false };
}

export function register(api: any) {
  globalThis.cindy = api;
  api.on?.('window-message', async (msg: any) => {
    if (msg?.type !== 'settings-request' || typeof msg.reqId !== 'string') return;
    try { api.send({ type: 'settings-response', reqId: msg.reqId, ok: true, result: await settingsRequest(String(msg.action || 'get')) }); }
    catch (error) { api.send({ type: 'settings-response', reqId: msg.reqId, ok: false, error: String(error) }); }
  });
  api.on?.('turn-end', async (data: any) => {
    void loadUsage().then(async stats => {
      if (!stats.enabled) return;
      const usage = data?.usage || {};
      const model = typeof data?.model === 'string' && /^[\w.: -]{1,128}$/.test(data.model) ? data.model : 'unknown';
      const m = modelStats(stats, model);
      for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens'] as const) {
        const n = usage[field];
        if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) { stats.usageComplete = false; continue; }
        if (field === 'inputTokens') { stats.actualInputTokens += n; m.actualInputTokens += n; }
        else if (field === 'outputTokens') { stats.actualOutputTokens += n; m.actualOutputTokens += n; }
        else if (field === 'cacheReadTokens') stats.cacheReadTokens += n;
        else stats.cacheCreationTokens += n;
      }
      stats.turns += 1;
      const price = priceFor(model);
      if (price && m.actualInputTokens > 0) {
        const cost = m.actualInputTokens * price.input / 1e6 + m.actualOutputTokens * price.output / 1e6;
        m.costUsd = cost; stats.actualCostUsd = Object.values(stats.models).reduce((sum, item) => sum + (item.costUsd ?? 0), 0);
        m.calibrated = m.requestChars > 0;
      }
      await saveUsage();
    }).catch(() => {});
  });
  api.onHostMessage(async (msg: any) => {
    if (msg?.type === 'event' && msg.name === 'will-model-request') {
      const data = msg.data || msg;
      if (data.phase === 'payload') {
        try {
          const result = fold(data.request, data.retained, undefined, data.sessionId, data.model);
          api.send({ type: 'event-verdict', hookId: msg.hookId, action: result.plan.batches.length ? 'transform' : 'allow', request: result.next });
        } catch {
          void loadUsage().then(stats => { if (stats.enabled) { stats.degraded += 1; void saveUsage(); } }).catch(() => {});
          api.send({ type: 'event-verdict', hookId: msg.hookId, action: 'skip-optimization' });
        }
        return;
      }
    }
    if (msg?.type === 'tool-call' && msg.tool === 'cindy_toolfold_read') {
      try {
        const supplied = (msg.args && typeof msg.args === 'object' ? msg.args : {}) as Record<string, unknown>;
        const context = (supplied.session_context && typeof supplied.session_context === 'object' ? supplied.session_context : {}) as { session_id?: unknown };
        const result = await readTool(supplied, context.session_id);
        void loadUsage().then(async stats => { if (stats.enabled) { stats.readRequests += 1; if (!result.ok) stats.readFailures += 1; await saveUsage(); } }).catch(() => {});
        api.send({ type: 'tool-result', callId: msg.callId, ok: true, result });
      } catch (error) {
        api.send({ type: 'tool-result', callId: msg.callId, ok: false, message: String(error) });
      }
    }
  });
}
