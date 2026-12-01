/**
 * Wire adapters: the part of tool folding that does depend on the provider's JSON shape.
 *
 * Everything that decides *what* to fold lives in `core.ts` and knows nothing about
 * Anthropic or Responses. This file only reads a trip out of a request and writes the
 * edit back in place, so the same decision applies to Pi, Claude Code and Codex.
 *
 * Two rules hold for every format:
 * - a folded batch deletes its round-trips and leaves one record where the anchor
 *   trip's last result was, so every remaining call still has exactly one result;
 * - every string the host may have externalised is measured through the host's size
 *   list and otherwise passed through untouched. Rewriting a `__cindy_retained__`
 *   placeholder would make the body unrecoverable.
 */

import { foldedArguments, lastLine, textOf } from './core';

export type WireFormat = 'anthropic' | 'responses' | 'chat' | 'gemini' | 'pi';

const LIST_KEY: Record<WireFormat, string> = { anthropic: 'messages', responses: 'input', chat: 'messages', gemini: 'contents', pi: 'messages' };

export interface TripInfo {
  callId: string;
  name: string;
  /** Serialised arguments, measured on the wire. */
  argsChars: number;
  /** Text body of the result; non-text blocks are never counted here. */
  resultChars: number;
  isError: boolean;
  /** Last line of a failed result, '' when the format has no error flag. */
  tail: string;
  /** Index of the assistant message / item that issued the call. Folding keeps a tail of turns intact. */
  turn: number;
  /** A call without a result cannot be folded: removing one side would break pairing. */
  complete: boolean;
  /** False when the result carries an image or another block we must not drop. */
  textOnly: boolean;
}

export interface FoldPlan {
  /** Round trips removed entirely (call and result both go away). */
  drop: readonly string[];
  /** Results whose body becomes the given text; the call stays where it is. */
  record: readonly { callId: string; text: string }[];
  /** Calls whose arguments become the read pointer; the call itself stays. */
  pointers: readonly string[];
}

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

/** Chars of strings the host externalised; only the host's size list knows them. */
export type Sizes = ReadonlyMap<string, number>;

const RETAINED_RE = /^__cindy_retained__:(.+)$/;

function serializedArgsChars(value: unknown): number {
  try { return value === undefined ? 0 : JSON.stringify(value).length; } catch { return 0; }
}

function stringChars(text: string, sizes: Sizes): number {
  const token = RETAINED_RE.exec(text)?.[1];
  return token === undefined ? text.length : (sizes.get(token) ?? text.length);
}

/** Chars of the text blocks of a result body; non-text blocks count as 0. */
function textChars(value: unknown, sizes: Sizes): number {
  if (typeof value === 'string') return stringChars(value, sizes);
  if (!Array.isArray(value)) return 0;
  let chars = 0;
  for (const block of value) {
    if (!isObject(block)) continue;
    if (typeof block.text === 'string') chars += stringChars(block.text, sizes);
    else if (typeof block.content === 'string') chars += stringChars(block.content, sizes);
  }
  return chars;
}

/** `JSON.stringify(value).length` without building the string; escapes are not counted. */
function jsonChars(value: unknown, sizes: Sizes): number {
  if (typeof value === 'string') return stringChars(value, sizes) + 2;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).length;
  if (value === null || value === undefined) return 4;
  if (Array.isArray(value)) {
    return value.reduce((sum, item) => sum + jsonChars(item, sizes), 2) + Math.max(0, value.length - 1);
  }
  const entries = Object.entries(value as Json);
  return entries.reduce((sum, [key, item]) => sum + key.length + 3 + jsonChars(item, sizes), 2) + Math.max(0, entries.length - 1);
}

/** Text of a tool result body, ignoring images and other non-text blocks. */
export function bodyText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  let text = '';
  for (const block of value) {
    if (!isObject(block)) continue;
    if (typeof block.text === 'string') text += block.text;
    else if (typeof block.content === 'string') text += block.content;
    else if (typeof block.input_text === 'string') text += block.input_text;
  }
  return text;
}

