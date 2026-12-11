import { db } from '../config/database';
import { contactSummaries, type ContactSummary } from './professionals';
import { buildCareSoFar } from './careSoFar';

/**
 * Health alerts: the "this has gone on long enough, talk to the GP" nudges.
 *
 * Two situations raise one:
 *
 * 1. A current illness or injury has had symptoms above moderate severity
 *    for more than two days straight (a cold that keeps getting worse).
 * 2. An injury is still unresolved a couple of months after it happened
 *    (a sprained ankle that still hurts five months on).
 *
 * Alerts are computed from the condition and symptom records; nothing is
 * stored. Dismissals reuse the attention_dismissals table via each alert's
 * stable key.
 */

/** Above moderate on the 1 to 10 symptom scale (5 to 6 is moderate). Used as
 * the trigger level for a condition that has no baseline set. */
const HIGH_SEVERITY = 7;
/** How long symptoms must stay above the trigger level before an alert. */
const PERSISTENT_DAYS = 2;

/**
 * The severity a symptom must reach before it counts as elevated for its
 * condition. When the condition has a baseline (the person's normal level),
 * the trigger is one step above that normal, so a chronic condition that sits
 * high every day only alerts on a genuine flare. Without a baseline it falls
 * back to the fixed above-moderate level.
 */
function triggerLevel(baseline: number | null): number {
  return baseline != null ? baseline + 1 : HIGH_SEVERITY;
}
/** How long an injury may stay unresolved before an alert is raised. */
const INJURY_STALE_DAYS = 60;

/** Condition categories that describe a passing health event, not a permanent condition. */
const TEMPORARY_CATEGORIES = new Set(['illness', 'injury', 'post_operative', 'recovery', 'chronic_flare', 'acute_illness']);

interface ConditionRow {
  id: string;
  care_profile_id: string;
  name: string;
  status: string | null;
  started_on: Date | string | null;
  resolved_on: Date | string | null;
  is_temporary: boolean | null;
  is_permanent: boolean | null;
  condition_type: string | null;
  expected_duration: string | null;
  category: string | null;
  /** The person's normal severity for this condition, when set. */
  baseline_severity: number | null;
  created_at: Date | string;
}

export interface HealthAlertSymptom {
  id: string;
  name: string;
  severity: number;
}

/** The GP to contact, as someone to call. */
export type HealthAlertGp = ContactSummary;

export interface HealthAlert {
  /** Stable identifier, also used for dismissal. */
  key: string;
  profile_id: string;
  profile_name: string;
  kind: 'persistent_symptoms' | 'unresolved_injury';
  condition_id: string;
  condition_name: string;
  condition_category: string | null;
  /** The person's normal severity for this condition, when a baseline is set. */
  baseline: number | null;
  /** When the situation began: symptoms went above the trigger level, or the injury happened. */
  since: string;
  /** Whole days since then. */
  days: number;
  /** The condition's unresolved symptoms with their current severity. */
  symptoms: HealthAlertSymptom[];
  /** The profile's GP, when one is linked. */
  gp: HealthAlertGp | null;
  /** The last visit or hospital day for this illness, when there was one. */
  last_seen_at: string | null;
  /** True when the symptoms have climbed above where they were at that visit. */
  worse_since_seen: boolean;
  /** Something already being arranged for it, such as a specialist not booked yet. Named instead of the GP. */
  waiting_on: { title: string; provider_name: string | null; since: string } | null;
}

/**
 * A condition that belongs in Current Health: something the person is
 * going through right now, not a permanent or long-term condition.
 * Exported so the alert rules and any callers classify the same way.
 */
export function isCurrentHealthCondition(c: {
  status?: string | null;
  resolved_on?: Date | string | null;
  is_permanent?: boolean | null;
  is_temporary?: boolean | null;
  condition_type?: string | null;
  expected_duration?: string | null;
  category?: string | null;
}): boolean {
  if (c.status === 'resolved' || c.resolved_on) return false;
  if (c.is_permanent) return false;
  if (c.category === 'neurotype' || c.category === 'disability') return false;
  if (c.category && TEMPORARY_CATEGORIES.has(c.category)) return true;
  if (c.is_temporary) return true;
  if (c.condition_type === 'acute') return true;
  if (c.expected_duration === 'self_limiting' || c.expected_duration === 'short_term') return true;
  return false;
}

const dayMs = 24 * 60 * 60 * 1000;

/**
 * How long a visit for the illness keeps its health alert quiet. Care is
 * moving: the person has been seen, so telling them to see the GP would only
 * tell them to do what they have just done.
 */
export const SEEN_QUIET_DAYS = 14;

/**
 * The severity a symptom had at a moment: the last reading at or before it,
 * or null when the symptom was not being tracked yet.
 */
