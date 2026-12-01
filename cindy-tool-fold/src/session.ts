import type { Json } from './core';

export interface FoldSession { request: Json; byCall: Map<string, string>; byBatch: Map<string, string[]>; byArgs: Map<string, string>; }

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(block => text((block as Record<string, unknown>)?.text ?? (block as Record<string, unknown>)?.content ?? (block as Record<string, unknown>)?.output ?? '')).join('\n');
  return value == null ? '' : JSON.stringify(value);
}

export function makeSession(request: Json, previous?: FoldSession): FoldSession {
  const byCall = new Map(previous?.byCall ?? []);
  const byArgs = new Map(previous?.byArgs ?? []);
  const byBatch = new Map(previous?.byBatch ?? []);
  const walk = (value: unknown, batch?: string[]): void => {
    if (Array.isArray(value)) return value.forEach(item => walk(item, batch));
    if (!value || typeof value !== 'object') return;
    const item = value as Record<string, unknown>;
    if (typeof item.type === 'string' && /tool.use|function.call/i.test(item.type) && typeof item.id === 'string' && item.id) {
      if (!byArgs.has(item.id)) byArgs.set(item.id, text(item.input ?? item.arguments));
    } else if (Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        const entry = call as Record<string, unknown>;
        const fn = entry.function as Record<string, unknown> | undefined;
        if (typeof entry.id === 'string' && !byArgs.has(entry.id)) byArgs.set(entry.id, text(fn?.arguments));
      }
    } else if (typeof item.type === 'string' && item.type === 'function_call' && typeof item.call_id === 'string' && !byArgs.has(item.call_id)) {
      byArgs.set(item.call_id, text(item.arguments));
    } else if (item.functionCall && typeof item.functionCall === 'object' && typeof item.id === 'string') {
      byArgs.set(item.id, text((item.functionCall as Record<string, unknown>).args));
    }
    if (Array.isArray(item.parts)) {
      for (const part of item.parts) {
        const fn = (part as Record<string, unknown>)?.functionCall as Record<string, unknown> | undefined;
        if (typeof fn?.id === 'string' && !byArgs.has(fn.id)) byArgs.set(fn.id, text(fn.args));
      }
    }
    let ids = batch;
    if (typeof item.text === 'string' && item.text.startsWith('[folded]')) {
      ids = [...item.text.matchAll(/\{"call_id":"([^"]+)"/g)].map(match => match[1]);
      if (ids.length) byBatch.set(item.text.match(/read with cindy_toolfold_read\(\{"batch":"([^"]+)"/)?.[1] ?? '', ids);
    }
    if ((item.type === 'function_call_output' || item.type === 'custom_tool_call_output') && typeof item.call_id === 'string') {
      byCall.set(item.call_id, byCall.get(item.call_id) ?? text(item.output));
    } else if ((typeof item.type === 'string' && /tool.result/i.test(item.type) && typeof item.tool_use_id === 'string') || (item.role === 'toolResult' && typeof item.toolCallId === 'string')) {
      const id = typeof item.tool_use_id === 'string' ? item.tool_use_id : String(item.toolCallId);
      const value = text(item.content ?? item.output);
      byCall.set(id, byCall.get(id) ?? value);
      if (ids) for (const id of ids) if (!byCall.has(id)) byCall.set(id, value);
    } else if (item.role === 'tool' && typeof item.tool_call_id === 'string') {
      byCall.set(item.tool_call_id, byCall.get(item.tool_call_id) ?? text(item.content));
    } else if (item.functionResponse && typeof item.functionResponse === 'object') {
      const response = item.functionResponse as Record<string, unknown>;
      const id = String(response.id ?? response.name ?? '');
      if (id && !byCall.has(id)) byCall.set(id, text(response.response && typeof response.response === 'object' && 'output' in response.response ? (response.response as Record<string, unknown>).output : response.response));
    } else {
      Object.values(item).forEach(child => walk(child, ids));
    }
  };
  walk(request);
  return { request, byCall, byBatch, byArgs };
}