/** True when every block is text we may replace wholesale. */
function resultBlocksAreText(value: unknown): boolean {
  if (typeof value === 'string') return true;
  if (!Array.isArray(value)) return false;
  return value.every(block => isObject(block) && (typeof block.text === 'string' || typeof block.content === 'string'));
}

export function detectFormat(request: Json): WireFormat | null {
  if (Array.isArray(request.contents)) return 'gemini';
  if (Array.isArray(request.messages) && (request.messages as unknown[]).some(message => isObject(message) && message.role === 'toolResult')) return 'pi';
  if (Array.isArray(request.input)) return 'responses';
  if (!Array.isArray(request.messages)) return null;
  // OpenAI chat keeps results in `role: 'tool'` messages keyed by `tool_call_id`.
  const isChat = (request.messages as unknown[]).some(
    message => isObject(message) && (message.role === 'tool' || Array.isArray(message.tool_calls)));
  return isChat ? 'chat' : 'anthropic';
}

interface AnthropicSite {
  call: { msg: number; block: number };
  result?: { msg: number; block: number };
}

function anthropicSites(request: Json): Map<string, AnthropicSite> {
  const sites = new Map<string, AnthropicSite>();
  const messages = Array.isArray(request.messages) ? request.messages : [];
  for (let msg = 0; msg < messages.length; msg += 1) {
    const message = messages[msg];
    if (!isObject(message) || !Array.isArray(message.content)) continue;
    for (let block = 0; block < message.content.length; block += 1) {
      const item = message.content[block];
      if (!isObject(item)) continue;
      if (item.type === 'tool_use' && typeof item.id === 'string') {
        if (!sites.has(item.id)) sites.set(item.id, { call: { msg, block } });
        else sites.get(item.id)!.call = { msg, block };
      } else if (item.type === 'tool_result' && typeof item.tool_use_id === 'string') {
        const site = sites.get(item.tool_use_id) ?? { call: { msg: -1, block: -1 } };
        site.result = { msg, block };
        sites.set(item.tool_use_id, site);
      }
    }
  }
  return sites;
}

interface ResponsesSite {
  call: number;
  result?: number;
}

function responsesSites(request: Json): Map<string, ResponsesSite> {
  const sites = new Map<string, ResponsesSite>();
  const items = Array.isArray(request.input) ? request.input : [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!isObject(item)) continue;
    if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      if (typeof item.call_id !== 'string') continue;
      const site = sites.get(item.call_id) ?? { call: index };
      site.call = index;
      sites.set(item.call_id, site);
    } else if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
      if (typeof item.call_id !== 'string') continue;
      const site = sites.get(item.call_id) ?? { call: -1 };
      site.result = index;
      sites.set(item.call_id, site);
    }
  }
  return sites;
}

function anthropicTrips(request: Json, sizes: Sizes): TripInfo[] {
  const trips: TripInfo[] = [];
  for (const [callId, site] of anthropicSites(request)) {
    const message = (request.messages as unknown[])[site.call.msg];
    const call = isObject(message) && Array.isArray((message as Json).content)
      ? ((message as Json).content as unknown[])[site.call.block] : null;
    if (!isObject(call) || site.call.msg < 0) continue;
    const resultMessage = site.result ? (request.messages as unknown[])[site.result.msg] : null;
    const result = site.result && isObject(resultMessage) && Array.isArray((resultMessage as Json).content)
      ? ((resultMessage as Json).content as unknown[])[site.result.block] : null;
    const argsChars = serializedArgsChars(call.input);
    trips.push({
      callId,
      name: typeof call.name === 'string' ? call.name : '',
      argsChars,
      resultChars: isObject(result) ? textChars(result.content, sizes) : 0,
      isError: isObject(result) && result.is_error === true,
      tail: isObject(result) && result.is_error === true ? lastLine(textOf(result.content)) : '',
      turn: site.call.msg,
      complete: !!result,
      textOnly: isObject(result) ? resultBlocksAreText(result.content) : true,
    });
  }
  return trips;
}

