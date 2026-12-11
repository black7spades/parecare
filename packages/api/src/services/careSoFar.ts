import { db } from '../config/database';

/**
 * Care so far: everything being done about one illness, gathered in one
 * place so the Pare summary and the health alerts know that a person has
 * already seen their GP, had tests and is waiting on a specialist, instead
 * of telling them to go and do what they are already doing.
 *
 * Built fresh from the record on read, like the Get ready pack and the
 * catch-up. Nothing new is stored. Appointments, results, tasks and the
 * tracking log count when they are tied to the illness; a visit's next steps
 * count through the visit. A hospital or emergency visit counts for the
 * illness it was filed under; one filed under nothing counts for every
 * illness that had begun by then. An illness that is part of another (the
 * broken wrist from a fall caused by dizzy spells) adds its care to that one.
 */

type Day = string;

export interface CareVisit {
  id: string;
  title: string;
  appointment_type: string;
  starts_at: string | null;
  provider_name: string | null;
  outcome: string | null;
}

export interface CareWait {
  /** A next step or booking task, or an appointment that is not booked yet. */
  source: 'task' | 'appointment';
  id: string;
  title: string;
  kind: string | null;
  kind_key: string | null;
  provider_name: string | null;
  /** When the wait began. */
  since: string;
  due_at: string | null;
}

export interface CareTest {
  id: string;
  test_name: string;
  collected_on: Day | null;
  reported_on: Day | null;
  doctor_view: 'normal' | 'follow_up' | 'not_seen' | null;
  summary: string | null;
}

export interface CareStay {
  id: string;
  /** emergency, admitted, or null when nobody said. */
  visit_kind: 'emergency' | 'admitted' | null;
  /** Filed under an illness, rather than counted by date. */
  filed: boolean;
  hospital: string | null;
  admitted_on: Day;
  discharged_on: Day | null;
  ward: string | null;
  reason: string | null;
}

export interface CareLogNote {
  occurred_at: string;
  title: string | null;
  body: string;
}

export interface CareSoFar {
  condition_id: string;
  visits_done: CareVisit[];
  visits_ahead: CareVisit[];
  waits: CareWait[];
  tests: CareTest[];
  stays: CareStay[];
  log: CareLogNote[];
  /** The most recent visit or hospital day, for the health alert. */
  last_seen_at: string | null;
  /** The latest change to anything above, so a stored summary knows it is out of date. */
  changed_at: string | null;
}

export interface CareCondition {
  id: string;
  care_profile_id: string;
  started_on?: Date | string | null;
  created_at?: Date | string | null;
  resolved_on?: Date | string | null;
}

const LOG_LIMIT = 5;

const iso = (v: Date | string | null | undefined): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString();
const dayOf = (v: Date | string | null | undefined): Day | null => (v == null ? null : iso(v)!.slice(0, 10));
const later = (a: string | null, b: string | null): string | null => (!a ? b : !b ? a : a > b ? a : b);

/** When an illness began, as a day: its start date, or the day it was added. */
function startDay(c: CareCondition): Day | null {
  return dayOf(c.started_on ?? null) ?? dayOf(c.created_at ?? null);
}

