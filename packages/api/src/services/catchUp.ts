import { db } from '../config/database';
import { formatInZone } from '../lib/timezone';
import { roleMaySee } from '../lib/circleRoles';
import { doseOutcomeWord } from '../lib/doseOutcome';
import { listReachableProfiles } from './aiActions';
import { CHANGE_WORDS } from './appointmentPrep';
import { countsAsLateSql } from './tasks';
import type { CareAccess } from '../types';

/**
 * What changed: a short catch-up across everyone in someone's care for the
 * last week, fortnight or month. Built on read from the record, so the
 * dashboard card, the dashboard Pare and outside assistants all say the same.
 *
 * It leads with worry (doses not given, high symptom readings, hospital,
 * overdue tasks), then what happened, then what is coming. Someone with
 * nothing new gets one line, not an empty block.
 */

export const CATCH_UP_PERIODS = [7, 14, 30] as const;
export type CatchUpDays = (typeof CATCH_UP_PERIODS)[number];

const DAY_MS = 24 * 3600 * 1000;
/** A symptom reading at or above this, out of 10, is worth mentioning. */
const HIGH_READING = 7;
const LIST_LIMIT = 8;

export interface PersonCatchUp {
  person: { id: string; name: string };
  can_change: boolean;
  /** Something here deserves a look; these people come first. */
  worrying: boolean;
  doses_not_given: Array<{ medication: string; status: string; count: number }>;
  high_readings: Array<{ symptom: string; condition: string; highest: number; at: string }>;
  hospital_stays: Array<{ id: string; hospital: string | null; admitted_on: string; discharged_on: string | null }>;
  overdue_tasks: { count: number; titles: Array<{ id: string; title: string; due_at: string }> };
  medicine_changes: Array<{ id: string; medication: string; change_kind: string; changed_on: string }>;
  appointments_done: Array<{ id: string; title: string; starts_at: string; outcome: string | null }>;
  appointments_coming: Array<{ id: string; title: string; starts_at: string; provider_name: string | null }>;
  new_documents: Array<{ id: string; label: string }>;
  new_questions: Array<{ id: string; title: string }>;
  concerns: Array<{ id: string; occurred_at: string; title: string | null; body: string }>;
  care_log_count: number;
  message_count: number;
  /** Changes others made, by who made them. */
  changes_by_others: Array<{ name: string; count: number }>;
}

export interface CatchUp {
  days: CatchUpDays;
  from: string;
  to: string;
  people: PersonCatchUp[];
}

const iso = (d: Date | string | null | undefined): string | null => (d == null ? null : new Date(d).toISOString());
const dayOf = (d: Date | string | null | undefined): string | null => {
  if (d == null) return null;
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  return new Date(d).toISOString().slice(0, 10);
};

/** The days asked for, or a week. */
export function catchUpDays(v: unknown): CatchUpDays {
  const n = Number(v);
  return (CATCH_UP_PERIODS as readonly number[]).includes(n) ? (n as CatchUpDays) : 7;
}

function maySeeDocument(access: CareAccess, roles: unknown): boolean {
  const list = Array.isArray(roles) ? (roles as string[]) : [];
  if (list.length === 0 || access.level === 'owner' || access.level === 'admin') return true;
  return roleMaySee(list, access.member?.role ?? null);
}

/**
 * The catch-up for one account: everyone they can see, or one person when
 * profileId is given. Only what their access already shows them is told.
 */
