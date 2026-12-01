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
var RECORD_PREFIX = "[folded] ";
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
function pointerShorter(id, argsChars) {
  return JSON.stringify(foldedArguments(id)).length < argsChars;
}
function batchRecordText(input) {
  const tally2 = [...input.names.keys()].sort().map((name) => `${oneLine(name)} ${input.names.get(name)}`).join(", ");
  let failed = "";
  if (input.failed.length > 0) {
    const shown = input.failed.slice(0, FAILED_SHOWN).map((entry) => oneLine(entry));
    const more = input.failed.length - shown.length;
    failed = `, ${input.failed.length} failed (${shown.join("; ")}${more > 0 ? `; +${more} more` : ""})`;
  }
  const records = input.dropped === 1 ? "round-trip" : "round-trips";
  return `[folded] ${input.dropped} ${records}, ${tally2}, ${input.chars} chars${failed}, read with ${readCallText({ batch: input.batchId })}`;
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

// src/__tests__/core.test.ts
var tally = (names) => {
  const counts = /* @__PURE__ */ new Map();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
};
describe("text the model has already learned", () => {
  it("keeps the read tool, the pointer and the read call as first shipped", () => {
    expect(READ_TOOL).toBe("cindy_toolfold_read");
    expect(foldedArguments("call-7")).toEqual({ __folded: true, call: "call-7" });
    expect(readCallText({ call_id: "call-7" })).toBe('cindy_toolfold_read({"call_id":"call-7"})');
    expect(readCallText({ batch: "r12" })).toBe('cindy_toolfold_read({"batch":"r12"})');
  });
  it("replaces arguments only when the pointer is shorter", () => {
    expect(pointerShorter("call-7", 400)).toBe(true);
    expect(pointerShorter("x".repeat(300), 40)).toBe(false);
    const id = "call-7";
    expect(pointerShorter(id, JSON.stringify(foldedArguments(id)).length)).toBe(false);
  });
  it("writes the batch record in the shape sessions have been reading", () => {
    expect(
      batchRecordText({
        dropped: 5,
        names: tally(["read", "bash", "read", "bash", "read"]),
        chars: 20956,
        failed: ["bash: exit code 1"],
        batchId: "r1"
      })
    ).toBe('[folded] 5 round-trips, bash 2, read 3, 20956 chars, 1 failed (bash: exit code 1), read with cindy_toolfold_read({"batch":"r1"})');
    expect(batchRecordText({ dropped: 1, names: tally(["read"]), chars: 300, failed: [], batchId: "r3" })).toBe(
      '[folded] 1 round-trip, read 1, 300 chars, read with cindy_toolfold_read({"batch":"r3"})'
    );
  });
  it("names at most the first failures and counts the rest", () => {
    const failed = ["bash: a", "bash: b", "bash: c", "bash: d"];
    const text = batchRecordText({ dropped: 4, names: tally(["bash"]), chars: 1, failed, batchId: "r1" });
    expect(text).toContain(`4 failed (bash: a; bash: b; bash: c; +${failed.length - FAILED_SHOWN} more)`);
    expect(text.startsWith(RECORD_PREFIX)).toBe(true);
  });
});
describe("byte safety", () => {
  const emoji = "a\u{1F600}b";
  it("never cuts inside a surrogate pair", () => {
    expect(cutBefore(emoji, 2)).toBe(1);
    expect(cutBefore(emoji, 3)).toBe(3);
    expect(clipText(emoji, 3)).toBe("a\u{1F600}");
  });
  it("leaves short and non-string values alone", () => {
    expect(clipText("abc", 10)).toBe("abc");
    expect(clipText(void 0, 5)).toBe("");
    expect(clipText(42, 5)).toBe("42");
  });
  it("flattens a value to one bounded line", () => {
    expect(oneLine("  a \n b ")).toBe("a b");
    expect(oneLine("x".repeat(400))).toBe("x".repeat(LINE_CHARS - 1) + "\u2026");
    expect(oneLine({ nope: true, tail: "exit 7" }, 30)).toBe("");
    expect(oneLine("  a \n b ", 2)).toBe("a\u2026");
    expect(oneLine(void 0)).toBe("");
  });
});
describe("limits", () => {
  const trip = (index) => {
    const id = `call-${index}`;
    return {
      calls: [{ id, name: "bash", argsChars: 450, pointerShorter: pointerShorter(id, 450), resultChars: 2e3, isError: false, tail: "" }],
      foldable: true,
      lastResultCallId: id
    };
  };
  it("folds whole trips once both gates are met, never the newest calls", () => {
    const trips = Array.from({ length: 40 }, (_, index) => trip(index));
    expect(planHistory(trips.slice(0, 10), DEFAULT_LIMITS).batches).toEqual([]);
    const plan = planHistory(trips, DEFAULT_LIMITS);
    expect(plan.boundary).toBe(36);
    expect(plan.batches.map((batch) => [batch.batchId, batch.anchor, batch.members.length])).toEqual([
      ["r1", 14, 15],
      ["r2", 29, 15]
    ]);
    expect(plan.batches[0]).toMatchObject({ anchorCallId: "call-14", foldAnchorArgs: true });
  });
});