function responsesTrips(request: Json, sizes: Sizes): TripInfo[] {
  const trips: TripInfo[] = [];
  const items = Array.isArray(request.input) ? request.input : [];
  let turn = -1;
  const turnOf = new Map<number, number>();
  const isCall = (item: unknown): boolean => isObject(item) && (item.type === 'function_call' || item.type === 'custom_tool_call');
  for (let index = 0; index < items.length; index += 1) {
    // Codex writes no assistant message between tool turns: a call that does not follow another call starts a turn.
    if (!isCall(items[index])) continue;
    if (!isCall(items[index - 1])) turn = index;
    turnOf.set(index, turn);
  }
  for (const [callId, site] of responsesSites(request)) {
    const call = isObject(items[site.call]) ? items[site.call] as Json : null;
    if (!call || site.call < 0) continue;
    const result = site.result !== undefined && isObject(items[site.result]) ? items[site.result] as Json : null;
    const rawArgs = typeof call.arguments === 'string' ? call.arguments : typeof call.input === 'string' ? call.input : '';
    trips.push({
      callId,
      name: typeof call.name === 'string' ? call.name : '',
      argsChars: stringChars(rawArgs, sizes),
      resultChars: stringChars(bodyText(result?.output), sizes),
      isError: false,
      tail: '',
      turn: turnOf.get(site.call) ?? 0,
      complete: !!result,
      textOnly: result ? resultBlocksAreText(result.output) : true,
    });
  }
  return trips;
}

interface ChatSite {
  msg: number;
  slot: number;
  result?: number;
}

function chatSites(request: Json): Map<string, ChatSite> {
  const sites = new Map<string, ChatSite>();
  const messages = Array.isArray(request.messages) ? request.messages : [];
  for (let msg = 0; msg < messages.length; msg += 1) {
    const message = messages[msg];
    if (!isObject(message)) continue;
    if (Array.isArray(message.tool_calls)) {
      for (let slot = 0; slot < (message.tool_calls as unknown[]).length; slot += 1) {
        const call = (message.tool_calls as unknown[])[slot];
        if (isObject(call) && typeof call.id === 'string') sites.set(call.id, { msg, slot });
      }
    }
    if (message.role === 'tool' && typeof message.tool_call_id === 'string') {
      const site = sites.get(message.tool_call_id) ?? { msg: -1, slot: -1 };
      site.result = msg;
      sites.set(message.tool_call_id, site);
    }
  }
  return sites;
}

function chatTrips(request: Json, sizes: Sizes): TripInfo[] {
  const trips: TripInfo[] = [];
  const messages = request.messages as unknown[];
  for (const [callId, site] of chatSites(request)) {
    if (site.msg < 0) continue;
    const owner = messages[site.msg];
    if (!isObject(owner) || !Array.isArray(owner.tool_calls)) continue;
    const call = (owner.tool_calls as unknown[])[site.slot];
    if (!isObject(call)) continue;
    const fn = isObject(call.function) ? call.function : {};
    const result = site.result === undefined ? null : messages[site.result];
    const body = isObject(result) ? bodyText(result.content) : '';
    trips.push({
      callId,
      name: typeof fn.name === 'string' ? fn.name : '',
      argsChars: typeof fn.arguments === 'string' ? fn.arguments.length : 0,
      resultChars: stringChars(body, sizes),
      isError: false,
      tail: '',
      turn: site.msg,
      complete: !!result,
      textOnly: isObject(result) ? resultBlocksAreText(result.content) : true,
    });
  }
  return trips;
}

interface GeminiSite {
  msg: number;
  part: number;
  result?: { msg: number; part: number };
}

function geminiSites(request: Json): Map<string, GeminiSite> {
  const sites = new Map<string, GeminiSite>();
  const contents = Array.isArray(request.contents) ? request.contents : [];
  for (let msg = 0; msg < contents.length; msg += 1) {
    const content = contents[msg];
    if (!isObject(content) || !Array.isArray(content.parts)) continue;
    for (let part = 0; part < (content.parts as unknown[]).length; part += 1) {
      const item = (content.parts as unknown[])[part];
      if (!isObject(item)) continue;
      const call = isObject(item.functionCall) ? item.functionCall : null;
      const result = isObject(item.functionResponse) ? item.functionResponse : null;
      const id = typeof call?.id === 'string' ? call.id : typeof result?.id === 'string' ? result.id : null;
      if (!id) continue;
      const site = sites.get(id) ?? { msg: -1, part: -1 };
      if (call) { site.msg = msg; site.part = part; }
      if (result) site.result = { msg, part };
      sites.set(id, site);
    }
  }
  return sites;
}

