import { describe, expect, it } from './harness.js';
import {
  DEFAULT_LIMITS,
  batchRecordText,
  decideTrip,
  foldedArguments,
  planHistory,
  type CallView,
  type TripView,
} from '../core.js';

function callView(id: string, argsChars: number, resultChars: number, isError = false): CallView {
  return {
    id,
    name: 'bash',
    argsChars,
    pointerShorter: JSON.stringify(foldedArguments(id)).length < argsChars,
    resultChars,
    isError,
    tail: isError ? `exit ${id}` : undefined,
  };
}

function tripOf(...calls: CallView[]): TripView {
  return { calls, foldable: true, lastResultCallId: calls.at(-1)!.id };
}

const big = (index: number) => tripOf(callView(`call-${index}`, 450, 2000));

describe('planHistory', () => {
  // Each big trip carries 2,450 chars, so the char gate closes a batch after 15 trips.
  it('keeps the newest trips verbatim and folds the rest in order', () => {
    const trips = Array.from({ length: 40 }, (_, index) => big(index));
    const plan = planHistory(trips, DEFAULT_LIMITS);

    // 40 trips minus the newest 4 start at 36; two full batches of 15 fold, 6 stay in view.
    expect(plan.boundary).toBe(36);
    expect(plan.batches.every((batch) => batch.members.every((member) => member < 36))).toBe(true);
    expect(plan.batches.map((batch) => batch.batchId)).toEqual(['r1', 'r2']);
    const [first, second] = plan.batches;
    expect(first!.members).toEqual(Array.from({ length: 15 }, (_, index) => index));
    expect(first!.anchor).toBe(14);
    expect(first!.anchorCallId).toBe('call-14');
    expect(first!.record).toBe(
      batchRecordText({ dropped: 15, names: new Map([['bash', 15]]), chars: 15 * 2450, failed: [], batchId: 'r1' }),
    );
    expect(second!.members[0]).toBe(15);
    expect(second!.anchorCallId).toBe('call-29');
  });

  it('folds nothing before both gates are met', () => {
    // Ten big trips are 24,650 chars: under the char gate and under the pair gate.
    expect(planHistory(Array.from({ length: 10 }, (_, index) => big(index)), DEFAULT_LIMITS).batches).toEqual([]);
    expect(planHistory(Array.from({ length: 6 }, (_, index) => big(index)), DEFAULT_LIMITS).batches).toEqual([]);
  });

  it('derives batch ids from the history alone, so a prefix always plans the same', () => {
    const trips = Array.from({ length: 80 }, (_, index) => big(index));
    const whole = planHistory(trips, DEFAULT_LIMITS);
    const earlier = planHistory(trips.slice(0, 40), DEFAULT_LIMITS);
    expect(earlier.batches.map((batch) => batch.batchId)).toEqual(['r1', 'r2']);
    expect(whole.batches.map((batch) => batch.batchId)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
    expect(whole.batches[0]).toEqual(earlier.batches[0]);
    expect(whole.batches[1]).toEqual(earlier.batches[1]);
  });

  it('skips a trip carrying non-text blocks without breaking the batch', () => {
    const blocked: TripView = { ...big(1), foldable: false };
    const trips = [big(0), blocked, ...Array.from({ length: 40 }, (_, index) => big(index + 2))];
    const plan = planHistory(trips, DEFAULT_LIMITS);
    expect(plan.batches).toHaveLength(2);
    expect(plan.batches[0]!.members).not.toContain(1);
    expect(plan.batches[0]!.members).toHaveLength(15);
    expect(plan.batches[0]!.anchorCallId).toBe('call-15');
  });

  it('reports failures one per failed call, naming the tool and its last line', () => {
    const trips = [big(0), tripOf(callView('call-a', 450, 2000, true)), ...Array.from({ length: 40 }, (_, index) => big(index + 2))];
    const plan = planHistory(trips, DEFAULT_LIMITS);
    expect(plan.batches[0]!.record).toContain('1 failed (bash: exit call-a)');
  });
});

describe('decideTrip', () => {
  it('counts what a fold removes and leaves a cheap trip alone', () => {
    expect(decideTrip(big(0), DEFAULT_LIMITS)).toMatchObject({ removableCalls: 1 });
    // Arguments under the threshold and a short result: nothing worth a record.
    const cheap = tripOf(callView('c', 10, 20));
    expect(decideTrip(cheap, DEFAULT_LIMITS).removable).toBe(0);
  });

  it('counts a dropped trip by what it costs, even when each call alone is cheap', () => {
    // 40 calls of 150-char arguments and 150-char results: no call folds anything on its own,
    // but dropping the trip saves 40 x (300 - 160) chars.
    const many = tripOf(...Array.from({ length: 40 }, (_, index) => callView(`call-${index}`, 150, 150)));
    const decision = decideTrip(many, DEFAULT_LIMITS);
    expect(decision).toMatchObject({ payloadChars: 12_000, removableCalls: 40 });
    expect(decision.removable).toBe(5_600);
    // Whether a few cheap trips pay for a record is the batch's decision, not the trip's.
    const few = tripOf(...Array.from({ length: 4 }, (_, index) => callView(`call-${index}`, 150, 150)));
    expect(decideTrip(few, DEFAULT_LIMITS)).toMatchObject({ removable: 560, removableCalls: 4 });
  });
});