/** Care so far for each illness given, keyed by illness id. */
export async function buildCareSoFar(conditions: CareCondition[]): Promise<Map<string, CareSoFar>> {
  const out = new Map<string, CareSoFar>();
  if (conditions.length === 0) return out;
  const ownIds = conditions.map((c) => c.id);
  // Illnesses that are part of one of these: their care counts here too.
  const children = (await db('medical_conditions')
    .whereIn('related_condition_id', ownIds)
    .select('id', 'related_condition_id')) as Array<{ id: string; related_condition_id: string }>;
  const parentOf = new Map(children.map((c) => [c.id, c.related_condition_id]));
  const ids = [...new Set([...ownIds, ...children.map((c) => c.id)])];
  const profileIds = [...new Set(conditions.map((c) => c.care_profile_id))];
  for (const c of conditions) {
    out.set(c.id, {
      condition_id: c.id,
      visits_done: [],
      visits_ahead: [],
      waits: [],
      tests: [],
      stays: [],
      log: [],
      last_seen_at: null,
      changed_at: null,
    });
  }
  const now = Date.now();
  /** The illnesses a record filed under this id counts for: itself, and the one it is part of. */
  const targets = (cid: string | null | undefined): CareSoFar[] => {
    if (!cid) return [];
    const list: CareSoFar[] = [];
    const own = out.get(cid);
    if (own) list.push(own);
    const parent = parentOf.get(cid);
    const viaParent = parent ? out.get(parent) : undefined;
    if (viaParent) list.push(viaParent);
    return list;
  };

  const [appointments, results, stays, logs] = await Promise.all([
    db('appointments as ap')
      .leftJoin('providers as p', 'p.id', 'ap.provider_id')
      .whereIn('ap.medical_condition_id', ids)
      .whereNotIn('ap.status', ['cancelled', 'missed'])
      .select(
        'ap.id', 'ap.medical_condition_id', 'ap.title', 'ap.appointment_type', 'ap.starts_at', 'ap.status',
        'ap.outcome', 'ap.from_reminder_id', 'ap.created_at', 'ap.updated_at', 'p.name as provider_name'
      )
      .orderBy('ap.starts_at', 'asc'),
    db('test_results')
      .whereIn('medical_condition_id', ids)
      .orderByRaw('coalesce(collected_on, reported_on) asc nulls last')
      .select('id', 'medical_condition_id', 'test_name', 'collected_on', 'reported_on', 'doctor_view', 'summary', 'updated_at'),
    db('hospital_stays as h')
      .leftJoin('providers as p', 'p.id', 'h.hospital_provider_id')
      .whereIn('h.care_profile_id', profileIds)
      .orderBy('h.admitted_on', 'asc')
      .select('h.id', 'h.care_profile_id', 'h.medical_condition_id', 'h.visit_kind', 'p.name as hospital', 'h.admitted_on', 'h.discharged_on', 'h.ward', 'h.reason', 'h.updated_at'),
    db('condition_log_entries')
      .whereIn('medical_condition_id', ids)
      .orderBy('occurred_at', 'desc')
      .select('medical_condition_id', 'occurred_at', 'title', 'body', 'updated_at'),
  ]);

  // Open tasks: those tied to the illness, and the next steps of its visits.
  const apptIds = appointments.map((a) => a.id as string);
  const tasks = await db('reminders as r')
    .leftJoin('next_step_types as t', 't.id', 'r.next_step_type_id')
    .leftJoin('providers as p', 'p.id', 'r.provider_id')
    .where((w) => {
      void w.whereIn('r.medical_condition_id', ids);
      if (apptIds.length) void w.orWhereIn('r.appointment_id', apptIds);
    })
    .whereNull('r.merged_into_id')
    .whereNull('r.stopped_by_death_at')
    .select(
      'r.id', 'r.title', 'r.medical_condition_id', 'r.appointment_id', 'r.completed', 'r.completion_reason',
      'r.next_due_at', 'r.created_at', 'r.completed_at', 't.name as kind', 't.system_key as kind_key', 'p.name as provider_name'
    );

  const apptCondition = new Map(appointments.map((a) => [a.id as string, a.medical_condition_id as string]));
  // A task an appointment already carries out shows as that appointment.
  const carried = new Set(appointments.map((a) => a.from_reminder_id as string | null).filter(Boolean) as string[]);
  const bump = (cid: string, at: Date | string | null | undefined) => {
    for (const care of targets(cid)) care.changed_at = later(care.changed_at, iso(at));
  };

  for (const a of appointments) for (const care of targets(a.medical_condition_id as string)) {
    care.changed_at = later(care.changed_at, iso(a.updated_at));
    const visit: CareVisit = {
      id: a.id,
      title: a.title,
      appointment_type: a.appointment_type,
      starts_at: iso(a.starts_at),
      provider_name: a.provider_name ?? null,
      outcome: a.outcome ?? null,
    };
    if (a.status === 'to_book' || !a.starts_at) {
      care.waits.push({
        source: 'appointment',
        id: a.id,
        title: a.title,
        kind: null,
        kind_key: null,
        provider_name: a.provider_name ?? null,
        since: iso(a.created_at)!,
        due_at: null,
      });
    } else if (new Date(a.starts_at).getTime() > now && a.status !== 'completed') {
      care.visits_ahead.push(visit);
    } else {
      care.visits_done.push(visit);
      care.last_seen_at = later(care.last_seen_at, visit.starts_at);
    }
  }

  for (const t of tasks) {
    const cid = (t.medical_condition_id as string | null) ?? apptCondition.get(t.appointment_id as string);
    if (!cid) continue;
    bump(cid, later(iso(t.created_at), iso(t.completed_at)));
    if (t.completed || carried.has(t.id)) continue;
    for (const care of targets(cid)) care.waits.push({
      source: 'task',
      id: t.id,
      title: t.title,
      kind: t.kind ?? null,
      kind_key: t.kind_key ?? null,
      provider_name: t.provider_name ?? null,
      since: iso(t.created_at)!,
      due_at: iso(t.next_due_at),
    });
  }

  for (const r of results) for (const care of targets(r.medical_condition_id as string)) {
    care.changed_at = later(care.changed_at, iso(r.updated_at));
    care.tests.push({
      id: r.id,
      test_name: r.test_name,
      collected_on: dayOf(r.collected_on),
      reported_on: dayOf(r.reported_on),
      doctor_view: r.doctor_view ?? null,
      summary: r.summary ?? null,
    });
  }

  const stayFor = (care: CareSoFar, s: (typeof stays)[number], filed: boolean) => {
    const left = dayOf(s.discharged_on);
    care.stays.push({
      id: s.id,
      visit_kind: s.visit_kind ?? null,
      filed,
      hospital: s.hospital ?? null,
      admitted_on: dayOf(s.admitted_on)!,
      discharged_on: left,
      ward: s.ward ?? null,
      reason: s.reason ?? null,
    });
    care.changed_at = later(care.changed_at, iso(s.updated_at));
    // In hospital counts as seen: today while still there, else the day home.
    const seen = left ? iso(`${left}T12:00:00Z`) : new Date(now).toISOString();
    care.last_seen_at = later(care.last_seen_at, seen);
  };
  for (const s of stays) {
    if (!s.medical_condition_id) continue;
    for (const care of targets(s.medical_condition_id as string)) stayFor(care, s, true);
  }
  for (const c of conditions) {
    const care = out.get(c.id)!;
    const from = startDay(c);
    for (const s of stays) {
      // Filed under nothing: it counts for each illness that had begun by then.
      if (s.medical_condition_id || s.care_profile_id !== c.care_profile_id) continue;
      const left = dayOf(s.discharged_on);
      // Still in, or came home on or after the day the illness began.
      if (from && left && left < from) continue;
      // Went in after the illness was over: not part of it.
      const over = dayOf(c.resolved_on ?? null);
      if (over && dayOf(s.admitted_on)! > over) continue;
      stayFor(care, s, false);
    }
  }
  for (const care of out.values()) care.stays.sort((a, b) => a.admitted_on.localeCompare(b.admitted_on));

  for (const l of logs) {
    const care = out.get(l.medical_condition_id as string);
    if (!care) continue;
    bump(care.condition_id, l.updated_at);
    if (care.log.length < LOG_LIMIT) care.log.push({ occurred_at: iso(l.occurred_at)!, title: l.title ?? null, body: l.body });
  }

  return out;
}

