import { describe, expect, it } from './harness.js';
import { DEFAULT_LIMITS, foldedArguments, type FoldLimits } from '../core.js';
import { planFold, sizesFrom } from '../planner.js';
import { detectFormat, listTrips, type Json, type WireFormat } from '../wire.js';
import { FORMATS, requestFor, trips, visible } from './fixtures.js';

const ONE_TRIP: FoldLimits = { ...DEFAULT_LIMITS, keep: 0, minPairs: 1, minChars: 1 };

/** Every remaining call still has its result, and nothing empty is left behind. */
function expectWellFormed(format: WireFormat, request: Json): void {
  const remaining = listTrips(request);
  expect(remaining.every(trip => trip.complete)).toBe(true);
  if (format === 'anthropic') {
    const messages = request.messages as Json[];
    for (let index = 1; index < messages.length; index += 1) {
      expect(messages[index]!.role).not.toBe(messages[index - 1]!.role);
    }
    for (const message of messages) expect((message.content as unknown[]).length).toBeGreaterThan(0);
  }
  if (format === 'chat') {
    const calls = new Set<string>();
    for (const message of request.messages as Json[]) {
      for (const tool of (message.tool_calls ?? []) as Json[]) calls.add(tool.id as string);
      if (message.role === 'tool') {
        // One tool message answers exactly one call; OpenAI rejects merged ones.
        expect(typeof message.content).toBe('string');
        expect(calls.has(message.tool_call_id as string)).toBe(true);
      }
    }
  }
}

