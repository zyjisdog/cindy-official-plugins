import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const dir = mkdtempSync(join(tmpdir(), 'tool-fold-'));
buildSync({ entryPoints: ['src/main.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: join(dir, 'main.cjs') });
const { register, readTool } = require(join(dir, 'main.cjs'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

test('payload folds old trips and the read tool returns retained original text', async () => {
  const sent = [];
  let hostCalls = 0;
  const api = {
    onHostMessage(handler) { this.handler = handler; },
    send(message) { sent.push(message); },
    host: { async call(...args) { hostCalls++; return { content: [{ type: 'text', text: JSON.stringify({ text: '0123456789'.repeat(2000).slice(args[2].offset, args[2].offset + args[2].limit), nextOffset: null }) }] }; } }
  };
  register(api);
  const content = [];
  for (let i = 0; i < 36; i++) {
    content.push({ role: 'assistant', content: [{ type: 'tool_use', id: `c${i}`, name: 'bash', input: { command: `echo ${i}` } }] });
    content.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `c${i}`, content: [{ type: 'text', text: i === 0 ? '__cindy_retained__:' + 'a'.repeat(16) : 'x'.repeat(2000) }] }] });
  }
  await api.handler({ type: 'event', name: 'will-model-request', hookId: 'h', data: { phase: 'payload', sessionId: 'default', request: { messages: content }, retained: [{ token: 'a'.repeat(16), chars: 20000, preview: 'x'.repeat(2000) }] } });
  await api.handler({ type: 'event', name: 'will-model-request', hookId: 'other', data: { phase: 'payload', sessionId: 'other', request: { messages: [] }, retained: [] } });
  const verdict = sent.find(message => message.type === 'event-verdict');
  assert.equal(verdict.action, 'transform');
  assert.match(JSON.stringify(verdict.request), /\[folded\]/);
  await api.handler({ type: 'tool-call', tool: 'cindy_toolfold_read', callId: 'read', args: { call_id: 'c0', offset: 19990, limit: 20, part: 'result', session_context: { session_id: 'default' } } });
  assert.equal(hostCalls, 1);
  assert.deepEqual(sent.at(-1).result.text, '0123456789');
  await api.handler({ type: 'tool-call', tool: 'cindy_toolfold_read', callId: 'read-other', args: { call_id: 'c0', session_context: { session_id: 'other' } } });
  assert.equal(sent.at(-1).ok, false);
  assert.match(sent.at(-1).message, /No such call/);
  await api.handler({ type: 'tool-call', tool: 'cindy_toolfold_read', callId: 'read-no-context', args: { call_id: 'c0' } });
  assert.equal(sent.at(-1).ok, false);
  assert.match(sent.at(-1).message, /session context/);
  api.host.call = async () => ({ isError: true, content: [{ type: 'text', text: '{"ok":false,"errorCode":"PERMISSION_DENIED"}' }] });
  await api.handler({ type: 'tool-call', tool: 'cindy_toolfold_read', callId: 'read-denied', args: { call_id: 'c0', session_context: { session_id: 'default' } } });
  assert.equal(sent.at(-1).ok, false);
  assert.match(sent.at(-1).message, /unavailable/);
  api.host.call = async () => ({ content: [{ type: 'text', text: '{"text":"","nextOffset":null}' }] });
  await api.handler({ type: 'tool-call', tool: 'cindy_toolfold_read', callId: 'read-evicted', args: { call_id: 'c0', session_context: { session_id: 'default' } } });
  assert.equal(sent.at(-1).ok, true);
  assert.equal(sent.at(-1).result.unavailable, true);
  assert.match(sent.at(-1).result.text, /retained original unavailable/);
});

test('payload failures skip optimization without blocking the request', async () => {
  const sent = [];
  register({ onHostMessage(fn) { this.handler = fn; }, send(value) { sent.push(value); }, host: { call() {} } });
  const cyclic = {}; cyclic.self = cyclic;
  // Force a planner failure below the JSON transport boundary.
  Object.defineProperty(cyclic, 'messages', { get() { throw new Error('bad request'); } });
  await globalThis.cindy.handler({ type: 'event', name: 'will-model-request', hookId: 'h1', data: { phase: 'payload', request: cyclic } });
  assert.deepEqual(sent, [{ type: 'event-verdict', hookId: 'h1', action: 'skip-optimization' }]);
});

function makeEngineHistory(format) {
  const text = 'Please run 36 checks.';
  if (format === 'responses') {
    const input = [{ role: 'user', content: [{ type: 'input_text', text }] }];
    for (let i = 1; i <= 36; i += 1) {
      const args = JSON.stringify({ check: i, data: 'x'.repeat(1100) });
      const output = `result-${i}:` + 'y'.repeat(1100);
      input.push({ type: 'custom_tool_call', call_id: `c${i}`, name: 'bash', input: args });
      input.push({ type: 'custom_tool_call_output', call_id: `c${i}`, output: [{ type: 'input_text', text: output }] });
    }
    return { input };
  }
  if (format === 'chat') {
    const messages = [{ role: 'user', content: text }];
    for (let i = 1; i <= 36; i += 1) {
      const args = JSON.stringify({ check: i, data: 'x'.repeat(1100) });
      messages.push({ role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'bash', arguments: args } }] });
      messages.push({ role: 'tool', tool_call_id: `c${i}`, content: `result-${i}:` + 'y'.repeat(1100) });
    }
    return { messages };
  }
  if (format === 'gemini') {
    const contents = [{ role: 'user', parts: [{ text }] }];
    for (let i = 1; i <= 36; i += 1) {
      contents.push({ role: 'model', parts: [{ functionCall: { id: `c${i}`, name: 'bash', args: { check: i, data: 'x'.repeat(1100) } } }] });
      contents.push({ role: 'user', parts: [{ functionResponse: { id: `c${i}`, name: 'bash', response: { output: `result-${i}:` + 'y'.repeat(1100) } } }] });
    }
    return { contents };
  }
  const messages = [{ role: 'user', content: text }];
  for (let i = 1; i <= 36; i += 1) {
    messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: `c${i}`, name: 'bash', input: { check: i, data: 'x'.repeat(1100) } }] });
    messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `c${i}`, content: [{ type: 'text', text: `result-${i}:` + 'y'.repeat(1100) }] }] });
  }
  return { messages };
}

