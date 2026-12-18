import { buildCatchUp, catchUpText } from './catchUp';
import { db } from '../config/database';
import { reachAction, supplyContext, taskContacts, type NextAction } from './alertContacts';
import { longOpenStays, profilesInHospital } from './hospitalStays';
import { contactSummaries, type ContactSummary } from './professionals';
import { countsAsLateSql, taskBooks } from './tasks';
import { formatInZone, hmInZone, startOfDayInZone } from '../lib/timezone';
import type { Account, CareProfile } from '../types';

/**
 * Builds Pare's dashboard-level knowledge: a short summary of every care
 * profile the account can reach (owned plus accepted circle membership),
 * so the assistant can say what needs attention across everyone and route
 * the user to the right profile. Deliberately shallow: full records live
 * in the per-profile context, which takes over once the user navigates.
 */

interface ProfileSummaryData {
  profile: CareProfile & { relationship: string | null };
  journeys: Array<{ name: string; phase_name: string | null }>;
  overdueReminders: Array<{ id: string; title: string; next_due_at: Date; provider_id: string | null; kind_key: string | null }>;
  /** Every active medication, so "all my meds" can be resolved to real names. */
  medications: Array<{ name: string; dose: string | null; schedule_times: string[] }>;
  overdueMedications: string[];
  /** Active medications whose remaining supply has reached zero. */
  outOfStockMedications: Array<{ id: string; name: string; on_order?: boolean }>;
  /** Medications ordered but not replenished after the reorder-stale window. */
  reorderOverdueMedications: Array<{ id: string; name: string; days: number }>;
  staleQuestionCount: number;
  /** The open question waiting longest for a reply, so the alert opens it. */
  oldestStaleQuestionId: string | null;
  nextEvent: { title: string; next_due_at: Date } | null;
  lastLog: { entry_type: string; title: string | null; body: string; occurred_at: Date } | null;
  /** The most recent dose recorded as taken, of any medication. */
  lastDose: { med_name: string; dose_given: string | null; status: string; administered_at: Date; administered_by_name: string | null } | null;
}

export interface DashboardData {
  profiles: ProfileSummaryData[];
  attentionCount: number;
}

const STALE_QUESTION_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;
/** A repeat ordered but not replenished after this many days is chased up. */
const REORDER_STALE_DAYS = 5;

function fmtDate(v: string | Date | null | undefined, timeZone?: string | null): string {
  if (!v) return 'unknown time';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? 'unknown time' : formatInZone(d, timeZone);
}

export async function accessibleProfiles(accountId: string): Promise<Array<CareProfile & { relationship: string | null }>> {
  const [owned, shared] = await Promise.all([
    db<CareProfile>('care_profiles').where({ account_id: accountId, archived: false }).orderBy('created_at', 'asc'),
    db<CareProfile>('care_profiles')
      .join('care_circle_members', 'care_profiles.id', 'care_circle_members.care_profile_id')
      .where({
        'care_circle_members.account_id': accountId,
        'care_circle_members.invite_accepted': true,
        'care_profiles.archived': false,
      })
      .whereNot('care_profiles.account_id', accountId)
      .select('care_profiles.*', 'care_circle_members.relationship as viewer_relationship')
      .orderBy('care_profiles.created_at', 'asc'),
  ]);
  return [
    ...owned.map((p) => ({ ...p, relationship: p.owner_relationship })),
    ...shared.map((p) => ({
      ...p,
      relationship: (p as CareProfile & { viewer_relationship: string | null }).viewer_relationship,
    })),
  ];
}

/**
 * A medication is overdue today when it has scheduled times that have
 * already passed and fewer administrations have been recorded today than
 * slots that have passed.
 */
function overdueMedNames(
  meds: Array<{ care_profile_id: string; id: string; name: string; schedule_times: unknown }>,
  adminCounts: Map<string, number>,
  nowHm: string
): Map<string, string[]> {
  const byProfile = new Map<string, string[]>();
  for (const med of meds) {
    const times = Array.isArray(med.schedule_times) ? (med.schedule_times as string[]) : [];
    const passed = times.filter((t) => typeof t === 'string' && t <= nowHm).length;
    if (passed === 0) continue;
    const recorded = adminCounts.get(med.id) ?? 0;
    if (recorded < passed) {
      const arr = byProfile.get(med.care_profile_id) ?? [];
      arr.push(med.name);
      byProfile.set(med.care_profile_id, arr);
    }
  }
  return byProfile;
}

