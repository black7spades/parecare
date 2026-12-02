import { z } from 'zod';
import { db } from '../config/database';
import { buildPrepPack, type PrepPack } from './appointmentPrep';
import { profileCountry } from './country';
import type { CareAccess } from '../types';

/**
 * The Next visit card: the soonest appointment, made ready from the same pack
 * as the Get ready page, with each section shown or left out by the choices
 * of whoever is looking.
 *
 * What is new is worked out from the record, never asked: a place nobody has
 * been to for this person, or a contact they have not seen. A visit with no
 * place or contact on it counts as new, because an extra line does no harm
 * and a missing one can. Someone who knows the way says so once, and the
 * place stops counting as new for them.
 */

export const SECTION_KEYS = [
  'directions',
  'phone',
  'attendees',
  'questions',
  'bring',
  'preparation',
  'cost',
  'first_visit_checklist',
  'last_visit',
  'what_changed',
  'test_results',
  'medicines',
  'other_appointments',
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];
export const SHOW_CHOICES = ['always', 'new', 'never'] as const;
export type ShowChoice = (typeof SHOW_CHOICES)[number];
export const LEAD_DAYS = [1, 3, 7, 14] as const;

export interface CardSettings {
  /** Days before the visit the card moves to the top; null keeps it where it was put. */
  lead_days: number | null;
  show: Record<SectionKey, ShowChoice>;
}

export const DEFAULT_SETTINGS: CardSettings = {
  lead_days: 3,
  show: {
    directions: 'new',
    phone: 'new',
    attendees: 'always',
    questions: 'always',
    bring: 'always',
    preparation: 'always',
    cost: 'new',
    first_visit_checklist: 'new',
    last_visit: 'always',
    what_changed: 'always',
    test_results: 'always',
    medicines: 'never',
    other_appointments: 'never',
  },
};

/** Directions count a new place; everything else counts a new contact. */
const PLACE_SECTIONS = new Set<SectionKey>(['directions']);

export const settingsInputSchema = z.object({
  lead_days: z.union([z.literal(1), z.literal(3), z.literal(7), z.literal(14), z.null()]).optional(),
  show: z.object(Object.fromEntries(SECTION_KEYS.map((k) => [k, z.enum(SHOW_CHOICES).optional()])) as Record<SectionKey, z.ZodOptional<z.ZodEnum<['always', 'new', 'never']>>>).partial().optional(),
});

const column = (k: SectionKey) => `show_${k}`;

export async function loadSettings(accountId: string, profileId: string): Promise<CardSettings> {
  const row = (await db('next_visit_card_settings').where({ account_id: accountId, care_profile_id: profileId }).first()) as Record<string, unknown> | undefined;
  if (!row) return structuredClone(DEFAULT_SETTINGS);
  const show = { ...DEFAULT_SETTINGS.show };
  for (const k of SECTION_KEYS) {
    const v = row[column(k)];
    if (typeof v === 'string' && (SHOW_CHOICES as readonly string[]).includes(v)) show[k] = v as ShowChoice;
  }
  return { lead_days: (row['lead_days'] as number | null) ?? null, show };
}

export async function saveSettings(accountId: string, profileId: string, input: z.infer<typeof settingsInputSchema>): Promise<CardSettings> {
  const current = await loadSettings(accountId, profileId);
  const next: CardSettings = {
    lead_days: input.lead_days !== undefined ? input.lead_days : current.lead_days,
    show: { ...current.show, ...(Object.fromEntries(Object.entries(input.show ?? {}).filter(([, v]) => v)) as Partial<Record<SectionKey, ShowChoice>>) },
  };
  const row: Record<string, unknown> = { account_id: accountId, care_profile_id: profileId, lead_days: next.lead_days, updated_at: db.fn.now() };
  for (const k of SECTION_KEYS) row[column(k)] = next.show[k];
  await db('next_visit_card_settings').insert(row).onConflict(['account_id', 'care_profile_id']).merge();
  return next;
}

