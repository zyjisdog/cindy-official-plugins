import type { Json } from './core';

export interface FoldSession { byCall: Map<string, string>; byBatch: Map<string, string[]>; byArgs: Map<string, string>; }

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(block => text((block as Record<string, unknown>)?.text ?? (block as Record<string, unknown>)?.content ?? (block as Record<string, unknown>)?.output ?? '')).join('\n');
  return value == null ? '' : JSON.stringify(value);
}

export function makeSession(request: Json, previous?: FoldSession, allowed?: ReadonlySet<string>, maxChars = 8 * 1024 * 1024): FoldSession {
  const byCall = new Map(previous?.byCall ?? []);
  const byArgs = new Map(previous?.byArgs ?? []);
  const byBatch = new Map<string, string[]>();
  const keep = (id: string) => !allowed || allowed.has(id);
  const setArg = (id: unknown, value: unknown) => {
    if (typeof id === 'string' && keep(id) && !byArgs.has(id)) byArgs.set(id, text(value));
    if (byArgs.size > 4096) byArgs.delete(byArgs.keys().next().value!);
  };
  const setCall = (id: unknown, value: unknown) => {
    if (typeof id === 'string' && keep(id) && !byCall.has(id)) {
      const content = text(value);
      byCall.set(id, content);
      if (byCall.size > 4096) {
        const oldest = byCall.keys().next().value!;
        byCall.delete(oldest);
      }
    }
  };
  const walk = (value: unknown, batch?: string[]): void => {
    if (Array.isArray(value)) return value.forEach(item => walk(item, batch));
    if (!value || typeof value !== 'object') return;
    const item = value as Record<string, unknown>;
    if (typeof item.type === 'string' && /tool.use|function.call/i.test(item.type) && !/output$/i.test(item.type)) {
      setArg(item.call_id ?? item.id, item.arguments ?? item.input ?? item.args);
    } else if (Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        const entry = call as Record<string, unknown>;
        const fn = entry.function as Record<string, unknown> | undefined;
        setArg(entry.id, fn?.arguments);
      }
    } else if (typeof item.type === 'string' && item.type === 'function_call') {
      setArg(item.call_id ?? item.id, item.arguments ?? item.input ?? item.args);
    } else if (item.functionCall && typeof item.functionCall === 'object') {
      setArg(item.id, (item.functionCall as Record<string, unknown>).args);
    }
    if (Array.isArray(item.parts)) {
      for (const part of item.parts) {
        const fn = (part as Record<string, unknown>)?.functionCall as Record<string, unknown> | undefined;
        if (typeof fn?.id === 'string') setArg(fn.id, fn.args);
      }
    }
    let ids = batch;
    if (typeof item.text === 'string' && item.text.startsWith('[folded]')) {
      ids = [...item.text.matchAll(/\{"call_id":"([^"]+)"/g)].map(match => match[1]);
      if (ids.length) byBatch.set(item.text.match(/read with cindy_toolfold_read\(\{"batch":"([^"]+)"/)?.[1] ?? '', ids);
    }
    if ((item.type === 'function_call_output' || item.type === 'custom_tool_call_output') && typeof item.call_id === 'string') {
      setCall(item.call_id, item.output);
    } else if ((typeof item.type === 'string' && /tool.result/i.test(item.type) && typeof item.tool_use_id === 'string') || (item.role === 'toolResult' && typeof item.toolCallId === 'string')) {
      const id = typeof item.tool_use_id === 'string' ? item.tool_use_id : String(item.toolCallId);
      setCall(id, item.content ?? item.output);
      if (ids) for (const id of ids) if (!byCall.has(id)) setCall(id, item.content ?? item.output);
    } else if (item.role === 'tool' && typeof item.tool_call_id === 'string') {
      setCall(item.tool_call_id, item.content);
    } else if (item.functionResponse && typeof item.functionResponse === 'object') {
      const response = item.functionResponse as Record<string, unknown>;
      const id = String(response.id ?? response.name ?? '');
      if (id) setCall(id, response.response && typeof response.response === 'object' && 'output' in response.response ? (response.response as Record<string, unknown>).output : response.response);
    } else {
      Object.values(item).forEach(child => walk(child, ids));
    }
  };
  walk(request);
  let chars = [...byCall].reduce((sum, [, value]) => sum + value.length, 0) + [...byArgs].reduce((sum, [, value]) => sum + value.length, 0);
  while (chars > maxChars && byCall.size) {
    const id = byCall.keys().next().value!;
    chars -= byCall.get(id)!.length + (byArgs.get(id)?.length ?? 0);
    byCall.delete(id);
    byArgs.delete(id);
  }
  while (chars > maxChars && byArgs.size) {
    const id = byArgs.keys().next().value!;
    chars -= byArgs.get(id)!.length;
    byArgs.delete(id);
  }
  return { byCall, byBatch, byArgs };
}
