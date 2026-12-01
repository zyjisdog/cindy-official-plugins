var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key2 of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key2) && key2 !== except)
        __defProp(to, key2, { get: () => from[key2], enumerable: !(desc = __getOwnPropDesc(from, key2)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/main.ts
var main_exports = {};
__export(main_exports, {
  fold: () => fold,
  readTool: () => readTool,
  register: () => register
});
module.exports = __toCommonJS(main_exports);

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

// src/wire.ts
var LIST_KEY = { anthropic: "messages", responses: "input", chat: "messages", gemini: "contents" };
var isObject2 = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var RETAINED_RE = /^__cindy_retained__:(.+)$/;
function serializedArgsChars(value, sizes) {
  try {
    if (value === void 0) return 0;
    let normalized = value;
    if (typeof value === "string") {
      try {
        normalized = JSON.parse(value);
      } catch {
      }
    }
    const text = JSON.stringify(normalized);
    return text.replace(/"__cindy_retained__:([A-Za-z0-9_-]+)"/g, (token, id) => {
      const size = sizes?.get(id);
      return size === void 0 ? token : " ".repeat(Math.max(0, size - token.length));
    }).length - 2;
  } catch {
    return 0;
  }
}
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
function bodyText(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  let text = "";
  for (const block of value) {
    if (!isObject2(block)) continue;
    if (typeof block.text === "string") text += block.text;
    else if (typeof block.content === "string") text += block.content;
    else if (typeof block.input_text === "string") text += block.input_text;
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
  const trips = [];
  for (const [callId, site] of anthropicSites(request)) {
    const message = request.messages[site.call.msg];
    const call = isObject2(message) && Array.isArray(message.content) ? message.content[site.call.block] : null;
    if (!isObject2(call) || site.call.msg < 0) continue;
    const resultMessage = site.result ? request.messages[site.result.msg] : null;
    const result = site.result && isObject2(resultMessage) && Array.isArray(resultMessage.content) ? resultMessage.content[site.result.block] : null;
    const argsChars = serializedArgsChars(call.input);
    trips.push({
      callId,
      name: typeof call.name === "string" ? call.name : "",
      argsChars,
      resultChars: isObject2(result) ? textChars(result.content, sizes) : 0,
      isError: isObject2(result) && result.is_error === true,
      tail: isObject2(result) && result.is_error === true ? lastLine(textOf(result.content)) : "",
      turn: site.call.msg,
      complete: !!result,
      textOnly: isObject2(result) ? resultBlocksAreText(result.content) : true,
      original: { args: JSON.stringify(call.input ?? null), result: textOf(result?.content) }
    });
  }
  return trips;
}
function responsesTrips(request, sizes) {
  const trips = [];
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
    trips.push({
      callId,
      name: typeof call.name === "string" ? call.name : "",
      argsChars: serializedArgsChars(call.arguments ?? call.input),
      resultChars: stringChars(bodyText(result?.output), sizes),
      isError: false,
      tail: "",
      turn: turnOf.get(site.call) ?? 0,
      complete: !!result,
      textOnly: result ? resultBlocksAreText(result.output) : true,
      original: { args: call.arguments ?? call.input, result: bodyText(result?.output) }
    });
  }
  return trips;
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
  const trips = [];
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
    trips.push({
      callId,
      name: typeof fn.name === "string" ? fn.name : "",
      argsChars: typeof fn.arguments === "undefined" ? 0 : serializedArgsChars(fn.arguments, sizes),
      resultChars: stringChars(body, sizes),
      isError: false,
      tail: "",
      turn: site.msg,
      complete: !!result,
      textOnly: isObject2(result) ? resultBlocksAreText(result.content) : true,
      original: { args: typeof fn.arguments === "string" ? fn.arguments : "", result: body }
    });
  }
  return trips;
}
function geminiSites(request) {
  const sites = /* @__PURE__ */ new Map();
  const pending = [];
  const contents = Array.isArray(request.contents) ? request.contents : [];
  for (let msg = 0; msg < contents.length; msg += 1) {
    const content = contents[msg];
    if (!isObject2(content) || !Array.isArray(content.parts)) continue;
    for (let part = 0; part < content.parts.length; part += 1) {
      const item = content.parts[part];
      if (!isObject2(item)) continue;
      const call = isObject2(item.functionCall) ? item.functionCall : null;
      const result = isObject2(item.functionResponse) ? item.functionResponse : null;
      if (call) {
        const name = typeof call.name === "string" ? call.name : "";
        const id = typeof call.id === "string" ? call.id : `gemini-${msg}-${part}`;
        sites.set(id, { msg, part });
        pending.push({ name, id });
      } else if (result) {
        const name = typeof result.name === "string" ? result.name : "";
        const id = typeof result.id === "string" ? result.id : pending.findIndex((entry) => entry.name === name);
        if (typeof id !== "string" && !(typeof id === "number" && id >= 0)) continue;
        if (typeof id === "string" && !pending.some((entry) => entry.id === id)) continue;
        const match = typeof id === "string" ? pending.find((entry) => entry.id === id) : pending[id];
        if (!match) continue;
        pending.splice(pending.indexOf(match), 1);
        const site = sites.get(match.id) ?? { msg: -1, part: -1 };
        site.result = { msg, part };
        sites.set(match.id, site);
      }
    }
  }
  return sites;
}
function geminiTrips(request, sizes) {
  const trips = [];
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
    trips.push({
      callId,
      name: typeof fn.name === "string" ? fn.name : "",
      argsChars: typeof fn.args === "undefined" ? 0 : serializedArgsChars(fn.args, sizes),
      resultChars: stringChars(body, sizes),
      isError: false,
      tail: "",
      turn: site.msg,
      complete: !!site.result,
      textOnly,
      original: { args: JSON.stringify(fn.args ?? null), result: body }
    });
  }
  return trips;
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
  if (format === "chat") {
    const list = copy.messages;
    if (Array.isArray(list)) copy.messages = list.filter((message) => {
      if (!isObject2(message) || message.role !== "assistant") return true;
      if (Array.isArray(message.tool_calls) && message.tool_calls.length === 0) delete message.tool_calls;
      if (Array.isArray(message.content) && message.content.length === 0) message.content = null;
      return !(message.content == null && message.tool_calls == null && !["reasoning_content", "refusal", "name", "function_call"].some((field) => message[field] != null));
    });
  }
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
    for (let previous = site.call.msg - 1; previous >= 0; previous -= 1) {
      const message = messages[previous];
      if (!isObject2(message) || message.role !== "assistant" || !Array.isArray(message.content)) break;
      const blocks = message.content;
      if (!blocks.every((block) => isObject2(block) && isAnthropicReasoning(block))) break;
      for (let index = 0; index < blocks.length; index += 1) dropBlock(previous, index);
    }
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
    dropReasoning(message, "content", isAnthropicReasoning, (block2) => dropBlock(site.call.msg, block2));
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
    if (!site || site.result === void 0) continue;
    const item = items[site.call];
    if (isObject2(item)) {
      item.arguments = JSON.stringify(foldedArguments(callId));
      if ("input" in item) item.input = item.arguments;
    }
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
    for (const [field, value] of Object.entries(item)) {
      if (["role", "content", "tool_calls", "parts", "type"].includes(field)) continue;
      if (prev[field] == null) prev[field] = value;
    }
    if (format === "gemini") {
      prev.parts = [...prev.parts ?? [], ...item.parts ?? []];
    } else if (format === "chat") {
      const blocks = (message) => typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : [];
      prev.content = [...blocks(prev), ...blocks(item)];
      if (blocks(prev).length === 0) prev.content = null;
      prev.tool_calls = [...prev.tool_calls ?? [], ...item.tool_calls ?? []];
      if (prev.tool_calls.length === 0) delete prev.tool_calls;
    } else {
      const blocks = (message) => typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : [];
      prev.content = [...blocks(prev), ...blocks(item)];
    }
  }
  request[LIST_KEY[format]] = out.filter((item) => format !== "chat" || !canDropChatAssistant(item));
}
function canDropChatAssistant(message) {
  if (message.role !== "assistant") return false;
  if (["reasoning_content", "refusal", "name", "function_call"].some((key2) => message[key2] != null)) return false;
  return !Array.isArray(message.tool_calls) && (message.content == null || message.content === "");
}

