import type { Knex } from 'knex';
import { db } from '../config/database';
import { dateInZone, formatInZone } from '../lib/timezone';
import { doseOutcomeWord } from '../lib/doseOutcome';
import { questionsForAppointments } from './questions';
import { resultsToDiscuss } from './testResults';
import { ownerZone } from './tasks';
import type { CareAccess } from '../types';

type Conn = Knex | Knex.Transaction;

/**
 * Getting ready for an appointment: what has happened since the last visit
 * with the same person, put together once so the Get ready page, the printed
 * copy, the night-before nudge, Pare and outside assistants all say the same.
 *
 * "Since the last visit" is the last visit with this contact that went ahead.
 * With no earlier visit, or no contact on the appointment, it is the last
 * three months. Nothing is stored: the pack is built fresh from the record.
 */

const DEFAULT_DAYS = 90;
const MAX_DAYS = 365;
const DAY_MS = 24 * 3600 * 1000;
const NOTE_LIMIT = 12;

/** Care log kinds worth putting in front of a doctor, newest first. */
const NOTABLE_LOG_KINDS = ['concern_raised', 'observation', 'decision_made'];

export interface PrepPack {
  person: { id: string; name: string };
  appointment: {
    id: string;
    title: string;
    starts_at: string;
    ends_at: string | null;
    status: string;
    appointment_type: string;
    provider_name: string | null;
    provider_type: string | null;
    location: string | null;
    preparation: string | null;
    telehealth_link: string | null;
    interpreter_language: string | null;
    bring: Array<{ id: string; label: string }>;
  };
  /** The stretch of time the pack covers. */
  since: {
    from: string;
    to: string;
    /** 'last_visit' when it starts at an earlier visit with this contact. */
    basis: 'last_visit' | 'default';
    days: number;
  };
  last_visit: null | {
    id: string;
    title: string;
    starts_at: string;
    outcome: string | null;
    next_steps: Array<{ id: string; title: string; done: boolean; due_at: string | null }>;
  };
  current_medicines: Array<{ id: string; name: string; dose_amount: string | null; dose_unit: string | null; route: string | null; schedule_times: string[]; as_needed: boolean }>;
  medicine_changes: Array<{
    id: string;
    changed_on: string;
    medication: string;
    change_kind: string;
    dose_amount_before: string | null;
    dose_unit_before: string | null;
    dose_amount_after: string | null;
    dose_unit_after: string | null;
    reason: string | null;
  }>;
  doses_not_given: Array<{ medication: string; status: string; count: number }>;
  readings: Array<{
    symptom: string;
    condition: string;
    count: number;
    first: number;
    latest: number;
    lowest: number;
    highest: number;
    first_at: string;
    latest_at: string;
  }>;
  care_log_counts: Array<{ entry_type: string; count: number }>;
  care_log_notes: Array<{ id: string; occurred_at: string; entry_type: string; title: string | null; body: string }>;
  condition_notes: Array<{ id: string; occurred_at: string; condition: string; title: string | null; body: string }>;
  hospital_stays: Array<{ id: string; hospital: string | null; admitted_on: string; discharged_on: string | null; reason: string | null }>;
  test_results: Array<{
    id: string;
    test_name: string;
    collected_on: string | null;
    reported_on: string | null;
    summary: string | null;
    flagged: Array<{ name: string; value: string | null; unit: string | null; flag: string }>;
    to_discuss: boolean;
  }>;
  questions: Array<{ id: string; text: string }>;
}

const iso = (d: Date | string | null | undefined): string | null => (d == null ? null : new Date(d).toISOString());
const dayOf = (d: Date | string | null | undefined): string | null => {
  if (d == null) return null;
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  return new Date(d).toISOString().slice(0, 10);
};

/** The last visit with this contact that went ahead before this one. */
async function lastVisitWith(conn: Conn, profileId: string, providerId: string, before: Date) {
  return (await conn('appointments')
    .where({ care_profile_id: profileId, provider_id: providerId })
    .whereIn('status', ['scheduled', 'completed'])
    .where('starts_at', '<', before)
    .where('starts_at', '<', new Date())
    .orderBy('starts_at', 'desc')
    .first('id', 'title', 'starts_at', 'outcome')) as { id: string; title: string; starts_at: Date; outcome: string | null } | undefined;
}

