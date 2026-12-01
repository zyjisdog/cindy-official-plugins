import {
  DEFAULT_LIMITS,
  pointerShorter,
  planHistory,
  type FoldLimits,
  type HistoryPlan,
  type TripView,
} from './core';
import { foldTrips, listTrips, type FoldPlan, type Json, type Sizes, type TripInfo } from './wire';

/**
 * Wire round trips grouped by the turn that issued them, in history order.
 * The kernel only sees this view; where a call sits on the wire stays here.
 */
export function tripViews(calls: readonly TripInfo[]): TripView[] {
  const trips: TripView[] = [];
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
      tail: call.tail,
    });
    trip.lastResultCallId = call.callId;
    trip.foldable = trip.foldable && call.complete && call.textOnly;
  }
  return trips;
}

/** Kernel plan lowered to what the wire layer executes. */
export function wirePlan(trips: readonly TripView[], plan: HistoryPlan): FoldPlan {
  const drop: string[] = [];
  const record: { callId: string; text: string }[] = [];
  const pointers: string[] = [];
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

/** Sizes of the strings the host externalised, keyed by retention token. */
export function sizesFrom(retained: unknown): Sizes {
  const sizes = new Map<string, number>();
  if (!Array.isArray(retained)) return sizes;
  for (const item of retained as { token?: unknown; chars?: unknown }[]) {
    if (item && typeof item.token === 'string' && typeof item.chars === 'number') sizes.set(item.token, item.chars);
  }
  return sizes;
}

export function planFold(
  request: Json,
  sizes: Sizes = new Map(),
  limits: FoldLimits = DEFAULT_LIMITS,
): { next: Json; plan: HistoryPlan; trips: TripView[] } {
  const trips = tripViews(listTrips(request, sizes));
  const plan = planHistory(trips, limits);
  return { next: plan.batches.length > 0 ? foldTrips(request, wirePlan(trips, plan)) : request, plan, trips };
}
