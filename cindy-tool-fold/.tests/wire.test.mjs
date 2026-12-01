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
function lastLine(text) {
  let end = text.length;
  while (end > 0) {
    const start = text.lastIndexOf("\n", end - 1) + 1;
    const line = oneLine(text.slice(start, cutBefore(text, end)));
    if (line) return line;
    end = start - 1;
  }
  return "";
}
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (block && block.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n");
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
function planHistory(trips2, limits = DEFAULT_LIMITS) {
  const decisions = trips2.map((trip) => decideTrip(trip, limits));
  const batches = [];
  let members = [];
  let calls = 0;
  let chars = 0;
  let next = 0;
  const close = () => {
    const anchor = members[members.length - 1];
    const trip = trips2[anchor];
    const names = /* @__PURE__ */ new Map();
    const failed = [];
    let payloadChars = 0;
    for (const index of members) {
      for (const call of trips2[index].calls) {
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
  for (let newest = 0; newest < trips2.length; newest += 1) {
    windowCalls += trips2[newest].calls.length;
    while (boundary < trips2.length && windowCalls - trips2[boundary].calls.length >= limits.keep) {
      windowCalls -= trips2[boundary].calls.length;
      boundary += 1;
    }
    for (; next < boundary; next += 1) {
      const trip = trips2[next];
      if (!trip.foldable || decisions[next].removable < MIN_REMOVABLE_CHARS) continue;
      members.push(next);
      calls += decisions[next].removableCalls;
      chars += decisions[next].removable;
    }
    if (calls >= limits.minPairs || chars >= limits.minChars) close();
  }
  return { boundary, batches };
}

// src/wire.ts
var LIST_KEY = { anthropic: "messages", responses: "input", chat: "messages", gemini: "contents" };
var isObject2 = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var RETAINED_RE = /^__cindy_retained__:(.+)$/;
function stringChars(text, sizes) {
  const token = RETAINED_RE.exec(text)?.[1];
  return token === void 0 ? text.length : sizes.get(token) ?? text.length;
}
function textChars(value, sizes) {
  if (typeof value === "string") return stringChars(value, sizes);
  if (!Array.isArray(value)) return 0;
  let chars = 0;
  for (const block of value) {
    if (!isObject2(block)) continue;
    if (typeof block.text === "string") chars += stringChars(block.text, sizes);
    else if (typeof block.content === "string") chars += stringChars(block.content, sizes);
  }
  return chars;
}
function jsonChars(value, sizes) {
  if (typeof value === "string") return stringChars(value, sizes) + 2;
  if (typeof value === "number" || typeof value === "boolean") return String(value).length;
  if (value === null || value === void 0) return 4;
  if (Array.isArray(value)) {
    return value.reduce((sum, item) => sum + jsonChars(item, sizes), 2) + Math.max(0, value.length - 1);
  }
  const entries = Object.entries(value);
  return entries.reduce((sum, [key, item]) => sum + key.length + 3 + jsonChars(item, sizes), 2) + Math.max(0, entries.length - 1);
}
function bodyText(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  let text = "";
  for (const block of value) {
    if (!isObject2(block)) continue;
    if (typeof block.text === "string") text += block.text;
    else if (typeof block.content === "string") text += block.content;
  }
  return text;
}
function resultBlocksAreText(value) {
  if (typeof value === "string") return true;
  if (!Array.isArray(value)) return false;
  return value.every((block) => isObject2(block) && (typeof block.text === "string" || typeof block.content === "string"));
}
function detectFormat(request) {
  if (Array.isArray(request.contents)) return "gemini";
  if (Array.isArray(request.input)) return "responses";
  if (!Array.isArray(request.messages)) return null;
  const isChat = request.messages.some(
    (message) => isObject2(message) && (message.role === "tool" || Array.isArray(message.tool_calls))
  );
  return isChat ? "chat" : "anthropic";
}
function anthropicSites(request) {
  const sites = /* @__PURE__ */ new Map();
  const messages = Array.isArray(request.messages) ? request.messages : [];
  for (let msg = 0; msg < messages.length; msg += 1) {
    const message = messages[msg];
    if (!isObject2(message) || !Array.isArray(message.content)) continue;
    for (let block = 0; block < message.content.length; block += 1) {
      const item = message.content[block];
      if (!isObject2(item)) continue;
      if (item.type === "tool_use" && typeof item.id === "string") {
        if (!sites.has(item.id)) sites.set(item.id, { call: { msg, block } });
        else sites.get(item.id).call = { msg, block };
      } else if (item.type === "tool_result" && typeof item.tool_use_id === "string") {
        const site = sites.get(item.tool_use_id) ?? { call: { msg: -1, block: -1 } };
        site.result = { msg, block };
        sites.set(item.tool_use_id, site);
      }
    }
  }
  return sites;
}
function responsesSites(request) {
  const sites = /* @__PURE__ */ new Map();
  const items = Array.isArray(request.input) ? request.input : [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!isObject2(item)) continue;
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      if (typeof item.call_id !== "string") continue;
      const site = sites.get(item.call_id) ?? { call: index };
      site.call = index;
      sites.set(item.call_id, site);
    } else if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
      if (typeof item.call_id !== "string") continue;
      const site = sites.get(item.call_id) ?? { call: -1 };
      site.result = index;
      sites.set(item.call_id, site);
    }
  }
  return sites;
}
function anthropicTrips(request, sizes) {
  const trips2 = [];
  for (const [callId, site] of anthropicSites(request)) {
    const message = request.messages[site.call.msg];
    const call = isObject2(message) && Array.isArray(message.content) ? message.content[site.call.block] : null;
    if (!isObject2(call) || site.call.msg < 0) continue;
    const resultMessage = site.result ? request.messages[site.result.msg] : null;
    const result = site.result && isObject2(resultMessage) && Array.isArray(resultMessage.content) ? resultMessage.content[site.result.block] : null;
    const argsChars = typeof call.input === "undefined" ? 0 : jsonChars(call.input, sizes);
    trips2.push({
      callId,
      name: typeof call.name === "string" ? call.name : "",
      argsChars,
      resultChars: isObject2(result) ? textChars(result.content, sizes) : 0,
      isError: isObject2(result) && result.is_error === true,
      tail: isObject2(result) && result.is_error === true ? lastLine(textOf(result.content)) : "",
      turn: site.call.msg,
      complete: !!result,
      textOnly: isObject2(result) ? resultBlocksAreText(result.content) : true
    });
  }
  return trips2;
}
function responsesTrips(request, sizes) {
  const trips2 = [];
  const items = Array.isArray(request.input) ? request.input : [];
  let turn = -1;
  const turnOf = /* @__PURE__ */ new Map();
  const isCall = (item) => isObject2(item) && (item.type === "function_call" || item.type === "custom_tool_call");
  for (let index = 0; index < items.length; index += 1) {
    if (!isCall(items[index])) continue;
    if (!isCall(items[index - 1])) turn = index;
    turnOf.set(index, turn);
  }
  for (const [callId, site] of responsesSites(request)) {
    const call = isObject2(items[site.call]) ? items[site.call] : null;
    if (!call || site.call < 0) continue;
    const result = site.result !== void 0 && isObject2(items[site.result]) ? items[site.result] : null;
    const rawArgs = typeof call.arguments === "string" ? call.arguments : typeof call.input === "string" ? call.input : "";
    trips2.push({
      callId,
      name: typeof call.name === "string" ? call.name : "",
      argsChars: stringChars(rawArgs, sizes),
      resultChars: typeof result?.output === "string" ? stringChars(result.output, sizes) : 0,
      isError: false,
      tail: "",
      turn: turnOf.get(site.call) ?? 0,
      complete: !!result,
      textOnly: result ? typeof result.output === "string" : true
    });
  }
  return trips2;
}
function chatSites(request) {
  const sites = /* @__PURE__ */ new Map();
  const messages = Array.isArray(request.messages) ? request.messages : [];
  for (let msg = 0; msg < messages.length; msg += 1) {
    const message = messages[msg];
    if (!isObject2(message)) continue;
    if (Array.isArray(message.tool_calls)) {
      for (let slot = 0; slot < message.tool_calls.length; slot += 1) {
        const call = message.tool_calls[slot];
        if (isObject2(call) && typeof call.id === "string") sites.set(call.id, { msg, slot });
      }
    }
    if (message.role === "tool" && typeof message.tool_call_id === "string") {
      const site = sites.get(message.tool_call_id) ?? { msg: -1, slot: -1 };
      site.result = msg;
      sites.set(message.tool_call_id, site);
    }
  }
  return sites;
}
function chatTrips(request, sizes) {
  const trips2 = [];
  const messages = request.messages;
  for (const [callId, site] of chatSites(request)) {
    if (site.msg < 0) continue;
    const owner = messages[site.msg];
    if (!isObject2(owner) || !Array.isArray(owner.tool_calls)) continue;
    const call = owner.tool_calls[site.slot];
    if (!isObject2(call)) continue;
    const fn = isObject2(call.function) ? call.function : {};
    const result = site.result === void 0 ? null : messages[site.result];
    const body = isObject2(result) ? bodyText(result.content) : "";
    trips2.push({
      callId,
      name: typeof fn.name === "string" ? fn.name : "",
      argsChars: typeof fn.arguments === "string" ? fn.arguments.length : 0,
      resultChars: stringChars(body, sizes),
      isError: false,
      tail: "",
      turn: site.msg,
      complete: !!result,
      textOnly: isObject2(result) ? resultBlocksAreText(result.content) : true
    });
  }
  return trips2;
}
function geminiSites(request) {
  const sites = /* @__PURE__ */ new Map();
  const contents = Array.isArray(request.contents) ? request.contents : [];
  for (let msg = 0; msg < contents.length; msg += 1) {
    const content = contents[msg];
    if (!isObject2(content) || !Array.isArray(content.parts)) continue;
    for (let part = 0; part < content.parts.length; part += 1) {
      const item = content.parts[part];
      if (!isObject2(item)) continue;
      const call = isObject2(item.functionCall) ? item.functionCall : null;
      const result = isObject2(item.functionResponse) ? item.functionResponse : null;
      const id = typeof call?.id === "string" ? call.id : typeof result?.id === "string" ? result.id : null;
      if (!id) continue;
      const site = sites.get(id) ?? { msg: -1, part: -1 };
      if (call) {
        site.msg = msg;
        site.part = part;
      }
      if (result) site.result = { msg, part };
      sites.set(id, site);
    }
  }
  return sites;
}
function geminiTrips(request, sizes) {
  const trips2 = [];
  const contents = request.contents;
  for (const [callId, site] of geminiSites(request)) {
    if (site.msg < 0) continue;
    const owner = contents[site.msg];
    if (!isObject2(owner) || !Array.isArray(owner.parts)) continue;
    const call = owner.parts[site.part];
    if (!isObject2(call) || !isObject2(call.functionCall)) continue;
    const fn = call.functionCall;
    let body = "";
    let textOnly = true;
    if (site.result) {
      const resultOwner = contents[site.result.msg];
      const part = isObject2(resultOwner) && Array.isArray(resultOwner.parts) ? resultOwner.parts[site.result.part] : null;
      const response = isObject2(part) && isObject2(part.functionResponse) ? part.functionResponse.response : null;
      body = textBodyOf(response);
      textOnly = !hasInlineData(response);
    }
    trips2.push({
      callId,
      name: typeof fn.name === "string" ? fn.name : "",
      argsChars: typeof fn.args === "undefined" ? 0 : jsonChars(fn.args, sizes),
      resultChars: stringChars(body, sizes),
      isError: false,
      tail: "",
      turn: site.msg,
      complete: !!site.result,
      textOnly
    });
  }
  return trips2;
}
function hasInlineData(value, depth = 0) {
  if (!isObject2(value) || depth > 8) return false;
  if ("inlineData" in value || "fileData" in value || "blob" in value) return true;
  for (const inner of Object.values(value)) {
    if (Array.isArray(inner)) {
      if (inner.some((item) => hasInlineData(item, depth + 1))) return true;
    } else if (hasInlineData(inner, depth + 1)) return true;
  }
  return false;
}
function textBodyOf(response) {
  if (typeof response === "string") return response;
  if (!isObject2(response)) return "";
  if (typeof response.output === "string") return response.output;
  if (typeof response.content === "string") return response.content;
  return Array.isArray(response.parts) ? bodyText(response.parts) : "";
}
function listTrips(request, sizes = /* @__PURE__ */ new Map()) {
  const format = detectFormat(request);
  if (format === "anthropic") return anthropicTrips(request, sizes);
  if (format === "responses") return responsesTrips(request, sizes);
  if (format === "chat") return chatTrips(request, sizes);
  if (format === "gemini") return geminiTrips(request, sizes);
  return [];
}
function foldTrips(request, plan) {
  const format = detectFormat(request);
  if (!format) return structuredClone(request);
  const copy = structuredClone(request);
  const original = [...copy[LIST_KEY[format]] ?? []];
  FOLDERS[format](copy, plan);
  mergeAcrossGaps(copy, format, original);
  return copy;
}
var FOLDERS = {
  anthropic: foldAnthropic,
  responses: foldResponses,
  chat: foldChat,
  gemini: foldGemini
};
function foldAnthropic(request, plan) {
  const sites = anthropicSites(request);
  const drop = new Set(plan.drop);
  const record = new Map(plan.record.map((entry) => [entry.callId, entry.text]));
  const messages = request.messages;
  const removals = /* @__PURE__ */ new Map();
  const dropBlock = (msg, block) => {
    if (msg < 0) return;
    const set = removals.get(msg) ?? /* @__PURE__ */ new Set();
    set.add(block);
    removals.set(msg, set);
  };
  for (const callId of drop) {
    const site = sites.get(callId);
    if (!site || !site.result) continue;
    dropBlock(site.call.msg, site.call.block);
    dropBlock(site.result.msg, site.result.block);
    dropReasoning(messages[site.call.msg], "content", isAnthropicReasoning, (block) => dropBlock(site.call.msg, block));
  }
  for (const [callId, text] of record) {
    const site = sites.get(callId);
    if (!site || !site.result) continue;
    const message = messages[site.result.msg];
    if (!isObject2(message) || !Array.isArray(message.content)) continue;
    const block = message.content[site.result.block];
    if (!isObject2(block)) continue;
    block.content = [{ type: "text", text }];
  }
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site || site.call.msg < 0) continue;
    const message = messages[site.call.msg];
    if (!isObject2(message) || !Array.isArray(message.content)) continue;
    const block = message.content[site.call.block];
    if (isObject2(block)) block.input = foldedArguments(callId);
  }
  for (const [msg, blocks] of removals) {
    const message = messages[msg];
    if (!isObject2(message) || !Array.isArray(message.content)) continue;
    const content = message.content;
    message.content = content.filter((_, index) => !blocks.has(index));
  }
  request.messages = messages.filter((message) => isObject2(message) && (!Array.isArray(message.content) || message.content.length > 0));
  return request;
}
function foldResponses(request, plan) {
  const sites = responsesSites(request);
  const drop = new Set(plan.drop);
  const record = new Map(plan.record.map((entry) => [entry.callId, entry.text]));
  const items = request.input;
  const removed = /* @__PURE__ */ new Set();
  for (const callId of drop) {
    const site = sites.get(callId);
    if (!site || site.result === void 0) continue;
    removed.add(site.call);
    removed.add(site.result);
    let before = site.call - 1;
    while (before >= 0) {
      const previous = items[before];
      if (!isObject2(previous) || previous.type !== "reasoning") break;
      removed.add(before);
      before -= 1;
    }
  }
  for (const [callId, text] of record) {
    const site = sites.get(callId);
    if (!site || site.result === void 0) continue;
    const item = items[site.result];
    if (!isObject2(item)) continue;
    item.output = text;
  }
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site) continue;
    const item = items[site.call];
    if (isObject2(item)) item.arguments = JSON.stringify(foldedArguments(callId));
  }
  request.input = items.filter((_, index) => !removed.has(index));
  return request;
}
function foldChat(request, plan) {
  const sites = chatSites(request);
  const messages = request.messages;
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site || site.msg < 0) continue;
    const owner = messages[site.msg];
    const call = isObject2(owner) && Array.isArray(owner.tool_calls) ? owner.tool_calls[site.slot] : void 0;
    const fn = isObject2(call) ? call.function : void 0;
    if (isObject2(fn)) fn.arguments = JSON.stringify(foldedArguments(callId));
  }
  const removed = /* @__PURE__ */ new Set();
  for (const callId of plan.drop) {
    const site = sites.get(callId);
    if (!site || site.result === void 0 || site.msg < 0) continue;
    removed.add(site.result);
    const owner = messages[site.msg];
    if (isObject2(owner) && Array.isArray(owner.tool_calls)) {
      owner.tool_calls = owner.tool_calls.filter((_, index) => index !== site.slot);
    }
  }
  for (const entry of plan.record) {
    const site = sites.get(entry.callId);
    if (!site || site.result === void 0) continue;
    const item = messages[site.result];
    if (isObject2(item)) item.content = entry.text;
  }
  request.messages = messages.filter((_, index) => !removed.has(index));
  return request;
}
function foldGemini(request, plan) {
  const sites = geminiSites(request);
  const contents = request.contents;
  const removals = /* @__PURE__ */ new Map();
  const dropPart = (msg, part) => {
    const set = removals.get(msg) ?? /* @__PURE__ */ new Set();
    set.add(part);
    removals.set(msg, set);
  };
  for (const callId of plan.drop) {
    const site = sites.get(callId);
    if (!site || !site.result) continue;
    dropPart(site.msg, site.part);
    dropPart(site.result.msg, site.result.part);
    dropReasoning(contents[site.msg], "parts", isGeminiThought, (part) => dropPart(site.msg, part));
  }
  for (const entry of plan.record) {
    const site = sites.get(entry.callId);
    if (!site || !site.result) continue;
    const owner = contents[site.result.msg];
    if (!isObject2(owner) || !Array.isArray(owner.parts)) continue;
    const part = owner.parts[site.result.part];
    if (!isObject2(part) || !isObject2(part.functionResponse)) continue;
    part.functionResponse.response = { output: entry.text };
  }
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site) continue;
    const owner = contents[site.msg];
    const part = isObject2(owner) && Array.isArray(owner.parts) ? owner.parts[site.part] : void 0;
    const fn = isObject2(part) ? part.functionCall : void 0;
    if (isObject2(fn)) fn.args = foldedArguments(callId);
  }
  for (const [msg, parts] of removals) {
    const owner = contents[msg];
    if (!isObject2(owner) || !Array.isArray(owner.parts)) continue;
    owner.parts = owner.parts.filter((_, index) => !parts.has(index));
  }
  request.contents = contents.filter((owner) => isObject2(owner) && (!Array.isArray(owner.parts) || owner.parts.length > 0));
  return request;
}
function dropReasoning(owner, list, isReason, drop) {
  if (!isObject2(owner) || !Array.isArray(owner[list])) return;
  owner[list].forEach((block, index) => {
    if (isReason(block)) drop(index);
  });
}
var isAnthropicReasoning = (block) => isObject2(block) && (block.type === "thinking" || block.type === "redacted_thinking");
var isGeminiThought = (part) => isObject2(part) && part.thought === true;
function mergeAcrossGaps(request, format, original) {
  const list = request[LIST_KEY[format]];
  if (!Array.isArray(list)) return;
  const kept = new Set(list);
  const out = [];
  let gap = false;
  for (const raw of original) {
    if (!kept.has(raw)) {
      gap = true;
      continue;
    }
    const prev = out[out.length - 1];
    const same = gap && isObject2(prev) && isObject2(raw) && raw.role === prev.role && raw.role !== "system" && (format !== "responses" || raw.type === "message" && prev.type === "message");
    gap = false;
    if (!same) {
      if (isObject2(raw)) out.push(raw);
      continue;
    }
    const item = raw;
    if (format === "gemini") {
      prev.parts = [...prev.parts ?? [], ...item.parts ?? []];
    } else if (format === "chat") {
      const blocks = (message) => typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : [];
      prev.content = [...blocks(prev), ...blocks(item)];
      prev.tool_calls = [...prev.tool_calls ?? [], ...item.tool_calls ?? []];
    } else {
      prev.content = [...prev.content ?? [], ...item.content ?? []];
    }
  }
  request[LIST_KEY[format]] = out;
}

