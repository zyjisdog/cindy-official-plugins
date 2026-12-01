import type { Json } from './core';

export interface FoldSession { byCall: Map<string, string>; byBatch: Map<string, string[]>; byArgs: Map<string, string>; retainedSizes: ReadonlyMap<string, number>; }

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(block => text((block as Record<string, unknown>)?.text ?? (block as Record<string, unknown>)?.content ?? (block as Record<string, unknown>)?.output ?? '')).join('\n');
  return value == null ? '' : JSON.stringify(value);
}

function responseBodyText(value: unknown): string {
  return Array.isArray(value) ? value.map(item => isObject(item) && (item.type === 'input_text' || item.type === 'output_text') && typeof item.text === 'string' ? item.text : '').join('') : text(value);
}

export function makeSession(trips: readonly { originals?: ReadonlyArray<{ callId: string; args: string; result: string }> }[], previous?: FoldSession, allowed?: ReadonlySet<string>, maxChars = 8 * 1024 * 1024): FoldSession {
  const byCall = new Map(previous?.byCall ?? []);
  const byArgs = new Map(previous?.byArgs ?? []);
  const keep = (id: string) => !allowed || allowed.has(id);
  for (const trip of trips) for (const original of trip.originals ?? []) {
    if (!keep(original.callId)) continue;
    if (!byArgs.has(original.callId)) byArgs.set(original.callId, original.args);
    if (!byCall.has(original.callId)) byCall.set(original.callId, original.result);
  }
  let chars = [...byCall].reduce((sum, [, value]) => sum + value.length, 0) + [...byArgs].reduce((sum, [, value]) => sum + value.length, 0);
  while (chars > maxChars && byCall.size) {
    const id = byCall.keys().next().value!;
    chars -= byCall.get(id)!.length + (byArgs.get(id)?.length ?? 0);
    byCall.delete(id);
    byArgs.delete(id);
    byArgs.delete(id);
  }
  while (chars > maxChars && byArgs.size) {
    const id = byArgs.keys().next().value!;
    chars -= byArgs.get(id)!.length;
    byArgs.delete(id);
  }
  return { byCall, byBatch: new Map(previous?.byBatch ?? []), byArgs, retainedSizes: previous?.retainedSizes ?? new Map() };
}