export async function buildCatchUp(accountId: string, opts: { days?: number; profileId?: string | null } = {}): Promise<CatchUp> {
  const days = catchUpDays(opts.days);
  const now = new Date();
  const from = new Date(now.getTime() - days * DAY_MS);
  const fromDay = from.toISOString().slice(0, 10);
  const comingUntil = new Date(now.getTime() + 7 * DAY_MS);

  let reachable = await listReachableProfiles(accountId);
  if (opts.profileId) reachable = reachable.filter((r) => r.id === opts.profileId);
  const names = new Map(
    reachable.length
      ? ((await db('care_profiles').whereIn('id', reachable.map((r) => r.id)).where({ archived: false }).select('id', 'full_name', 'preferred_name')) as Array<{
          id: string;
          full_name: string;
          preferred_name: string | null;
        }>).map((p) => [p.id, p.preferred_name || p.full_name])
      : []
  );
  reachable = reachable.filter((r) => names.has(r.id));
  const ids = reachable.map((r) => r.id);
  if (ids.length === 0) return { days, from: fromDay, to: now.toISOString().slice(0, 10), people: [] };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Row = Record<string, any>;
  const [notGiven, readings, stays, overdue, changes, done, coming, docs, questions, concerns, logCounts, messages, others]: Row[][] = await Promise.all([
    db('medication_administrations as ad')
      .join('medications as m', 'm.id', 'ad.medication_id')
      .leftJoin('medication_catalogue as c', 'c.id', 'm.medication_catalogue_id')
      .whereIn('ad.care_profile_id', ids)
      .whereNotIn('ad.status', ['given', 'self_administered'])
      .where('ad.administered_at', '>=', from)
      .groupBy('ad.care_profile_id', 'c.name', 'ad.status')
      .select('ad.care_profile_id', 'c.name as medication', 'ad.status', db.raw('count(*)::int as count')),
    db('condition_symptom_readings as r')
      .join('condition_symptoms as s', 's.id', 'r.symptom_id')
      .join('medical_conditions as c', 'c.id', 's.condition_id')
      .whereIn('c.care_profile_id', ids)
      .where('r.recorded_at', '>=', from)
      .where('r.severity', '>=', HIGH_READING)
      .orderBy('r.severity', 'desc')
      .select('c.care_profile_id', 's.id as symptom_id', 's.name as symptom', 'c.name as condition', 'r.severity', 'r.recorded_at'),
    db('hospital_stays as h')
      .leftJoin('providers as p', 'p.id', 'h.hospital_provider_id')
      .whereIn('h.care_profile_id', ids)
      .where((w) => void w.whereNull('h.discharged_on').orWhere('h.discharged_on', '>=', fromDay))
      .orderBy('h.admitted_on', 'desc')
      .select('h.id', 'h.care_profile_id', 'p.name as hospital', 'h.admitted_on', 'h.discharged_on'),
    db('reminders')
      .whereIn('care_profile_id', ids)
      .where({ completed: false })
      .whereNull('merged_into_id')
      .whereNull('stopped_by_death_at')
      .where('next_due_at', '<', now)
      // Being worked on is not late; waiting is late only past its finish-by date.
      .whereRaw(countsAsLateSql())
      .orderBy('next_due_at', 'asc')
      .select('id', 'care_profile_id', 'title', 'next_due_at'),
    db('medication_changes as mc')
      .join('medications as m', 'm.id', 'mc.medication_id')
      .leftJoin('medication_catalogue as c', 'c.id', 'm.medication_catalogue_id')
      .whereIn('mc.care_profile_id', ids)
      .where('mc.changed_on', '>=', fromDay)
      .orderBy('mc.changed_on', 'desc')
      .select('mc.id', 'mc.care_profile_id', 'c.name as medication', 'mc.change_kind', 'mc.changed_on'),
    db('appointments')
      .whereIn('care_profile_id', ids)
      .whereIn('status', ['scheduled', 'completed'])
      .whereBetween('starts_at', [from, now])
      .orderBy('starts_at', 'desc')
      .select('id', 'care_profile_id', 'title', 'starts_at', 'outcome'),
    db('appointments as a')
      .leftJoin('providers as p', 'p.id', 'a.provider_id')
      .whereIn('a.care_profile_id', ids)
      .where('a.status', 'scheduled')
      .whereBetween('a.starts_at', [now, comingUntil])
      .orderBy('a.starts_at', 'asc')
      .select('a.id', 'a.care_profile_id', 'a.title', 'a.starts_at', 'p.name as provider_name'),
    db('documents')
      .whereIn('care_profile_id', ids)
      .where('created_at', '>=', from)
      .orderBy('created_at', 'desc')
      .select('id', 'care_profile_id', 'label', 'visible_to_roles'),
    db('open_questions')
      .whereIn('care_profile_id', ids)
      .where('status', 'open')
      .where('created_at', '>=', from)
      .orderBy('created_at', 'desc')
      .select('id', 'care_profile_id', 'title'),
    db('care_log_entries')
      .whereIn('care_profile_id', ids)
      .where('entry_type', 'concern_raised')
      .where('occurred_at', '>=', from)
      .orderBy('occurred_at', 'desc')
      .select('id', 'care_profile_id', 'occurred_at', 'title', 'body'),
    db('care_log_entries')
      .whereIn('care_profile_id', ids)
      .where('occurred_at', '>=', from)
      .groupBy('care_profile_id')
      .select('care_profile_id', db.raw('count(*)::int as count')),
    db('messages')
      .whereIn('care_profile_id', ids)
      .where('created_at', '>=', from)
      .groupBy('care_profile_id')
      .select('care_profile_id', db.raw('count(*)::int as count')),
    // Changes by others; your own are not news, and AI chats are private.
    db('audit_log as l')
      .leftJoin('accounts as a', 'a.id', 'l.actor_account_id')
      .whereIn('l.care_profile_id', ids)
      .where('l.created_at', '>=', from)
      .whereNot('l.entity_type', 'ai')
      .where((w) => void w.whereNull('l.actor_account_id').orWhereNot('l.actor_account_id', accountId))
      .groupBy('l.care_profile_id', 'a.display_name')
      .select('l.care_profile_id', 'a.display_name as name', db.raw('count(*)::int as count')),
  ]);

  const by = (rows: Row[], id: string) => rows.filter((r) => r['care_profile_id'] === id);

  const people: PersonCatchUp[] = reachable.map((r) => {
    const pid = r.id;
    // The highest reading per symptom.
    const highest = new Map<string, Row>();
    for (const x of by(readings, pid)) if (!highest.has(x['symptom_id'])) highest.set(x['symptom_id'], x);
    const overdueRows = by(overdue, pid);
    const person: PersonCatchUp = {
      person: { id: pid, name: names.get(pid)! },
      can_change: r.access.level !== 'viewer',
      worrying: false,
      doses_not_given: by(notGiven, pid).map((x) => ({ medication: x['medication'] ?? 'A medicine', status: x['status'], count: x['count'] })),
      high_readings: [...highest.values()].map((x) => ({ symptom: x['symptom'], condition: x['condition'], highest: Number(x['severity']), at: iso(x['recorded_at'])! })),
      hospital_stays: by(stays, pid).map((x) => ({ id: x['id'], hospital: x['hospital'] ?? null, admitted_on: dayOf(x['admitted_on'])!, discharged_on: dayOf(x['discharged_on']) })),
      overdue_tasks: {
        count: overdueRows.length,
        titles: overdueRows.slice(0, LIST_LIMIT).map((x) => ({ id: x['id'], title: x['title'], due_at: iso(x['next_due_at'])! })),
      },
      medicine_changes: by(changes, pid).slice(0, LIST_LIMIT).map((x) => ({ id: x['id'], medication: x['medication'] ?? 'A medicine', change_kind: x['change_kind'], changed_on: dayOf(x['changed_on'])! })),
      appointments_done: by(done, pid).slice(0, LIST_LIMIT).map((x) => ({ id: x['id'], title: x['title'], starts_at: iso(x['starts_at'])!, outcome: x['outcome'] ?? null })),
      appointments_coming: by(coming, pid).slice(0, LIST_LIMIT).map((x) => ({ id: x['id'], title: x['title'], starts_at: iso(x['starts_at'])!, provider_name: x['provider_name'] ?? null })),
      new_documents: by(docs, pid)
        .filter((x) => maySeeDocument(r.access, x['visible_to_roles']))
        .slice(0, LIST_LIMIT)
        .map((x) => ({ id: x['id'], label: x['label'] })),
      new_questions: by(questions, pid).slice(0, LIST_LIMIT).map((x) => ({ id: x['id'], title: x['title'] })),
      concerns: by(concerns, pid).slice(0, LIST_LIMIT).map((x) => ({ id: x['id'], occurred_at: iso(x['occurred_at'])!, title: x['title'] ?? null, body: x['body'] })),
      care_log_count: by(logCounts, pid)[0]?.['count'] ?? 0,
      message_count: by(messages, pid)[0]?.['count'] ?? 0,
      changes_by_others: by(others, pid)
        .map((x) => ({ name: x['name'] ?? 'Someone', count: x['count'] }))
        .sort((a, b) => b.count - a.count),
    };
    person.worrying =
      person.doses_not_given.length > 0 ||
      person.high_readings.length > 0 ||
      person.hospital_stays.some((s) => !s.discharged_on) ||
      person.overdue_tasks.count > 0 ||
      person.concerns.length > 0;
    return person;
  });

  people.sort((a, b) => Number(b.worrying) - Number(a.worrying) || a.person.name.localeCompare(b.person.name));
  return { days, from: fromDay, to: now.toISOString().slice(0, 10), people };
}

