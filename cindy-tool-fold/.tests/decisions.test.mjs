// src/__tests__/harness.ts
import { describe, it as nodeIt } from "node:test";
var placeholders = (name, args) => name.replace(/%[sdifjo%]/g, () => String(args.shift()));
var it = Object.assign(nodeIt, {
  each(cases) {
    return (name, fn) => {
      for (const item of cases) {
        const args = Array.isArray(item) ? item : [item];
        nodeIt(placeholders(name, [...args]), () => fn(...args));
      }
    };
  }
});
var isObject = (value) => value !== null && typeof value === "object";
var MATCHER = Symbol("asymmetric matcher");
var isMatcher = (value) => isObject(value) && MATCHER in value;
function matches(actual, expected) {
  if (isMatcher(expected)) return expected[MATCHER].test(actual);
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((item, index) => matches(actual[index], item));
  }
  if (isObject(expected)) {
    if (!isObject(actual)) return false;
    return Object.keys(expected).every((key) => Object.prototype.hasOwnProperty.call(actual, key) && matches(actual[key], expected[key]));
  }
  return Object.is(actual, expected);
}
function deepEqual(actual, expected) {
  if (Object.is(actual, expected)) return true;
  if (isMatcher(expected)) return expected[MATCHER].test(actual);
  if (Array.isArray(actual) && Array.isArray(expected)) {
    return actual.length === expected.length && expected.every((item, index) => deepEqual(actual[index], item));
  }
  if (isObject(actual) && isObject(expected)) {
    const keys = (value) => Object.keys(value).filter((key) => value[key] !== void 0).sort();
    const left = keys(actual), right = keys(expected);
    return left.length === right.length && left.every((key, index) => key === right[index]) && left.every((key) => deepEqual(actual[key], expected[key]));
  }
  return false;
}
var print = (value) => {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};
var ExpectationError = class extends Error {
};
function expectation(actual) {
  const check = (ok, message, negated = false) => {
    if (negated ? ok : !ok) throw new ExpectationError(`expected ${print(actual)} ${negated ? "not " : ""}${message}`);
  };
  const matchers = {
    toBe: (expected, negated = false) => check(Object.is(actual, expected), `to be ${print(expected)}`, negated),
    toEqual: (expected, negated = false) => check(deepEqual(actual, expected), `to equal ${print(expected)}`, negated),
    toBeNull: (negated = false) => check(actual === null, "to be null", negated),
    toBeUndefined: (negated = false) => check(actual === void 0, "to be undefined", negated),
    toContain: (expected, negated = false) => check(
      Array.isArray(actual) ? actual.some((item) => Object.is(item, expected)) : String(actual).includes(String(expected)),
      `to contain ${print(expected)}`,
      negated
    ),
    toHaveLength: (expected, negated = false) => check(
      Array.isArray(actual) || typeof actual === "string" ? actual.length === expected : false,
      `to have length ${expected}`,
      negated
    ),
    toMatch: (expected, negated = false) => check(expected.test(String(actual)), `to match ${expected}`, negated),
    toMatchObject: (expected, negated = false) => check(matches(actual, expected), `to match ${print(expected)}`, negated),
    toBeGreaterThan: (expected, negated = false) => check(actual > expected, `to be greater than ${expected}`, negated),
    toBeLessThan: (expected, negated = false) => check(actual < expected, `to be less than ${expected}`, negated)
  };
  return {
    ...matchers,
    not: {
      toBeNull: () => matchers.toBeNull(true),
      toBeUndefined: () => matchers.toBeUndefined(true),
      toBe: (expected) => matchers.toBe(expected, true),
      toEqual: (expected) => matchers.toEqual(expected, true),
      toContain: (expected) => matchers.toContain(expected, true),
      toHaveLength: (expected) => matchers.toHaveLength(expected, true),
      toMatch: (expected) => matchers.toMatch(expected, true),
      toMatchObject: (expected) => matchers.toMatchObject(expected, true),
      toBeGreaterThan: (expected) => matchers.toBeGreaterThan(expected, true),
      toBeLessThan: (expected) => matchers.toBeLessThan(expected, true)
    }
  };
}
var expect = Object.assign(expectation, {
  stringMatching: (pattern) => ({ [MATCHER]: pattern })
});