function geminiTrips(request: Json, sizes: Sizes): TripInfo[] {
  const trips: TripInfo[] = [];
  const contents = request.contents as unknown[];
  for (const [callId, site] of geminiSites(request)) {
    if (site.msg < 0) continue;
    const owner = contents[site.msg];
    if (!isObject(owner) || !Array.isArray(owner.parts)) continue;
    const call = (owner.parts as unknown[])[site.part];
    if (!isObject(call) || !isObject(call.functionCall)) continue;
    const fn = call.functionCall;
    let body = '';
    let textOnly = true;
    if (site.result) {
      const resultOwner = contents[site.result.msg];
      const part = isObject(resultOwner) && Array.isArray(resultOwner.parts)
        ? (resultOwner.parts as unknown[])[site.result.part] : null;
      const response = isObject(part) && isObject(part.functionResponse) ? part.functionResponse.response : null;
      body = textBodyOf(response);
      textOnly = !hasInlineData(response);
    }
    trips.push({
      callId,
      name: typeof fn.name === 'string' ? fn.name : '',
      argsChars: typeof fn.args === 'undefined' ? 0 : serializedArgsChars(fn.args),
      resultChars: stringChars(body, sizes),
      isError: false,
      tail: '',
      turn: site.msg,
      complete: !!site.result,
      textOnly,
    });
  }
  return trips;
}

/** Gemini wraps the body in `response`, which may be a string, `{output}` or parts. */
/** A Gemini response is free-form JSON; inline media is the one shape that cannot be folded into text. */
function hasInlineData(value: unknown, depth = 0): boolean {
  if (!isObject(value) || depth > 8) return false;
  if ('inlineData' in value || 'fileData' in value || 'blob' in value) return true;
  for (const inner of Object.values(value)) {
    if (Array.isArray(inner)) {
      if (inner.some((item) => hasInlineData(item, depth + 1))) return true;
    } else if (hasInlineData(inner, depth + 1)) return true;
  }
  return false;
}

function textBodyOf(response: unknown): string {
  if (typeof response === 'string') return response;
  if (!isObject(response)) return '';
  if (typeof response.output === 'string') return response.output;
  if (typeof response.content === 'string') return response.content;
  return Array.isArray(response.parts) ? bodyText(response.parts) : '';
}

/** Pi's internal messages; the bridge normally converts these to the provider wire first. */
function piTrips(request: Json, sizes: Sizes): TripInfo[] {
  const messages = Array.isArray(request.messages) ? request.messages as unknown[] : [];
  const results = new Map<string, { index: number; message: Json }>();
  messages.forEach((message, index) => {
    if (isObject(message) && message.role === 'toolResult' && typeof message.toolCallId === 'string') {
      results.set(message.toolCallId, { index, message });
    }
  });
  const trips: TripInfo[] = [];
  messages.forEach((message, index) => {
    if (!isObject(message) || message.role !== 'assistant' || !Array.isArray(message.content)) return;
    for (const block of message.content as unknown[]) {
      if (!isObject(block) || block.type !== 'toolCall' || typeof block.id !== 'string') continue;
      const found = results.get(block.id);
      const result = found?.message;
      const body = result ? textOf(result.content) : '';
      trips.push({
        callId: block.id,
        name: typeof block.name === 'string' ? block.name : '',
        argsChars: isObject(block.arguments) ? JSON.stringify(block.arguments).length : stringChars(textOf(block.arguments), sizes),
        resultChars: result ? (typeof result.content === 'string' ? stringChars(result.content, sizes) : textChars(result.content, sizes)) : 0,
        isError: result?.isError === true,
        tail: result?.isError === true ? lastLine(body) : '',
        turn: index,
        complete: found !== undefined,
        textOnly: result === undefined || resultBlocksAreText(result.content),
      });
    }
  });
  return trips;
}

