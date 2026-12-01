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
function cutBefore(text2, end) {
  if (end >= text2.length) return text2.length;
  if (end <= 0) return 0;
  const code = text2.charCodeAt(end);
  return code >= 56320 && code <= 57343 ? end - 1 : end;
}
function clipText(value, limit) {
  const text2 = typeof value === "string" ? value : value === void 0 || value === null ? "" : String(value);
  return text2.length > limit ? text2.slice(0, cutBefore(text2, limit)) : text2;
}
function oneLine(value, limit = LINE_CHARS) {
  if (typeof value !== "string") return "";
  const text2 = value.replace(/\s+/g, " ").trim();
  return text2.length > limit ? `${clipText(text2, limit - 1)}\u2026` : text2;
}
function lastLine(text2) {
  let end = text2.length;
  while (end > 0) {
    const start = text2.lastIndexOf("\n", end - 1) + 1;
    const line = oneLine(text2.slice(start, cutBefore(text2, end)));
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
var isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var RETAINED_RE = /^__cindy_retained__:(.+)$/;
function serializedArgsChars(value) {
  try {
    return value === void 0 ? 0 : JSON.stringify(value).length;
  } catch {
    return 0;
  }
}
function stringChars(text2, sizes) {
  const token = RETAINED_RE.exec(text2)?.[1];
  return token === void 0 ? text2.length : sizes.get(token) ?? text2.length;
}
function textChars(value, sizes) {
  if (typeof value === "string") return stringChars(value, sizes);
  if (!Array.isArray(value)) return 0;
  let chars = 0;
  for (const block of value) {
    if (!isObject(block)) continue;
    if (typeof block.text === "string") chars += stringChars(block.text, sizes);
    else if (typeof block.content === "string") chars += stringChars(block.content, sizes);
  }
  return chars;
}
function bodyText(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  let text2 = "";
  for (const block of value) {
    if (!isObject(block)) continue;
    if (typeof block.text === "string") text2 += block.text;
    else if (typeof block.content === "string") text2 += block.content;
    else if (typeof block.input_text === "string") text2 += block.input_text;
  }
  return text2;
}
function resultBlocksAreText(value) {
  if (typeof value === "string") return true;
  if (!Array.isArray(value)) return false;
  return value.every((block) => isObject(block) && (typeof block.text === "string" || typeof block.content === "string"));
}
function detectFormat(request) {
  if (Array.isArray(request.contents)) return "gemini";
  if (Array.isArray(request.input)) return "responses";
  if (!Array.isArray(request.messages)) return null;
  const isChat = request.messages.some(
    (message) => isObject(message) && (message.role === "tool" || Array.isArray(message.tool_calls))
  );
  return isChat ? "chat" : "anthropic";
}
function anthropicSites(request) {
  const sites = /* @__PURE__ */ new Map();
  const messages = Array.isArray(request.messages) ? request.messages : [];
  for (let msg = 0; msg < messages.length; msg += 1) {
    const message = messages[msg];
    if (!isObject(message) || !Array.isArray(message.content)) continue;
    for (let block = 0; block < message.content.length; block += 1) {
      const item = message.content[block];
      if (!isObject(item)) continue;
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
    if (!isObject(item)) continue;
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
    const call = isObject(message) && Array.isArray(message.content) ? message.content[site.call.block] : null;
    if (!isObject(call) || site.call.msg < 0) continue;
    const resultMessage = site.result ? request.messages[site.result.msg] : null;
    const result = site.result && isObject(resultMessage) && Array.isArray(resultMessage.content) ? resultMessage.content[site.result.block] : null;
    const argsChars = serializedArgsChars(call.input);
    trips.push({
      callId,
      name: typeof call.name === "string" ? call.name : "",
      argsChars,
      resultChars: isObject(result) ? textChars(result.content, sizes) : 0,
      isError: isObject(result) && result.is_error === true,
      tail: isObject(result) && result.is_error === true ? lastLine(textOf(result.content)) : "",
      turn: site.call.msg,
      complete: !!result,
      textOnly: isObject(result) ? resultBlocksAreText(result.content) : true
    });
  }
  return trips;
}
function responsesTrips(request, sizes) {
  const trips = [];
  const items = Array.isArray(request.input) ? request.input : [];
  let turn = -1;
  const turnOf = /* @__PURE__ */ new Map();
  const isCall = (item) => isObject(item) && (item.type === "function_call" || item.type === "custom_tool_call");
  for (let index = 0; index < items.length; index += 1) {
    if (!isCall(items[index])) continue;
    if (!isCall(items[index - 1])) turn = index;
    turnOf.set(index, turn);
  }
  for (const [callId, site] of responsesSites(request)) {
    const call = isObject(items[site.call]) ? items[site.call] : null;
    if (!call || site.call < 0) continue;
    const result = site.result !== void 0 && isObject(items[site.result]) ? items[site.result] : null;
    const rawArgs = typeof call.arguments === "string" ? call.arguments : typeof call.input === "string" ? call.input : "";
    trips.push({
      callId,
      name: typeof call.name === "string" ? call.name : "",
      argsChars: stringChars(rawArgs, sizes),
      resultChars: stringChars(bodyText(result?.output), sizes),
      isError: false,
      tail: "",
      turn: turnOf.get(site.call) ?? 0,
      complete: !!result,
      textOnly: result ? resultBlocksAreText(result.output) : true
    });
  }
  return trips;
}
function chatSites(request) {
  const sites = /* @__PURE__ */ new Map();
  const messages = Array.isArray(request.messages) ? request.messages : [];
  for (let msg = 0; msg < messages.length; msg += 1) {
    const message = messages[msg];
    if (!isObject(message)) continue;
    if (Array.isArray(message.tool_calls)) {
      for (let slot = 0; slot < message.tool_calls.length; slot += 1) {
        const call = message.tool_calls[slot];
        if (isObject(call) && typeof call.id === "string") sites.set(call.id, { msg, slot });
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
    if (!isObject(owner) || !Array.isArray(owner.tool_calls)) continue;
    const call = owner.tool_calls[site.slot];
    if (!isObject(call)) continue;
    const fn = isObject(call.function) ? call.function : {};
    const result = site.result === void 0 ? null : messages[site.result];
    const body = isObject(result) ? bodyText(result.content) : "";
    trips.push({
      callId,
      name: typeof fn.name === "string" ? fn.name : "",
      argsChars: typeof fn.arguments === "string" ? fn.arguments.length : 0,
      resultChars: stringChars(body, sizes),
      isError: false,
      tail: "",
      turn: site.msg,
      complete: !!result,
      textOnly: isObject(result) ? resultBlocksAreText(result.content) : true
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
    if (!isObject(content) || !Array.isArray(content.parts)) continue;
    for (let part = 0; part < content.parts.length; part += 1) {
      const item = content.parts[part];
      if (!isObject(item)) continue;
      const call = isObject(item.functionCall) ? item.functionCall : null;
      const result = isObject(item.functionResponse) ? item.functionResponse : null;
      if (call) {
        const name = typeof call.name === "string" ? call.name : "";
        const id = typeof call.id === "string" ? call.id : `gemini-${msg}-${part}`;
        sites.set(id, { msg, part });
        pending.push({ name, id });
      } else if (result) {
        const name = typeof result.name === "string" ? result.name : "";
        const id = typeof result.id === "string" ? result.id : pending.findIndex((entry) => entry.name === name);
        if (typeof id !== "string" && !(typeof id === "number" && id >= 0)) continue;
        const match = id >= 0 ? pending.splice(id, 1)[0] : pending.shift();
        if (!match) continue;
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
    if (!isObject(owner) || !Array.isArray(owner.parts)) continue;
    const call = owner.parts[site.part];
    if (!isObject(call) || !isObject(call.functionCall)) continue;
    const fn = call.functionCall;
    let body = "";
    let textOnly = true;
    if (site.result) {
      const resultOwner = contents[site.result.msg];
      const part = isObject(resultOwner) && Array.isArray(resultOwner.parts) ? resultOwner.parts[site.result.part] : null;
      const response = isObject(part) && isObject(part.functionResponse) ? part.functionResponse.response : null;
      body = textBodyOf(response);
      textOnly = !hasInlineData(response);
    }
    trips.push({
      callId,
      name: typeof fn.name === "string" ? fn.name : "",
      argsChars: typeof fn.args === "undefined" ? 0 : serializedArgsChars(fn.args),
      resultChars: stringChars(body, sizes),
      isError: false,
      tail: "",
      turn: site.msg,
      complete: !!site.result,
      textOnly
    });
  }
  return trips;
}
function hasInlineData(value, depth = 0) {
  if (!isObject(value) || depth > 8) return false;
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
  if (!isObject(response)) return "";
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
      if (!isObject(message) || message.role !== "assistant") return true;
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
      if (!isObject(message) || message.role !== "assistant" || !Array.isArray(message.content)) break;
      const blocks = message.content;
      if (!blocks.every((block) => isObject(block) && isAnthropicReasoning(block))) break;
      for (let index = 0; index < blocks.length; index += 1) dropBlock(previous, index);
    }
  }
  for (const [callId, text2] of record) {
    const site = sites.get(callId);
    if (!site || !site.result) continue;
    const message = messages[site.result.msg];
    if (!isObject(message) || !Array.isArray(message.content)) continue;
    const block = message.content[site.result.block];
    if (!isObject(block)) continue;
    block.content = [{ type: "text", text: text2 }];
  }
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site || site.call.msg < 0) continue;
    const message = messages[site.call.msg];
    if (!isObject(message) || !Array.isArray(message.content)) continue;
    const block = message.content[site.call.block];
    if (isObject(block)) block.input = foldedArguments(callId);
    dropReasoning(message, "content", isAnthropicReasoning, (block2) => dropBlock(site.call.msg, block2));
  }
  for (const [msg, blocks] of removals) {
    const message = messages[msg];
    if (!isObject(message) || !Array.isArray(message.content)) continue;
    const content = message.content;
    message.content = content.filter((_, index) => !blocks.has(index));
  }
  request.messages = messages.filter((message) => isObject(message) && (!Array.isArray(message.content) || message.content.length > 0));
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
      if (!isObject(previous) || previous.type !== "reasoning") break;
      removed.add(before);
      before -= 1;
    }
  }
  for (const [callId, text2] of record) {
    const site = sites.get(callId);
    if (!site || site.result === void 0) continue;
    const item = items[site.result];
    if (!isObject(item)) continue;
    item.output = text2;
  }
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site || site.result === void 0) continue;
    const item = items[site.call];
    if (isObject(item)) {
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
    const call = isObject(owner) && Array.isArray(owner.tool_calls) ? owner.tool_calls[site.slot] : void 0;
    const fn = isObject(call) ? call.function : void 0;
    if (isObject(fn)) fn.arguments = JSON.stringify(foldedArguments(callId));
  }
  const removed = /* @__PURE__ */ new Set();
  for (const callId of plan.drop) {
    const site = sites.get(callId);
    if (!site || site.result === void 0 || site.msg < 0) continue;
    removed.add(site.result);
    const owner = messages[site.msg];
    if (isObject(owner) && Array.isArray(owner.tool_calls)) {
      owner.tool_calls = owner.tool_calls.filter((_, index) => index !== site.slot);
    }
  }
  for (const entry of plan.record) {
    const site = sites.get(entry.callId);
    if (!site || site.result === void 0) continue;
    const item = messages[site.result];
    if (isObject(item)) item.content = entry.text;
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
    if (!isObject(owner) || !Array.isArray(owner.parts)) continue;
    const part = owner.parts[site.result.part];
    if (!isObject(part) || !isObject(part.functionResponse)) continue;
    part.functionResponse.response = { output: entry.text };
  }
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site) continue;
    const owner = contents[site.msg];
    const part = isObject(owner) && Array.isArray(owner.parts) ? owner.parts[site.part] : void 0;
    const fn = isObject(part) ? part.functionCall : void 0;
    if (isObject(fn)) fn.args = foldedArguments(callId);
  }
  for (const [msg, parts] of removals) {
    const owner = contents[msg];
    if (!isObject(owner) || !Array.isArray(owner.parts)) continue;
    owner.parts = owner.parts.filter((_, index) => !parts.has(index));
  }
  request.contents = contents.filter((owner) => isObject(owner) && (!Array.isArray(owner.parts) || owner.parts.length > 0));
  return request;
}
function dropReasoning(owner, list, isReason, drop) {
  if (!isObject(owner) || !Array.isArray(owner[list])) return;
  owner[list].forEach((block, index) => {
    if (isReason(block)) drop(index);
  });
}
var isAnthropicReasoning = (block) => isObject(block) && (block.type === "thinking" || block.type === "redacted_thinking");
var isGeminiThought = (part) => isObject(part) && part.thought === true;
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
    const same = gap && isObject(prev) && isObject(raw) && raw.role === prev.role && raw.role !== "system" && (format !== "responses" || raw.type === "message" && prev.type === "message");
    gap = false;
    if (!same) {
      if (isObject(raw)) out.push(raw);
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
function text(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((block) => text(block?.text ?? block?.content ?? block?.output ?? "")).join("\n");
  return value == null ? "" : JSON.stringify(value);
}
function makeSession(request, previous, allowed, maxChars = 8 * 1024 * 1024) {
  const byCall = new Map(previous?.byCall ?? []);
  const byArgs = new Map(previous?.byArgs ?? []);
  const byBatch = /* @__PURE__ */ new Map();
  const keep = (id) => !allowed || allowed.has(id);
  const setArg = (id, value) => {
    if (typeof id === "string" && keep(id) && !byArgs.has(id)) byArgs.set(id, text(value));
    if (byArgs.size > 4096) byArgs.delete(byArgs.keys().next().value);
  };
  const setCall = (id, value) => {
    if (typeof id === "string" && keep(id) && !byCall.has(id)) {
      const content = text(value);
      byCall.set(id, content);
      if (byCall.size > 4096) {
        const oldest = byCall.keys().next().value;
        byCall.delete(oldest);
      }
    }
  };
  const walk = (value, batch) => {
    if (Array.isArray(value)) return value.forEach((item2) => walk(item2, batch));
    if (!value || typeof value !== "object") return;
    const item = value;
    if (typeof item.type === "string" && /tool.use|function.call/i.test(item.type) && !/output$/i.test(item.type)) {
      setArg(item.call_id ?? item.id, item.arguments ?? item.input ?? item.args);
    } else if (Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        const entry = call;
        const fn = entry.function;
        setArg(entry.id, fn?.arguments);
      }
    } else if (typeof item.type === "string" && item.type === "function_call") {
      setArg(item.call_id ?? item.id, item.arguments ?? item.input ?? item.args);
    } else if (item.functionCall && typeof item.functionCall === "object") {
      setArg(item.id, item.functionCall.args);
    }
    if (Array.isArray(item.parts)) {
      for (const part of item.parts) {
        const fn = part?.functionCall;
        if (typeof fn?.id === "string") setArg(fn.id, fn.args);
      }
    }
    let ids = batch;
    if (typeof item.text === "string" && item.text.startsWith("[folded]")) {
      ids = [...item.text.matchAll(/\{"call_id":"([^"]+)"/g)].map((match) => match[1]);
      if (ids.length) byBatch.set(item.text.match(/read with cindy_toolfold_read\(\{"batch":"([^"]+)"/)?.[1] ?? "", ids);
    }
    if ((item.type === "function_call_output" || item.type === "custom_tool_call_output") && typeof item.call_id === "string") {
      setCall(item.call_id, item.output);
    } else if (typeof item.type === "string" && /tool.result/i.test(item.type) && typeof item.tool_use_id === "string" || item.role === "toolResult" && typeof item.toolCallId === "string") {
      const id = typeof item.tool_use_id === "string" ? item.tool_use_id : String(item.toolCallId);
      setCall(id, item.content ?? item.output);
      if (ids) {
        for (const id2 of ids) if (!byCall.has(id2)) setCall(id2, item.content ?? item.output);
      }
    } else if (item.role === "tool" && typeof item.tool_call_id === "string") {
      setCall(item.tool_call_id, item.content);
    } else if (item.functionResponse && typeof item.functionResponse === "object") {
      const response = item.functionResponse;
      const id = String(response.id ?? response.name ?? "");
      if (id) setCall(id, response.response && typeof response.response === "object" && "output" in response.response ? response.response.output : response.response);
    } else {
      Object.values(item).forEach((child) => walk(child, ids));
    }
  };
  walk(request);
  let chars = [...byCall].reduce((sum, [, value]) => sum + value.length, 0) + [...byArgs].reduce((sum, [, value]) => sum + value.length, 0);
  while (chars > maxChars && byCall.size) {
    const id = byCall.keys().next().value;
    chars -= byCall.get(id).length + (byArgs.get(id)?.length ?? 0);
    byCall.delete(id);
    byArgs.delete(id);
  }
  while (chars > maxChars && byArgs.size) {
    const id = byArgs.keys().next().value;
    chars -= byArgs.get(id).length;
    byArgs.delete(id);
  }
  return { byCall, byBatch, byArgs };
}

// src/main.ts
var sessions = /* @__PURE__ */ new Map();
var MAX_SESSION_CHARS = 8 * 1024 * 1024;
var key = (sessionId) => {
  if (typeof sessionId !== "string" || !sessionId) throw new Error("Missing host-minted session context.");
  return sessionId;
};
function fold(request, retained, limits, sessionId) {
  const k = key(sessionId);
  const trips = tripViews(listTrips(request, sizesFrom(retained)));
  const plan = planHistory(trips, limits ?? DEFAULT_LIMITS);
  const result = { next: plan.batches.length > 0 ? foldTrips(request, wirePlan(trips, plan)) : request, plan, trips };
  if (!result.plan.batches.length) return result;
  const allowed = /* @__PURE__ */ new Set();
  for (const batch of result.plan.batches) {
    for (const index of batch.members) for (const call of result.trips[index]?.calls ?? []) allowed.add(call.id);
    for (const call of result.trips[batch.anchor]?.calls ?? []) allowed.add(call.id);
    allowed.add(batch.anchorCallId);
  }
  const original = makeSession(request, sessions.get(k), allowed, MAX_SESSION_CHARS);
  const next = original;
  for (const batch of result.plan.batches) {
    const members = [];
    for (const index of batch.members) for (const call of result.trips[index]?.calls ?? []) members.push(call.id);
    const batchId = batch.record.match(/read with cindy_toolfold_read\(\{"batch":"([^"]+)"/)?.[1];
    if (batchId) next.byBatch.set(batchId, members);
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
  const text2 = String(page.text ?? "");
  if (!text2 && page.chars !== 0) throw new Error("Retained original is no longer available.");
  return page;
}
async function readWindow(text2, offset, limit) {
  const segments = [];
  let cursor = 0;
  for (const match of text2.matchAll(/__cindy_retained__:([0-9a-f]{16})/g)) {
    segments.push({ text: text2.slice(cursor, match.index) });
    segments.push({ text: "", token: match[1] });
    cursor = match.index + match[0].length;
  }
  segments.push({ text: text2.slice(cursor) });
  let start = 0, out = "", length = 0;
  for (const segment of segments) {
    if (segment.token) {
      const first = await retainedPage(segment.token, 0, 1);
      const size = typeof first.chars === "number" && first.chars >= 0 ? first.chars : null;
      if (size === null) {
        length = null;
        continue;
      }
      if (length !== null) length += size;
      if (start < offset + limit && start + size > offset && out.length < limit) {
        let at = Math.max(0, offset - start);
        let remaining = Math.min(limit - out.length, size - at);
        while (remaining > 0) {
          const page = await retainedPage(segment.token, at, remaining);
          if (!page.text.length) break;
          out += page.text;
          at += page.text.length;
          remaining -= page.text.length;
          if (page.nextOffset === null || page.text.length < Math.min(2e4, remaining + page.text.length)) break;
        }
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
  const argsWindow = resultOnly ? { text: "", length: 0 } : await readWindow(current.byArgs.get(callId) ?? "", offset, limit);
  const resultOffset = resultOnly ? offset : Math.max(0, offset - argsWindow.length);
  const resultLimit = resultOnly ? limit : Math.min(limit - argsWindow.text.length, 2e4);
  const result = resultLimit > 0 ? await readWindow(current.byCall.get(callId) ?? "", resultOffset, resultLimit) : { text: "", length: 0 };
  const text2 = argsWindow.text + (argsWindow.text && result.text ? "\n\n" : "") + result.text;
  const total = resultOnly ? result.length : result.length !== null && argsWindow.length !== null ? argsWindow.length + (argsWindow.length && result.length ? 2 : 0) + result.length : null;
  const end = cutBefore(text2, text2.length);
  return { call_id: callId, text: text2.slice(0, end), offset, limit, nextOffset: total !== null && offset + text2.length < total ? offset + text2.length : null, unavailable: false };
}
function register(api) {
  globalThis.cindy = api;
  api.onHostMessage(async (msg) => {
    if (msg?.type === "event" && msg.name === "will-model-request") {
      const data = msg.data || msg;
      if (data.phase === "payload") {
        try {
          const result = fold(data.request, data.retained, void 0, data.sessionId);
          api.send({ type: "event-verdict", hookId: msg.hookId, action: result.plan.batches.length ? "transform" : "allow", request: result.next });
        } catch {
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