export async function gatherDashboardData(accountId: string, timeZone?: string | null): Promise<DashboardData> {
  const profiles = await accessibleProfiles(accountId);
  if (profiles.length === 0) return { profiles: [], attentionCount: 0 };

  const ids = profiles.map((p) => p.id);
  const now = new Date();
  // "Today" runs on the user's clock, not the server's, so a dose logged
  // this morning in Melbourne counts against today even on a UTC server.
  const startOfDay = startOfDayInZone(now, timeZone);
  const soon = new Date(now.getTime() + 48 * 3600 * 1000);
  const staleBefore = new Date(now.getTime() - STALE_QUESTION_DAYS * 24 * 3600 * 1000);

  const [journeyRows, overdueRows, nextEventRows, lastLogRows, meds, adminRows, lastDoseRows, questionRows] = await Promise.all([
    db.raw(
      `SELECT j.care_profile_id, j.name, p.name AS phase_name
       FROM care_journeys j
       LEFT JOIN care_journey_phases p
         ON p.care_journey_id = j.id AND p.entered_at IS NOT NULL AND p.locked_at IS NULL
       WHERE j.care_profile_id = ANY(?) AND j.status = 'active'
       ORDER BY j.started_at ASC`,
      [ids]
    ),
    db('reminders as r')
      .leftJoin('next_step_types as nst', 'nst.id', 'r.next_step_type_id')
      .whereIn('r.care_profile_id', ids)
      .where({ 'r.completed': false })
      .whereNull('r.merged_into_id')
      // Any time that day is overdue only once that day is over.
      .whereRaw("((r.all_day = false AND r.next_due_at < ?) OR (r.all_day AND r.next_due_at + interval '1 day' <= ?))", [now, now])
      // Being worked on is not late; waiting is late only past its finish-by date.
      .whereRaw(countsAsLateSql('r.'))
      .orderBy('r.next_due_at', 'asc')
      .select('r.care_profile_id', 'r.id', 'r.title', 'r.next_due_at', 'r.provider_id', 'nst.system_key as kind_key'),
    db.raw(
      `SELECT DISTINCT ON (care_profile_id) care_profile_id, title, next_due_at
       FROM reminders WHERE care_profile_id = ANY(?) AND completed = false AND next_due_at >= ? AND next_due_at <= ?
       ORDER BY care_profile_id, next_due_at ASC`,
      [ids, now, soon]
    ),
    db.raw(
      `SELECT DISTINCT ON (care_profile_id) care_profile_id, entry_type, title, body, occurred_at
       FROM care_log_entries WHERE care_profile_id = ANY(?)
       ORDER BY care_profile_id, occurred_at DESC`,
      [ids]
    ),
    db('medications as m')
      .join('medication_catalogue as c', 'm.medication_catalogue_id', 'c.id')
      .whereIn('m.care_profile_id', ids)
      .where('m.active', true)
      .select('m.care_profile_id', 'm.id', 'c.name as name', 'm.dose', 'm.schedule_times', 'm.supply', 'm.supply_remaining', 'm.packs_on_hand', 'm.reorder_ordered_at', 'm.not_in_stock_admin_id')
      .orderBy('c.name', 'asc'),
    db('medication_administrations')
      .whereIn('care_profile_id', ids)
      .where('administered_at', '>=', startOfDay)
      .groupBy('medication_id')
      .select('medication_id')
      .count('id as count'),
    // The single most recent dose recorded per person, so the homeboard
    // assistant can answer "the latest dose taken" without opening a profile.
    db.raw(
      `SELECT DISTINCT ON (a.care_profile_id) a.care_profile_id, c.name AS med_name,
              a.dose_given, a.status, a.administered_at, a.administered_by_name
       FROM medication_administrations a
       JOIN medications m ON a.medication_id = m.id
       JOIN medication_catalogue c ON m.medication_catalogue_id = c.id
       WHERE a.care_profile_id = ANY(?)
       ORDER BY a.care_profile_id, a.administered_at DESC`,
      [ids]
    ),
    // Open questions where nothing has been said (question or response) for
    // 7 or more days.
    db.raw(
      `SELECT q.care_profile_id, count(*)::int AS count, (array_agg(q.id ORDER BY q.created_at ASC))[1] AS oldest_id
       FROM open_questions q
       WHERE q.care_profile_id = ANY(?) AND q.status = 'open'
         AND q.created_at < ?
         AND NOT EXISTS (
           SELECT 1 FROM open_question_responses r
           WHERE r.question_id = q.id AND r.created_at >= ?
         )
       GROUP BY q.care_profile_id`,
      [ids, staleBefore, staleBefore]
    ),
  ]);

  const journeyMap = new Map<string, Array<{ name: string; phase_name: string | null }>>();
  for (const j of journeyRows.rows as Array<{ care_profile_id: string; name: string; phase_name: string | null }>) {
    const arr = journeyMap.get(j.care_profile_id) ?? [];
    arr.push({ name: j.name, phase_name: j.phase_name });
    journeyMap.set(j.care_profile_id, arr);
  }

  type OverdueRow = { care_profile_id: string; id: string; title: string; next_due_at: Date; provider_id: string | null; kind_key: string | null };
  const overdueMap = new Map<string, ProfileSummaryData['overdueReminders']>();
  for (const r of overdueRows as OverdueRow[]) {
    const arr = overdueMap.get(r.care_profile_id) ?? [];
    arr.push({ id: r.id, title: r.title, next_due_at: r.next_due_at, provider_id: r.provider_id, kind_key: r.kind_key });
    overdueMap.set(r.care_profile_id, arr);
  }

  const lastDoseMap = new Map<string, ProfileSummaryData['lastDose']>();
  for (const d of lastDoseRows.rows as Array<{ care_profile_id: string; med_name: string; dose_given: string | null; status: string; administered_at: Date; administered_by_name: string | null }>) {
    lastDoseMap.set(d.care_profile_id, {
      med_name: d.med_name,
      dose_given: d.dose_given,
      status: d.status,
      administered_at: d.administered_at,
      administered_by_name: d.administered_by_name,
    });
  }

  const adminCounts = new Map<string, number>(
    (adminRows as Array<{ medication_id: string; count: string | number }>).map((r) => [r.medication_id, Number(r.count)])
  );
  const overdueMedMap = overdueMedNames(
    meds as Array<{ care_profile_id: string; id: string; name: string; schedule_times: unknown }>,
    adminCounts,
    hmInZone(now, timeZone)
  );

  const medsMap = new Map<string, Array<{ name: string; dose: string | null; schedule_times: string[] }>>();
  const outOfStockMap = new Map<string, Array<{ id: string; name: string; on_order?: boolean }>>();
  const reorderOverdueMap = new Map<string, Array<{ id: string; name: string; days: number }>>();
  const nowMs = now.getTime();
  for (const m of meds as Array<{ care_profile_id: string; id: string; name: string; dose: string | null; schedule_times: unknown; supply: string | number | null; supply_remaining: string | number | null; packs_on_hand: string | number | null; reorder_ordered_at: Date | string | null; not_in_stock_admin_id: string | null }>) {
    const arr = medsMap.get(m.care_profile_id) ?? [];
    arr.push({
      name: m.name,
      dose: m.dose,
      schedule_times: Array.isArray(m.schedule_times) ? (m.schedule_times as string[]) : [],
    });
    medsMap.set(m.care_profile_id, arr);
    // Supply is tracked only when a number is set; zero or below, counting
    // unopened packs, means a repeat is needed before the next dose.
    const packUnits =
      m.packs_on_hand != null && m.supply != null ? Number(m.packs_on_hand) * Number(m.supply) : 0;
    // Found not in stock on a round counts too, until it is restocked.
    const counted = m.supply_remaining !== null && m.supply_remaining !== undefined && Number(m.supply_remaining) + packUnits <= 0;
    if (counted || m.not_in_stock_admin_id) {
      const out = outOfStockMap.get(m.care_profile_id) ?? [];
      out.push({ id: m.id, name: m.name, on_order: !!m.reorder_ordered_at });
      outOfStockMap.set(m.care_profile_id, out);
    }
    // Ordered but still not replenished after the stale window: the order
    // stands (reorder_ordered_at is still set), so chase it up.
    if (m.reorder_ordered_at) {
      const days = Math.floor((nowMs - new Date(m.reorder_ordered_at).getTime()) / DAY_MS);
      if (days >= REORDER_STALE_DAYS) {
        const arr2 = reorderOverdueMap.get(m.care_profile_id) ?? [];
        arr2.push({ id: m.id, name: m.name, days });
        reorderOverdueMap.set(m.care_profile_id, arr2);
      }
    }
  }

  const staleMap = new Map<string, number>(
    (questionRows.rows as Array<{ care_profile_id: string; count: number }>).map((r) => [r.care_profile_id, r.count])
  );
  const staleOldest = new Map<string, string>(
    (questionRows.rows as Array<{ care_profile_id: string; oldest_id: string }>).map((r) => [r.care_profile_id, r.oldest_id])
  );
  const eventMap = new Map(
    (nextEventRows.rows as Array<{ care_profile_id: string; title: string; next_due_at: Date }>).map((r) => [r.care_profile_id, r])
  );
  const logMap = new Map(
    (lastLogRows.rows as Array<{ care_profile_id: string; entry_type: string; title: string | null; body: string; occurred_at: Date }>).map(
      (r) => [r.care_profile_id, r]
    )
  );

  let attentionCount = 0;
  const summaries: ProfileSummaryData[] = profiles.map((p) => {
    const overdueReminders = overdueMap.get(p.id) ?? [];
    const overdueMedications = overdueMedMap.get(p.id) ?? [];
    const outOfStockMedications = outOfStockMap.get(p.id) ?? [];
    const reorderOverdueMedications = reorderOverdueMap.get(p.id) ?? [];
    const staleQuestionCount = staleMap.get(p.id) ?? 0;
    attentionCount += overdueReminders.length + overdueMedications.length + outOfStockMedications.length + reorderOverdueMedications.length + staleQuestionCount;
    const ev = eventMap.get(p.id);
    const lg = logMap.get(p.id);
    return {
      profile: p,
      journeys: journeyMap.get(p.id) ?? [],
      overdueReminders,
      medications: medsMap.get(p.id) ?? [],
      overdueMedications,
      outOfStockMedications,
      reorderOverdueMedications,
      staleQuestionCount,
      oldestStaleQuestionId: staleOldest.get(p.id) ?? null,
      nextEvent: ev ? { title: ev.title, next_due_at: ev.next_due_at } : null,
      lastLog: lg ? { entry_type: lg.entry_type, title: lg.title, body: lg.body, occurred_at: lg.occurred_at } : null,
      lastDose: lastDoseMap.get(p.id) ?? null,
    };
  });

  return { profiles: summaries, attentionCount };
}

