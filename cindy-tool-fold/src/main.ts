import { planFold, sizesFrom, tripViews, wirePlan } from './planner';
import { listTrips, foldTrips } from './wire';
import { DEFAULT_LIMITS, planHistory, type FoldLimits } from './core';
import { cutBefore } from './core';
import { makeSession } from './session';

const sessions = new Map<string, FoldSession>();
const MAX_SESSION_CHARS = 8 * 1024 * 1024;
const key = (sessionId?: unknown) => {
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('Missing host-minted session context.');
  return sessionId;
};

export function fold(request: unknown, retained: unknown, limits?: unknown, sessionId?: unknown) {
  const k = key(sessionId);
  const trips = tripViews(listTrips(request as never, sizesFrom(retained)));
  const plan = planHistory(trips, (limits ?? DEFAULT_LIMITS) as FoldLimits);
  const result = { next: plan.batches.length > 0 ? foldTrips(request as never, wirePlan(trips, plan)) : request as never, plan, trips };
  if (!result.plan.batches.length) return result;
  const allowed = new Set<string>();
  for (const batch of result.plan.batches) {
    for (const index of batch.members) for (const call of result.trips[index]?.calls ?? []) allowed.add(call.id);
    for (const call of result.trips[batch.anchor]?.calls ?? []) allowed.add(call.id);
    allowed.add(batch.anchorCallId);
  }
  const original = makeSession(request as never, sessions.get(k), allowed, MAX_SESSION_CHARS);
  const next = original;
  for (const batch of result.plan.batches) {
    const members: string[] = [];
    for (const index of batch.members) for (const call of result.trips[index]?.calls ?? []) members.push(call.id);
    const batchId = batch.record.match(/read with cindy_toolfold_read\(\{"batch":"([^"]+)"/)?.[1];
    if (batchId) next.byBatch.set(batchId, members);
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
async function readWindow(text: string, offset: number, limit: number) {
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
      const first = await retainedPage(segment.token, 0, 1);
      const size = typeof first.chars === 'number' && first.chars >= 0 ? first.chars : null;
      if (size === null) { length = null; continue; }
      if (length !== null) length += size;
      if (start < offset + limit && start + size > offset && out.length < limit) {
        let at = Math.max(0, offset - start);
        let remaining = Math.min(limit - out.length, size - at);
        while (remaining > 0) {
          const page = await retainedPage(segment.token, at, remaining);
          if (!page.text.length) break;
          out += page.text;
          at += page.text.length;
          remaining -= page.text.length;
          if (page.nextOffset === null || page.text.length < Math.min(20000, remaining + page.text.length)) break;
        }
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
  const argsWindow = resultOnly ? { text: '', length: 0 } : await readWindow(current.byArgs.get(callId) ?? '', offset, limit);
  const resultOffset = resultOnly ? offset : Math.max(0, offset - argsWindow.length);
  const resultLimit = resultOnly ? limit : Math.min(limit - argsWindow.text.length, 20000);
  const result = resultLimit > 0 ? await readWindow(current.byCall.get(callId) ?? '', resultOffset, resultLimit) : { text: '', length: 0 };
  const text = argsWindow.text + (argsWindow.text && result.text ? '\n\n' : '') + result.text;
  const total = resultOnly ? result.length : (result.length !== null && argsWindow.length !== null ? argsWindow.length + (argsWindow.length && result.length ? 2 : 0) + result.length : null);
  const end = cutBefore(text, text.length);
  return { call_id: callId, text: text.slice(0, end), offset, limit, nextOffset: total !== null && offset + text.length < total ? offset + text.length : null, unavailable: false };
}

export function register(api: any) {
  globalThis.cindy = api;
  api.onHostMessage(async (msg: any) => {
    if (msg?.type === 'event' && msg.name === 'will-model-request') {
      const data = msg.data || msg;
      if (data.phase === 'payload') {
        try {
          const result = fold(data.request, data.retained, undefined, data.sessionId);
          api.send({ type: 'event-verdict', hookId: msg.hookId, action: result.plan.batches.length ? 'transform' : 'allow', request: result.next });
        } catch {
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
        api.send({ type: 'tool-result', callId: msg.callId, ok: true, result });
      } catch (error) {
        api.send({ type: 'tool-result', callId: msg.callId, ok: false, message: String(error) });
      }
    }
  });
}