function severityAt(course: Array<{ severity: number; recorded_at: Date | string }>, at: number): number | null {
  let found: number | null = null;
  for (const r of course) {
    if (new Date(r.recorded_at).getTime() <= at) found = r.severity;
    else break;
  }
  return found;
}

const toIso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

/**
 * Compute the health alerts for a set of profiles. Dismissed keys are
 * filtered by the caller, which knows whose dismissals apply.
 */
export async function gatherHealthAlerts(
  profiles: Array<{ id: string; name: string }>
): Promise<HealthAlert[]> {
  if (profiles.length === 0) return [];
  const profileIds = profiles.map((p) => p.id);
  const nameByProfile = new Map(profiles.map((p) => [p.id, p.name]));

  // Current health conditions (passing illnesses and injuries) always qualify;
  // so does any long-term condition that has a baseline set, so its flares
  // above that normal level are watched too.
  const conditions = (
    await db<ConditionRow>('medical_conditions')
      .whereIn('care_profile_id', profileIds)
      .whereNull('resolved_on')
      .where((qb) => qb.whereNull('status').orWhereNot('status', 'resolved'))
  ).filter((c) => isCurrentHealthCondition(c) || c.baseline_severity != null);
  if (conditions.length === 0) return [];
  const conditionIds = conditions.map((c) => c.id);
  const conditionById = new Map(conditions.map((c) => [c.id, c]));
  // Each symptom's trigger level comes from its condition's baseline.
  const triggerForSymptom = (conditionId: string): number =>
    triggerLevel(conditionById.get(conditionId)?.baseline_severity ?? null);

  // Every unresolved symptom of those conditions, plus the reading history
  // of the ones currently above moderate (to see how long they have been).
  const symptoms: Array<{ id: string; condition_id: string; name: string; severity: number; noted_at: Date | string }> =
    await db('condition_symptoms')
      .whereIn('condition_id', conditionIds)
      .whereNull('resolved_at')
      .select('id', 'condition_id', 'name', 'severity', 'noted_at');
  const highSymptomIds = symptoms.filter((s) => s.severity >= triggerForSymptom(s.condition_id)).map((s) => s.id);
  const readings: Array<{ symptom_id: string; severity: number; recorded_at: Date | string }> = highSymptomIds.length
    ? await db('condition_symptom_readings')
        .whereIn('symptom_id', highSymptomIds)
        .orderBy('recorded_at', 'asc')
        .select('symptom_id', 'severity', 'recorded_at')
    : [];
  const readingsBySymptom = new Map<string, Array<{ severity: number; recorded_at: Date | string }>>();
  for (const r of readings) {
    const arr = readingsBySymptom.get(r.symptom_id) ?? [];
    arr.push(r);
    readingsBySymptom.set(r.symptom_id, arr);
  }

  // When did each high symptom last go above its trigger level? The start of
  // the trailing run of readings at or above that level.
  const highSince = new Map<string, number>();
  for (const s of symptoms) {
    const trigger = triggerForSymptom(s.condition_id);
    if (s.severity < trigger) continue;
    const course = readingsBySymptom.get(s.id) ?? [];
    let runStart: number | null = null;
    for (const r of course) {
      if (r.severity >= trigger) {
        if (runStart === null) runStart = new Date(r.recorded_at).getTime();
      } else {
        runStart = null;
      }
    }
    highSince.set(s.id, runStart ?? new Date(s.noted_at).getTime());
  }

  // The GP linked to each profile, for the "contact their GP" suggestion.
  const gpRows: Array<{
    care_profile_id: string;
    id: string;
    name: string;
    organisation: string | null;
    phone: string | null;
    booking_link: string | null;
  }> = await db('care_profile_providers as cpp')
    .join('providers as p', 'cpp.provider_id', 'p.id')
    .whereIn('cpp.care_profile_id', profileIds)
    .where('p.provider_type', 'gp')
    // Their main GP: the one marked main, else the first linked, never one
    // they no longer see.
    .whereNull('cpp.ended_on')
    .orderBy([{ column: 'cpp.is_main', order: 'desc' }, { column: 'cpp.created_at', order: 'asc' }])
    .select('cpp.care_profile_id', 'p.id', 'p.name', 'p.organisation', 'p.phone', 'p.booking_link');
  // Who to call, in the same shape as every other contact.
  const summaries = await contactSummaries(db, gpRows.map((g) => g.id));
  const gpByProfile = new Map<string, HealthAlertGp>();
  for (const g of gpRows) {
    const sum = summaries.get(g.id);
    if (!gpByProfile.has(g.care_profile_id) && sum) gpByProfile.set(g.care_profile_id, sum);
  }

  const symptomsByCondition = new Map<string, typeof symptoms>();
  for (const s of symptoms) {
    const arr = symptomsByCondition.get(s.condition_id) ?? [];
    arr.push(s);
    symptomsByCondition.set(s.condition_id, arr);
  }

  // What is already being done about each illness: visits, bookings,
  // hospital and the steps still being arranged.
  const care = await buildCareSoFar(conditions);
  const now = Date.now();

  /**
   * Whether care is moving for this illness, which keeps the alert quiet:
   * seen in the last fortnight, or a visit booked ahead. Either way the alert
   * comes back the moment a symptom is worse than it was at the last visit.
   */
  const careState = (conditionId: string, watched: typeof symptoms) => {
    const cs = care.get(conditionId);
    const lastSeen = cs?.last_seen_at ? new Date(cs.last_seen_at).getTime() : null;
    const seenRecently = lastSeen !== null && now - lastSeen <= SEEN_QUIET_DAYS * dayMs;
    const bookedAhead = (cs?.visits_ahead.length ?? 0) > 0;
    // Worse only matters while care would otherwise keep the alert quiet;
    // past that window the alert is back in its usual form anyway.
    const worse =
      (seenRecently || bookedAhead) &&
      lastSeen !== null &&
      watched.some((s) => {
        const then = severityAt(readingsBySymptom.get(s.id) ?? [], lastSeen);
        // Not tracked at the visit: new since then, so it was not seen.
        return then === null ? new Date(s.noted_at).getTime() > lastSeen : s.severity > then;
      });
    // A specialist or booking being arranged is named instead of the GP:
    // an appointment not booked yet first, then a booking next step.
    const waits = cs?.waits ?? [];
    const wait =
      waits.find((w) => w.source === 'appointment') ??
      waits.find((w) => w.kind_key === 'referral' || w.kind_key === 'follow_up') ??
      null;
    return {
      quiet: (seenRecently || bookedAhead) && !worse,
      worse,
      lastSeenAt: cs?.last_seen_at ?? null,
      waitingOn: wait ? { title: wait.title, provider_name: wait.provider_name, since: wait.since } : null,
    };
  };

  const alerts: HealthAlert[] = [];
  for (const c of conditions) {
    const profileName = nameByProfile.get(c.care_profile_id) ?? '';
    const gp = gpByProfile.get(c.care_profile_id) ?? null;
    const conditionSymptoms = symptomsByCondition.get(c.id) ?? [];
    const currentSymptoms: HealthAlertSymptom[] = conditionSymptoms.map((s) => ({
      id: s.id,
      name: s.name,
      severity: s.severity,
    }));

    // 1. Symptoms above moderate for PERSISTENT_DAYS or longer.
    const persistent = conditionSymptoms.filter((s) => {
      const since = highSince.get(s.id);
      return since !== undefined && now - since >= PERSISTENT_DAYS * dayMs;
    });
    const persistentState = persistent.length > 0 ? careState(c.id, persistent) : null;
    if (persistent.length > 0 && persistentState && !persistentState.quiet) {
      const since = Math.min(...persistent.map((s) => highSince.get(s.id)!));
      // Worse after a visit is a new episode: an earlier dismissal does not hide it.
      const afterVisit = persistentState.worse && persistentState.lastSeenAt ? `:after:${persistentState.lastSeenAt.slice(0, 10)}` : '';
      alerts.push({
        key: `health_alert:persistent_symptoms:${c.id}:${new Date(since).toISOString().slice(0, 10)}${afterVisit}`,
        profile_id: c.care_profile_id,
        profile_name: profileName,
        kind: 'persistent_symptoms',
        condition_id: c.id,
        condition_name: c.name,
        condition_category: c.category,
        baseline: c.baseline_severity,
        since: new Date(since).toISOString(),
        days: Math.floor((now - since) / dayMs),
        symptoms: persistent.map((s) => ({ id: s.id, name: s.name, severity: s.severity })),
        gp,
        last_seen_at: persistentState.lastSeenAt,
        worse_since_seen: persistentState.worse,
        waiting_on: persistentState.worse ? null : persistentState.waitingOn,
      });
    }

    // 2. An injury still unresolved months after it happened.
    if (c.category === 'injury') {
      const startedAt = c.started_on ? new Date(c.started_on).getTime() : new Date(c.created_at).getTime();
      const injuryState = careState(c.id, []);
      if (now - startedAt >= INJURY_STALE_DAYS * dayMs && !injuryState.quiet) {
        alerts.push({
          key: `health_alert:unresolved_injury:${c.id}`,
          profile_id: c.care_profile_id,
          profile_name: profileName,
          kind: 'unresolved_injury',
          condition_id: c.id,
          condition_name: c.name,
          condition_category: c.category,
          baseline: c.baseline_severity,
          since: toIso(c.started_on ?? c.created_at),
          days: Math.floor((now - startedAt) / dayMs),
          symptoms: currentSymptoms,
          gp,
          last_seen_at: injuryState.lastSeenAt,
          worse_since_seen: false,
          waiting_on: injuryState.waitingOn,
        });
      }
    }
  }
  return alerts;
}