function visibleText(request, format) {
  if (format === 'responses') {
    return request.input.map((item) => {
      if (item.content) return item.content.map((part) => part.text).join('');
      const body = item.output ?? item.input;
      return Array.isArray(body) ? body.map((part) => part.text).join('') : typeof body === 'string' ? body : '';
    }).join('\n');
  }
  if (format === 'chat') {
    return request.messages.map((message) => {
      const calls = message.tool_calls?.map((call) => call.function.arguments).join('') ?? '';
      return String(message.content ?? '') + calls;
    }).join('\n');
  }
  if (format === 'gemini') {
    return request.contents.map((entry) => entry.parts.map((part) => {
      if (part.text !== undefined) return part.text;
      if (part.functionCall) return JSON.stringify(part.functionCall.args);
      if (part.functionResponse) return part.functionResponse.response.output;
      return '';
    }).join('')).join('\n');
  }
  const blockText = (block) => Array.isArray(block?.content)
    ? block.content.map((part) => part.text ?? '').join('')
    : String(block?.text ?? block?.input ?? block?.content ?? '');
  return request.messages.map((message) => {
    const content = Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }];
    return content.map((block) => block?.type === 'tool_use' ? JSON.stringify(block.input) : blockText(block)).join('');
  }).join('\n');
}

test('four provider endpoints produce the same visible projection and read back originals', async () => {
  let verdict;
  const plugin = { onHostMessage(fn) { this.handler = fn; }, send(value) { verdict = value; }, host: { call() {} } };
  register(plugin);
  const projections = {};
  for (const format of ['anthropic', 'responses', 'chat', 'gemini']) {
    await globalThis.cindy.handler({ type: 'event', name: 'will-model-request', hookId: `fold-${format}`, data: { phase: 'payload', request: makeEngineHistory(format), sessionId: `request-${format}` } });
    assert.equal(verdict.action, 'transform', format);
    const request = verdict.request;
    assert.equal(visibleText(request, format).includes('result-1:'), false, `${format} must hide old output`);
    assert.match(visibleText(request, format), /\[folded\]/, `${format} record`);
    projections[format] = visibleText(request, format).replaceAll(/r\d+/g, 'rN');
    for (let i = 1; i <= 17; i += 1) {
      let read;
      try { read = await readTool({ call_id: `c${i}`, part: 'result', limit: 20000 }, `request-${format}`); }
      catch (error) { throw new Error(`${format} c${i}: ${String(error)}`, { cause: error }); }
      assert.equal(read.text, `result-${i}:` + 'y'.repeat(1100));
    }
  }
  for (const format of ['responses', 'chat', 'gemini']) {
    assertSameVisible(projections.anthropic, projections[format], `anthropic vs ${format}`);
  }
});

function assertSameVisible(actual, expected, label) {
  for (let i = 0; i < actual.length; i += 1) {
    if (actual[i] !== expected[i]) {
      assert.fail(`${label} at ${i}: actual=${JSON.stringify(actual.slice(Math.max(0, i - 60), i + 100))} expected=${JSON.stringify(expected.slice(Math.max(0, i - 60), i + 100))}`);
    }
  }
}