// src/planner.ts
function tripViews(calls) {
  const trips = [];
  let turn = -1;
  for (const call of calls) {
    if (call.turn !== turn || trips.length === 0) {
      turn = call.turn;
      trips.push({ calls: [], foldable: true, lastResultCallId: null });
    }
    const trip = trips[trips.length - 1];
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
  return trips;
}
function wirePlan(trips, plan) {
  const drop = [];
  const record = [];
  const pointers = [];
  for (const batch of plan.batches) {
    for (const index of batch.members) {
      const trip = trips[index];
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

// src/session.ts
function makeSession(trips, previous, allowed, maxChars = 8 * 1024 * 1024) {
  const byCall = new Map(previous?.byCall ?? []);
  const byArgs = new Map(previous?.byArgs ?? []);
  const keep = (id) => !allowed || allowed.has(id);
  for (const trip of trips) for (const original of trip.originals ?? []) {
    if (!keep(original.callId)) continue;
    if (!byArgs.has(original.callId)) byArgs.set(original.callId, original.args);
    if (!byCall.has(original.callId)) byCall.set(original.callId, original.result);
  }
  let chars = [...byCall].reduce((sum, [, value]) => sum + value.length, 0) + [...byArgs].reduce((sum, [, value]) => sum + value.length, 0);
  while (chars > maxChars && byCall.size) {
    const id = byCall.keys().next().value;
    chars -= byCall.get(id).length + (byArgs.get(id)?.length ?? 0);
    byCall.delete(id);
    byArgs.delete(id);
    byArgs.delete(id);
  }
  while (chars > maxChars && byArgs.size) {
    const id = byArgs.keys().next().value;
    chars -= byArgs.get(id).length;
    byArgs.delete(id);
  }
  return { byCall, byBatch: new Map(previous?.byBatch ?? []), byArgs, retainedSizes: previous?.retainedSizes ?? /* @__PURE__ */ new Map() };
}

// src/usage-stats.ts
var PRICE_SNAPSHOT = null;
var PRICES = {};
function priceFor(model) {
  return PRICES[model];
}
function estimateSavedTokens(model) {
  const ratio = model.requests > 0 ? model.requestChars / model.actualInputTokens : 0;
  const charsPerToken = model.calibrated && ratio >= 1 && ratio <= 20 ? ratio : model.charPerToken;
  return Math.max(0, Math.round(model.savedChars / charsPerToken));
}
function emptyStats() {
  return {
    schemaVersion: 1,
    enabled: true,
    code: "",
    startedAt: "",
    requests: 0,
    foldedRequests: 0,
    foldedBatches: 0,
    foldedCalls: 0,
    originalChars: 0,
    replacementChars: 0,
    readRequests: 0,
    readFailures: 0,
    degraded: 0,
    endpoints: {},
    buckets: {},
    planMs: [],
    requestChars: 0,
    actualInputTokens: 0,
    actualOutputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    actualCostUsd: null,
    turns: 0,
    usageComplete: false,
    models: {}
  };
}
function anonymousCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const raw = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `TF-${raw.slice(0, 4)}-${raw.slice(4)}`;
}
function normalizeStats(value) {
  const base = emptyStats();
  if (!value || typeof value !== "object") return base;
  const input = value;
  for (const key2 of ["requests", "foldedRequests", "foldedBatches", "foldedCalls", "originalChars", "replacementChars", "readRequests", "readFailures", "degraded"]) {
    const n = input[key2];
    if (typeof n === "number" && Number.isFinite(n) && n >= 0) base[key2] = Math.floor(n);
  }
  base.enabled = input.enabled !== false;
  base.code = typeof input.code === "string" && /^TF-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(input.code) ? input.code : "";
  base.startedAt = typeof input.startedAt === "string" ? input.startedAt : "";
  for (const field of ["endpoints", "buckets"]) {
    const source = input[field];
    if (source && typeof source === "object") for (const [k, v] of Object.entries(source)) {
      if (["anthropic", "responses", "chat", "gemini", "unknown"].includes(k) && typeof v === "number" && Number.isFinite(v) && v >= 0) base[field][k] = Math.floor(v);
    }
  }
  for (const field of ["requestChars", "actualInputTokens", "actualOutputTokens", "cacheReadTokens", "cacheCreationTokens", "turns"]) {
    const n = input[field];
    if (typeof n === "number" && Number.isFinite(n) && n >= 0) base[field] = Math.floor(n);
  }
  base.actualCostUsd = typeof input.actualCostUsd === "number" && Number.isFinite(input.actualCostUsd) && input.actualCostUsd >= 0 ? input.actualCostUsd : null;
  base.usageComplete = input.usageComplete === true;
  if (input.models && typeof input.models === "object") for (const [name, raw] of Object.entries(input.models)) {
    if (!/^[\w.: -]{1,128}$/.test(name) || !raw || typeof raw !== "object") continue;
    const m = raw;
    const num = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    base.models[name] = {
      requests: num(m.requests),
      requestChars: num(m.requestChars),
      actualInputTokens: num(m.actualInputTokens),
      actualOutputTokens: num(m.actualOutputTokens),
      savedChars: num(m.savedChars),
      charPerToken: num(m.charPerToken) >= 1 && num(m.charPerToken) <= 20 ? num(m.charPerToken) : 4,
      calibrated: m.calibrated === true,
      costUsd: typeof m.costUsd === "number" && Number.isFinite(m.costUsd) && m.costUsd >= 0 ? m.costUsd : null
    };
  }
  base.planMs = input.planMs.filter((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1e3).slice(0, 256);
  return base;
}
function activate(stats) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const next = normalizeStats(stats);
  if (!next.code) next.code = anonymousCode();
  if (!next.startedAt) next.startedAt = now;
  next.enabled = true;
  return next;
}
function bucket(saved) {
  if (saved < 1e4) return "0-10k";
  if (saved < 1e5) return "10k-100k";
  if (saved < 1e6) return "100k-1m";
  return "1m+";
}
function preview(stats) {
  const total = stats.originalChars;
  const saved = Math.max(0, total - stats.replacementChars);
  return {
    schemaVersion: 1,
    anonymousCode: stats.code,
    pluginVersion: "0.1.0",
    periodStart: stats.startedAt.slice(0, 10),
    periodEnd: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10),
    requests: stats.requests,
    foldedRequests: stats.foldedRequests,
    foldedBatches: stats.foldedBatches,
    foldedCalls: stats.foldedCalls,
    originalChars: total,
    replacementChars: stats.replacementChars,
    savedChars: saved,
    savedRate: total ? saved / total : 0,
    readRequests: stats.readRequests,
    readFailures: stats.readFailures,
    degradedRequests: stats.degraded,
    endpoints: { ...stats.endpoints },
    savedCharBuckets: { ...stats.buckets },
    planMsP95: percentile(stats.planMs, 95),
    billing: {
      priceSnapshot: PRICE_SNAPSHOT,
      available: stats.turns > 0,
      usageComplete: stats.usageComplete,
      actualInputTokens: stats.actualInputTokens,
      actualOutputTokens: stats.actualOutputTokens,
      cacheReadTokens: stats.cacheReadTokens,
      cacheCreationTokens: stats.cacheCreationTokens,
      estimatedSavedInputTokens: Object.values(stats.models).reduce((sum, m) => sum + estimateSavedTokens(m), 0),
      estimation: "counterfactual-character-estimate"
    }
  };
}
function modelStats(stats, model) {
  return stats.models[model] ||= {
    requests: 0,
    requestChars: 0,
    actualInputTokens: 0,
    actualOutputTokens: 0,
    savedChars: 0,
    charPerToken: /claude/i.test(model) ? 3.5 : 4,
    calibrated: false,
    costUsd: null
  };
}
function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p / 100))];
}

