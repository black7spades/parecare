import type { Knex } from 'knex';
import { z } from 'zod';
import { dateInZone, isValidTimeZone, parseZonedTime } from '../lib/timezone';
import { createTask, markTaskDone, ownerZone } from './tasks';
import { addBookingTodo, extendSeries, syncPreparationTask, updateAppointment } from './booking';
import { restartMedication, stopMedication } from './medicationChanges';

type Conn = Knex | Knex.Transaction;

/**
 * Parking and stopping: "leave it for now" and "we are not doing this any
 * more", for a next step, an appointment, a run of repeating appointments, a
 * treatment or a medicine. Every list already leaves out what is closed, so
 * the record itself changes too; the decision row keeps what it looked like
 * before, so Start again puts it back exactly.
 */

export const DECISIONS = ['park', 'stop'] as const;
export type Decision = (typeof DECISIONS)[number];
export const DECISION_KINDS = ['task', 'appointment', 'series', 'treatment', 'medication'] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

/** The reasons a task closes with when it is parked or stopped. */
export const PARKED_REASON = 'parked';
export const STOPPED_REASON = 'stopped';

export const decisionItemSchema = z.object({
  decision: z.enum(DECISIONS),
  record_kind: z.enum(DECISION_KINDS),
  record_id: z.string().uuid(),
  // The day to look at a parked thing again. None: parked with no date.
  look_again_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  reason: z.string().trim().max(1000).optional().nullable(),
});
export type DecisionItem = z.infer<typeof decisionItemSchema>;

export class DecisionProblem extends Error {
  constructor(message: string, readonly status = 400, readonly code = 'VALIDATION_ERROR') {
    super(message);
  }
}

/** Kinds only the person who manages the profile changes, as on their own pages. */
const OWNER_KINDS: DecisionKind[] = ['treatment', 'medication'];

const KIND_WORDS: Record<DecisionKind, string> = {
  task: 'next step',
  appointment: 'appointment',
  series: 'repeating appointment',
  treatment: 'treatment',
  medication: 'medicine',
};

/** 9am that day where they live: when a look-again task comes due. */
function morningOf(day: string, zone: string | null): Date {
  return (isValidTimeZone(zone) ? parseZonedTime(`${day}T09:00:00`, zone) : null) ?? new Date(`${day}T09:00:00Z`);
}

function dayWords(day: string): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
}

async function lookAgainTask(
  conn: Conn,
  opts: { profileId: string; actorId: string | null; title: string; day: string; zone: string | null; visit: string | null; reason: string | null }
): Promise<string> {
  const lines = [
    `Parked${opts.visit ? ` after ${opts.visit}` : ''}.`,
    opts.reason ? `Why: ${opts.reason}` : null,
    'Open this task to start it again, keep it parked for longer, or stop it.',
  ].filter(Boolean);
  const created = await createTask(conn, {
    profileId: opts.profileId,
    actorId: opts.actorId,
    input: {
      title: `Look again: ${opts.title}`.slice(0, 255),
      body: lines.join('\n'),
      next_due_at: morningOf(opts.day, opts.zone).toISOString(),
      no_infer: true,
      no_join: true,
    },
  });
  return created.reminder.id;
}

async function closeTask(conn: Conn, taskId: string | null, actorId: string | null) {
  if (!taskId) return;
  await conn('reminders')
    .where({ id: taskId, completed: false })
    .update({ completed: true, completed_at: conn.fn.now(), completed_by_account_id: actorId, completion_reason: 'no_longer_needed' });
}

interface Applied {
  id: string;
  decision: Decision;
  record_kind: DecisionKind;
  record_id: string;
  title: string;
  look_again_on: string | null;
}

/**
 * Park or stop each thing picked, from a visit or on its own. Anything that
 * cannot be done stops the whole lot, with a sentence saying which and why.
 */