function foldPi(request: Json, plan: FoldPlan): Json {
  const messages = request.messages as unknown[];
  const drop = new Set(plan.drop);
  const records = new Map(plan.record.map(entry => [entry.callId, entry.text]));
  const pointers = new Set(plan.pointers);
  const kept = messages.filter(message => {
    if (!isObject(message)) return true;
    if (message.role === 'toolResult') return !drop.has(String(message.toolCallId ?? ''));
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      message.content = (message.content as unknown[]).filter(block => {
        if (!isObject(block) || block.type !== 'toolCall') return !drop.has('');
        return !drop.has(String(block.id));
      });
      return (message.content as unknown[]).length > 0;
    }
    return true;
  });
  for (const message of kept) {
    if (!isObject(message)) continue;
    if (message.role === 'toolResult') {
      const text = records.get(String(message.toolCallId ?? ''));
      if (text !== undefined) message.content = [{ type: 'text', text }];
    } else if (message.role === 'assistant' && Array.isArray(message.content)) {
      message.content = (message.content as unknown[]).map(block => {
        if (!isObject(block) || block.type !== 'toolCall') return block;
        const copy = { ...block };
        if (pointers.has(String(copy.id))) copy.arguments = foldedArguments(String(copy.id));
        return copy;
      });
    }
  }
  request.messages = kept;
  return request;
}

export function listTrips(request: Json, sizes: Sizes = new Map()): TripInfo[] {
  const format = detectFormat(request);
  if (format === 'pi') return piTrips(request, sizes);
  if (format === 'anthropic') return anthropicTrips(request, sizes);
  if (format === 'responses') return responsesTrips(request, sizes);
  if (format === 'chat') return chatTrips(request, sizes);
  if (format === 'gemini') return geminiTrips(request, sizes);
  return [];
}

/** Deep copy with the fold applied. Never mutates the input request. */
export function foldTrips(request: Json, plan: FoldPlan): Json {
  const format = detectFormat(request);
  if (!format) return structuredClone(request);
  const copy = structuredClone(request) as Json;
  const original = [...((copy[LIST_KEY[format]] as unknown[]) ?? [])];
  FOLDERS[format](copy, plan);
  mergeAcrossGaps(copy, format, original);
  return copy;
}

const FOLDERS: Record<WireFormat, (request: Json, plan: FoldPlan) => Json> = {
  anthropic: foldAnthropic,
  responses: foldResponses,
  chat: foldChat,
  gemini: foldGemini,
  pi: foldPi,
};

function foldAnthropic(request: Json, plan: FoldPlan): Json {
  const sites = anthropicSites(request);
  const drop = new Set(plan.drop);
  const record = new Map(plan.record.map(entry => [entry.callId, entry.text]));
  const messages = request.messages as unknown[];

  const removals = new Map<number, Set<number>>();
  const dropBlock = (msg: number, block: number) => {
    if (msg < 0) return;
    const set = removals.get(msg) ?? new Set<number>();
    set.add(block);
    removals.set(msg, set);
  };
  for (const callId of drop) {
    const site = sites.get(callId);
    if (!site || !site.result) continue;
    dropBlock(site.call.msg, site.call.block);
    dropBlock(site.result.msg, site.result.block);
    dropReasoning(messages[site.call.msg], 'content', isAnthropicReasoning, block => dropBlock(site.call.msg, block));
    for (let previous = site.call.msg - 1; previous >= 0; previous -= 1) {
      const message = messages[previous];
      if (!isObject(message) || message.role !== 'assistant' || !Array.isArray(message.content)) break;
      const blocks = message.content as unknown[];
      if (!blocks.every(block => isObject(block) && isAnthropicReasoning(block))) break;
      for (let index = 0; index < blocks.length; index += 1) dropBlock(previous, index);
    }
  }
  for (const [callId, text] of record) {
    const site = sites.get(callId);
    if (!site || !site.result) continue;
    const message = messages[site.result.msg];
    if (!isObject(message) || !Array.isArray((message as Json).content)) continue;
    const block = ((message as Json).content as unknown[])[site.result.block];
    if (!isObject(block)) continue;
    block.content = [{ type: 'text', text }];
  }
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site || site.call.msg < 0) continue;
    const message = messages[site.call.msg];
    if (!isObject(message) || !Array.isArray(message.content)) continue;
    const block = (message.content as unknown[])[site.call.block];
    if (isObject(block)) block.input = foldedArguments(callId);
    dropReasoning(message, 'content', isAnthropicReasoning, block => dropBlock(site.call.msg, block));
  }

  for (const [msg, blocks] of removals) {
    const message = messages[msg];
    if (!isObject(message) || !Array.isArray((message as Json).content)) continue;
    const content = (message as Json).content as unknown[];
    message.content = content.filter((_, index) => !blocks.has(index));
  }
  request.messages = messages.filter(message =>
    isObject(message) && (!Array.isArray((message as Json).content) || ((message as Json).content as unknown[]).length > 0));
  return request;
}