/**
 * The pack for one appointment, or null when it is not this person's. The
 * caller's access decides what is left out: nothing here is cost or a
 * restricted document, so a viewer sees the same pack as everyone else.
 */
export async function buildPrepPack(
  profileId: string,
  appointmentId: string,
  _access: CareAccess | null,
  timeZone?: string | null,
  conn: Conn = db
): Promise<PrepPack | null> {
  const appt = (await conn('appointments as a')
    .leftJoin('providers as p', 'p.id', 'a.provider_id')
    .where({ 'a.id': appointmentId, 'a.care_profile_id': profileId })
    .first('a.*', 'p.name as provider_name', 'p.provider_type')) as Record<string, unknown> | undefined;
  if (!appt) return null;
  const profile = (await conn('care_profiles').where({ id: profileId }).first('id', 'full_name', 'preferred_name')) as
    | { id: string; full_name: string; preferred_name: string | null }
    | undefined;
  if (!profile) return null;
  const zone = await ownerZone(conn, profileId, timeZone);

  const startsAt = new Date(appt['starts_at'] as Date);
  const now = new Date();
  const to = startsAt < now ? startsAt : now;
  const providerId = (appt['provider_id'] as string | null) ?? null;
  const last = providerId ? await lastVisitWith(conn, profileId, providerId, startsAt) : undefined;
  const earliest = new Date(to.getTime() - MAX_DAYS * DAY_MS);
  let from = last ? new Date(last.starts_at) : new Date(to.getTime() - DEFAULT_DAYS * DAY_MS);
  if (from < earliest) from = earliest;
  const basis: PrepPack['since']['basis'] = last ? 'last_visit' : 'default';
  const fromDay = dateInZone(from, zone);
  const toDay = dateInZone(to, zone);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Row = Record<string, any>;
  const [meds, changes, notGiven, readings, logCounts, logNotes, conditionNotes, stays, results, bring, steps]: Row[][] = await Promise.all([
    conn('medications as m')
      .leftJoin('medication_catalogue as c', 'c.id', 'm.medication_catalogue_id')
      .where({ 'm.care_profile_id': profileId, 'm.active': true })
      .orderByRaw('lower(c.name) asc')
      .select('m.id', 'c.name', 'm.dose_amount', 'm.dose_unit', 'm.route', 'm.schedule_times', 'm.as_needed'),
    conn('medication_changes as mc')
      .join('medications as m', 'm.id', 'mc.medication_id')
      .leftJoin('medication_catalogue as c', 'c.id', 'm.medication_catalogue_id')
      .where('mc.care_profile_id', profileId)
      .whereBetween('mc.changed_on', [fromDay, toDay])
      .orderBy('mc.changed_on', 'desc')
      .select('mc.id', 'mc.changed_on', 'c.name as medication', 'mc.change_kind', 'mc.dose_amount_before', 'mc.dose_unit_before', 'mc.dose_amount_after', 'mc.dose_unit_after', 'mc.reason'),
    conn('medication_administrations as ad')
      .join('medications as m', 'm.id', 'ad.medication_id')
      .leftJoin('medication_catalogue as c', 'c.id', 'm.medication_catalogue_id')
      .where('ad.care_profile_id', profileId)
      .whereNotIn('ad.status', ['given', 'self_administered'])
      .whereBetween('ad.administered_at', [from, to])
      .groupBy('c.name', 'ad.status')
      .orderBy('c.name', 'asc')
      .select('c.name as medication', 'ad.status', conn.raw('count(*)::int as count')),
    conn('condition_symptom_readings as r')
      .join('condition_symptoms as s', 's.id', 'r.symptom_id')
      .join('medical_conditions as c', 'c.id', 's.condition_id')
      .where('c.care_profile_id', profileId)
      .whereBetween('r.recorded_at', [from, to])
      .orderBy('r.recorded_at', 'asc')
      .select('s.id as symptom_id', 's.name as symptom', 'c.name as condition', 'r.severity', 'r.recorded_at'),
    conn('care_log_entries')
      .where({ care_profile_id: profileId })
      .whereBetween('occurred_at', [from, to])
      .groupBy('entry_type')
      .orderBy('count', 'desc')
      .select('entry_type', conn.raw('count(*)::int as count')),
    conn('care_log_entries')
      .where({ care_profile_id: profileId })
      .whereIn('entry_type', NOTABLE_LOG_KINDS)
      .whereBetween('occurred_at', [from, to])
      .orderBy('occurred_at', 'desc')
      .limit(NOTE_LIMIT)
      .select('id', 'occurred_at', 'entry_type', 'title', 'body'),
    conn('condition_log_entries as l')
      .join('medical_conditions as c', 'c.id', 'l.medical_condition_id')
      .where('c.care_profile_id', profileId)
      .whereBetween('l.occurred_at', [from, to])
      .orderBy('l.occurred_at', 'desc')
      .limit(NOTE_LIMIT)
      .select('l.id', 'l.occurred_at', 'c.name as condition', 'l.title', 'l.body'),
    conn('hospital_stays as h')
      .leftJoin('providers as p', 'p.id', 'h.hospital_provider_id')
      .where('h.care_profile_id', profileId)
      .where('h.admitted_on', '<=', toDay)
      .where((w) => void w.whereNull('h.discharged_on').orWhere('h.discharged_on', '>=', fromDay))
      .orderBy('h.admitted_on', 'desc')
      .select('h.id', 'p.name as hospital', 'h.admitted_on', 'h.discharged_on', 'h.reason'),
    conn('test_results')
      .where({ care_profile_id: profileId })
      .where((w) =>
        void w
          .where('review_appointment_id', appointmentId)
          .orWhereBetween('collected_on', [fromDay, toDay])
          .orWhereBetween('reported_on', [fromDay, toDay])
      )
      .orderByRaw('coalesce(collected_on, reported_on) desc nulls last')
      .select('id', 'test_name', 'collected_on', 'reported_on', 'summary', 'review_appointment_id'),
    conn('documents as d')
      .join('document_links as l', 'l.document_id', 'd.id')
      .where({ 'd.care_profile_id': profileId, 'l.entity_type': 'appointments', 'l.entity_id': appointmentId, 'l.bring': true })
      .select('d.id', 'd.label'),
    last
      ? conn('reminders')
          .where({ appointment_id: last.id })
          .whereNull('merged_into_id')
          .orderBy('created_at', 'asc')
          .select('id', 'title', 'completed', 'next_due_at')
      : Promise.resolve([]),
  ]);

  // Flagged values for the results in the window: what the doctor will look at first.
  const resultIds = results.map((r) => r['id'] as string);
  const flaggedRows: Row[] = resultIds.length
    ? await conn('test_result_values')
        .whereIn('test_result_id', resultIds)
        .whereIn('flag', ['low', 'high'])
        .orderBy('sort_order', 'asc')
        .select('test_result_id', 'name', 'value_number', 'value_text', 'unit', 'flag')
    : [];
  // Results already set to talk about at this visit count, even from before the window.
  const discuss = await resultsToDiscuss(conn, profileId, [appointmentId]);
  const discussIds = new Set((discuss.get(appointmentId) ?? []).map((r) => String(r['id'])));

  const asks = await questionsForAppointments(conn, profileId, [
    { id: appointmentId, provider_id: providerId, status: appt['status'] as string, starts_at: startsAt },
  ]);

  const bySymptom = new Map<string, PrepPack['readings'][number]>();
  for (const r of readings) {
    const sev = Number(r['severity']);
    const at = iso(r['recorded_at'])!;
    const cur = bySymptom.get(r['symptom_id']);
    if (!cur) {
      bySymptom.set(r['symptom_id'], { symptom: r['symptom'], condition: r['condition'], count: 1, first: sev, latest: sev, lowest: sev, highest: sev, first_at: at, latest_at: at });
    } else {
      cur.count += 1;
      cur.latest = sev;
      cur.latest_at = at;
      cur.lowest = Math.min(cur.lowest, sev);
      cur.highest = Math.max(cur.highest, sev);
    }
  }

  // The one-line location is kept in step with the address parts, so it is
  // used alone when there is one. Joining both said every address twice.
  const text = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : null);
  const location =
    text(appt['location']) ??
    ([appt['address_line1'], appt['address_suburb']].map(text).filter(Boolean).join(', ') || null);

  return {
    person: { id: profile.id, name: profile.preferred_name || profile.full_name },
    appointment: {
      id: appointmentId,
      title: appt['title'] as string,
      starts_at: startsAt.toISOString(),
      ends_at: iso(appt['ends_at'] as Date | null),
      status: appt['status'] as string,
      appointment_type: appt['appointment_type'] as string,
      provider_name: (appt['provider_name'] as string | null) ?? null,
      provider_type: (appt['provider_type'] as string | null) ?? null,
      location,
      preparation: (appt['preparation'] as string | null) ?? null,
      telehealth_link: (appt['telehealth_link'] as string | null) ?? null,
      interpreter_language: (appt['interpreter_language'] as string | null) ?? null,
      bring: bring.map((b) => ({ id: b['id'], label: b['label'] })),
    },
    since: { from: fromDay, to: toDay, basis, days: Math.max(1, Math.round((to.getTime() - from.getTime()) / DAY_MS)) },
    last_visit: last
      ? {
          id: last.id,
          title: last.title,
          starts_at: new Date(last.starts_at).toISOString(),
          outcome: last.outcome,
          next_steps: steps.map((s) => ({ id: s['id'], title: s['title'], done: !!s['completed'], due_at: iso(s['next_due_at']) })),
        }
      : null,
    current_medicines: meds.map((m) => ({
      id: m['id'],
      name: m['name'] ?? 'Unnamed medicine',
      dose_amount: m['dose_amount'] ?? null,
      dose_unit: m['dose_unit'] ?? null,
      route: m['route'] ?? null,
      schedule_times: Array.isArray(m['schedule_times']) ? (m['schedule_times'] as string[]) : [],
      as_needed: !!m['as_needed'],
    })),
    medicine_changes: changes.map((c) => ({
      id: c['id'],
      changed_on: dayOf(c['changed_on'])!,
      medication: c['medication'] ?? 'A medicine',
      change_kind: c['change_kind'],
      dose_amount_before: c['dose_amount_before'] ?? null,
      dose_unit_before: c['dose_unit_before'] ?? null,
      dose_amount_after: c['dose_amount_after'] ?? null,
      dose_unit_after: c['dose_unit_after'] ?? null,
      reason: c['reason'] ?? null,
    })),
    doses_not_given: notGiven.map((n) => ({ medication: n['medication'] ?? 'A medicine', status: n['status'], count: n['count'] })),
    readings: [...bySymptom.values()].sort((a, b) => b.highest - a.highest || a.symptom.localeCompare(b.symptom)),
    care_log_counts: logCounts.map((c) => ({ entry_type: c['entry_type'], count: c['count'] })),
    care_log_notes: logNotes.map((n) => ({ id: n['id'], occurred_at: iso(n['occurred_at'])!, entry_type: n['entry_type'], title: n['title'] ?? null, body: n['body'] })),
    condition_notes: conditionNotes.map((n) => ({ id: n['id'], occurred_at: iso(n['occurred_at'])!, condition: n['condition'], title: n['title'] ?? null, body: n['body'] })),
    hospital_stays: stays.map((s) => ({ id: s['id'], hospital: s['hospital'] ?? null, admitted_on: dayOf(s['admitted_on'])!, discharged_on: dayOf(s['discharged_on']), reason: s['reason'] ?? null })),
    test_results: results.map((r) => ({
      id: r['id'],
      test_name: r['test_name'],
      collected_on: dayOf(r['collected_on']),
      reported_on: dayOf(r['reported_on']),
      summary: r['summary'] ?? null,
      flagged: flaggedRows
        .filter((v) => v['test_result_id'] === r['id'])
        .map((v) => ({ name: v['name'], value: v['value_number'] != null ? String(Number(v['value_number'])) : v['value_text'] ?? null, unit: v['unit'] ?? null, flag: v['flag'] })),
      to_discuss: discussIds.has(String(r['id'])) || r['review_appointment_id'] === appointmentId,
    })),
    questions: (asks.get(appointmentId) ?? []).filter((q) => q.status === 'open').map((q) => ({ id: q.id, text: q.title })).filter((q) => q.text),
  };
}

