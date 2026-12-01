import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const dir = mkdtempSync(join(tmpdir(), 'tool-fold-formats-'));
buildSync({ entryPoints: ['src/main.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: join(dir, 'main.cjs') });
const { register } = require(join(dir, 'main.cjs'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const original = 'original payload\n'.repeat(300);
const fixtures = {
  anthropic: () => {
    const messages = [];
    for (let i = 0; i < 36; i++) {
      messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: `c${i}`, name: 'bash', input: { command: `echo ${i}` } }] });
      messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `c${i}`, content: [{ type: 'text', text: original }] }] });
    }
    return { messages };
  },
  chat: () => {
    const messages = [];
    for (let i = 0; i < 36; i++) {
      messages.push({ role: 'assistant', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'bash', arguments: `{"command":"echo ${i}"}` } }] });
      messages.push({ role: 'tool', tool_call_id: `c${i}`, content: original });
    }
    return { messages };
  },
  responses: () => {
    const input = [];
    for (let i = 0; i < 36; i++) {
      input.push({ type: 'function_call', call_id: `c${i}`, name: 'bash', arguments: `{"command":"echo ${i}"}` });
      input.push({ type: 'function_call_output', call_id: `c${i}`, output: original });
    }
    return { input };
  },
  gemini: () => {
    const contents = [];
    for (let i = 0; i < 36; i++) {
      contents.push({ role: 'model', parts: [{ functionCall: { id: `c${i}`, name: 'bash', args: { command: `echo ${i}` } } }] });
      contents.push({ role: 'user', parts: [{ functionResponse: { id: `c${i}`, name: 'bash', response: { output: original } } }] });
    }
    return { contents };
  }
};

for (const [format, fixture] of Object.entries(fixtures)) {
  test(`${format}: folds through the payload entry and reads the original back`, async () => {
    const sent = [];
    const api = {
      onHostMessage(handler) { this.handler = handler; },
      send(message) { sent.push(message); },
      host: { async call() { throw new Error('unexpected host read'); } }
    };
    register(api);
    await api.handler({ type: 'event', name: 'will-model-request', hookId: format, data: { phase: 'payload', sessionId: format, request: fixture(), retained: [] } });
    const verdict = sent.find(message => message.type === 'event-verdict');
    assert.equal(verdict.action, 'transform');
    assert.match(JSON.stringify(verdict.request), /\[folded\]/);
    await api.handler({ type: 'tool-call', tool: 'read', callId: 'read', sessionId: format, args: { call_id: 'c0' } });
    assert.equal(sent.at(-1).ok, true, JSON.stringify(sent.at(-1)));
    assert.equal(sent.at(-1).result.text, '{"command":"echo 0"}' + original);
    await api.handler({ type: 'tool-call', tool: 'read', callId: 'read-result', sessionId: format, args: { call_id: 'c0', part: 'result' } });
    assert.equal(sent.at(-1).result.text, original);
  });
}