/** Nothing happened and nothing is coming. */
export function isQuiet(p: PersonCatchUp): boolean {
  return (
    !p.worrying &&
    p.hospital_stays.length === 0 &&
    p.medicine_changes.length === 0 &&
    p.appointments_done.length === 0 &&
    p.appointments_coming.length === 0 &&
    p.new_documents.length === 0 &&
    p.new_questions.length === 0 &&
    p.care_log_count === 0 &&
    p.message_count === 0 &&
    p.changes_by_others.length === 0
  );
}

const PERIOD_WORDS: Record<CatchUpDays, string> = { 7: 'the last week', 14: 'the last two weeks', 30: 'the last month' };

/** The catch-up as plain text, for Pare and outside assistants. */
export function catchUpText(c: CatchUp, timeZone?: string | null): string {
  const when = (d: string) => formatInZone(new Date(d), timeZone ?? null);
  if (c.people.length === 0) return 'No one is in their care in PareCare yet.';
  const out: string[] = [`# What changed in ${PERIOD_WORDS[c.days]}, ${c.from} to ${c.to}`];
  for (const p of c.people) {
    if (isQuiet(p)) {
      out.push(`## ${p.person.name}\nNothing new.`);
      continue;
    }
    const lines: string[] = [];
    if (p.hospital_stays.length) lines.push(...p.hospital_stays.map((s) => `- Hospital: ${s.hospital ?? 'in hospital'}, in ${s.admitted_on}, ${s.discharged_on ? `home ${s.discharged_on}` : 'still there'}`));
    if (p.doses_not_given.length) lines.push(`- Doses not given: ${p.doses_not_given.map((d) => `${d.medication} ${doseOutcomeWord(d.status)} ${d.count} ${d.count === 1 ? "time" : "times"}`).join(', ')}`);
    if (p.high_readings.length) lines.push(`- High symptom readings: ${p.high_readings.map((h) => `${h.symptom} (${h.condition}) reached ${h.highest} out of 10`).join(', ')}`);
    if (p.concerns.length) lines.push(...p.concerns.map((n) => `- Concern, ${when(n.occurred_at)}: ${n.title ? `${n.title}: ` : ''}${n.body}`));
    if (p.overdue_tasks.count) lines.push(`- Overdue tasks: ${p.overdue_tasks.count}${p.overdue_tasks.titles.length ? `, ${p.overdue_tasks.titles.map((t) => t.title).join('; ')}` : ''}`);
    if (p.medicine_changes.length) lines.push(`- Medicine changes: ${p.medicine_changes.map((m) => `${m.medication} ${(CHANGE_WORDS[m.change_kind] ?? 'changed').toLowerCase()} ${m.changed_on}`).join('; ')}`);
    if (p.appointments_done.length) lines.push(...p.appointments_done.map((a) => `- Seen: ${a.title}, ${when(a.starts_at)}${a.outcome ? `. ${a.outcome}` : '. Nothing written down yet about how it went'}`));
    if (p.appointments_coming.length) lines.push(...p.appointments_coming.map((a) => `- Coming up: ${a.title}${a.provider_name ? ` with ${a.provider_name}` : ''}, ${when(a.starts_at)}`));
    if (p.new_questions.length) lines.push(`- New questions: ${p.new_questions.map((q) => q.title).join('; ')}`);
    if (p.new_documents.length) lines.push(`- New documents: ${p.new_documents.map((d) => d.label).join('; ')}`);
    if (p.care_log_count || p.message_count) lines.push(`- Care log entries: ${p.care_log_count}. Messages: ${p.message_count}`);
    if (p.changes_by_others.length) lines.push(`- Changes by others: ${p.changes_by_others.map((o) => `${o.name} ${o.count}`).join(', ')}`);
    out.push(`## ${p.person.name}${p.worrying ? ', worth a look' : ''}\n${lines.join('\n')}`);
  }
  return out.join('\n\n');
}