// src/planner.ts
function tripViews(calls) {
  const trips2 = [];
  let turn = -1;
  for (const call of calls) {
    if (call.turn !== turn || trips2.length === 0) {
      turn = call.turn;
      trips2.push({ calls: [], foldable: true, lastResultCallId: null });
    }
    const trip = trips2[trips2.length - 1];
    trip.calls.push({
      id: call.callId,
      name: call.name,
      argsChars: call.argsChars,
      pointerShorter: pointerShorter(call.callId, call.argsChars),
      resultChars: call.resultChars,
      isError: call.isError,
      tail: call.tail
    });
    trip.lastResultCallId = call.callId;
    trip.foldable = trip.foldable && call.complete && call.textOnly;
  }
  return trips2;
}
function wirePlan(trips2, plan) {
  const drop = [];
  const record = [];
  const pointers = [];
  for (const batch of plan.batches) {
    for (const index of batch.members) {
      const trip = trips2[index];
      if (!trip) continue;
      for (const call of trip.calls) {
        const anchor = index === batch.anchor && call.id === batch.anchorCallId;
        if (!anchor) {
          drop.push(call.id);
        } else {
          record.push({ callId: call.id, text: batch.record });
          if (batch.foldAnchorArgs) pointers.push(call.id);
        }
      }
    }
  }
  return { drop, record, pointers };
}
function sizesFrom(retained) {
  const sizes = /* @__PURE__ */ new Map();
  if (!Array.isArray(retained)) return sizes;
  for (const item of retained) {
    if (item && typeof item.token === "string" && typeof item.chars === "number") sizes.set(item.token, item.chars);
  }
  return sizes;
}
function planFold(request, sizes = /* @__PURE__ */ new Map(), limits = DEFAULT_LIMITS) {
  const trips2 = tripViews(listTrips(request, sizes));
  const plan = planHistory(trips2, limits);
  return { next: plan.batches.length > 0 ? foldTrips(request, wirePlan(trips2, plan)) : request, plan };
}

