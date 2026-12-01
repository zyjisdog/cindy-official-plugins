// Test harness for the kernel's unit tests under `node --test`.
// The case files were written against vitest's `describe / it / expect`; this
// module supplies the same three names so the bodies stay unchanged.
import { describe, it as nodeIt } from 'node:test';

// `it.each` only reached `node:test` after the versions this repository runs
// on, so it is supplied here with vitest's two habits: an array item spreads
// into the case's arguments and `%s`-style placeholders take them in order.
const placeholders = (name: string, args: unknown[]): string =>
  name.replace(/%[sdifjo%]/g, () => String(args.shift()));
export const it = Object.assign(nodeIt, {
  each(cases: readonly unknown[]) {
    return (name: string, fn: (...args: never[]) => unknown) => {
      for (const item of cases) {
        const args = (Array.isArray(item) ? item : [item]) as unknown[];
        nodeIt(placeholders(name, [...args]), () => fn(...(args as never[])));
      }
    };
  },
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

const MATCHER = Symbol('asymmetric matcher');
const isMatcher = (value: unknown): value is Record<symbol, RegExp> =>
  isObject(value) && MATCHER in value;

function matches(actual: unknown, expected: unknown): boolean {
  if (isMatcher(expected)) return expected[MATCHER].test(actual as string);
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length &&
      expected.every((item, index) => matches(actual[index], item));
  }
  if (isObject(expected)) {
    if (!isObject(actual)) return false;
    return Object.keys(expected).every(key =>
      Object.prototype.hasOwnProperty.call(actual, key) && matches(actual[key], expected[key]));
  }
  return Object.is(actual, expected);
}

// vitest's `toEqual` treats a missing property and an `undefined` one alike.
function deepEqual(actual: unknown, expected: unknown): boolean {
  if (Object.is(actual, expected)) return true;
  if (isMatcher(expected)) return expected[MATCHER].test(actual as string);
  if (Array.isArray(actual) && Array.isArray(expected)) {
    return actual.length === expected.length && expected.every((item, index) => deepEqual(actual[index], item));
  }
  if (isObject(actual) && isObject(expected)) {
    const keys = (value: Record<string, unknown>) =>
      Object.keys(value).filter(key => value[key] !== undefined).sort();
    const left = keys(actual), right = keys(expected);
    return left.length === right.length && left.every((key, index) => key === right[index]) &&
      left.every(key => deepEqual(actual[key], expected[key]));
  }
  return false;
}

const print = (value: unknown): string => {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
};

class ExpectationError extends Error {}

function expectation(actual: unknown) {
  const check = (ok: boolean, message: string, negated = false) => {
    if (negated ? ok : !ok) throw new ExpectationError(`expected ${print(actual)} ${negated ? 'not ' : ''}${message}`);
  };
  const matchers = {
    toBe: (expected: unknown, negated = false) =>
      check(Object.is(actual, expected), `to be ${print(expected)}`, negated),
    toEqual: (expected: unknown, negated = false) =>
      check(deepEqual(actual, expected), `to equal ${print(expected)}`, negated),
    toBeNull: (negated = false) => check(actual === null, 'to be null', negated),
    toBeUndefined: (negated = false) => check(actual === undefined, 'to be undefined', negated),
    toContain: (expected: unknown, negated = false) =>
      check(Array.isArray(actual) ? actual.some(item => Object.is(item, expected)) : String(actual).includes(String(expected)),
        `to contain ${print(expected)}`, negated),
    toHaveLength: (expected: number, negated = false) =>
      check(Array.isArray(actual) || typeof actual === 'string' ? actual.length === expected : false,
        `to have length ${expected}`, negated),
    toMatch: (expected: RegExp, negated = false) =>
      check(expected.test(String(actual)), `to match ${expected}`, negated),
    toMatchObject: (expected: unknown, negated = false) =>
      check(matches(actual, expected), `to match ${print(expected)}`, negated),
    toBeGreaterThan: (expected: number, negated = false) =>
      check((actual as number) > expected, `to be greater than ${expected}`, negated),
    toBeLessThan: (expected: number, negated = false) =>
      check((actual as number) < expected, `to be less than ${expected}`, negated),
  };
  return {
    ...matchers,
    not: {
      toBeNull: () => matchers.toBeNull(true),
      toBeUndefined: () => matchers.toBeUndefined(true),
      toBe: (expected: unknown) => matchers.toBe(expected, true),
      toEqual: (expected: unknown) => matchers.toEqual(expected, true),
      toContain: (expected: unknown) => matchers.toContain(expected, true),
      toHaveLength: (expected: number) => matchers.toHaveLength(expected, true),
      toMatch: (expected: RegExp) => matchers.toMatch(expected, true),
      toMatchObject: (expected: unknown) => matchers.toMatchObject(expected, true),
      toBeGreaterThan: (expected: number) => matchers.toBeGreaterThan(expected, true),
      toBeLessThan: (expected: number) => matchers.toBeLessThan(expected, true),
    },
  };
}

export const expect = Object.assign(expectation, {
  stringMatching: (pattern: RegExp): unknown => ({ [MATCHER]: pattern }),
});

export { describe };
