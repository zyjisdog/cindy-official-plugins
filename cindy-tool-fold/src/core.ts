/**
 * Tool-payload fold kernel: harness-neutral decisions and text.
 *
 * Nothing here knows pi, Claude Code, Codex or a wire format. Callers normalize a
 * conversation into `FoldTrip` (see `TripView`): a tool round-trip, its calls, and for
 * each call how long the arguments and the result are. The kernel decides which trips
 * to fold and renders exactly the text that goes back on the wire.
 *
 * Why a kernel at all: the decisions below were tuned by replaying real sessions
 * (36k-char batches land in the money-optimum plateau; folding results only loses on
 * cost because a record line costs ~160 chars). Those numbers are about payload, not
 * about a harness, so every adapter must make the same decisions with the same text.
 */

/** A read call the model can copy: the arguments are the object the schema accepts. */
export interface ReadCallArgs {
  /** Host-owned handle of a folded result (stable across requests and worker recycling). */
  token?: string;
  offset?: number;
  limit?: number;
  batch?: string;
  call_id?: string;
  at?: number;
  part?: 'call' | 'result';
}

export const READ_TOOL = 'cindy_toolfold_read';

/** One-line excerpt width. */
export const LINE_CHARS = 160;
/** A record line (name, counters, head, pointer) is roughly this long. */
export const RECORD_ESTIMATE_CHARS = 160;

/** Every pointer record starts with this. Recognised only to skip a trip, never to restore bytes. */
export const RECORD_PREFIX = '[folded] ';
/** Below this, folding a trip cannot pay for the record that replaces it. */
export const MIN_REMOVABLE_CHARS = 80;
/** How many failed tool names a batch record names before it stops counting. */
export const FAILED_SHOWN = 3;

export interface FoldLimits {
  /** Keep the newest N trips verbatim so the model always sees its current work. */
  keep: number;
  /** Fold once this many removable calls pile up... */
  minPairs: number;
  /** ...or once this many removable chars do. */
  minChars: number;
  /** Fold arguments longer than this; 0 turns argument folding off. */
  argFoldChars: number;
}

export const DEFAULT_LIMITS: FoldLimits = { keep: 4, minPairs: 32, minChars: 36_000, argFoldChars: 200 };

/** One call inside a trip, as far as the kernel is concerned. */
export interface CallView {
  /** Harness identity of the call, echoed in pointers. */
  id: string;
  name: string;
  /** `JSON.stringify(arguments).length`. */
  argsChars: number;
  /** True when replacing the arguments with a pointer makes the call shorter. */
  pointerShorter: boolean;
  /** Text chars of the result, 0 when the call has no result. */
  resultChars: number;
  isError?: boolean;
  /** First line of the result, already collapsed by the adapter. */
  head?: string;
  /** Last line of the result, already collapsed by the adapter. */
  tail?: string;
  /** Lines in the result. */
  lines?: number;
}

/** One round-trip: the calls a single assistant message made, and their results. */
export interface TripView {
  calls: CallView[];
  /** False when the trip carries an image or any other non-text block. */
  foldable: boolean;
  /** Id of the call whose result is the trip's last result; the batch record takes its place. */
  lastResultCallId: string | null;
}

/** What the kernel decided for one trip. */
export interface TripDecision {
  /** Payload chars of the trip, as the batch record reports them. */
  payloadChars: number;
  /** Chars that disappear from the request when this trip is folded. */
  removable: number;
  /** Calls that lose something. */
  removableCalls: number;
}

/** A batch of trips that disappear behind one record. */
export interface BatchPlan {
  /** 1-based ordinal in the history: "r1", "r2", ... Derived, never stored. */
  batchId: string;
  /**
   * Indexes into the trips the plan was computed from, oldest first. A member
   * loses its call, its result and the reasoning that produced the call; text
   * the model wrote beside the call stays, because nothing can bring it back.
   */
  members: number[];
  /** Index of the member whose last result carries the record. */
  anchor: number;
  /** Id of the call that owns the anchor result. */
  anchorCallId: string | null;
  /** Replace the anchor call's arguments with a pointer. */
  foldAnchorArgs: boolean;
  /** Text that replaces the anchor result. */
  record: string;
}

export interface HistoryPlan {
  /** Index of the newest trip that may be folded; trips at or after it stay verbatim. */
  boundary: number;
  batches: BatchPlan[];
}