const fmtDay = (v: string | null): string => (v ? v.slice(0, 10) : 'no date');

/**
 * Care so far as plain lines for an assistant prompt, indented under the
 * illness they belong to. Empty when nothing is recorded.
 */
export function careSoFarLines(care: CareSoFar | undefined): string[] {
  if (!care) return [];
  const lines: string[] = [];
  if (care.visits_done.length) {
    lines.push(`  visits already done for this (${care.visits_done.length}):`);
    for (const v of care.visits_done.slice(-8)) {
      lines.push(
        `    - ${fmtDay(v.starts_at)}: ${v.title}${v.provider_name ? ` with ${v.provider_name}` : ''}${v.outcome ? `. Outcome: ${v.outcome.slice(0, 200)}` : ''}`
      );
    }
  }
  if (care.visits_ahead.length) {
    lines.push('  booked and coming up:');
    for (const v of care.visits_ahead) {
      lines.push(`    - ${fmtDay(v.starts_at)}: ${v.title}${v.provider_name ? ` with ${v.provider_name}` : ''}`);
    }
  }
  if (care.tests.length) {
    lines.push(`  tests (${care.tests.length}):`);
    for (const t of care.tests) {
      const view =
        t.doctor_view === 'normal' ? 'doctor says normal'
        : t.doctor_view === 'follow_up' ? 'doctor wants to follow up'
        : t.doctor_view === 'not_seen' ? 'doctor has not seen it yet'
        : t.reported_on ? 'result back' : 'result not back yet';
      lines.push(`    - ${t.test_name}, ${t.collected_on ? `taken ${t.collected_on}` : 'date not recorded'}, ${view}${t.summary ? `: ${t.summary.slice(0, 160)}` : ''}`);
    }
  }
  if (care.stays.length) {
    lines.push('  hospital or emergency department since this began:');
    for (const s of care.stays) {
      const sameDay = s.discharged_on && s.discharged_on === s.admitted_on;
      lines.push(
        `    - ${s.visit_kind === 'emergency' ? 'emergency department' : s.visit_kind === 'admitted' ? 'admitted' : 'hospital'}${s.hospital ? ` at ${s.hospital}` : ''}${s.ward ? `, ${s.ward}` : ''}${s.filed ? '' : ' (not filed under an illness)'}, in ${s.admitted_on}, ${s.discharged_on ? (sameDay ? 'home the same day' : `home ${s.discharged_on}`) : 'still there'}${s.reason ? `. Reason: ${s.reason.slice(0, 160)}` : ''}`
      );
    }
  }
  if (care.waits.length) {
    lines.push('  still open, already in hand (someone is doing these):');
    for (const w of care.waits) {
      const what = w.source === 'appointment' ? `${w.title}, appointment not booked yet` : `${w.title}${w.kind ? ` (${w.kind})` : ''}`;
      lines.push(`    - ${what}${w.provider_name ? `, with ${w.provider_name}` : ''}, open since ${fmtDay(w.since)}`);
    }
  }
  if (care.log.length) {
    lines.push('  latest notes in its tracking log:');
    for (const l of care.log) lines.push(`    - ${fmtDay(l.occurred_at)}: ${l.title ? `${l.title}: ` : ''}${l.body.slice(0, 200)}`);
  }
  return lines;
}
