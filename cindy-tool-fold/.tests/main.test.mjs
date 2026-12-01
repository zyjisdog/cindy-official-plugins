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
const { register } = require(join(dir, 'main.cjs'));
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
  await api.handler({ type: 'event', name: 'will-model-request', hookId: 'h', data: { phase: 'payload', request: { messages: content }, retained: [{ token: 'a'.repeat(16), chars: 20000, preview: 'x'.repeat(2000) }] } });
  await api.handler({ type: 'event', name: 'will-model-request', hookId: 'other', data: { phase: 'payload', sessionId: 'other', request: { messages: [] }, retained: [] } });
  const verdict = sent.find(message => message.type === 'event-verdict');
  assert.equal(verdict.action, 'transform');
  assert.match(JSON.stringify(verdict.request), /\[folded\]/);
  await api.handler({ type: 'tool-call', tool: 'read', callId: 'read', sessionId: 'default', args: { call_id: 'c0', offset: 19990, limit: 20 } });
  assert.equal(hostCalls, 1);
  assert.deepEqual(sent.at(-1).result.text, '0123456789');
  await api.handler({ type: 'tool-call', tool: 'read', callId: 'read-other', sessionId: 'other', args: { call_id: 'c0' } });
  assert.equal(sent.at(-1).ok, false);
  assert.match(sent.at(-1).message, /No such call/);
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