// src/__tests__/fixtures.ts
var FORMATS = ["anthropic", "responses", "chat", "gemini"];
var repeat = (char, chars) => char.repeat(chars);
function trips(count = 40) {
  return Array.from({ length: count }, (_, index) => ({
    id: `call-${index}`,
    name: ["bash", "read", "edit"][index % 3],
    args: JSON.stringify({ cmd: repeat("a", 450), n: index }),
    result: repeat("r", 2e3)
  }));
}
var IMAGE = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
function requestFor(format, specs, image = false) {
  const result = (spec) => {
    if (!image) return spec.result;
    switch (format) {
      case "anthropic":
        return [{ type: "image", source: IMAGE.source }, { type: "text", text: spec.result }];
      case "responses":
        return [{ type: "input_image", image_url: "data:image/png;base64,AAAA" }];
      case "chat":
        return [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }];
      case "gemini":
        return { parts: [{ inlineData: { mimeType: "image/png", data: "AAAA" } }] };
    }
  };
  switch (format) {
    case "anthropic": {
      const messages = [{ role: "user", content: [{ type: "text", text: "go" }] }];
      specs.forEach((spec) => {
        messages.push({ role: "assistant", content: [{ id: spec.id, type: "tool_use", name: spec.name, input: JSON.parse(spec.args) }] });
        messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: spec.id, content: result(spec) }] });
      });
      return { model: "m", max_tokens: 10, messages: [...messages, { role: "assistant", content: [{ type: "text", text: "done?" }] }] };
    }
    case "responses": {
      const input = [{ role: "user", content: "go" }];
      for (const spec of specs) {
        input.push({ type: "function_call", call_id: spec.id, name: spec.name, arguments: spec.args });
        input.push({ type: "function_call_output", call_id: spec.id, output: result(spec) });
      }
      input.push({ role: "assistant", content: "done?" });
      return { model: "m", input };
    }
    case "chat": {
      const messages = [{ role: "user", content: "go" }];
      for (const spec of specs) {
        messages.push({
          role: "assistant",
          content: null,
          tool_calls: [{ id: spec.id, type: "function", function: { name: spec.name, arguments: spec.args } }]
        });
        messages.push({ role: "tool", tool_call_id: spec.id, content: result(spec) });
      }
      messages.push({ role: "assistant", content: "done?" });
      return { model: "m", messages };
    }
    case "gemini": {
      const contents = [{ role: "user", parts: [{ text: "go" }] }];
      specs.forEach((spec) => {
        contents.push({ role: "model", parts: [{ functionCall: { id: spec.id, name: spec.name, args: JSON.parse(spec.args) } }] });
        const body = result(spec);
        contents.push({
          role: "user",
          parts: [
            {
              functionResponse: {
                id: spec.id,
                name: spec.name,
                response: image && format === "gemini" ? body : { output: spec.result }
              }
            }
          ]
        });
      });
      contents.push({ role: "model", parts: [{ text: "done?" }] });
      return { generationConfig: {}, contents };
    }
  }
}
function visible(format, request) {
  const out = [];
  const text = (value) => {
    if (typeof value === "string") return value;
    if (!Array.isArray(value)) return "";
    return value.map((block) => block && typeof block === "object" ? typeof block.text === "string" ? block.text : Object.values(block).join("") : String(block)).join("");
  };
  const call = (name, args) => `A:${String(name)} ${typeof args === "string" ? args : JSON.stringify(args)}`;
  switch (format) {
    case "anthropic":
      for (const message of request.messages) {
        for (const block of message.content) {
          if (block.type === "tool_use") out.push(call(block.name, block.input));
          else if (block.type === "tool_result") out.push(`U:${text(block.content)}`);
          else out.push(`${message.role === "user" ? "U" : "A"}:${block.text}`);
        }
      }
      break;
    case "responses":
      for (const item of request.input) {
        if (item.type === "function_call") out.push(call(item.name, item.arguments));
        else if (item.type === "function_call_output") out.push(`U:${text(item.output)}`);
        else out.push(`${item.role === "user" ? "U" : "A"}:${text(item.content)}`);
      }
      break;
    case "chat":
      for (const message of request.messages) {
        if (message.tool_calls) {
          for (const tool of message.tool_calls) {
            const fn = tool.function;
            out.push(call(fn.name, fn.arguments));
          }
        }
        if (message.role === "tool") {
          out.push(`U:${text(message.content)}`);
        } else if (typeof message.content === "string" && message.content !== "") {
          out.push(`${message.role === "user" ? "U" : "A"}:${message.content}`);
        }
      }
      break;
    case "gemini":
      for (const content of request.contents) {
        for (const part of content.parts) {
          if (part.functionCall) {
            const fc = part.functionCall;
            out.push(call(fc.name, fc.args));
          } else if (part.functionResponse) out.push(`U:${textOf2(part.functionResponse.response)}`);
          else out.push(`${content.role === "user" ? "U" : "A"}:${part.text}`);
        }
      }
      break;
  }
  return out;
}
function textOf2(response) {
  if (response && typeof response === "object" && !Array.isArray(response) && "output" in response) {
    return response.output;
  }
  return response;
}