/** Back to the usual: the row goes, so later changes to the usual reach them. */
export async function resetSettings(accountId: string, profileId: string): Promise<CardSettings> {
  await db('next_visit_card_settings').where({ account_id: accountId, care_profile_id: profileId }).delete();
  return structuredClone(DEFAULT_SETTINGS);
}

const norm = (s: unknown) => (typeof s === 'string' ? s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() : '');

/**
 * One key per place, from the address parts where there are any, else the
 * one-line location. Null when the visit has no place on it at all.
 */
export function placeKey(a: Record<string, unknown>): string | null {
  const parts = [norm(a['address_line1']), norm(a['address_suburb']), norm(a['address_postcode'])].filter(Boolean);
  if (parts.length) return parts.join('|');
  const loc = norm(a['location']);
  return loc || null;
}

export async function knowPlace(accountId: string, key: string): Promise<void> {
  await db('known_places').insert({ account_id: accountId, place_key: key.slice(0, 500) }).onConflict(['account_id', 'place_key']).ignore();
}

export async function forgetPlace(accountId: string, key: string): Promise<void> {
  await db('known_places').where({ account_id: accountId, place_key: key }).delete();
}

/** What to take to a first visit, in the words of the person's country. */
const CARD_WORDS: Record<string, string> = {
  AU: 'Medicare card, and health fund card if there is one',
  NZ: 'NHI number, and health insurance card if there is one',
  GB: 'NHS number',
  IE: 'Medical card or GP visit card, if there is one',
  CA: 'Provincial health card',
  US: 'Insurance card, and Medicare or Medicaid card if there is one',
};

function firstVisitChecklist(country: string, specialist: boolean): string[] {
  const list: string[] = [];
  if (specialist) list.push('The referral letter');
  list.push(CARD_WORDS[country] ?? CARD_WORDS['AU']!);
  list.push('A list of current medicines');
  list.push('Results and letters from other doctors about this');
  list.push('Arrive 15 minutes early to fill in forms');
  return list;
}

export interface NextVisit {
  settings: CardSettings;
  visit: null | {
    pack: PrepPack;
    is_new_place: boolean;
    is_new_doctor: boolean;
    /** True once whoever is looking has said they know the way. */
    known_place: boolean;
    place_key: string | null;
    directions_link: string | null;
    provider_phone: string | null;
    attendees: Array<{ name: string; is_driver: boolean }>;
    /** Null when there is no estimate, or the person looking does not see costs. */
    cost_estimate: number | null;
    first_visit_checklist: string[];
    /** The sections that apply to this visit, after the choices are applied. */
    sections: SectionKey[];
  };
  /** Every booked visit coming up, the next one included. */
  coming_up: Array<{ id: string; title: string; starts_at: string; provider_name: string | null }>;
}

/** Visits that started within this long ago still count as the next one. */
const STILL_ON_MS = 3 * 3600 * 1000;