function foldResponses(request: Json, plan: FoldPlan): Json {
  const sites = responsesSites(request);
  const drop = new Set(plan.drop);
  const record = new Map(plan.record.map(entry => [entry.callId, entry.text]));
  const items = request.input as unknown[];

  const removed = new Set<number>();
  for (const callId of drop) {
    const site = sites.get(callId);
    if (!site || site.result === undefined) continue;
    removed.add(site.call);
    removed.add(site.result);
    let before = site.call - 1;
    while (before >= 0) {
      const previous = items[before];
      if (!isObject(previous) || previous.type !== 'reasoning') break;
      removed.add(before);
      before -= 1;
    }
  }
  for (const [callId, text] of record) {
    const site = sites.get(callId);
    if (!site || site.result === undefined) continue;
    const item = items[site.result];
    if (!isObject(item)) continue;
    item.output = text;
  }
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site || site.result === undefined) continue;
    const item = items[site.call];
    if (isObject(item)) {
      item.arguments = JSON.stringify(foldedArguments(callId));
      if ('input' in item) item.input = item.arguments;
    }
  }
  request.input = items.filter((_, index) => !removed.has(index));
  return request;
}

function foldChat(request: Json, plan: FoldPlan): Json {
  const sites = chatSites(request);
  const messages = request.messages as unknown[];
  // Pointers first: dropping sibling calls below renumbers `tool_calls` slots.
  for (const callId of plan.pointers) {
    const site = sites.get(callId);
    if (!site || site.msg < 0) continue;
    const owner = messages[site.msg];
    const call = isObject(owner) && Array.isArray(owner.tool_calls) ? (owner.tool_calls as unknown[])[site.slot] : undefined;
    const fn = isObject(call) ? call.function : undefined;
    if (isObject(fn)) fn.arguments = JSON.stringify(foldedArguments(callId));
  }
  const removed = new Set<number>();
  for (const callId of plan.drop) {
    const site = sites.get(callId);
    if (!site || site.result === undefined || site.msg < 0) continue;
    removed.add(site.result);
    const owner = messages[site.msg];
    if (isObject(owner) && Array.isArray(owner.tool_calls)) {
      owner.tool_calls = (owner.tool_calls as unknown[]).filter((_, index) => index !== site.slot);
    }
  }
  for (const entry of plan.record) {
    const site = sites.get(entry.callId);
    if (!site || site.result === undefined) continue;
    const item = messages[site.result];
    if (isObject(item)) item.content = entry.text;
  }
  request.messages = messages.filter((_, index) => !removed.has(index));
  return request;
}