// src/__tests__/wire.test.ts
var ONE_TRIP = { ...DEFAULT_LIMITS, keep: 0, minPairs: 1, minChars: 1 };
function expectWellFormed(format, request) {
  const remaining = listTrips(request);
  expect(remaining.every((trip) => trip.complete)).toBe(true);
  if (format === "anthropic") {
    const messages = request.messages;
    for (let index = 1; index < messages.length; index += 1) {
      expect(messages[index].role).not.toBe(messages[index - 1].role);
    }
    for (const message of messages) expect(message.content.length).toBeGreaterThan(0);
  }
  if (format === "chat") {
    const calls = /* @__PURE__ */ new Set();
    for (const message of request.messages) {
      for (const tool of message.tool_calls ?? []) calls.add(tool.id);
      if (message.role === "tool") {
        expect(typeof message.content).toBe("string");
        expect(calls.has(message.tool_call_id)).toBe(true);
      }
    }
  }
}
describe("wire formats", () => {
  it("present the same round-trips before folding", () => {
    const want = visible(FORMATS[0], requestFor(FORMATS[0], trips()));
    for (const format of FORMATS.slice(1)) expect(visible(format, requestFor(format, trips()))).toEqual(want);
  });
  it("land one plan on every format with the same visible text", () => {
    const results = FORMATS.map((format) => planFold(requestFor(format, trips())));
    for (const { plan } of results) expect(plan).toEqual(results[0].plan);
    const want = visible(FORMATS[0], results[0].next);
    for (const [index, format] of FORMATS.entries()) expect(visible(format, results[index].next)).toEqual(want);
    expect(want).toHaveLength(26);
    expect(want[2]).toMatch(/^[AU]:\[folded\] 15 round-trips, bash 5, edit 5, read 5, \d+ chars, read with cindy_toolfold_read\(\{"batch":"r1"\}\)$/);
    expect(want[1]).toBe(`A:edit ${JSON.stringify(foldedArguments("call-14"))}`);
    expect(want[4]).toMatch(/^[AU]:\[folded\] 15 round-trips, .* read with cindy_toolfold_read\(\{"batch":"r2"\}\)$/);
  });
  it.each(FORMATS)("%s: folding leaves a well-formed, smaller request", (format) => {
    const before = requestFor(format, trips());
    const { next } = planFold(before);
    expect(detectFormat(next)).toBe(format);
    expect(JSON.stringify(next).length).toBeLessThan(JSON.stringify(before).length / 3);
    expectWellFormed(format, next);
    expect(next).toMatchObject(Object.fromEntries(Object.entries(before).filter(([key]) => !["messages", "input", "contents"].includes(key))));
  });
  it.each(FORMATS)("%s: leaves the request alone when there is nothing to fold", (format) => {
    const request = requestFor(format, trips(6));
    const { next, plan } = planFold(request);
    expect(plan.batches).toEqual([]);
    expect(next).toBe(request);
  });
  it.each(FORMATS)("%s: never folds a result carrying non-text blocks", (format) => {
    expect(planFold(requestFor(format, trips(), true)).plan.batches).toEqual([]);
  });
  it.each(FORMATS)("%s: folding a folded request changes nothing", (format) => {
    const once = planFold(requestFor(format, trips())).next;
    const twice = planFold(once);
    expect(twice.plan.batches).toEqual([]);
    expect(twice.next).toBe(once);
  });
  it.each(FORMATS)("%s: does not mutate the request it was given", (format) => {
    const request = requestFor(format, trips());
    const copy = structuredClone(request);
    planFold(request);
    expect(request).toEqual(copy);
  });
  it("merges same-role neighbours left behind by a drop", () => {
    const call = { id: "c0", name: "bash", args: JSON.stringify({ cmd: "x".repeat(450) }) };
    const anthropic = {
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: [{ type: "text", text: "before" }] },
        { role: "assistant", content: [{ ...call, type: "tool_use", input: JSON.parse(call.args) }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "c0", content: "y".repeat(2e3) }] },
        { role: "assistant", content: [{ type: "text", text: "after" }] }
      ]
    };
    const record = planFold(anthropic, /* @__PURE__ */ new Map(), ONE_TRIP).next.messages;
    expect(record.map((message) => message.role)).toEqual(["user", "assistant", "assistant", "user", "assistant"]);
    expect(record[2].content).toEqual([{ ...call, type: "tool_use", input: foldedArguments("c0") }]);
    expect(record[3].content[0].content).toEqual([{ type: "text", text: expect.stringMatching(/^\[folded\] 1 round-trip, bash 1, /) }]);
    const chat = {
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: "before" },
        { role: "assistant", content: null, tool_calls: [{ ...call, type: "function", function: { name: "bash", arguments: call.args } }] },
        { role: "tool", tool_call_id: "c0", content: "y".repeat(2e3) },
        { role: "assistant", content: "after" }
      ]
    };
    const merged = planFold(chat, /* @__PURE__ */ new Map(), ONE_TRIP).next.messages;
    expect(merged.map((message) => message.role)).toEqual(["user", "assistant", "assistant", "tool", "assistant"]);
  });
  it("merges same-role neighbours only across a place where something was dropped", () => {
    const call = (id) => ({ id, name: "bash", type: "tool_use", input: { cmd: "x".repeat(450) } });
    const result = (id) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "y".repeat(2e3) }] });
    const text = (value) => ({ role: "assistant", content: [{ type: "text", text: value }] });
    const request = {
      messages: [
        { role: "user", content: "go" },
        text("before"),
        { role: "assistant", content: [call("c0")] },
        result("c0"),
        text("after"),
        { role: "assistant", content: [call("c1")] },
        result("c1"),
        text("end")
      ]
    };
    const limits = { ...DEFAULT_LIMITS, keep: 0, minPairs: 2, minChars: Number.POSITIVE_INFINITY };
    const { next, plan } = planFold(request, /* @__PURE__ */ new Map(), limits);
    expect(plan.batches.map((batch) => batch.anchorCallId)).toEqual(["c1"]);
    const merged = next.messages;
    expect(merged.map((message) => message.role)).toEqual(["user", "assistant", "assistant", "user", "assistant"]);
    expect(merged[1].content).toEqual([{ type: "text", text: "before" }, { type: "text", text: "after" }]);
    expect(merged[2].content).toEqual([{ ...call("c1"), input: foldedArguments("c1") }]);
    expect(merged[4].content).toEqual([{ type: "text", text: "end" }]);
  });
  it("sizes an externalised string by the host list, and passes it through when kept", () => {
    const token = "a".repeat(16);
    const placeholder = `__cindy_retained__:${token}`;
    const specs = trips().slice(0, 2).map((spec, index) => index === 0 ? { ...spec, result: placeholder } : spec);
    const limits = { ...DEFAULT_LIMITS, keep: 0, minPairs: 2, minChars: Number.POSITIVE_INFINITY };
    const charsOf = (request, sizes) => Number(/ (\d+) chars,/.exec(planFold(request, sizes, limits).plan.batches[0].record)[1]);
    const plain = charsOf(requestFor("anthropic", trips().slice(0, 2)), /* @__PURE__ */ new Map());
    const bigSizes = sizesFrom([{ token, chars: 5e3 }]);
    expect(charsOf(requestFor("anthropic", specs), bigSizes) - plain).toBe(3e3);
    expect(charsOf(requestFor("anthropic", specs), sizesFrom([{ token, chars: 100 }])) - plain).toBe(-1900);
    const big = planFold(requestFor("anthropic", specs), bigSizes, limits).plan.batches[0];
    expect(big.batchId).toBe("r1");
    const dropped = planFold(requestFor("anthropic", specs), sizesFrom([{ token, chars: 5e3 }]), limits).next;
    expect(JSON.stringify(dropped)).not.toContain("__cindy_retained__");
    const newest = trips().slice(0, 2).map((spec, index) => index === 1 ? { ...spec, result: placeholder } : spec);
    const kept = planFold(requestFor("anthropic", newest), sizesFrom([{ token, chars: 5e3 }]), { ...limits, keep: 1 });
    expect(kept.plan.batches).toEqual([]);
    expect(JSON.stringify(kept.next)).toContain(placeholder);
  });
  it("detects the format or gives up", () => {
    expect(detectFormat({})).toBeNull();
    expect(listTrips({})).toEqual([]);
  });
});
describe("reasoning goes with the call", () => {
  it("anthropic: a folded member loses its thinking and keeps its text", () => {
    const request = requestFor("anthropic", trips());
    const owner = request.messages.find(
      (message) => message.content.some((block) => block.type === "tool_use" && block.id === "call-0")
    );
    owner.content = [{ type: "thinking", thinking: "private", signature: "sig" }, { type: "text", text: "the plan" }, ...owner.content];
    const { next } = planFold(request);
    const text = JSON.stringify(next);
    expect(text).not.toContain('"thinking"');
    expect(text).toContain("the plan");
  });
  it("responses: a folded call takes the reasoning item that produced it; a kept call keeps its own", () => {
    const request = requestFor("responses", trips());
    const items = request.input;
    items.splice(items.findIndex((item) => item.call_id === "call-0"), 0, { type: "reasoning", id: "rs_0", summary: [], encrypted_content: "x" });
    items.splice(items.findIndex((item) => item.call_id === "call-39"), 0, { type: "reasoning", id: "rs_39", summary: [], encrypted_content: "x" });
    const { next } = planFold(request);
    const ids = next.input.map((item) => item.id);
    expect(ids).not.toContain("rs_0");
    expect(ids).toContain("rs_39");
  });
});