export async function buildNextVisit(accountId: string, profileId: string, access: CareAccess | null, timeZone?: string | null): Promise<NextVisit> {
  const settings = await loadSettings(accountId, profileId);
  const since = new Date(Date.now() - STILL_ON_MS);
  const upcoming = (await db('appointments as a')
    .leftJoin('providers as p', 'p.id', 'a.provider_id')
    .where({ 'a.care_profile_id': profileId, 'a.status': 'scheduled' })
    .whereNotNull('a.starts_at')
    .where('a.starts_at', '>=', since)
    .orderBy('a.starts_at', 'asc')
    .limit(20)
    .select('a.id', 'a.title', 'a.starts_at', 'p.name as provider_name')) as Array<{ id: string; title: string; starts_at: Date; provider_name: string | null }>;
  const coming_up = upcoming.map((u) => ({ id: u.id, title: u.title, starts_at: new Date(u.starts_at).toISOString(), provider_name: u.provider_name }));
  const next = upcoming[0];
  if (!next) return { settings, visit: null, coming_up };

  const pack = await buildPrepPack(profileId, next.id, access, timeZone);
  if (!pack) return { settings, visit: null, coming_up };

  const appt = (await db('appointments as a')
    .leftJoin('providers as p', 'p.id', 'a.provider_id')
    .where('a.id', next.id)
    .first('a.*', 'p.phone as provider_phone', 'p.directions_link as provider_directions_link', 'p.address as provider_address')) as Record<string, unknown>;

  // A new place: nobody has been there for this person before, by the record.
  const key = placeKey(appt);
  // With no place on it, a video visit needs no directions; anything else counts as new.
  let isNewPlace = !appt['telehealth_link'];
  if (key) {
    const past = (await db('appointments')
      .where({ care_profile_id: profileId })
      .whereIn('status', ['scheduled', 'completed'])
      .whereNot('id', next.id)
      .where('starts_at', '<', new Date())
      .select('location', 'address_line1', 'address_suburb', 'address_postcode')) as Array<Record<string, unknown>>;
    isNewPlace = !past.some((p) => placeKey(p) === key);
  }
  const known = key ? !!(await db('known_places').where({ account_id: accountId, place_key: key }).first('id')) : false;
  const isNewDoctor = !appt['provider_id'] || !pack.last_visit;

  const address = [appt['address_line1'], appt['address_line2'], appt['address_suburb'], appt['address_state'], appt['address_postcode']]
    .filter((x) => typeof x === 'string' && x.trim())
    .join(', ');
  const placeText = address || (typeof appt['location'] === 'string' ? appt['location'] : '') || (typeof appt['provider_address'] === 'string' ? appt['provider_address'] : '');
  const directions =
    (appt['directions_link'] as string | null) ||
    (appt['provider_directions_link'] as string | null) ||
    (placeText ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(placeText)}` : null);

  const attendees = (await db('appointment_attendees as t')
    .leftJoin('care_circle_members as m', 't.circle_member_id', 'm.id')
    .leftJoin('accounts as ac', 't.account_id', 'ac.id')
    .where('t.appointment_id', next.id)
    .orderBy('t.created_at', 'asc')
    .select('t.is_driver', db.raw('coalesce(m.display_name, ac.display_name) as name'))) as Array<{ is_driver: boolean; name: string | null }>;

  // Costs are for whoever carries them, the same rule as the Health spend card.
  const seesCost = !access || access.level === 'owner' || access.level === 'admin';
  const estimate = seesCost
    ? ((await db('health_spend_entries').where({ appointment_id: next.id, status: 'estimated' }).first('amount')) as { amount: string | number } | undefined)
    : undefined;

  const country = await profileCountry(db, profileId);
  const specialist = !!pack.appointment.provider_type && pack.appointment.provider_type !== 'gp';
  const checklist = firstVisitChecklist(country, specialist);

  // Which sections have something to say for this visit.
  const has: Record<SectionKey, boolean> = {
    directions: !!placeText || !!directions,
    phone: !!appt['provider_phone'],
    attendees: attendees.length > 0,
    questions: true,
    bring: pack.appointment.bring.length > 0,
    preparation: !!pack.appointment.preparation,
    cost: estimate != null,
    first_visit_checklist: isNewDoctor,
    last_visit: !!pack.last_visit,
    what_changed: true,
    test_results: pack.test_results.some((r) => r.to_discuss),
    medicines: true,
    other_appointments: coming_up.length > 1,
  };
  const sections = SECTION_KEYS.filter((k) => {
    if (!has[k]) return false;
    const choice = settings.show[k];
    if (choice === 'never') return false;
    if (choice === 'always') return true;
    return PLACE_SECTIONS.has(k) ? isNewPlace && !known : isNewDoctor;
  });

  return {
    settings,
    visit: {
      pack,
      is_new_place: isNewPlace,
      is_new_doctor: isNewDoctor,
      known_place: known,
      place_key: key,
      directions_link: directions,
      provider_phone: (appt['provider_phone'] as string | null) ?? null,
      attendees: attendees.map((a) => ({ name: a.name ?? 'Someone', is_driver: !!a.is_driver })),
      cost_estimate: estimate ? Number(estimate.amount) : null,
      first_visit_checklist: checklist,
      sections,
    },
    coming_up,
  };
}