function foldGemini(request: Json, plan: FoldPlan): Json {
  const sites = geminiSites(request);
  const contents = request.contents as unknown[];
  const removals = new Map<number, Set<number>>();
  const dropPart = (msg: number, part: number) => {
    const set = removals.get(msg) ?? new Set<number>();
    set.add(part);
    removals.set(msg, set);
  };
  for (const callId of plan.drop) {
    const site = sites.get(callId);
    if (!site || !site.result) continue;
    dropPart(site.msg, site.part);
    dropPart(site.result.msg, site.result.part);
    dropReasoning(contents[site.msg], 'parts', isGeminiThought, part => dropPart(site.msg, part));
  }
  for (const entry of plan.record) {
    const site = sites.get(entry.callId);
    if (!site || !site.result) continue;
    const owner = contents[site.result.msg];
    if (!isObject(owner) || !Array.isArray(owner.parts)) continue;
    const part = (owner.parts as unknown[])[site.result.part];
    if (!isObject(part) || !isObject(part.functionResponse)) continue;
    part.functionResponse.response = { output: entry.text };
  }
  for (const callId of plan.pointers) {
    if (plan.record.some(entry => entry.callId === callId)) continue;
    const site = sites.get(callId);
    if (!site) continue;
    const owner = contents[site.msg];
    const part = isObject(owner) && Array.isArray(owner.parts) ? (owner.parts as unknown[])[site.part] : undefined;
    const fn = isObject(part) ? part.functionCall : undefined;
    if (isObject(fn)) fn.args = foldedArguments(callId);
  }
  for (const [msg, parts] of removals) {
    const owner = contents[msg];
    if (!isObject(owner) || !Array.isArray(owner.parts)) continue;
    owner.parts = (owner.parts as unknown[]).filter((_, index) => !parts.has(index));
  }
  request.contents = contents.filter(owner =>
    isObject(owner) && (!Array.isArray(owner.parts) || (owner.parts as unknown[]).length > 0));
  return request;
}

/** Reasoning cannot be re-sent without the call it produced; it goes with the call. */
function dropReasoning(owner: unknown, list: 'content' | 'parts', isReason: (block: unknown) => boolean, drop: (index: number) => void): void {
  if (!isObject(owner) || !Array.isArray(owner[list])) return;
  (owner[list] as unknown[]).forEach((block, index) => {
    if (isReason(block)) drop(index);
  });
}

const isAnthropicReasoning = (block: unknown): boolean =>
  isObject(block) && (block.type === 'thinking' || block.type === 'redacted_thinking');

const isGeminiThought = (part: unknown): boolean => isObject(part) && part.thought === true;

/**
 * Dropping a round trip can leave two messages of the same role next to each
 * other (Anthropic rejects that). Merge those, and only those: neighbours that
 * were already adjacent in the request stay exactly as they were. Order inside
 * is preserved.
 */
function mergeAcrossGaps(request: Json, format: WireFormat, original: readonly unknown[]): void {
  const list = request[LIST_KEY[format]];
  if (!Array.isArray(list)) return;
  const kept = new Set(list as unknown[]);
  const out: Json[] = [];
  let gap = false;
  for (const raw of original) {
    if (!kept.has(raw)) {
      gap = true;
      continue;
    }
    const prev = out[out.length - 1];
    const same =
      gap &&
      isObject(prev) &&
      isObject(raw) &&
      raw.role === prev.role &&
      raw.role !== 'system' &&
      (format !== 'responses' || (raw.type === 'message' && prev.type === 'message'));
    gap = false;
    if (!same) {
      if (isObject(raw)) out.push(raw);
      continue;
    }
    const item = raw as Json;
    if (format === 'gemini') {
      prev!.parts = [...((prev!.parts as unknown[]) ?? []), ...((item.parts as unknown[]) ?? [])];
    } else if (format === 'chat') {
      const blocks = (message: Json): unknown[] =>
        typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : Array.isArray(message.content) ? message.content : [];
      prev!.content = [...blocks(prev!), ...blocks(item)];
      prev!.tool_calls = [...((prev!.tool_calls as unknown[]) ?? []), ...((item.tool_calls as unknown[]) ?? [])];
    } else {
      prev!.content = [...((prev!.content as unknown[]) ?? []), ...((item.content as unknown[]) ?? [])];
    }
  }
  request[LIST_KEY[format]] = out;
}