// src/main.ts
var usage = emptyStats();
var usageLoaded = false;
var usageSaving = false;
var DISCUSSION_URL = "https://github.com/makecindy/cindy-official-plugins/discussions/new?category=show-and-tell";
async function loadUsage() {
  if (usageLoaded) return usage;
  try {
    const kv = await (await fetch("/kv")).json();
    usage = activate(normalizeStats(kv.toolFoldUsage));
  } catch {
    usage = activate(emptyStats());
  }
  usageLoaded = true;
  return usage;
}
async function saveUsage() {
  if (usageSaving) return;
  usageSaving = true;
  try {
    const kv = await (await fetch("/kv")).json().catch(() => ({}));
    usage.lastSavedAt = (/* @__PURE__ */ new Date()).toISOString();
    const response = await fetch("/kv", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...kv, toolFoldUsage: usage }) });
    if (!response.ok) throw new Error("save failed");
  } catch {
  } finally {
    usageSaving = false;
  }
}
async function settingsRequest(action) {
  const stats = await loadUsage();
  if (action === "get") return { stats, report: preview(stats) };
  if (action === "disable") {
    usage = { ...emptyStats(), enabled: false };
    await saveUsage();
    return { stats: usage };
  }
  if (action === "enable") {
    usage = activate(stats);
    await saveUsage();
    return { stats: usage, report: preview(usage) };
  }
  if (action === "reset") {
    usage = activate(emptyStats());
    await saveUsage();
    return { stats: usage, report: preview(usage) };
  }
  if (action === "post") return { json: JSON.stringify(preview(usage), null, 2), url: DISCUSSION_URL };
  throw new Error("Unknown statistics action.");
}
var sessions = /* @__PURE__ */ new Map();
var MAX_SESSION_CHARS = 8 * 1024 * 1024;
var key = (sessionId) => {
  if (typeof sessionId !== "string" || !sessionId) throw new Error("Missing host-minted session context.");
  return sessionId;
};
function fold(request, retained, limits, sessionId, model = "unknown") {
  const k = key(sessionId);
  const sizes = sizesFrom(retained);
  const calls = listTrips(request, sizes);
  const trips = tripViews(calls);
  const plan = planHistory(trips, limits ?? DEFAULT_LIMITS);
  const result = { next: plan.batches.length > 0 ? foldTrips(request, wirePlan(trips, plan)) : request, plan, trips };
  if (!result.plan.batches.length) return result;
  if (result.plan.batches.length) {
    void loadUsage().then(async (stats) => {
      if (!stats.enabled) return;
      stats.requests += 1;
      const modelName = typeof model === "string" && /^[\w.: -]{1,128}$/.test(model) ? model : "unknown";
      const modelUsage = modelStats(stats, modelName);
      modelUsage.requests += 1;
      const baselineChars = JSON.stringify(request).length + [...sizes.values()].reduce((sum, n) => sum + Math.max(0, n - 40), 0);
      stats.requestChars += baselineChars;
      modelUsage.requestChars += baselineChars;
      stats.foldedRequests += 1;
      stats.foldedBatches += result.plan.batches.length;
      const endpoint = request && typeof request === "object" && Array.isArray(request.messages) ? "anthropic" : request && typeof request === "object" && Array.isArray(request.input) ? "responses" : request && typeof request === "object" && Array.isArray(request.contents) ? "gemini" : "chat";
      stats.endpoints[endpoint] = (stats.endpoints[endpoint] || 0) + 1;
      stats.planMs.push(Math.round(performance.now()));
      stats.planMs = stats.planMs.slice(-256);
      let originalChars = 0, recordChars = 0;
      for (const batch of result.plan.batches) {
        stats.foldedCalls += result.trips[batch.anchor]?.calls.length || 0;
        for (const index of batch.members) for (const call of result.trips[index]?.calls ?? []) originalChars += (call.argsChars || 0) + (call.resultChars || 0);
        recordChars += batch.record.length + batch.pointer.length;
      }
      stats.originalChars += originalChars;
      modelUsage.savedChars += Math.max(0, originalChars - recordChars);
      stats.replacementChars += Math.min(originalChars, recordChars);
      const saved = Math.max(0, originalChars - recordChars);
      stats.buckets[bucket(saved)] = (stats.buckets[bucket(saved)] || 0) + 1;
      await saveUsage();
    }).catch(() => {
    });
  }
  const allowed = /* @__PURE__ */ new Set();
  for (const batch of result.plan.batches) {
    for (const index of batch.members) for (const call of result.trips[index]?.calls ?? []) allowed.add(call.id);
    for (const call of result.trips[batch.anchor]?.calls ?? []) allowed.add(call.id);
    allowed.add(batch.anchorCallId);
  }
  const original = makeSession(calls.filter((call) => allowed.has(call.callId) && call.original).map((call) => ({ originals: [{ callId: call.callId, ...call.original }] })), sessions.get(k), void 0, MAX_SESSION_CHARS);
  const next = { ...original, retainedSizes: sizes };
  for (const batch of result.plan.batches) {
    const members = result.trips[batch.anchor]?.calls.map((call) => call.id) ?? [];
    const batchId = batch.record.match(/read with cindy_toolfold_read\(\{"batch":"([^"]+)"/)?.[1];
    if (batchId && !next.byBatch.has(batchId)) next.byBatch.set(batchId, members);
  }
  sessions.delete(k);
  sessions.set(k, next);
  while (sessions.size > 8) sessions.delete(sessions.keys().next().value);
  return result;
}
async function retainedPage(token, offset, limit) {
  const raw = await cindy.host.call("lifecycle", "original", { token, offset, limit });
  if (raw?.isError === true) throw new Error(`Retained original is unavailable: ${String(raw.errorCode ?? "PERMISSION_DENIED")}`);
  const block = Array.isArray(raw?.content) ? raw.content.find((item) => item.type === "text") : void 0;
  const page = typeof raw?.text === "string" ? raw : JSON.parse(block?.text || "{}");
  if (page.ok === false) throw new Error(`Retained original read failed: ${String(page.errorCode ?? "UNAVAILABLE")}`);
  const text = String(page.text ?? "");
  if (!text && page.chars !== 0) throw new Error("Retained original is no longer available.");
  return page;
}
async function readWindow(text, offset, limit, retainedSizes) {
  const segments = [];
  let cursor = 0;
  for (const match of text.matchAll(/__cindy_retained__:([0-9a-f]{16})/g)) {
    segments.push({ text: text.slice(cursor, match.index) });
    segments.push({ text: "", token: match[1] });
    cursor = match.index + match[0].length;
  }
  segments.push({ text: text.slice(cursor) });
  let start = 0, out = "", length = 0;
  for (const segment of segments) {
    if (segment.token) {
      const first = retainedSizes?.has(segment.token) ? { text: "", chars: retainedSizes.get(segment.token) } : await retainedPage(segment.token, 0, 1);
      const size = typeof first.chars === "number" && first.chars >= 0 ? first.chars : null;
      if (size === null) {
        length = null;
        continue;
      }
      if (length !== null) length += size;
      if (start < offset + limit && start + size > offset && out.length < limit) {
        let at = Math.max(0, offset - start);
        let remaining = Math.min(limit - out.length, size - at);
        let missing = false;
        while (remaining > 0) {
          const page = await retainedPage(segment.token, at, remaining);
          if (!page.text.length) {
            missing = true;
            break;
          }
          out += page.text;
          at += page.text.length;
          remaining -= page.text.length;
          if (page.nextOffset === null || page.text.length < Math.min(2e4, remaining + page.text.length)) break;
        }
        if (missing) return { text: "", length: null, unavailable: true, failedToken: segment.token };
      }
      start += size;
    } else {
      if (start < offset + limit && start + segment.text.length > offset) {
        out += segment.text.slice(Math.max(0, offset - start), Math.min(segment.text.length, offset + limit - start));
      }
      if (length !== null) length += segment.text.length;
      start += segment.text.length;
    }
  }
  return { text: out, length, unavailable: false };
}
async function readTool(args, sessionId) {
  if (!args.call_id && !args.batch) throw new Error("Provide call_id or batch.");
  const current = sessions.get(key(sessionId));
  if (!current) throw new Error("No request has been folded for this session yet.");
  const callId = String(args.call_id ?? "");
  const batchId = String(args.batch ?? "");
  const members = current.byBatch.get(batchId) ?? [];
  if (batchId && !members.length) throw new Error("No such batch in the latest request.");
  if (callId && !current.byCall.has(callId)) throw new Error("No such folded call in the latest request.");
  const offset = Math.max(0, Number(args.offset) || 0);
  const limit = Math.min(2e4, Math.max(1, Number(args.limit) || 2e4));
  if (batchId) return { batch: batchId, calls: members };
  const resultOnly = args.part === "result";
  const argsWindow = resultOnly ? { text: "", length: 0 } : await readWindow(current.byArgs.get(callId) ?? "", offset, limit, current.retainedSizes);
  const joinedArgsLength = argsWindow.length === null ? null : argsWindow.length + (argsWindow.length > 0 ? 2 : 0);
  const resultOffset = resultOnly ? offset : Math.max(0, offset - (joinedArgsLength ?? Infinity));
  const resultLimit = resultOnly ? limit : Math.min(limit - argsWindow.text.length, 2e4);
  const result = resultLimit > 0 ? await readWindow(current.byCall.get(callId) ?? "", resultOffset, resultLimit, current.retainedSizes) : { text: "", length: 0, unavailable: false };
  if (argsWindow.unavailable || result.unavailable) return { call_id: callId, ok: false, errorCode: "RETAINED_TOKEN_EVICTED", offset, limit, nextOffset: null };
  const text = argsWindow.text + (argsWindow.text && result.text ? "\n\n" : "") + result.text;
  const total = resultOnly ? result.length : result.length !== null && joinedArgsLength !== null ? joinedArgsLength + result.length : null;
  const end = cutBefore(text, text.length);
  return { call_id: callId, text: text.slice(0, end), offset, limit, nextOffset: total !== null && offset + text.length < total ? offset + text.length : null, unavailable: false };
}
function register(api) {
  globalThis.cindy = api;
  api.on?.("window-message", async (msg) => {
    if (msg?.type !== "settings-request" || typeof msg.reqId !== "string") return;
    try {
      api.send({ type: "settings-response", reqId: msg.reqId, ok: true, result: await settingsRequest(String(msg.action || "get")) });
    } catch (error) {
      api.send({ type: "settings-response", reqId: msg.reqId, ok: false, error: String(error) });
    }
  });
  api.on?.("turn-end", async (data) => {
    void loadUsage().then(async (stats) => {
      if (!stats.enabled) return;
      const usage2 = data?.usage || {};
      const model = typeof data?.model === "string" && /^[\w.: -]{1,128}$/.test(data.model) ? data.model : "unknown";
      const m = modelStats(stats, model);
      for (const field of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"]) {
        const n = usage2[field];
        if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
          stats.usageComplete = false;
          continue;
        }
        if (field === "inputTokens") {
          stats.actualInputTokens += n;
          m.actualInputTokens += n;
        } else if (field === "outputTokens") {
          stats.actualOutputTokens += n;
          m.actualOutputTokens += n;
        } else if (field === "cacheReadTokens") stats.cacheReadTokens += n;
        else stats.cacheCreationTokens += n;
      }
      stats.turns += 1;
      const price = priceFor(model);
      if (price && m.actualInputTokens > 0) {
        const cost = m.actualInputTokens * price.input / 1e6 + m.actualOutputTokens * price.output / 1e6;
        m.costUsd = cost;
        stats.actualCostUsd = Object.values(stats.models).reduce((sum, item) => sum + (item.costUsd ?? 0), 0);
        m.calibrated = m.requestChars > 0;
      }
      await saveUsage();
    }).catch(() => {
    });
  });
  api.onHostMessage(async (msg) => {
    if (msg?.type === "event" && msg.name === "will-model-request") {
      const data = msg.data || msg;
      if (data.phase === "payload") {
        try {
          const result = fold(data.request, data.retained, void 0, data.sessionId, data.model);
          api.send({ type: "event-verdict", hookId: msg.hookId, action: result.plan.batches.length ? "transform" : "allow", request: result.next });
        } catch {
          void loadUsage().then((stats) => {
            if (stats.enabled) {
              stats.degraded += 1;
              void saveUsage();
            }
          }).catch(() => {
          });
          api.send({ type: "event-verdict", hookId: msg.hookId, action: "skip-optimization" });
        }
        return;
      }
    }
    if (msg?.type === "tool-call" && msg.tool === "cindy_toolfold_read") {
      try {
        const supplied = msg.args && typeof msg.args === "object" ? msg.args : {};
        const context = supplied.session_context && typeof supplied.session_context === "object" ? supplied.session_context : {};
        const result = await readTool(supplied, context.session_id);
        void loadUsage().then(async (stats) => {
          if (stats.enabled) {
            stats.readRequests += 1;
            if (!result.ok) stats.readFailures += 1;
            await saveUsage();
          }
        }).catch(() => {
        });
        api.send({ type: "tool-result", callId: msg.callId, ok: true, result });
      } catch (error) {
        api.send({ type: "tool-result", callId: msg.callId, ok: false, message: String(error) });
      }
    }
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  fold,
  readTool,
  register
});