describe('wire formats', () => {
  it('present the same round-trips before folding', () => {
    const want = visible(FORMATS[0]!, requestFor(FORMATS[0]!, trips()));
    for (const format of FORMATS.slice(1)) expect(visible(format, requestFor(format, trips()))).toEqual(want);
  });

  it('land one plan on every format with the same visible text', () => {
    const results = FORMATS.map(format => planFold(requestFor(format, trips())));
    for (const { plan } of results) expect(plan).toEqual(results[0]!.plan);
    const want = visible(FORMATS[0]!, results[0]!.next);
    for (const [index, format] of FORMATS.entries()) expect(visible(format, results[index]!.next)).toEqual(want);

    expect(want).toHaveLength(26);
    expect(want[2]).toMatch(/^[AU]:\[folded\] 15 round-trips, bash 5, edit 5, read 5, \d+ chars, read with cindy_toolfold_read\(\{"batch":"r1"\}\)$/);
    expect(want[1]).toBe(`A:edit ${JSON.stringify(foldedArguments('call-14'))}`);
    expect(want[4]).toMatch(/^[AU]:\[folded\] 15 round-trips, .* read with cindy_toolfold_read\(\{"batch":"r2"\}\)$/);
  });

  it.each(FORMATS)('%s: folding leaves a well-formed, smaller request', format => {
    const before = requestFor(format, trips());
    const { next } = planFold(before);
    expect(detectFormat(next)).toBe(format);
    expect(JSON.stringify(next).length).toBeLessThan(JSON.stringify(before).length / 3);
    expectWellFormed(format, next);
    // Folding changes nothing else in the request.
    expect(next).toMatchObject(Object.fromEntries(Object.entries(before).filter(([key]) => !['messages', 'input', 'contents'].includes(key))));
  });

  it.each(FORMATS)('%s: leaves the request alone when there is nothing to fold', format => {
    const request = requestFor(format, trips(6));
    const { next, plan } = planFold(request);
    expect(plan.batches).toEqual([]);
    expect(next).toBe(request);
  });

  it.each(FORMATS)('%s: never folds a result carrying non-text blocks', format => {
    expect(planFold(requestFor(format, trips(), true)).plan.batches).toEqual([]);
  });

  it.each(FORMATS)('%s: folding a folded request changes nothing', format => {
    const once = planFold(requestFor(format, trips())).next;
    const twice = planFold(once);
    expect(twice.plan.batches).toEqual([]);
    expect(twice.next).toBe(once);
  });

  it.each(FORMATS)('%s: does not mutate the request it was given', format => {
    const request = requestFor(format, trips());
    const copy = structuredClone(request);
    planFold(request);
    expect(request).toEqual(copy);
  });

  it('merges same-role neighbours left behind by a drop', () => {
    const call = { id: 'c0', name: 'bash', args: JSON.stringify({ cmd: 'x'.repeat(450) }) };
    const anthropic: Json = {
      messages: [
        { role: 'user', content: 'go' },
        { role: 'assistant', content: [{ type: 'text', text: 'before' }] },
        { role: 'assistant', content: [{ ...call, type: 'tool_use', input: JSON.parse(call.args) }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c0', content: 'y'.repeat(2000) }] },
        { role: 'assistant', content: [{ type: 'text', text: 'after' }] },
      ],
    };
    const record = planFold(anthropic, new Map(), ONE_TRIP).next.messages as Json[];
    expect(record.map(message => message.role)).toEqual(['user', 'assistant', 'assistant', 'user', 'assistant']);
    expect(record[2]!.content).toEqual([{ ...call, type: 'tool_use', input: foldedArguments('c0') }]);
    expect((record[3]!.content as Json[])[0]!.content).toEqual([{ type: 'text', text: expect.stringMatching(/^\[folded\] 1 round-trip, bash 1, /) }]);

    const chat: Json = {
      messages: [
        { role: 'user', content: 'go' },
        { role: 'assistant', content: 'before' },
        { role: 'assistant', content: null, tool_calls: [{ ...call, type: 'function', function: { name: 'bash', arguments: call.args } }] },
        { role: 'tool', tool_call_id: 'c0', content: 'y'.repeat(2000) },
        { role: 'assistant', content: 'after' },
      ],
    };
    const merged = planFold(chat, new Map(), ONE_TRIP).next.messages as Json[];
    expect(merged.map(message => message.role)).toEqual(['user', 'assistant', 'assistant', 'tool', 'assistant']);
  });

  it('merges same-role neighbours only across a place where something was dropped', () => {
    const call = (id: string): Json => ({ id, name: 'bash', type: 'tool_use', input: { cmd: 'x'.repeat(450) } });
    const result = (id: string): Json => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'y'.repeat(2000) }] });
    const text = (value: string): Json => ({ role: 'assistant', content: [{ type: 'text', text: value }] });
    const request: Json = {
      messages: [
        { role: 'user', content: 'go' },
        text('before'),
        { role: 'assistant', content: [call('c0')] },
        result('c0'),
        text('after'),
        { role: 'assistant', content: [call('c1')] },
        result('c1'),
        text('end'),
      ],
    };
    // One batch of two; the second call is the anchor, so the first round trip is what gets dropped.
    const limits = { ...DEFAULT_LIMITS, keep: 0, minPairs: 2, minChars: Number.POSITIVE_INFINITY };
    const { next, plan } = planFold(request, new Map(), limits);
    expect(plan.batches.map(batch => batch.anchorCallId)).toEqual(['c1']);

    const merged = next.messages as Json[];
    expect(merged.map(message => message.role)).toEqual(['user', 'assistant', 'assistant', 'user', 'assistant']);
    // "before" and "after" lost the round trip between them.
    expect(merged[1]!.content).toEqual([{ type: 'text', text: 'before' }, { type: 'text', text: 'after' }]);
    // "after" and the anchor call were already adjacent in the request, so they stay two messages.
    expect(merged[2]!.content).toEqual([{ ...call('c1'), input: foldedArguments('c1') }]);
    expect(merged[4]!.content).toEqual([{ type: 'text', text: 'end' }]);
  });

  it('sizes an externalised string by the host list, and passes it through when kept', () => {
    const token = 'a'.repeat(16);
    const placeholder = `__cindy_retained__:${token}`;
    const specs = trips().slice(0, 2).map((spec, index) => (index === 0 ? { ...spec, result: placeholder } : spec));
    const limits = { ...DEFAULT_LIMITS, keep: 0, minPairs: 2, minChars: Number.POSITIVE_INFINITY };
    const charsOf = (request: Json, sizes: ReadonlyMap<string, number>): number =>
      Number(/ (\d+) chars,/.exec(planFold(request, sizes, limits).plan.batches[0]!.record)![1]);
    const plain = charsOf(requestFor('anthropic', trips().slice(0, 2)), new Map());
    // The host list says what the placeholder stands in for; the record counts that, not the 34-char placeholder.
    const bigSizes = sizesFrom([{ token, chars: 5000 }]);
    expect(charsOf(requestFor('anthropic', specs), bigSizes) - plain).toBe(3000);
    expect(charsOf(requestFor('anthropic', specs), sizesFrom([{ token, chars: 100 }])) - plain).toBe(-1900);
    const big = planFold(requestFor('anthropic', specs), bigSizes, limits).plan.batches[0]!;
    expect(big.batchId).toBe('r1');

    const dropped = planFold(requestFor('anthropic', specs), sizesFrom([{ token, chars: 5000 }]), limits).next;
    expect(JSON.stringify(dropped)).not.toContain('__cindy_retained__');
    // The newest trip stays verbatim, placeholder included.
    const newest = trips().slice(0, 2).map((spec, index) => (index === 1 ? { ...spec, result: placeholder } : spec));
    const kept = planFold(requestFor('anthropic', newest), sizesFrom([{ token, chars: 5000 }]), { ...limits, keep: 1 });
    expect(kept.plan.batches).toEqual([]);
    expect(JSON.stringify(kept.next)).toContain(placeholder);
  });

  it('detects the format or gives up', () => {
    expect(detectFormat({} as Json)).toBeNull();
    expect(listTrips({} as Json)).toEqual([]);
  });
});