// src/core.ts
var READ_TOOL = "cindy_toolfold_read";
var LINE_CHARS = 160;
var RECORD_ESTIMATE_CHARS = 160;
var MIN_REMOVABLE_CHARS = 80;
var FAILED_SHOWN = 3;
var DEFAULT_LIMITS = { keep: 4, minPairs: 32, minChars: 36e3, argFoldChars: 200 };
function cutBefore(text, end) {
  if (end >= text.length) return text.length;
  if (end <= 0) return 0;
  const code = text.charCodeAt(end);
  return code >= 56320 && code <= 57343 ? end - 1 : end;
}
function clipText(value, limit) {
  const text = typeof value === "string" ? value : value === void 0 || value === null ? "" : String(value);
  return text.length > limit ? text.slice(0, cutBefore(text, limit)) : text;
}
function oneLine(value, limit = LINE_CHARS) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? `${clipText(text, limit - 1)}\u2026` : text;
}
var READ_ARG_ORDER = ["token", "batch", "call_id", "at", "part", "offset", "limit"];
function readCallText(args) {
  const out = {};
  for (const name of READ_ARG_ORDER) {
    const value = args[name];
    if (value !== void 0) Object.assign(out, { [name]: value });
  }
  return `${READ_TOOL}(${JSON.stringify(out)})`;
}
function foldedArguments(id) {
  return { __folded: true, call: id };
}
function batchRecordText(input) {
  const tally = [...input.names.keys()].sort().map((name) => `${oneLine(name)} ${input.names.get(name)}`).join(", ");
  let failed = "";
  if (input.failed.length > 0) {
    const shown = input.failed.slice(0, FAILED_SHOWN).map((entry) => oneLine(entry));
    const more = input.failed.length - shown.length;
    failed = `, ${input.failed.length} failed (${shown.join("; ")}${more > 0 ? `; +${more} more` : ""})`;
  }
  const records = input.dropped === 1 ? "round-trip" : "round-trips";
  return `[folded] ${input.dropped} ${records}, ${tally}, ${input.chars} chars${failed}, read with ${readCallText({ batch: input.batchId })}`;
}
function decideTrip(trip, limits) {
  let removable = 0;
  let removableCalls = 0;
  for (const entry of trip.calls) {
    const dropArgs = limits.argFoldChars > 0 && entry.argsChars > limits.argFoldChars && entry.pointerShorter;
    const dropResult = entry.resultChars > RECORD_ESTIMATE_CHARS;
    if (dropArgs) removable += entry.argsChars;
    if (dropResult) removable += entry.resultChars;
    if (dropArgs || dropResult) removableCalls += 1;
  }
  const payloadChars = trip.calls.reduce((sum, entry) => sum + entry.argsChars + entry.resultChars, 0);
  const drop = Math.max(0, payloadChars - trip.calls.length * RECORD_ESTIMATE_CHARS);
  if (drop > removable) removable = drop;
  if (drop >= MIN_REMOVABLE_CHARS) removableCalls = trip.calls.length;
  return { payloadChars, removable, removableCalls };
}
function foldsArguments(call, limits) {
  return limits.argFoldChars > 0 && call.argsChars > limits.argFoldChars && call.pointerShorter;
}
function planHistory(trips, limits = DEFAULT_LIMITS) {
  const decisions = trips.map((trip) => decideTrip(trip, limits));
  const batches = [];
  let members = [];
  let calls = 0;
  let chars = 0;
  let next = 0;
  const close = () => {
    const anchor = members[members.length - 1];
    const trip = trips[anchor];
    const names = /* @__PURE__ */ new Map();
    const failed = [];
    let payloadChars = 0;
    for (const index of members) {
      for (const call of trips[index].calls) {
        names.set(call.name, (names.get(call.name) ?? 0) + 1);
        if (call.isError) failed.push(call.name + (call.tail ? `: ${call.tail}` : ""));
      }
      payloadChars += decisions[index].payloadChars;
    }
    const batchId = `r${batches.length + 1}`;
    const anchorCall = trip.calls.find((call) => call.id === trip.lastResultCallId) ?? null;
    batches.push({
      batchId,
      members,
      anchor,
      anchorCallId: anchorCall ? anchorCall.id : null,
      foldAnchorArgs: anchorCall !== null && foldsArguments(anchorCall, limits),
      record: batchRecordText({ dropped: members.length, names, chars: payloadChars, failed, batchId })
    });
    members = [];
    calls = 0;
    chars = 0;
  };
  let boundary = 0;
  let windowCalls = 0;
  for (let newest = 0; newest < trips.length; newest += 1) {
    windowCalls += trips[newest].calls.length;
    while (boundary < trips.length && windowCalls - trips[boundary].calls.length >= limits.keep) {
      windowCalls -= trips[boundary].calls.length;
      boundary += 1;
    }
    for (; next < boundary; next += 1) {
      const trip = trips[next];
      if (!trip.foldable || decisions[next].removable < MIN_REMOVABLE_CHARS) continue;
      members.push(next);
      calls += decisions[next].removableCalls;
      chars += decisions[next].removable;
    }
    if (calls >= limits.minPairs || chars >= limits.minChars) close();
  }
  return { boundary, batches };
}

