import { describe, expect, it } from './harness.js';
import {
  DEFAULT_LIMITS,
  FAILED_SHOWN,
  LINE_CHARS,
  READ_TOOL,
  RECORD_PREFIX,
  batchRecordText,
  clipText,
  cutBefore,
  foldedArguments,
  oneLine,
  pointerShorter,
  planHistory,
  readCallText,
  type TripView,
} from '../core.js';

const tally = (names: string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
};

describe('text the model has already learned', () => {
  it('keeps the read tool, the pointer and the read call as first shipped', () => {
    expect(READ_TOOL).toBe('cindy_toolfold_read');
    expect(foldedArguments('call-7')).toEqual({ __folded: true, call: 'call-7' });
    expect(readCallText({ call_id: 'call-7' })).toBe('cindy_toolfold_read({"call_id":"call-7"})');
    expect(readCallText({ batch: 'r12' })).toBe('cindy_toolfold_read({"batch":"r12"})');
  });

  it('replaces arguments only when the pointer is shorter', () => {
    expect(pointerShorter('call-7', 400)).toBe(true);
    expect(pointerShorter('x'.repeat(300), 40)).toBe(false);
    const id = 'call-7';
    expect(pointerShorter(id, JSON.stringify(foldedArguments(id)).length)).toBe(false);
  });

  it('writes the batch record in the shape sessions have been reading', () => {
    expect(
      batchRecordText({
        dropped: 5,
        names: tally(['read', 'bash', 'read', 'bash', 'read']),
        chars: 20_956,
        failed: ['bash: exit code 1'],
        batchId: 'r1',
      }),
    ).toBe('[folded] 5 round-trips, bash 2, read 3, 20956 chars, 1 failed (bash: exit code 1), read with cindy_toolfold_read({"batch":"r1"})');

    expect(batchRecordText({ dropped: 1, names: tally(['read']), chars: 300, failed: [], batchId: 'r3' })).toBe(
      '[folded] 1 round-trip, read 1, 300 chars, read with cindy_toolfold_read({"batch":"r3"})',
    );
  });

  it('names at most the first failures and counts the rest', () => {
    const failed = ['bash: a', 'bash: b', 'bash: c', 'bash: d'];
    const text = batchRecordText({ dropped: 4, names: tally(['bash']), chars: 1, failed, batchId: 'r1' });
    expect(text).toContain(`4 failed (bash: a; bash: b; bash: c; +${failed.length - FAILED_SHOWN} more)`);
    expect(text.startsWith(RECORD_PREFIX)).toBe(true);
  });
});

describe('byte safety', () => {
  const emoji = 'a\uD83D\uDE00b'; // 4 UTF-16 units, 3 characters

  it('never cuts inside a surrogate pair', () => {
    expect(cutBefore(emoji, 2)).toBe(1);
    expect(cutBefore(emoji, 3)).toBe(3);
    expect(clipText(emoji, 3)).toBe('a\uD83D\uDE00');
  });

  it('leaves short and non-string values alone', () => {
    expect(clipText('abc', 10)).toBe('abc');
    expect(clipText(undefined, 5)).toBe('');
    expect(clipText(42, 5)).toBe('42');
  });

  it('flattens a value to one bounded line', () => {
    expect(oneLine('  a \n b ')).toBe('a b');
    expect(oneLine('x'.repeat(400))).toBe('x'.repeat(LINE_CHARS - 1) + '\u2026');
    expect(oneLine({ nope: true, tail: 'exit 7' }, 30)).toBe('');
    expect(oneLine('  a \n b ', 2)).toBe('a\u2026');
    expect(oneLine(undefined)).toBe('');
  });
});

describe('limits', () => {
  const trip = (index: number): TripView => {
    const id = `call-${index}`;
    return {
      calls: [{ id, name: 'bash', argsChars: 450, pointerShorter: pointerShorter(id, 450), resultChars: 2000, isError: false, tail: '' }],
      foldable: true,
      lastResultCallId: id,
    };
  };

  it('folds whole trips once both gates are met, never the newest calls', () => {
    const trips = Array.from({ length: 40 }, (_, index) => trip(index));
    expect(planHistory(trips.slice(0, 10), DEFAULT_LIMITS).batches).toEqual([]);
    const plan = planHistory(trips, DEFAULT_LIMITS);
    expect(plan.boundary).toBe(36);
    // The char gate closes a batch every 15 trips; the 6 after the second batch wait.
    expect(plan.batches.map(batch => [batch.batchId, batch.anchor, batch.members.length])).toEqual([
      ['r1', 14, 15],
      ['r2', 29, 15],
    ]);
    expect(plan.batches[0]).toMatchObject({ anchorCallId: 'call-14', foldAnchorArgs: true });
  });
});
