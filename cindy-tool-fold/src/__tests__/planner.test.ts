import { describe, expect, it } from './harness.js';
import { DEFAULT_LIMITS, RECORD_PREFIX } from '../core.js';
import { planFold } from '../planner.js';
import { requestFor, trips, visible, type Spec } from './fixtures.js';

const TOOL = ['bash', 'read', 'edit'];
const callLine = (index: number): string => `A:${TOOL[index % 3]} ${JSON.stringify({ cmd: 'a'.repeat(450), n: index })}`;
const resultLine = 'U:' + 'r'.repeat(2000);
const batchIds = (lines: readonly string[]): string[] =>
  lines.flatMap(line => line.match(/"batch":"(r\d+)"\}\)$/)?.slice(1) ?? []);

describe('request folding', () => {
  it('is one function for every provider format', () => {
    const singleBatch = { ...DEFAULT_LIMITS, minChars: 1_000_000_000 };
    const records = planFold(requestFor('responses', trips()), new Map(), singleBatch).plan.batches.map(batch => batch.record);
    expect(records).toHaveLength(1);
    for (const format of ['anthropic', 'chat', 'gemini'] as const) {
      expect(planFold(requestFor(format, trips()), new Map(), singleBatch).plan.batches.map(batch => batch.record)).toEqual(records);
    }
  });

  it('leaves the newest calls verbatim so the model keeps its current work in view', () => {
    const lines = visible('anthropic', planFold(requestFor('anthropic', trips())).next);
    expect(lines).toHaveLength(26);
    expect(lines[0]).toBe('U:go');
    expect(lines[1]).toBe('A:edit {"__folded":true,"call":"call-14"}');
    expect(lines[2]).toMatch(/^[AU]:\[folded\] 15 round-trips, .* read with cindy_toolfold_read\(\{"batch":"r1"\}\)$/);
    expect(lines[3]).toBe('A:edit {"__folded":true,"call":"call-29"}');
    expect(lines[4]).toMatch(/^[AU]:\[folded\] 15 round-trips, .* read with cindy_toolfold_read\(\{"batch":"r2"\}\)$/);
    expect(lines.slice(-9)).toEqual([
      callLine(36), resultLine, callLine(37), resultLine, callLine(38), resultLine, callLine(39), resultLine, 'A:done?',
    ]);
  });

  it('derives batch ids from the history alone, so records only get appended as the history grows', () => {
    const limit = { ...DEFAULT_LIMITS, minPairs: 4, minChars: 10_000_000 };
    const history: Spec[] = trips(20);
    const sent = (count: number): string[] => visible('anthropic', planFold(requestFor('anthropic', history.slice(0, count)), new Map(), limit).next);

    const at12 = sent(12);
    const at16 = sent(16);
    const at20 = sent(20);
    expect(batchIds(at12)).toEqual(['r1', 'r2']);
    expect(batchIds(at16)).toEqual(['r1', 'r2', 'r3']);
    expect(batchIds(at20)).toEqual(['r1', 'r2', 'r3', 'r4']);
    for (const earlier of [at12, at16]) {
      // The 4 kept trips and the closing line are the only thing that moves.
      const settled = earlier.slice(0, -9);
      expect(at20.slice(0, settled.length)).toEqual(settled);
    }
    expect(at20.filter(line => line.includes(RECORD_PREFIX))).toHaveLength(4);
  });

  it('closes a batch when either gate is met', () => {
    expect(planFold(requestFor('chat', trips(10))).plan.batches).toEqual([]);
    // 36,000 chars close each batch at 15 such trips; the 32-pair gate alone would take 32.
    expect(planFold(requestFor('chat', trips(36))).plan.batches.map(batch => batch.members.length)).toEqual([15, 15]);
    // Thin results never reach the char gate, so the 32-pair gate closes instead.
    const thin = trips(40).map(spec => ({ ...spec, result: 'r'.repeat(170) }));
    expect(planFold(requestFor('chat', thin)).plan.batches.map(batch => batch.members.length)).toEqual([32]);
  });

  it('gives the same bytes every time', () => {
    const request = requestFor('chat', trips());
    const first = JSON.stringify(planFold(request).next);
    for (let round = 0; round < 5; round += 1) expect(JSON.stringify(planFold(structuredClone(request)).next)).toBe(first);
  });
});
