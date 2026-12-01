import { planFold, sizesFrom, tripViews } from './planner';
import { listTrips } from './wire';
import { cutBefore } from './core';
import { makeSession, type FoldSession } from './session';

const sessions = new Map<string, FoldSession>();
const key = (sessionId?: unknown) => {
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('Missing host-minted session context.');
  return sessionId;
};

export function fold(request: unknown, retained: unknown, limits?: unknown, sessionId?: unknown) {
  const k = key(sessionId);
  const sizes = sizesFrom(retained);
  const result = planFold(request as never, sizes, limits as never);
  const trips = tripViews(listTrips(request as never, sizes));
  const allowed = new Set<string>();
  for (const batch of result.plan.batches) {
    for (const index of batch.members) for (const call of trips[index]?.calls ?? []) allowed.add(call.id);
    const anchor = trips[batch.anchor];
    for (const call of anchor?.calls ?? []) allowed.add(call.id);
    if (anchor?.calls.length) allowed.add(anchor.calls[anchor.calls.length - 1].id);
  }
  const original = makeSession(request as never, sessions.get(k), allowed);
  const next = makeSession(result.next as never, original, allowed);
  for (const batch of result.plan.batches) {
    const members: string[] = [];
    for (const index of batch.members) for (const call of trips[index]?.calls ?? []) members.push(call.id);
    const batchId = batch.record.match(/read with cindy_toolfold_read\(\{"batch":"([^"]+)"/)?.[1];
    if (batchId) next.byBatch.set(batchId, members);
  }
  sessions.delete(k);
  sessions.set(k, next);
  while (sessions.size > 8) sessions.delete(sessions.keys().next().value!);
  return result;
}

export async function readTool(args: Record<string, unknown>, sessionId?: unknown) {
  if (!args.call_id && !args.batch) throw new Error('Provide call_id or batch.');
  const current = sessions.get(key(sessionId));
  if (!current) throw new Error('No request has been folded for this session yet.');
  const callId = String(args.call_id ?? '');
  const batchId = String(args.batch ?? '');
  const members = current.byBatch.get(batchId) ?? [];
  if (batchId && !members.length) throw new Error('No such batch in the latest request.');
  const trip = callId ? current.byCall.get(callId) : undefined;
  if (callId && trip === undefined) throw new Error('No such call in the latest request.');
  const offset = Math.max(0, Number(args.offset) || 0);
  const limit = Math.min(20000, Math.max(1, Number(args.limit) || 20000));
  if (batchId) return { batch: batchId, calls: members };
  const expand = async (text: string) => {
    let out = '', cursor = 0, unavailable = false;
    for (const match of text.matchAll(/__cindy_retained__:([0-9a-f]{16})/g)) {
      out += text.slice(cursor, match.index);
      const parts: string[] = [];
      let at = 0;
      for (;;) {
        const raw = await cindy.host.call('lifecycle', 'original', { token: match[1], offset: at, limit: 20000 });
        if (raw?.isError === true) throw new Error(`Retained original is unavailable: ${String(raw.errorCode ?? 'PERMISSION_DENIED')}`);
        const block = Array.isArray(raw?.content) ? raw.content.find((item: { type?: string; text?: string }) => item.type === 'text') : undefined;
        const page = typeof raw?.text === 'string' ? raw : JSON.parse(block?.text || '{}');
        if (page.ok === false) throw new Error(`Retained original read failed: ${String(page.errorCode ?? 'UNAVAILABLE')}`);
        const value = String(page.text ?? '');
        if (!value) { unavailable = true; out += '[retained original unavailable]'; break; }
        parts.push(value); at += value.length;
        if (page.nextOffset === null || value.length < 20000) break;
      }
      out += parts.join(''); cursor = match.index! + match[0].length;
    }
    return { text: out + text.slice(cursor), unavailable };
  };
  const expandedArgs = await expand(current.byArgs.get(callId) ?? '');
  const expanded = await expand(trip ?? '');
  const call = typeof args.part === 'string' && args.part === 'result' ? '' : expandedArgs.text;
  const text = call + (call ? '\n\n' : '') + expanded.text;
  const end = cutBefore(text, Math.min(text.length, offset + limit));
  const slice = text.slice(offset, end);
  return { call_id: callId, text: slice, offset, limit, nextOffset: offset + slice.length < text.length ? offset + slice.length : null, unavailable: expanded.unavailable || expandedArgs.unavailable };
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