// ---------------------------------------------------------------------------
// Byte safety. Every truncation in this feature goes through these two, so a
// fold can never split a surrogate pair and hand the model half an emoji: the
// text we write is text the provider will accept.
// ---------------------------------------------------------------------------

/** The largest index <= end that does not split a surrogate pair. */
export function cutBefore(text: string, end: number): number {
  if (end >= text.length) return text.length;
  if (end <= 0) return 0;
  const code = text.charCodeAt(end);
  return code >= 0xdc00 && code <= 0xdfff ? end - 1 : end;
}

export function clipText(value: unknown, limit: number): string {
  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  return text.length > limit ? text.slice(0, cutBefore(text, limit)) : text;
}

/** Collapse whitespace and clip to one line. */
export function oneLine(value: unknown, limit = LINE_CHARS): string {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${clipText(text, limit - 1)}\u2026` : text;
}

/** Count lines without allocating one string per line. */
export function countLines(text: string): number {
  let count = 1;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) count += 1;
  return count;
}

/** First non-blank line, collapsed. */
export function firstLine(text: string): string {
  let start = 0;
  while (start <= text.length) {
    const found = text.indexOf('\n', start);
    const end = found === -1 ? text.length : found;
    const line = oneLine(text.slice(start, cutBefore(text, end)));
    if (line) return line;
    start = end + 1;
  }
  return '';
}

/** Last non-blank line, collapsed. */
export function lastLine(text: string): string {
  let end = text.length;
  while (end > 0) {
    const start = text.lastIndexOf('\n', end - 1) + 1;
    const line = oneLine(text.slice(start, cutBefore(text, end)));
    if (line) return line;
    end = start - 1;
  }
  return '';
}

/** Text of a message body: a bare string, or the `text` blocks of a block array. */
export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content as Array<{ type?: string; text?: unknown }>) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// Text the model reads. One renderer per shape, so every adapter prints the
// same bytes and a model that copies an example has sent a valid call.
// ---------------------------------------------------------------------------

const READ_ARG_ORDER: Array<keyof ReadCallArgs> = ['token', 'batch', 'call_id', 'at', 'part', 'offset', 'limit'];

/** Render a read call: only the arguments the schema accepts, in schema order. */
export function readCallText(args: ReadCallArgs): string {
  const out: ReadCallArgs = {};
  for (const name of READ_ARG_ORDER) {
    const value = args[name];
    if (value !== undefined) Object.assign(out, { [name]: value });
  }
  return `${READ_TOOL}(${JSON.stringify(out)})`;
}

/** The subject line of a call: the one datum that says what it acted on. */
export function callSubject(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null;
  const record = args as Record<string, unknown>;
  const path = record.file_path ?? record.path ?? record.notebook_path ?? record.filePath ?? record.target_file;
  if (typeof path === 'string' && path) return oneLine(path);
  const command = record.command;
  if (typeof command === 'string' && command) return oneLine(oneLine(command).split(/&&|;|\|/)[0] ?? '');
  const query = record.query;
  if (typeof query === 'string' && query) return oneLine(query);
  if (typeof record.url === 'string' && record.url) return oneLine(record.url);
  return null;
}

/** The pointer that replaces folded arguments. */
export function foldedArguments(id: string): { __folded: true; call: string } {
  return { __folded: true, call: id };
}

/** True when the pointer is shorter than the arguments it replaces. */
export function pointerShorter(id: string, argsChars: number): boolean {
  return JSON.stringify(foldedArguments(id)).length < argsChars;
}

export interface BatchRecordInput {
  /** Calls replaced by pointers. */
  dropped: number;
  /** Tool name -> calls. */
  names: Map<string, number>;
  /** Chars that disappeared from the request. */
  chars: number;
  /** One `"<tool>: <last line of the error>"` entry per failed call among the folded ones. */
  failed: string[];
  batchId: string;
}

/** The one line that says what was folded and how to read it back. */
export function batchRecordText(input: BatchRecordInput): string {
  const tally = [...input.names.keys()]
    .sort()
    .map((name) => `${oneLine(name)} ${input.names.get(name)}`)
    .join(', ');
  let failed = '';
  if (input.failed.length > 0) {
    const shown = input.failed.slice(0, FAILED_SHOWN).map(entry => oneLine(entry));
    const more = input.failed.length - shown.length;
    failed = `, ${input.failed.length} failed (${shown.join('; ')}${more > 0 ? `; +${more} more` : ''})`;
  }
  const records = input.dropped === 1 ? 'round-trip' : 'round-trips';
  return `[folded] ${input.dropped} ${records}, ${tally}, ${input.chars} chars${failed}, read with ${readCallText({ batch: input.batchId })}`;
}

// ---------------------------------------------------------------------------
// Decisions. Every rule below is a pure function of the trip and the limits:
// the newest `keep` trips stay verbatim, a trip carrying non-text blocks is
// never touched, and a trip with nothing to remove is left alone.
// ---------------------------------------------------------------------------

export function decideTrip(trip: TripView, limits: FoldLimits): TripDecision {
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
  // A dropped trip loses its arguments too, so even a trip of cheap arguments can pay.
  const drop = Math.max(0, payloadChars - trip.calls.length * RECORD_ESTIMATE_CHARS);
  if (drop > removable) removable = drop;
  if (drop >= MIN_REMOVABLE_CHARS) removableCalls = trip.calls.length;
  return { payloadChars, removable, removableCalls };
}

/** Per-call rule the anchor uses: fold the arguments only past the budget. */
export function foldsArguments(call: CallView, limits: FoldLimits): boolean {
  return limits.argFoldChars > 0 && call.argsChars > limits.argFoldChars && call.pointerShorter;
}

/**
 * Partition the history's round-trips into batches.
 *
 * A pure function of the trips in front of it. It replays the requests the
 * way they happened: after each completed round-trip the window of the newest
 * `keep` calls moves, the trips that just left it join the pending set, and the
 * whole pending set becomes one batch as soon as it reaches `minPairs` calls or
 * `minChars` chars. Nothing is remembered between requests, so the same history
 * prefix always plans the same batches (and the same records) wherever the
 * request is built. A trailing run below the gate folds nothing.
 */
export function planHistory(trips: readonly TripView[], limits: FoldLimits = DEFAULT_LIMITS): HistoryPlan {
  const decisions = trips.map((trip) => decideTrip(trip, limits));

  const batches: BatchPlan[] = [];
  let members: number[] = [];
  let calls = 0;
  let chars = 0;
  let next = 0;
  const close = (): void => {
    const anchor = members[members.length - 1]!;
    const trip = trips[anchor]!;
    const names = new Map<string, number>();
    const failed: string[] = [];
    let payloadChars = 0;
    for (const index of members) {
      for (const call of trips[index]!.calls) {
        names.set(call.name, (names.get(call.name) ?? 0) + 1);
        if (call.isError) failed.push(call.name + (call.tail ? `: ${call.tail}` : ''));
      }
      payloadChars += decisions[index]!.payloadChars;
    }
    const batchId = `r${batches.length + 1}`;
    const anchorCall = trip.calls.find((call) => call.id === trip.lastResultCallId) ?? null;
    batches.push({
      batchId,
      members,
      anchor,
      anchorCallId: anchorCall ? anchorCall.id : null,
      foldAnchorArgs: anchorCall !== null && foldsArguments(anchorCall, limits),
      record: batchRecordText({ dropped: members.length, names, chars: payloadChars, failed, batchId }),
    });
    members = [];
    calls = 0;
    chars = 0;
  };
  // One request per completed round-trip. `boundary` is the first trip of the
  // newest-`keep`-calls window for the request that ends at `newest`.
  let boundary = 0;
  let windowCalls = 0;
  for (let newest = 0; newest < trips.length; newest += 1) {
    windowCalls += trips[newest]!.calls.length;
    while (boundary < trips.length && windowCalls - trips[boundary]!.calls.length >= limits.keep) {
      windowCalls -= trips[boundary]!.calls.length;
      boundary += 1;
    }
    // The trips that just left the window are candidates for the next batch.
    for (; next < boundary; next += 1) {
      const trip = trips[next]!;
      if (!trip.foldable || decisions[next]!.removable < MIN_REMOVABLE_CHARS) continue;
      members.push(next);
      calls += decisions[next]!.removableCalls;
      chars += decisions[next]!.removable;
    }
    if (calls >= limits.minPairs || chars >= limits.minChars) close();
  }
  return { boundary, batches };
}