describe('reasoning goes with the call', () => {
  it('anthropic: a folded member loses its thinking and keeps its text', () => {
    const request = requestFor('anthropic', trips());
    const owner = (request.messages as Json[]).find(message =>
      (message.content as Json[]).some(block => block.type === 'tool_use' && block.id === 'call-0'),
    )!;
    owner.content = [{ type: 'thinking', thinking: 'private', signature: 'sig' }, { type: 'text', text: 'the plan' }, ...(owner.content as Json[])];
    const { next } = planFold(request);
    const text = JSON.stringify(next);
    expect(text).not.toContain('"thinking"');
    expect(text).toContain('the plan');
  });

  it('gemini: pairs Pi replay calls that have no functionCall.id', () => {
    const request = requestFor('gemini', trips());
    for (const entry of request.contents as Json[]) {
      if (!Array.isArray(entry.parts)) continue;
      for (const part of entry.parts as Json[]) {
        if (part.functionCall && typeof part.functionCall === 'object') delete part.functionCall.id;
        if (part.functionResponse && typeof part.functionResponse === 'object') delete part.functionResponse.id;
      }
    }
    const { next } = planFold(request);
    expect((next.contents as Json[]).some(entry => Array.isArray(entry.parts)
      && entry.parts.some(part => part && typeof part.functionResponse?.response?.output === 'string' && part.functionResponse.response.output.includes('[folded]')))).toBe(true);
  });

  it('responses: a folded call takes the reasoning item that produced it; a kept call keeps its own', () => {
    const request = requestFor('responses', trips());
    const items = request.input as Json[];
    items.splice(items.findIndex(item => item.call_id === 'call-0'), 0, { type: 'reasoning', id: 'rs_0', summary: [], encrypted_content: 'x' });
    items.splice(items.findIndex(item => item.call_id === 'call-39'), 0, { type: 'reasoning', id: 'rs_39', summary: [], encrypted_content: 'x' });
    const { next } = planFold(request);
    const ids = (next.input as Json[]).map(item => item.id);
    expect(ids).not.toContain('rs_0');
    expect(ids).toContain('rs_39');
  });
});
