import { planFold, sizesFrom, tripViews } from './planner';
import { listTrips } from './wire';
import { makeSession, type FoldSession } from './session';

const sessions = new Map<string, FoldSession>();
// Indexing uses the provider-neutral session view; Pi results are independent messages.
function sessionInput(request: any) {
  if (!Array.isArray(request?.messages) || !request.messages.some((message: any) => message?.role === 'toolResult')) return request;
  const messages: any[] = [];
  const results = new Map(request.messages.filter((message: any) => message?.role === 'toolResult').map((message: any) => [message.toolCallId, message]));
  for (const message of request.messages) {
    if (message?.role === 'toolResult') continue;
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) { messages.push(message); continue; }
    const calls = message.content.filter((block: any) => block?.type === 'toolCall');
    messages.push(message);
    for (const block of calls) {
      const result = results.get(block.id);
      messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: block.id, content: result?.content ?? [], is_error: result?.isError === true }] });
    }
  }
  return { ...request, messages };
}
const key = (sessionId?: unknown) => typeof sessionId === 'string' && sessionId ? sessionId : 'default';

export function fold(request: unknown, retained: unknown, limits?: unknown, sessionId?: unknown) {
  const k = key(sessionId);
  const sizes = sizesFrom(retained);
  const result = planFold(request as never, sizes, limits as never);
  const original = makeSession(sessionInput(request), sessions.get(k));
  const next = makeSession(sessionInput(result.next), original);
  const trips = tripViews(listTrips(request as never, sizes));
  for (const batch of result.plan.batches) {
    const members: string[] = [];
    for (const index of batch.members) for (const call of trips[index]?.calls ?? []) members.push(call.id);
    const batchId = batch.record.match(/read with cindy_toolfold_read\(\{"batch":"([^"]+)"/)?.[1];
    if (batchId) next.byBatch.set(batchId, members);
  }
  sessions.set(k, next);
  return result;
}

export async function readTool(args: Record<string, unknown>, sessionId?: unknown) {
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
  const retained = String(trip).match(/__cindy_retained__:([0-9a-f]{16})/);
  if (batchId) return { batch: batchId, calls: members };
  if (retained) {
    const chunks = [];
    let at = offset;
    while (at < offset + limit) {
      const wanted = Math.min(20000, offset + limit - at);
      const raw = await cindy.host.call('lifecycle', 'original', { token: retained[1], offset: at, limit: wanted });
      const block = Array.isArray(raw?.content) ? raw.content.find((item: { type?: string; text?: string }) => item.type === 'text') : undefined;
      const page = typeof raw?.text === 'string' ? raw : JSON.parse(block?.text || '{"text":"","nextOffset":null}');
      const value = String(page.text ?? '');
      if (!value) break;
      chunks.push(value);
      at += value.length;
      if (value.length < wanted) break;
    }
    return { call_id: callId, text: chunks.join(''), offset, limit };
  }
  if (callId) {
    const call = typeof args.part === 'string' && args.part === 'result' ? '' : current.byArgs.get(callId) ?? '';
    const text = call + (trip ?? '');
    return { call_id: callId, text: text.slice(offset, offset + limit), offset, limit };
  }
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
    if (msg?.type === 'tool-call' && (msg.tool === 'read')) {
      try {
        const result = await readTool(msg.args || {}, msg.sessionId);
        api.send({ type: 'tool-result', callId: msg.callId, ok: true, result });
      } catch (error) {
        api.send({ type: 'tool-result', callId: msg.callId, ok: false, message: String(error) });
      }
    }
  });
}