/** Plain words for the stored codes the pack carries. */
export const CHANGE_WORDS: Record<string, string> = {
  started: 'Started',
  dose: 'Dose changed',
  times: 'Times changed',
  stopped: 'Stopped',
  restarted: 'Restarted',
  other: 'Changed',
};

export const LOG_KIND_WORDS: Record<string, string> = {
  visit: 'Visits',
  medication: 'Medicine notes',
  medical_appointment: 'Appointment notes',
  phone_call: 'Phone calls',
  decision_made: 'Decisions',
  concern_raised: 'Concerns',
  observation: 'Observations',
  handover: 'Handovers',
};

const amount = (a: string | null, u: string | null) => [a, u].filter(Boolean).join(' ');

/**
 * The pack as plain text, for Pare and for outside assistants. Written to be
 * read back to a person, so it leads with what a doctor asks first.
 */
export function prepPackText(p: PrepPack, timeZone?: string | null): string {
  const when = (d: string) => formatInZone(new Date(d), timeZone ?? null);
  const a = p.appointment;
  const sinceLine =
    p.since.basis === 'last_visit' && p.last_visit
      ? `Covers the ${p.since.days} days since the last visit with ${a.provider_name ?? 'them'} on ${p.since.from}.`
      : `Covers the last ${p.since.days} days, from ${p.since.from}. There is no earlier visit with ${a.provider_name ?? 'this contact'} on record.`;
  const out: string[] = [
    `# Getting ready: ${p.person.name}, ${a.title}`,
    `When: ${when(a.starts_at)}${a.provider_name ? `\nWith: ${a.provider_name}${a.provider_type ? `, ${a.provider_type.replace(/_/g, ' ')}` : ''}` : ''}${a.location ? `\nWhere: ${a.location}` : ''}`,
    sinceLine,
  ];
  if (a.preparation) out.push(`## Before the visit\n${a.preparation}`);
  if (a.bring.length) out.push(`## Bring\n${a.bring.map((b) => `- ${b.label}`).join('\n')}`);
  if (a.interpreter_language) out.push(`Interpreter booked for: ${a.interpreter_language}`);
  out.push(
    `## Questions to ask: ${p.questions.length}\n${p.questions.length ? p.questions.map((q) => `- ${q.text}`).join('\n') : 'None written down yet.'}`
  );
  if (p.last_visit) {
    const steps = p.last_visit.next_steps.map((s) => `- ${s.title}: ${s.done ? 'done' : 'not done yet'}`);
    out.push(
      `## Last visit, ${p.last_visit.starts_at.slice(0, 10)}\n${p.last_visit.outcome ? `What happened: ${p.last_visit.outcome}` : 'No notes recorded on how it went.'}${steps.length ? `\nNext steps it set:\n${steps.join('\n')}` : ''}`
    );
  }
  out.push(
    `## Medicine changes: ${p.medicine_changes.length}\n${
      p.medicine_changes.length
        ? p.medicine_changes
            .map((c) => {
              const before = amount(c.dose_amount_before, c.dose_unit_before);
              const after = amount(c.dose_amount_after, c.dose_unit_after);
              const dose = before || after ? `, ${before || 'none'} to ${after || 'none'}` : '';
              return `- ${c.changed_on}, ${c.medication}: ${CHANGE_WORDS[c.change_kind] ?? 'Changed'}${dose}${c.reason ? `. Why: ${c.reason}` : ''}`;
            })
            .join('\n')
        : 'No changes.'
    }`
  );
  if (p.doses_not_given.length) {
    out.push(`## Doses not given\n${p.doses_not_given.map((d) => `- ${d.medication}: ${d.count} ${doseOutcomeWord(d.status)}`).join('\n')}`);
  }
  out.push(
    `## Medicines now: ${p.current_medicines.length}\n${
      p.current_medicines.length
        ? p.current_medicines
            .map((m) => `- ${m.name}${m.dose_amount || m.dose_unit ? `, ${amount(m.dose_amount, m.dose_unit)}` : ''}${m.route ? `, ${m.route}` : ''}${m.as_needed ? ', as needed' : m.schedule_times.length ? `, at ${m.schedule_times.join(', ')}` : ''}`)
            .join('\n')
        : 'None on the list.'
    }`
  );
  if (p.readings.length) {
    out.push(
      `## Symptom readings, out of 10\n${p.readings
        .map((r) => `- ${r.symptom} (${r.condition}): ${r.count} ${r.count === 1 ? 'reading' : 'readings'}, first ${r.first}, latest ${r.latest}, lowest ${r.lowest}, highest ${r.highest}`)
        .join('\n')}`
    );
  }
  if (p.hospital_stays.length) {
    out.push(`## Hospital stays\n${p.hospital_stays.map((s) => `- ${s.hospital ?? 'Hospital'}, in ${s.admitted_on}, ${s.discharged_on ? `out ${s.discharged_on}` : 'still there'}${s.reason ? `. Why: ${s.reason}` : ''}`).join('\n')}`);
  }
  if (p.test_results.length) {
    out.push(
      `## Test results\n${p.test_results
        .map((r) => {
          const flags = r.flagged.map((f) => `${f.name} ${f.flag}${f.value ? ` at ${f.value}${f.unit ? ` ${f.unit}` : ''}` : ''}`).join('; ');
          return `- ${r.test_name}${r.collected_on ? `, taken ${r.collected_on}` : ''}${r.to_discuss ? ', to talk about at this visit' : ''}${flags ? `. Outside the normal range: ${flags}` : ''}${r.summary ? `. ${r.summary}` : ''}`;
        })
        .join('\n')}`
    );
  }
  if (p.care_log_counts.length) {
    out.push(`## Care log\n${p.care_log_counts.map((c) => `- ${LOG_KIND_WORDS[c.entry_type] ?? c.entry_type}: ${c.count}`).join('\n')}`);
  }
  if (p.care_log_notes.length) {
    out.push(`## Concerns, observations and decisions\n${p.care_log_notes.map((n) => `- ${when(n.occurred_at)}${n.title ? `, ${n.title}` : ''}: ${n.body}`).join('\n')}`);
  }
  if (p.condition_notes.length) {
    out.push(`## Condition notes\n${p.condition_notes.map((n) => `- ${when(n.occurred_at)}, ${n.condition}${n.title ? `, ${n.title}` : ''}: ${n.body}`).join('\n')}`);
  }
  return out.join('\n\n');
}