function profileBlock(s: ProfileSummaryData, timeZone?: string | null): string {
  const p = s.profile;
  const lines: string[] = [];
  const who = [
    p.kind === 'pet' ? 'pet' : 'person',
    p.kind === 'pet' ? [p.species, p.breed].filter(Boolean).join(', ') || null : null,
    p.relationship ? `their ${p.relationship}` : null,
  ]
    .filter(Boolean)
    .join('; ');
  lines.push(`### ${p.full_name}${p.preferred_name ? ` (goes by ${p.preferred_name})` : ''}`);
  lines.push(`Profile id: ${p.id}`);
  lines.push(`Who: ${who}`);
  if (s.journeys.length > 0) {
    lines.push(
      `Journeys: ${s.journeys.map((j) => `${j.name}${j.phase_name ? ` (phase: ${j.phase_name})` : ''}`).join('; ')}`
    );
  } else {
    lines.push('Journeys: none started yet');
  }
  if (s.overdueReminders.length > 0) {
    const top = s.overdueReminders.slice(0, 3).map((r) => `"${r.title}" was due ${fmtDate(r.next_due_at, timeZone)}`);
    lines.push(`Overdue tasks: ${s.overdueReminders.length} (${top.join('; ')})`);
  }
  if (s.medications.length > 0) {
    lines.push(
      `Active medications: ${s.medications
        .map(
          (m) =>
            `${m.name}${m.dose ? ` (dose ${m.dose}${m.schedule_times.length ? `, scheduled at ${m.schedule_times.join(', ')}` : ''})` : m.schedule_times.length ? ` (scheduled at ${m.schedule_times.join(', ')})` : ''}`
        )
        .join('; ')}`
    );
  }
  if (s.medications.length > 0) {
    lines.push(
      s.lastDose
        ? `Latest dose taken: ${s.lastDose.med_name}${s.lastDose.dose_given ? ` ${s.lastDose.dose_given}` : ''} (${s.lastDose.status}) at ${fmtDate(s.lastDose.administered_at, timeZone)}${s.lastDose.administered_by_name ? ` by ${s.lastDose.administered_by_name}` : ''}`
        : 'Latest dose taken: no doses have been recorded yet'
    );
  }
  if (s.overdueMedications.length > 0) {
    lines.push(`Medications with a dose not yet recorded today: ${s.overdueMedications.join(', ')}`);
  }
  if (s.outOfStockMedications.length > 0) {
    lines.push(`Medications out of stock (a repeat is needed): ${s.outOfStockMedications.map((m) => m.name).join(', ')}`);
  }
  if (s.staleQuestionCount > 0) {
    lines.push(`Open questions with no response in ${STALE_QUESTION_DAYS}+ days: ${s.staleQuestionCount}`);
  }
  if (s.nextEvent) {
    lines.push(`Next event within 48 hours: "${s.nextEvent.title}" at ${fmtDate(s.nextEvent.next_due_at, timeZone)}`);
  }
  if (s.lastLog) {
    const summary = s.lastLog.title ?? s.lastLog.body.slice(0, 120);
    lines.push(`Last care log entry: [${s.lastLog.entry_type.replace(/_/g, ' ')}] ${summary} at ${fmtDate(s.lastLog.occurred_at, timeZone)}`);
  }
  return lines.join('\n');
}