// src/__tests__/decisions.test.ts
function callView(id, argsChars, resultChars, isError = false) {
  return {
    id,
    name: "bash",
    argsChars,
    pointerShorter: JSON.stringify(foldedArguments(id)).length < argsChars,
    resultChars,
    isError,
    tail: isError ? `exit ${id}` : void 0
  };
}
function tripOf(...calls) {
  return { calls, foldable: true, lastResultCallId: calls.at(-1).id };
}
var big = (index) => tripOf(callView(`call-${index}`, 450, 2e3));
describe("planHistory", () => {
  it("keeps the newest trips verbatim and folds the rest in order", () => {
    const trips = Array.from({ length: 40 }, (_, index) => big(index));
    const plan = planHistory(trips, DEFAULT_LIMITS);
    expect(plan.boundary).toBe(36);
    expect(plan.batches.every((batch) => batch.members.every((member) => member < 36))).toBe(true);
    expect(plan.batches.map((batch) => batch.batchId)).toEqual(["r1", "r2"]);
    const [first, second] = plan.batches;
    expect(first.members).toEqual(Array.from({ length: 15 }, (_, index) => index));
    expect(first.anchor).toBe(14);
    expect(first.anchorCallId).toBe("call-14");
    expect(first.record).toBe(
      batchRecordText({ dropped: 15, names: /* @__PURE__ */ new Map([["bash", 15]]), chars: 15 * 2450, failed: [], batchId: "r1" })
    );
    expect(second.members[0]).toBe(15);
    expect(second.anchorCallId).toBe("call-29");
  });
  it("folds nothing before both gates are met", () => {
    expect(planHistory(Array.from({ length: 10 }, (_, index) => big(index)), DEFAULT_LIMITS).batches).toEqual([]);
    expect(planHistory(Array.from({ length: 6 }, (_, index) => big(index)), DEFAULT_LIMITS).batches).toEqual([]);
  });
  it("derives batch ids from the history alone, so a prefix always plans the same", () => {
    const trips = Array.from({ length: 80 }, (_, index) => big(index));
    const whole = planHistory(trips, DEFAULT_LIMITS);
    const earlier = planHistory(trips.slice(0, 40), DEFAULT_LIMITS);
    expect(earlier.batches.map((batch) => batch.batchId)).toEqual(["r1", "r2"]);
    expect(whole.batches.map((batch) => batch.batchId)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    expect(whole.batches[0]).toEqual(earlier.batches[0]);
    expect(whole.batches[1]).toEqual(earlier.batches[1]);
  });
  it("skips a trip carrying non-text blocks without breaking the batch", () => {
    const blocked = { ...big(1), foldable: false };
    const trips = [big(0), blocked, ...Array.from({ length: 40 }, (_, index) => big(index + 2))];
    const plan = planHistory(trips, DEFAULT_LIMITS);
    expect(plan.batches).toHaveLength(2);
    expect(plan.batches[0].members).not.toContain(1);
    expect(plan.batches[0].members).toHaveLength(15);
    expect(plan.batches[0].anchorCallId).toBe("call-15");
  });
  it("reports failures one per failed call, naming the tool and its last line", () => {
    const trips = [big(0), tripOf(callView("call-a", 450, 2e3, true)), ...Array.from({ length: 40 }, (_, index) => big(index + 2))];
    const plan = planHistory(trips, DEFAULT_LIMITS);
    expect(plan.batches[0].record).toContain("1 failed (bash: exit call-a)");
  });
});
describe("decideTrip", () => {
  it("counts what a fold removes and leaves a cheap trip alone", () => {
    expect(decideTrip(big(0), DEFAULT_LIMITS)).toMatchObject({ removableCalls: 1 });
    const cheap = tripOf(callView("c", 10, 20));
    expect(decideTrip(cheap, DEFAULT_LIMITS).removable).toBe(0);
  });
  it("counts a dropped trip by what it costs, even when each call alone is cheap", () => {
    const many = tripOf(...Array.from({ length: 40 }, (_, index) => callView(`call-${index}`, 150, 150)));
    const decision = decideTrip(many, DEFAULT_LIMITS);
    expect(decision).toMatchObject({ payloadChars: 12e3, removableCalls: 40 });
    expect(decision.removable).toBe(5600);
    const few = tripOf(...Array.from({ length: 4 }, (_, index) => callView(`call-${index}`, 150, 150)));
    expect(decideTrip(few, DEFAULT_LIMITS)).toMatchObject({ removable: 560, removableCalls: 4 });
  });
});