/**
 * Which appointment someone means, from words: "next", a date, or part of a
 * title or a contact's name. Upcoming visits first. Null when nothing fits.
 */
export async function findAppointment(
  profileId: string,
  spoken: { which?: string | null; on?: string | null },
  conn: Conn = db
): Promise<{ id: string; title: string; starts_at: Date } | null | { ambiguous: Array<{ title: string; starts_at: Date }> }> {
  let q = conn('appointments as a')
    .leftJoin('providers as p', 'p.id', 'a.provider_id')
    .where('a.care_profile_id', profileId)
    .whereIn('a.status', ['scheduled', 'completed'])
    .select('a.id', 'a.title', 'a.starts_at');
  const on = spoken.on && /^\d{4}-\d{2}-\d{2}$/.test(spoken.on) ? spoken.on : null;
  if (on) {
    const zone = await ownerZone(conn, profileId, null);
    q = q.whereRaw('(a.starts_at AT TIME ZONE ?)::date = ?', [zone ?? 'UTC', on]);
  } else {
    // Today and after; a visit from earlier today still counts as "next".
    q = q.where('a.starts_at', '>=', new Date(Date.now() - 12 * 3600 * 1000));
  }
  const words = (spoken.which ?? '').trim();
  if (words && !/^(next|the next( one)?|upcoming|soonest)$/i.test(words)) {
    q = q.where((w) => void w.whereILike('a.title', `%${words}%`).orWhereILike('p.name', `%${words}%`).orWhereILike('p.provider_type', `%${words}%`).orWhereILike('p.organisation', `%${words}%`));
  }
  const rows = (await q.orderBy('a.starts_at', 'asc').limit(5)) as Array<{ id: string; title: string; starts_at: Date }>;
  if (rows.length === 0) return null;
  // Several on the one day with nothing else to go on: ask which.
  if (on && !words && rows.length > 1) return { ambiguous: rows.map((r) => ({ title: r.title, starts_at: r.starts_at })) };
  return rows[0];
}