export async function buildDashboardContext(
  account: Account,
  timeZone?: string | null
): Promise<{ context: string; profileCount: number; attentionCount: number }> {
  const data = await gatherDashboardData(account.id, timeZone);
  const now = new Date();

  const people = data.profiles.filter((s) => s.profile.kind !== 'pet').length;
  const pets = data.profiles.filter((s) => s.profile.kind === 'pet').length;
  const noJourney = data.profiles.filter((s) => s.journeys.length === 0).map((s) => s.profile.full_name);

  const header = [
    `## Situation`,
    `User: ${account.display_name}`,
    `Current date and time: ${fmtDate(now, timeZone)}`,
    `Profiles in their care: ${data.profiles.length} (${people} ${people === 1 ? 'person' : 'people'}, ${pets} ${pets === 1 ? 'pet' : 'pets'})`,
    noJourney.length > 0 ? `Profiles with no journey started yet: ${noJourney.join(', ')}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  if (data.profiles.length === 0) {
    return { context: header, profileCount: 0, attentionCount: 0 };
  }

  // What changed this week, so "what's new?" is answered from the same
  // catch-up as the dashboard card. With many people, only those worth a look.
  const catchUp = await buildCatchUp(account.id, { days: 7 });
  const many = catchUp.people.length > 20;
  const shown = many ? { ...catchUp, people: catchUp.people.filter((p) => p.worrying) } : catchUp;
  const changed = `## What changed this week${many ? ', people worth a look only' : ''}\n${catchUpText(shown, timeZone).replace(/^# .*\n\n/, '').replace(/^## /gm, '### ')}`;

  const context = [header, changed, `## Everyone in their care`, ...data.profiles.map((p) => profileBlock(p, timeZone))].join('\n\n');
  return { context, profileCount: data.profiles.length, attentionCount: data.attentionCount };
}

/** Just the attention number, for the dashboard prompt line. */
export async function countAttentionItems(accountId: string): Promise<number> {
  const data = await gatherDashboardData(accountId);
  return data.attentionCount;
}

/** One pressing thing, tied to the profile and section where it can be dealt with. */
export interface AttentionItem {
  profile_id: string;
  profile_name: string;
  kind: 'overdue_task' | 'unrecorded_dose' | 'stale_question' | 'out_of_stock' | 'reorder_overdue' | 'unresolved_outcome' | 'appointment_cost' | 'still_in_hospital';
  label: string;
  detail: string | null;
  section: 'tasks' | 'medications' | 'mar' | 'questions' | 'appointments' | 'where-they-live';
  /** A stable identifier for this item, for React keys and for dismissal. */
  key: string;
  /** Pressing enough to lead the list and stand out. */
  urgent: boolean;
  /** Can be acknowledged and set aside (behind an "are you sure?" confirm). */
  dismissible: boolean;
  /** The one record it is about, so the row opens that record. */
  record_kind: string | null;
  record_id: string | null;
  /** Who to call about it. */
  contact: ContactSummary | null;
  /** The next thing to do, so the alert never stops at a list. */
  next_action: NextAction | null;
  /** Out of stock, and a repeat is already on order. */
  on_order?: boolean;
}

/** Where the row opens: the record itself when there is one. */
export const attentionPath = (it: Pick<AttentionItem, 'profile_id' | 'section' | 'record_id'>): string =>
  `/app/${it.profile_id}/${it.section}${it.record_id ? `?record=${it.record_id}` : ''}`;

/** Item keys an account has acknowledged and set aside. */
export async function getDismissedKeys(accountId: string): Promise<Set<string>> {
  const rows = await db('attention_dismissals').where({ account_id: accountId }).select('item_key');
  return new Set(rows.map((r) => (r as { item_key: string }).item_key));
}

/**
 * The actual things needing attention across everyone, so the Homeboard can
 * list them itself instead of sending the user to the assistant to find out.
 * Urgent items (an out-of-stock medication) lead the list; anything the
 * account has dismissed is left out.
 */
export async function gatherAttentionItems(accountId: string, timeZone?: string | null): Promise<AttentionItem[]> {
  const profileIds = (await accessibleProfiles(accountId)).map((p) => p.id);
  const [data, dismissed, poorOutcomes, apptCosts] = await Promise.all([
    gatherDashboardData(accountId, timeZone),
    getDismissedKeys(accountId),
    db('reminders')
      .whereIn('care_profile_id', profileIds)
      .where('completed', true)
      .whereNotNull('sentiment')
      .where('sentiment', '<=', 3)
      .where('completed_at', '>=', db.raw("now() - interval '7 days'"))
      .select('care_profile_id', 'id', 'title', 'sentiment'),
    // Appointments that have happened and were booked with an estimate but not
    // yet confirmed to a real amount: prompt to log what they actually cost.
    db('appointments as a')
      .join('health_spend_entries as e', 'e.appointment_id', 'a.id')
      .whereIn('a.care_profile_id', profileIds)
      .where('e.status', 'estimated')
      .where('a.starts_at', '<', db.fn.now())
      .whereIn('a.status', ['scheduled', 'completed'])
      .select('a.care_profile_id', 'a.id', 'a.title', 'a.starts_at'),
  ]);
  const poorByProfile = new Map<string, Array<{ id: string; title: string; sentiment: number }>>();
  for (const r of poorOutcomes) {
    const arr = poorByProfile.get(r.care_profile_id) ?? [];
    arr.push({ id: r.id, title: r.title, sentiment: r.sentiment });
    poorByProfile.set(r.care_profile_id, arr);
  }
  const apptCostByProfile = new Map<string, Array<{ id: string; title: string; starts_at: Date }>>();
  for (const r of apptCosts as Array<{ care_profile_id: string; id: string; title: string; starts_at: Date }>) {
    const arr = apptCostByProfile.get(r.care_profile_id) ?? [];
    arr.push({ id: r.id, title: r.title, starts_at: r.starts_at });
    apptCostByProfile.set(r.care_profile_id, arr);
  }
  // In hospital, the hospital gives the medicines: dose and supply items
  // pause. A stay open two weeks or more asks whether they are still there.
  const [inHospital, longStays] = await Promise.all([profilesInHospital(db, profileIds), longOpenStays(profileIds)]);
  const longStayBy = new Map(longStays.map((st) => [st.care_profile_id, st]));
  // Who to call for each medicine and task the list names.
  const medIds = data.profiles.flatMap((s) => [...s.outOfStockMedications, ...s.reorderOverdueMedications].map((m) => m.id));
  const supply = await supplyContext(medIds);
  const overdue = data.profiles.flatMap((s) => s.overdueReminders.map((r) => ({ ...r, care_profile_id: s.profile.id })));
  const taskContact = await taskContacts(overdue);
  // Who to ask the oldest quiet question, so the alert can say who to ring.
  const staleIds = data.profiles.map((s) => s.oldestStaleQuestionId).filter((x): x is string => !!x);
  const askRows = staleIds.length
    ? ((await db('open_questions').whereIn('id', staleIds).whereNotNull('provider_id').select('id', 'provider_id', 'care_profile_id')) as Array<{ id: string; provider_id: string; care_profile_id: string }>)
    : [];
  const askContacts = askRows.length ? await contactSummaries(db, askRows.map((r) => r.provider_id)) : new Map<string, ContactSummary>();
  const askFor = new Map(askRows.map((r) => [r.id, askContacts.get(r.provider_id) ?? null]));
  const open = (profileId: string, section: string, recordId: string | null): NextAction => ({
    kind: 'open',
    label: 'Open',
    href: `/app/${profileId}/${section}${recordId ? `?record=${recordId}` : ''}`,
  });
  const items: AttentionItem[] = [];
  for (const s of data.profiles) {
    const name = s.profile.preferred_name ?? s.profile.full_name;
    const paused = inHospital.has(s.profile.id);
    const longStay = longStayBy.get(s.profile.id);
    if (longStay) {
      items.push({
        profile_id: s.profile.id,
        profile_name: name,
        kind: 'still_in_hospital',
        label: `Is ${name} still in ${longStay.hospital_name ?? 'hospital'}?`,
        detail: `in hospital for ${longStay.days} days`,
        section: 'where-they-live',
        // Asked again each fortnight the stay stays open.
        key: `still_in_hospital:${longStay.id}:${Math.floor(longStay.days / 14)}`,
        urgent: false,
        dismissible: true,
        record_kind: 'hospital-stays',
        record_id: longStay.id,
        contact: null,
        next_action: { kind: 'open', label: 'Record the discharge', href: `/app/${s.profile.id}/where-they-live?discharge=${longStay.id}` },
      });
    }
    // An out-of-stock medication is urgent: without a repeat the next dose
    // cannot be given. Each medication is its own item so it can be set aside
    // on its own once a repeat is arranged.
    for (const m of paused ? [] : s.outOfStockMedications) {
      items.push({
        profile_id: s.profile.id,
        profile_name: name,
        kind: 'out_of_stock',
        label: m.on_order ? 'Out of stock, on order' : 'Out of stock',
        detail: m.name,
        on_order: !!m.on_order,
        section: 'medications',
        key: `out_of_stock:${m.id}`,
        urgent: true,
        dismissible: true,
        record_kind: 'medications',
        record_id: m.id,
        contact: supply.get(m.id)?.contact ?? null,
        next_action: supply.get(m.id)?.next_action ?? open(s.profile.id, 'medications', m.id),
      });
    }
    // A repeat ordered but still not replenished after the stale window: the
    // order may have been missed or delayed, so chase it up.
    for (const m of paused ? [] : s.reorderOverdueMedications) {
      items.push({
        profile_id: s.profile.id,
        profile_name: name,
        kind: 'reorder_overdue',
        label: 'Reorder not arrived',
        detail: `${m.name} — ordered ${m.days} ${m.days === 1 ? 'day' : 'days'} ago, not yet replenished`,
        section: 'medications',
        key: `reorder_overdue:${m.id}`,
        urgent: true,
        dismissible: true,
        record_kind: 'medications',
        record_id: m.id,
        contact: supply.get(m.id)?.contact ?? null,
        next_action: supply.get(m.id)?.next_action ?? open(s.profile.id, 'medications', m.id),
      });
    }
    for (const r of s.overdueReminders) {
      const contact = taskContact.get(r.id) ?? null;
      const books = taskBooks(r.title, r.kind_key);
      items.push({
        profile_id: s.profile.id,
        profile_name: name,
        kind: 'overdue_task',
        label: r.title,
        detail: `was due ${fmtDate(r.next_due_at, timeZone)}`,
        section: 'tasks',
        key: `overdue_task:${s.profile.id}:${new Date(r.next_due_at).toISOString()}:${r.title}`,
        urgent: false,
        dismissible: false,
        record_kind: 'reminders',
        record_id: r.id,
        contact,
        // A booking task books; anything else calls whoever it is with.
        next_action: books
          ? { kind: 'book', label: 'Book it', href: `/app/${s.profile.id}/appointments?new=1&from_task=${r.id}` }
          : reachAction(contact) ?? open(s.profile.id, 'tasks', r.id),
      });
    }
    if (!paused && s.overdueMedications.length > 0) {
      items.push({
        profile_id: s.profile.id,
        profile_name: name,
        kind: 'unrecorded_dose',
        label: s.overdueMedications.length === 1 ? 'A dose is not yet recorded today' : 'Doses are not yet recorded today',
        detail: s.overdueMedications.join(', '),
        // Doses are logged on the Medication record page, not the list.
        section: 'mar',
        key: `unrecorded_dose:${s.profile.id}`,
        urgent: false,
        dismissible: false,
        record_kind: null,
        record_id: null,
        contact: null,
        next_action: { kind: 'log_doses', label: 'Log all doses', href: null },
      });
    }
    if (s.staleQuestionCount > 0) {
      items.push({
        profile_id: s.profile.id,
        profile_name: name,
        kind: 'stale_question',
        label:
          s.staleQuestionCount === 1
            ? 'An open question has had no reply'
            : `${s.staleQuestionCount} open questions have had no reply`,
        detail: `nothing said for ${STALE_QUESTION_DAYS}+ days`,
        section: 'questions',
        key: `stale_question:${s.profile.id}`,
        urgent: false,
        dismissible: false,
        record_kind: s.oldestStaleQuestionId ? 'questions' : null,
        record_id: s.oldestStaleQuestionId,
        contact: s.oldestStaleQuestionId ? askFor.get(s.oldestStaleQuestionId) ?? null : null,
        next_action: open(s.profile.id, 'questions', s.oldestStaleQuestionId),
      });
    }
    const apptCostsForProfile = apptCostByProfile.get(s.profile.id) ?? [];
    for (const a of apptCostsForProfile) {
      items.push({
        profile_id: s.profile.id,
        profile_name: name,
        kind: 'appointment_cost',
        label: 'Confirm what an appointment cost',
        detail: `${a.title} on ${fmtDate(a.starts_at, timeZone)} was booked with an estimate; log what it actually cost`,
        section: 'appointments',
        key: `appointment_cost:${a.id}`,
        urgent: false,
        dismissible: true,
        record_kind: 'appointments',
        record_id: a.id,
        contact: null,
        next_action: open(s.profile.id, 'appointments', a.id),
      });
    }
    const poor = poorByProfile.get(s.profile.id) ?? [];
    for (const r of poor) {
      items.push({
        profile_id: s.profile.id,
        profile_name: name,
        kind: 'unresolved_outcome',
        label: `Task completed with a poor outcome`,
        detail: r.title,
        section: 'tasks',
        key: `unresolved_outcome:${r.id}`,
        urgent: false,
        dismissible: true,
        record_kind: 'reminders',
        record_id: r.id,
        contact: null,
        next_action: open(s.profile.id, 'tasks', r.id),
      });
    }
  }
  // Drop anything already acknowledged, then lead with the urgent items.
  // Array sort is stable, so the per-profile order is otherwise preserved.
  return items.filter((i) => !dismissed.has(i.key)).sort((a, b) => Number(b.urgent) - Number(a.urgent));
}