export async function applyDecisions(
  conn: Knex.Transaction,
  opts: {
    profileId: string;
    actorId: string;
    accessLevel: string | null | undefined;
    appointmentId?: string | null;
    items: DecisionItem[];
    timeZone?: string | null;
  }
): Promise<Applied[]> {
  const { profileId, actorId } = opts;
  const zone = await ownerZone(conn, profileId, opts.timeZone);
  const today = dateInZone(new Date(), zone);
  const visit = opts.appointmentId
    ? ((await conn('appointments').where({ id: opts.appointmentId, care_profile_id: profileId }).first('id', 'title', 'starts_at')) as
        | { id: string; title: string; starts_at: Date | null }
        | undefined)
    : undefined;
  if (opts.appointmentId && !visit) throw new DecisionProblem('That appointment could not be found. It may have been deleted.', 404, 'NOT_FOUND');
  const visitWords = visit ? `${visit.title}${visit.starts_at ? `, ${dayWords(dateInZone(new Date(visit.starts_at), zone))}` : ''}` : null;
  const owner = opts.accessLevel === 'owner' || opts.accessLevel === 'admin';

  const out: Applied[] = [];
  const seen = new Set<string>();
  for (const item of opts.items) {
    const key = `${item.record_kind}:${item.record_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (OWNER_KINDS.includes(item.record_kind) && !owner) {
      throw new DecisionProblem(`Only the person who manages this profile can park or stop a ${KIND_WORDS[item.record_kind]}. Ask them, or leave it off this list.`, 403, 'OWNER_ONLY');
    }
    if (item.record_kind === 'medication' && item.decision === 'park') {
      throw new DecisionProblem('A medicine can be stopped, not parked. Move it to the stop list, or leave it as it is.');
    }
    const reason = item.reason?.trim() || null;
    const lookAgain = item.decision === 'park' && item.look_again_on ? item.look_again_on : null;
    if (lookAgain && lookAgain < today) throw new DecisionProblem('The day to look again has already passed. Pick a day from today on.');
    const gone = () => new DecisionProblem(`A ${KIND_WORDS[item.record_kind]} on the list has already changed or gone. Close this window, open it again and pick again.`, 409, 'CHANGED');
    let title = '';
    let previous: Record<string, unknown> = {};

    if (item.record_kind === 'task') {
      const t = (await conn('reminders').where({ id: item.record_id, care_profile_id: profileId, completed: false }).first('id', 'title')) as
        | { id: string; title: string }
        | undefined;
      if (!t) throw gone();
      title = t.title;
      // An appointment saved without a date, waiting on this step, waits no longer.
      const waiting = (await conn('appointments')
        .where({ care_profile_id: profileId, from_reminder_id: t.id, status: 'to_book' })
        .whereNull('starts_at')
        .pluck('id')) as string[];
      if (waiting.length) await conn('appointments').whereIn('id', waiting).update({ status: 'cancelled', updated_at: conn.fn.now() });
      previous = { waiting_appointment_ids: waiting };
      await markTaskDone(conn, {
        profileId,
        taskId: t.id,
        actorId,
        completion_reason: item.decision === 'park' ? PARKED_REASON : STOPPED_REASON,
        completion_note: reason ? reason.slice(0, 240) : null,
      });
    } else if (item.record_kind === 'appointment') {
      const a = (await conn('appointments')
        .where({ id: item.record_id, care_profile_id: profileId })
        .whereIn('status', ['scheduled', 'to_book'])
        .first('id', 'title', 'status', 'starts_at', 'ends_at', 'from_reminder_id')) as
        | { id: string; title: string; status: string; starts_at: Date | null; ends_at: Date | null; from_reminder_id: string | null }
        | undefined;
      if (!a) throw gone();
      title = a.title;
      previous = { status: a.status, starts_at: a.starts_at, ends_at: a.ends_at, from_reminder_id: a.from_reminder_id };
      await updateAppointment(conn, { profileId, appointmentId: a.id, actorId, input: { status: 'cancelled' }, timeZone: zone });
    } else if (item.record_kind === 'series') {
      const s = (await conn('appointment_series').where({ id: item.record_id, care_profile_id: profileId }).first('id', 'repeat_until')) as
        | { id: string; repeat_until: Date | string | null }
        | undefined;
      if (!s) throw gone();
      const coming = (await conn('appointments')
        .where({ series_id: s.id, status: 'scheduled' })
        .where('starts_at', '>', new Date())
        .orderBy('starts_at', 'asc')
        .select('id', 'title')) as Array<{ id: string; title: string }>;
      if (coming.length === 0) throw gone();
      title = coming[0]!.title;
      const until = s.repeat_until ? (s.repeat_until instanceof Date ? s.repeat_until.toISOString() : String(s.repeat_until)).slice(0, 10) : null;
      previous = { repeat_until: until, cancelled_ids: coming.map((c) => c.id) };
      await conn('appointments').whereIn('id', coming.map((c) => c.id)).update({ status: 'cancelled', updated_at: conn.fn.now() });
      for (const c of coming) await syncPreparationTask(conn, c.id, zone);
      // No more are laid out ahead while it is parked or stopped.
      await conn('appointment_series').where({ id: s.id }).update({ repeat_until: today, updated_at: conn.fn.now() });
    } else if (item.record_kind === 'treatment') {
      const tr = (await conn('treatments').where({ id: item.record_id, care_profile_id: profileId, active: true }).first('id', 'name', 'current_status')) as
        | { id: string; name: string; current_status: string }
        | undefined;
      if (!tr) throw gone();
      title = tr.name;
      previous = { current_status: tr.current_status };
      await conn('treatments')
        .where({ id: tr.id })
        .update({ active: false, current_status: item.decision === 'park' ? 'paused' : 'discontinued', updated_at: conn.fn.now() });
    } else {
      const med = (await conn('medications as m')
        .join('medication_catalogue as c', 'm.medication_catalogue_id', 'c.id')
        .where({ 'm.id': item.record_id, 'm.care_profile_id': profileId, 'm.active': true })
        .first('m.id', 'c.name')) as { id: string; name: string } | undefined;
      if (!med) throw gone();
      title = med.name;
      const change = await stopMedication(conn, {
        medicationId: med.id,
        profileId,
        actorId,
        stop_notes: reason,
        source: { source_appointment_id: visit?.id ?? null },
      });
      previous = { change_id: change.change_id };
    }

    const lookAgainTaskId = lookAgain
      ? await lookAgainTask(conn, { profileId, actorId, title, day: lookAgain, zone, visit: visitWords, reason })
      : null;
    const [row] = await conn('park_stop_decisions')
      .insert({
        care_profile_id: profileId,
        appointment_id: visit?.id ?? null,
        decision: item.decision,
        record_kind: item.record_kind,
        record_id: item.record_id,
        record_title: title.slice(0, 255),
        look_again_on: lookAgain,
        look_again_task_id: lookAgainTaskId,
        reason,
        previous: JSON.stringify(previous),
        decided_by_account_id: actorId,
      })
      .returning('id');
    await conn('audit_log').insert({
      care_profile_id: profileId,
      actor_account_id: actorId,
      action: 'updated',
      entity_type: item.record_kind === 'task' ? 'reminders' : item.record_kind === 'series' ? 'appointments' : `${item.record_kind}s`,
      entity_id: item.record_id,
      summary: `${item.decision === 'park' ? 'Parked' : 'Stopped'} ${title}`.slice(0, 255),
      source: 'person',
    });
    out.push({ id: (row as { id: string }).id, decision: item.decision, record_kind: item.record_kind, record_id: item.record_id, title, look_again_on: lookAgain });
  }
  return out;
}

interface DecisionRow {
  id: string;
  care_profile_id: string;
  appointment_id: string | null;
  decision: Decision;
  record_kind: DecisionKind;
  record_id: string;
  record_title: string;
  look_again_on: string | Date | null;
  look_again_task_id: string | null;
  reason: string | null;
  previous: Record<string, unknown> | string;
  ended_at: Date | null;
}

const prev = (d: DecisionRow): Record<string, unknown> =>
  typeof d.previous === 'string' ? (JSON.parse(d.previous) as Record<string, unknown>) : d.previous ?? {};

async function openDecision(conn: Conn, profileId: string, id: string): Promise<DecisionRow> {
  const d = (await conn('park_stop_decisions').where({ id, care_profile_id: profileId }).whereNull('ended_at').first()) as DecisionRow | undefined;
  if (!d) throw new DecisionProblem('That has already been started again or changed. Refresh to see where it stands.', 404, 'NOT_FOUND');
  return d;
}

/**
 * Start again: the record goes back to how it was before it was parked or
 * stopped. An appointment whose day has passed comes back as one to book.
 */
export async function startAgain(conn: Knex.Transaction, opts: { profileId: string; decisionId: string; actorId: string; accessLevel: string | null | undefined; timeZone?: string | null }) {
  const d = await openDecision(conn, opts.profileId, opts.decisionId);
  if (OWNER_KINDS.includes(d.record_kind) && opts.accessLevel !== 'owner' && opts.accessLevel !== 'admin') {
    throw new DecisionProblem(`Only the person who manages this profile can start a ${KIND_WORDS[d.record_kind]} again.`, 403, 'OWNER_ONLY');
  }
  const zone = await ownerZone(conn, opts.profileId, opts.timeZone);
  const p = prev(d);
  if (d.record_kind === 'task') {
    await conn('reminders').where({ id: d.record_id, care_profile_id: opts.profileId }).update({
      completed: false, completed_at: null, completed_by_account_id: null, completion_reason: null, completion_note: null, sentiment: null, last_notified_at: null,
    });
    const waiting = (p['waiting_appointment_ids'] as string[] | undefined) ?? [];
    if (waiting.length) await conn('appointments').whereIn('id', waiting).where({ status: 'cancelled' }).whereNull('starts_at').update({ status: 'to_book', updated_at: conn.fn.now() });
  } else if (d.record_kind === 'appointment') {
    const a = (await conn('appointments').where({ id: d.record_id, care_profile_id: opts.profileId }).first('id', 'title', 'status', 'provider_id')) as
      | { id: string; title: string; status: string; provider_id: string | null }
      | undefined;
    if (a && a.status === 'cancelled') {
      const startsAt = p['starts_at'] ? new Date(String(p['starts_at'])) : null;
      if (startsAt && startsAt.getTime() > Date.now()) {
        await updateAppointment(conn, { profileId: opts.profileId, appointmentId: a.id, actorId: opts.actorId, input: { status: 'scheduled' }, timeZone: zone });
      } else {
        // The day has passed, or it never had one: it is one to book again.
        const todo = p['from_reminder_id'] as string | null;
        const reopened = todo
          ? await conn('reminders').where({ id: todo, care_profile_id: opts.profileId }).update({ completed: false, completed_at: null, completion_reason: null, last_notified_at: null })
          : 0;
        const fromReminder = reopened ? todo : await addBookingTodo(opts.profileId, a.title, opts.actorId, conn, a.provider_id);
        await conn('appointments').where({ id: a.id }).update({ status: 'to_book', starts_at: null, ends_at: null, from_reminder_id: fromReminder, updated_at: conn.fn.now() });
      }
    }
  } else if (d.record_kind === 'series') {
    await conn('appointment_series').where({ id: d.record_id, care_profile_id: opts.profileId }).update({ repeat_until: (p['repeat_until'] as string | null) ?? null, updated_at: conn.fn.now() });
    const ids = (p['cancelled_ids'] as string[] | undefined) ?? [];
    const back = ids.length
      ? ((await conn('appointments').whereIn('id', ids).where({ status: 'cancelled' }).where('starts_at', '>', new Date()).pluck('id')) as string[])
      : [];
    if (back.length) await conn('appointments').whereIn('id', back).update({ status: 'scheduled', updated_at: conn.fn.now() });
    for (const id of back) await syncPreparationTask(conn, id, zone);
    await extendSeries(conn, d.record_id, zone);
  } else if (d.record_kind === 'treatment') {
    const status = (p['current_status'] as string | undefined) || 'active';
    await conn('treatments').where({ id: d.record_id, care_profile_id: opts.profileId }).update({ current_status: status, active: status === 'active', updated_at: conn.fn.now() });
  } else {
    await restartMedication(conn, { medicationId: d.record_id, profileId: opts.profileId, actorId: opts.actorId, undoChangeId: (p['change_id'] as string | null) ?? null });
  }
  await closeTask(conn, d.look_again_task_id, opts.actorId);
  await conn('park_stop_decisions').where({ id: d.id }).update({ ended_at: conn.fn.now(), ended_how: 'started_again', updated_at: conn.fn.now() });
  return { title: d.record_title };
}

/** Keep it parked: a new day to look again, or none. */
export async function keepParked(conn: Knex.Transaction, opts: { profileId: string; decisionId: string; actorId: string; lookAgainOn: string | null; timeZone?: string | null }) {
  const d = await openDecision(conn, opts.profileId, opts.decisionId);
  if (d.decision !== 'park') throw new DecisionProblem('That was stopped, not parked. Start it again first if it is needed.');
  const zone = await ownerZone(conn, opts.profileId, opts.timeZone);
  if (opts.lookAgainOn && opts.lookAgainOn < dateInZone(new Date(), zone)) throw new DecisionProblem('The day to look again has already passed. Pick a day from today on.');
  let taskId = d.look_again_task_id;
  const open = taskId ? await conn('reminders').where({ id: taskId, completed: false }).first('id') : null;
  if (!opts.lookAgainOn) {
    await closeTask(conn, taskId, opts.actorId);
    taskId = null;
  } else if (open) {
    await conn('reminders').where({ id: taskId! }).update({ next_due_at: morningOf(opts.lookAgainOn, zone), last_notified_at: null });
  } else {
    const visit = d.appointment_id ? ((await conn('appointments').where({ id: d.appointment_id }).first('title')) as { title: string } | undefined) : undefined;
    taskId = await lookAgainTask(conn, { profileId: opts.profileId, actorId: opts.actorId, title: d.record_title, day: opts.lookAgainOn, zone, visit: visit?.title ?? null, reason: d.reason });
  }
  await conn('park_stop_decisions').where({ id: d.id }).update({ look_again_on: opts.lookAgainOn, look_again_task_id: taskId, updated_at: conn.fn.now() });
  return { title: d.record_title };
}

/** Stop something that was parked: it is not coming back. */
export async function stopParked(conn: Knex.Transaction, opts: { profileId: string; decisionId: string; actorId: string; accessLevel: string | null | undefined }) {
  const d = await openDecision(conn, opts.profileId, opts.decisionId);
  if (d.decision === 'stop') return { title: d.record_title };
  if (OWNER_KINDS.includes(d.record_kind) && opts.accessLevel !== 'owner' && opts.accessLevel !== 'admin') {
    throw new DecisionProblem(`Only the person who manages this profile can stop a ${KIND_WORDS[d.record_kind]}.`, 403, 'OWNER_ONLY');
  }
  if (d.record_kind === 'task') {
    await conn('reminders').where({ id: d.record_id, care_profile_id: opts.profileId, completion_reason: PARKED_REASON }).update({ completion_reason: STOPPED_REASON });
  } else if (d.record_kind === 'treatment') {
    await conn('treatments').where({ id: d.record_id, care_profile_id: opts.profileId, current_status: 'paused' }).update({ current_status: 'discontinued', updated_at: conn.fn.now() });
  }
  await closeTask(conn, d.look_again_task_id, opts.actorId);
  await conn('park_stop_decisions').where({ id: d.id }).update({ decision: 'stop', look_again_on: null, look_again_task_id: null, updated_at: conn.fn.now() });
  return { title: d.record_title };
}

/**
 * The record was started again some other way, such as reopening the task
 * or switching the treatment back on: the decision is over, and its
 * look-again task goes.
 */
export async function settleDecisions(conn: Conn, profileId: string, kind: DecisionKind, recordId: string, actorId: string | null): Promise<void> {
  const open = (await conn('park_stop_decisions')
    .where({ care_profile_id: profileId, record_kind: kind, record_id: recordId })
    .whereNull('ended_at')
    .select('id', 'look_again_task_id')) as Array<{ id: string; look_again_task_id: string | null }>;
  for (const d of open) {
    await closeTask(conn, d.look_again_task_id, actorId);
    await conn('park_stop_decisions').where({ id: d.id }).update({ ended_at: conn.fn.now(), ended_how: 'started_again', updated_at: conn.fn.now() });
  }
}

export interface DecisionOut {
  id: string;
  appointment_id: string | null;
  decision: Decision;
  record_kind: DecisionKind;
  record_id: string;
  title: string;
  look_again_on: string | null;
  look_again_task_id: string | null;
  reason: string | null;
  decided_at: string;
  ended_at: string | null;
}

const dayText = (v: string | Date | null): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);

function decisionOut(r: DecisionRow & { created_at: Date }): DecisionOut {
  return {
    id: r.id,
    appointment_id: r.appointment_id,
    decision: r.decision,
    record_kind: r.record_kind,
    record_id: r.record_id,
    title: r.record_title,
    look_again_on: dayText(r.look_again_on),
    look_again_task_id: r.look_again_task_id,
    reason: r.reason,
    decided_at: new Date(r.created_at).toISOString(),
    ended_at: r.ended_at ? new Date(r.ended_at).toISOString() : null,
  };
}

/** Decisions made at these visits, still standing, oldest first. */
export async function decisionsForVisits(conn: Conn, profileId: string, appointmentIds: string[]): Promise<Map<string, DecisionOut[]>> {
  const out = new Map<string, DecisionOut[]>();
  if (appointmentIds.length === 0) return out;
  const rows = (await conn('park_stop_decisions')
    .where({ care_profile_id: profileId })
    .whereIn('appointment_id', appointmentIds)
    .whereNull('ended_at')
    .orderBy('created_at', 'asc')) as Array<DecisionRow & { created_at: Date }>;
  for (const r of rows) {
    const list = out.get(r.appointment_id!) ?? [];
    list.push(decisionOut(r));
    out.set(r.appointment_id!, list);
  }
  return out;
}

export interface Candidate {
  record_kind: DecisionKind;
  id: string;
  title: string;
  /** When it is next due or booked, if it has a time. */
  when: string | null;
  provider_name: string | null;
  /** For a repeating appointment: how many are still to come. */
  coming: number | null;
  /** Tied to the same condition or the same contact as the visit, so listed first. */
  related: boolean;
  /** Medicines can be stopped but not parked. */
  can_park: boolean;
  /** Treatments and medicines: only the person who manages the profile can change them. */
  owner_only: boolean;
}

/**
 * Everything open that a decision at a visit could be about: next steps
 * still to do, appointments still to come, repeating appointments,
 * treatments and medicines in use. Those tied to the visit come first.
 */
export async function candidatesFor(conn: Conn, profileId: string, appointmentId: string | null): Promise<Candidate[]> {
  const visit = appointmentId
    ? ((await conn('appointments').where({ id: appointmentId, care_profile_id: profileId }).first('id', 'provider_id', 'medical_condition_id')) as
        | { id: string; provider_id: string | null; medical_condition_id: string | null }
        | undefined)
    : undefined;
  const isRelated = (r: { provider_id?: string | null; medical_condition_id?: string | null; appointment_id?: string | null }) =>
    !!visit &&
    ((!!r.appointment_id && r.appointment_id === visit.id) ||
      (!!visit.provider_id && r.provider_id === visit.provider_id) ||
      (!!visit.medical_condition_id && r.medical_condition_id === visit.medical_condition_id));
  const lookAgainIds = (await conn('park_stop_decisions').where({ care_profile_id: profileId }).whereNull('ended_at').whereNotNull('look_again_task_id').pluck('look_again_task_id')) as string[];
  const now = new Date();

  const [tasks, appts, series, treatments, meds] = await Promise.all([
    // Next steps and other steps that came out of a visit, still to do.
    conn('reminders as r')
      .leftJoin('providers as p', 'r.provider_id', 'p.id')
      .where({ 'r.care_profile_id': profileId, 'r.completed': false })
      .whereNull('r.merged_into_id')
      .where((w) => w.whereNotNull('r.next_step_type_id').orWhereNotNull('r.appointment_id'))
      .whereNotIn('r.id', lookAgainIds.length ? lookAgainIds : ['00000000-0000-0000-0000-000000000000'])
      .select('r.id', 'r.title', 'r.next_due_at', 'r.provider_id', 'r.medical_condition_id', 'r.appointment_id', 'p.name as provider_name') as Promise<
      Array<{ id: string; title: string; next_due_at: Date; provider_id: string | null; medical_condition_id: string | null; appointment_id: string | null; provider_name: string | null }>
    >,
    // Appointments still to come or still to book, outside any repeat.
    conn('appointments as a')
      .leftJoin('providers as p', 'a.provider_id', 'p.id')
      .where({ 'a.care_profile_id': profileId })
      .whereNull('a.series_id')
      .where((w) => w.where((x) => x.where('a.status', 'scheduled').where('a.starts_at', '>', now)).orWhere('a.status', 'to_book'))
      .modify((q) => {
        if (visit) q.whereNot('a.id', visit.id);
      })
      .select('a.id', 'a.title', 'a.starts_at', 'a.provider_id', 'a.medical_condition_id', 'p.name as provider_name') as Promise<
      Array<{ id: string; title: string; starts_at: Date | null; provider_id: string | null; medical_condition_id: string | null; provider_name: string | null }>
    >,
    // Repeating appointments with some still to come, one line each.
    conn('appointments as a')
      .leftJoin('providers as p', 'a.provider_id', 'p.id')
      .where({ 'a.care_profile_id': profileId, 'a.status': 'scheduled' })
      .whereNotNull('a.series_id')
      .where('a.starts_at', '>', now)
      .orderBy('a.starts_at', 'asc')
      .select('a.series_id', 'a.title', 'a.starts_at', 'a.provider_id', 'a.medical_condition_id', 'p.name as provider_name') as Promise<
      Array<{ series_id: string; title: string; starts_at: Date; provider_id: string | null; medical_condition_id: string | null; provider_name: string | null }>
    >,
    conn('treatments').where({ care_profile_id: profileId, active: true }).select('id', 'name', 'medical_condition_id') as Promise<
      Array<{ id: string; name: string; medical_condition_id: string | null }>
    >,
    conn('medications as m')
      .join('medication_catalogue as c', 'm.medication_catalogue_id', 'c.id')
      .where({ 'm.care_profile_id': profileId, 'm.active': true })
      .select('m.id', 'c.name', 'm.medical_condition_id') as Promise<Array<{ id: string; name: string; medical_condition_id: string | null }>>,
  ]);

  const out: Candidate[] = [];
  for (const t of tasks) {
    out.push({ record_kind: 'task', id: t.id, title: t.title, when: new Date(t.next_due_at).toISOString(), provider_name: t.provider_name, coming: null, related: isRelated(t), can_park: true, owner_only: false });
  }
  for (const a of appts) {
    out.push({ record_kind: 'appointment', id: a.id, title: a.title, when: a.starts_at ? new Date(a.starts_at).toISOString() : null, provider_name: a.provider_name, coming: null, related: isRelated(a), can_park: true, owner_only: false });
  }
  const bySeries = new Map<string, (typeof series)[number] & { count: number }>();
  for (const s of series) {
    const seen = bySeries.get(s.series_id);
    if (seen) seen.count += 1;
    else bySeries.set(s.series_id, { ...s, count: 1 });
  }
  for (const s of bySeries.values()) {
    out.push({ record_kind: 'series', id: s.series_id, title: s.title, when: new Date(s.starts_at).toISOString(), provider_name: s.provider_name, coming: s.count, related: isRelated(s), can_park: true, owner_only: false });
  }
  for (const t of treatments) {
    out.push({ record_kind: 'treatment', id: t.id, title: t.name, when: null, provider_name: null, coming: null, related: isRelated(t), can_park: true, owner_only: true });
  }
  for (const m of meds) {
    out.push({ record_kind: 'medication', id: m.id, title: m.name, when: null, provider_name: null, coming: null, related: isRelated(m), can_park: false, owner_only: true });
  }
  return out;
}
