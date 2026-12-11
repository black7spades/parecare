import type { Knex } from 'knex';
import { z } from 'zod';
import { isCurrentHealthCondition } from './healthAlerts';
import { resolveConditionCatalogueId } from '../routes/conditionCatalogue';

type Conn = Knex | Knex.Transaction;

/**
 * Which illness a visit, test or hospital trip belongs to.
 *
 * Every record that can belong to an illness uses the same few pieces: a
 * choice made by the person (an illness on file, a new one, or none), and,
 * when they gave no choice at all, a guess from the record so they are never
 * asked for what can be worked out. A guess is always shown where it was
 * filed, so it is one tap to change.
 */

/** What happens to a new illness found at a visit: done with, or more to do. */
export const NEW_CONDITION_OUTCOMES = ['nothing_more', 'more_to_do'] as const;
export type NewConditionOutcome = (typeof NEW_CONDITION_OUTCOMES)[number];

export const newConditionSchema = z.object({
  name: z.string().trim().min(1).max(255),
  outcome: z.enum(NEW_CONDITION_OUTCOMES),
  /** An illness on file this one is part of, such as the dizzy spells behind a fall. */
  related_condition_id: z.string().uuid().optional().nullable(),
});
export type NewConditionInput = z.infer<typeof newConditionSchema>;

/** The two ways a write can say which illness it is for. Both left out: worked out. */
export const conditionChoiceShape = {
  medical_condition_id: z.string().uuid().optional().nullable(),
  new_condition: newConditionSchema.optional().nullable(),
};

export class ConditionChoiceProblem extends Error {}

interface ConditionRow {
  id: string;
  name: string;
  started_on: Date | string | null;
  created_at: Date | string;
  status: string | null;
  resolved_on: Date | string | null;
  is_permanent: boolean | null;
  is_temporary: boolean | null;
  condition_type: string | null;
  expected_duration: string | null;
  category: string | null;
}

/** The illnesses Current health shows for this person now. */
export async function currentIllnesses(conn: Conn, profileId: string): Promise<ConditionRow[]> {
  const rows = (await conn('medical_conditions')
    .where({ care_profile_id: profileId })
    .whereNull('resolved_on')
    .where((qb) => qb.whereNull('status').orWhereNot('status', 'resolved'))
    .orderBy('started_on', 'desc')) as ConditionRow[];
  return rows.filter((c) => isCurrentHealthCondition(c));
}

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3);

const dayOf = (v: Date | string | null | undefined): string | null =>
  v == null ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

/**
 * The illness a record most likely belongs to, or null when no guess is safe.
 * One current illness that had begun by the record's day: that one. Several:
 * the one whose name or symptoms the record's words mention, when exactly one
 * does. Otherwise nothing, and the record stays unfiled.
 */
export async function guessCondition(
  conn: Conn,
  profileId: string,
  record: { text?: string | null; on?: string | null }
): Promise<string | null> {
  const on = record.on ? record.on.slice(0, 10) : null;
  const candidates = (await currentIllnesses(conn, profileId)).filter((c) => {
    const began = dayOf(c.started_on) ?? dayOf(c.created_at);
    return !on || !began || began <= on;
  });
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!.id;
  const said = new Set(words(record.text ?? ''));
  if (said.size === 0) return null;
  const symptoms = (await conn('condition_symptoms')
    .whereIn('condition_id', candidates.map((c) => c.id))
    .whereNull('resolved_at')
    .select('condition_id', 'name')) as Array<{ condition_id: string; name: string }>;
  const scored = candidates.map((c) => {
    const vocab = [c.name, ...symptoms.filter((s) => s.condition_id === c.id).map((s) => s.name)].flatMap(words);
    return { id: c.id, score: vocab.filter((w) => said.has(w)).length };
  });
  const best = Math.max(...scored.map((s) => s.score));
  if (best === 0) return null;
  const top = scored.filter((s) => s.score === best);
  return top.length === 1 ? top[0]!.id : null;
}

/**
 * Add the illness a visit found. "Treated, nothing more needed" is recorded
 * as resolved on the day the visit ended; "more to do" stays open under
 * Current health. Either way it joins the shared list of condition names.
 */
export async function addConditionFromVisit(
  conn: Conn,
  opts: {
    profileId: string;
    actorId: string | null;
    input: NewConditionInput;
    startedOn: string;
    endedOn?: string | null;
  }
): Promise<string> {
  const { profileId, input } = opts;
  let related: string | null = null;
  if (input.related_condition_id) {
    const r = await conn('medical_conditions').where({ id: input.related_condition_id, care_profile_id: profileId }).first('id');
    if (!r) throw new ConditionChoiceProblem('The illness it is part of was not found. Choose it again.');
    related = input.related_condition_id;
  }
  const catalogueId = await resolveConditionCatalogueId(input.name, opts.actorId ?? undefined);
  const done = input.outcome === 'nothing_more';
  const [row] = await conn('medical_conditions')
    .insert({
      care_profile_id: profileId,
      name: input.name.trim(),
      condition_catalogue_id: catalogueId,
      category: 'illness',
      condition_type: 'acute',
      is_temporary: true,
      started_on: opts.startedOn,
      status: done ? 'resolved' : 'active',
      resolved_on: done ? opts.endedOn ?? opts.startedOn : null,
      resolution_reason: done ? 'treatment' : null,
      related_condition_id: related,
    })
    .returning('id');
  return (row as { id: string }).id;
}

/**
 * Turn a write's choice into the illness id to store. A new illness is added
 * first. An id must be one of this person's. Undefined means the write said
 * nothing, so the caller may guess; null means "not for an illness".
 */
export async function resolveConditionChoice(
  conn: Conn,
  opts: {
    profileId: string;
    actorId: string | null;
    choice: { medical_condition_id?: string | null; new_condition?: NewConditionInput | null };
    startedOn: string;
    endedOn?: string | null;
  }
): Promise<string | null | undefined> {
  const { choice, profileId } = opts;
  if (choice.new_condition) {
    return addConditionFromVisit(conn, {
      profileId,
      actorId: opts.actorId,
      input: choice.new_condition,
      startedOn: opts.startedOn,
      endedOn: opts.endedOn,
    });
  }
  if (choice.medical_condition_id === undefined) return undefined;
  if (choice.medical_condition_id === null) return null;
  const found = await conn('medical_conditions').where({ id: choice.medical_condition_id, care_profile_id: profileId }).first('id');
  if (!found) throw new ConditionChoiceProblem('That illness was not found. Choose it again.');
  return choice.medical_condition_id;
}

/** A condition by name for Pare, current illnesses first. */
export async function conditionByName(conn: Conn, profileId: string, name: string | null | undefined): Promise<string | null> {
  if (!name || !name.trim()) return null;
  const row = (await conn('medical_conditions')
    .where({ care_profile_id: profileId })
    .whereRaw('lower(name) = lower(?)', [name.trim()])
    .orderByRaw("CASE WHEN status = 'resolved' OR resolved_on IS NOT NULL THEN 1 ELSE 0 END")
    .first('id')) as { id: string } | undefined;
  return row?.id ?? null;
}

