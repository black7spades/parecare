import { Router } from 'express';
import { z } from 'zod';
import { db } from '../config/database';
import { requireAuth } from '../middleware/auth';
import { isCurrentHealthCondition } from '../services/healthAlerts';
import { toneGuidance } from '../services/aiTone';
import { buildCareSoFar, careSoFarLines } from '../services/careSoFar';

/**
 * Stored AI summaries for the overview cards of a care profile. A summary
 * is generated once (on demand or on the card's first load), kept in
 * overview_card_summaries, and only rewritten when someone regenerates it
 * or edits the text and saves. Viewers can read; writes are blocked for
 * them by the shared blockViewerWrites middleware.
 */

export const overviewSummariesRouter = Router({ mergeParams: true });

const CARD_KEYS = ['neurotypes', 'health', 'log'] as const;
type CardKey = (typeof CARD_KEYS)[number];

const isCardKey = (v: string): v is CardKey => (CARD_KEYS as readonly string[]).includes(v);

/** The current illnesses that the Current health card shows. */
async function currentHealthConditions(profileId: string) {
  return (
    await db('medical_conditions')
      .where({ care_profile_id: profileId })
      .whereNull('resolved_on')
      .where((qb) => qb.whereNull('status').orWhereNot('status', 'resolved'))
      .orderBy('started_on', 'desc')
  ).filter(isCurrentHealthCondition);
}

const latest = (...values: Array<Date | string | null | undefined>): number =>
  Math.max(0, ...values.filter(Boolean).map((v) => new Date(v as string | Date).getTime()));

/**
 * When anything the Current health summary is written from last changed:
 * the illnesses, their symptoms and readings, and the care so far. A stored
 * summary older than this no longer tells the whole story.
 */
async function healthChangedAt(profileId: string): Promise<number> {
  const conditions = await currentHealthConditions(profileId);
  if (conditions.length === 0) return 0;
  const ids = conditions.map((c) => c.id as string);
  const [care, symptom, reading] = await Promise.all([
    buildCareSoFar(conditions),
    db('condition_symptoms').whereIn('condition_id', ids).max('updated_at as at').first(),
    db('condition_symptom_readings as r')
      .join('condition_symptoms as s', 's.id', 'r.symptom_id')
      .whereIn('s.condition_id', ids)
      .max('r.recorded_at as at')
      .first(),
  ]);
  return latest(
    ...conditions.map((c) => c.updated_at as Date | null),
    ...[...care.values()].map((c) => c.changed_at),
    (symptom as { at?: Date | null } | undefined)?.at,
    (reading as { at?: Date | null } | undefined)?.at
  );
}

type StoredSummary = { card_key: string; content: string; source: string; generated_at: Date | null; updated_at: Date | null };

/** Marks a stored health summary that was written before the latest change. */
async function withStale<T extends StoredSummary>(profileId: string, summaries: T[]): Promise<Array<T & { stale: boolean }>> {
  const health = summaries.find((s) => s.card_key === 'health');
  const changed = health ? await healthChangedAt(profileId) : 0;
  return summaries.map((s) => {
    if (s.card_key !== 'health') return { ...s, stale: false };
    // An edited summary dates from its edit, a generated one from its writing.
    const written = latest(s.source === 'edited' ? s.updated_at : s.generated_at ?? s.updated_at);
    return { ...s, stale: changed > written };
  });
}

overviewSummariesRouter.get('/', requireAuth, async (req, res) => {
  const profileId = String(req.params['id']);
  const summaries = (await db('overview_card_summaries')
    .where({ care_profile_id: profileId })
    .select('card_key', 'content', 'source', 'generated_at', 'updated_at')) as StoredSummary[];
  res.json({ summaries: await withStale(profileId, summaries) });
});

/**
 * The facts the model is allowed to summarise, per card. Everything is
 * pulled fresh from the tables so the summary reflects the current record.
 */
async function buildContext(cardKey: CardKey, profileId: string, careName: string): Promise<string | null> {
  if (cardKey === 'neurotypes') {
    const neurotypes = await db('medical_conditions')
      .where({ care_profile_id: profileId, category: 'neurotype' })
      .orderBy('name', 'asc');
    if (neurotypes.length === 0) return null;
    const ids = neurotypes.map((n) => n.id as string);
    const [functions, symptoms, docs, attributes] = await Promise.all([
      db('condition_functions').whereIn('condition_id', ids),
      db('condition_symptoms').whereIn('condition_id', ids).whereNull('resolved_at'),
      db('documents').whereIn(
        'id',
        neurotypes.map((n) => n.diagnosis_document_id as string).filter(Boolean)
      ),
      db('neurotype_attributes as na')
        .join('neurotype_attribute_catalogue as nac', 'na.catalogue_id', 'nac.id')
        .whereIn('na.condition_id', ids)
        .orderBy('na.sort_order', 'asc')
        .select('na.condition_id', 'na.notes', 'nac.kind', 'nac.label'),
    ]);
    // The recorded traits, needs and supports are the whole point: they are
    // what makes the summary specific to this person rather than generic.
    const attrLine = (conditionId: string, kind: string): string => {
      const list = attributes
        .filter((a) => a.condition_id === conditionId && a.kind === kind)
        .map((a) => `${a.label}${a.notes ? ` (${a.notes})` : ''}`);
      return list.join('; ');
    };
    const lines = neurotypes.map((n) => {
      const doc = docs.find((d) => d.id === n.diagnosis_document_id);
      const fns = functions
        .filter((f) => f.condition_id === n.id)
        .map((f) => `${f.domain}: ${f.limitation_level}${f.impact_on_activities ? ` (${f.impact_on_activities})` : ''}`);
      const syms = symptoms.filter((s) => s.condition_id === n.id).map((s) => s.name);
      const traits = attrLine(n.id as string, 'trait');
      const needs = attrLine(n.id as string, 'need');
      const supports = attrLine(n.id as string, 'support');
      return [
        `- ${n.name}`,
        n.neurotype ? `  type: ${n.neurotype}` : null,
        n.diagnosis_status ? `  diagnosis status: ${n.diagnosis_status}` : null,
        n.diagnosis_date ? `  diagnosed: ${String(n.diagnosis_date).slice(0, 10)}` : null,
        n.diagnosing_provider ? `  diagnosed by: ${n.diagnosing_provider}` : null,
        n.severity ? `  severity: ${n.severity}` : null,
        n.notes ? `  notes: ${n.notes}` : null,
        doc ? `  diagnosis document on file: "${doc.label}"` : null,
        fns.length > 0 ? `  affected areas of daily life: ${fns.join('; ')}` : null,
        syms.length > 0 ? `  current symptoms: ${syms.join(', ')}` : null,
        traits ? `  recorded traits: ${traits}` : null,
        needs ? `  recorded needs: ${needs}` : null,
        supports ? `  recorded supports that help: ${supports}` : null,
      ]
        .filter(Boolean)
        .join('\n');
    });
    const anyAttributes = attributes.length > 0;
    return (
      `Neurotypes recorded for ${careName}:\n${lines.join('\n')}` +
      (anyAttributes
        ? ''
        : '\n\nNo traits, needs or supports have been recorded for these neurotypes yet.')
    );
  }

  if (cardKey === 'health') {
    // What the Current health card shows: unresolved illnesses, injuries
    // and recoveries from the conditions record, with each symptom's
    // severity course from its dated readings.
    const conditions = await currentHealthConditions(profileId);
    const conditionIds = conditions.map((c) => c.id as string);
    // What is already being done about each illness: visits, tests,
    // hospital, and the steps still open, so the summary never tells
    // someone to do what they are already doing.
    const care = await buildCareSoFar(conditions);
    const symptoms = conditionIds.length
      ? await db('condition_symptoms').whereIn('condition_id', conditionIds).whereNull('resolved_at')
      : [];
    const readings = symptoms.length
      ? await db('condition_symptom_readings')
          .whereIn('symptom_id', symptoms.map((s) => s.id as string))
          .orderBy('recorded_at', 'asc')
      : [];
    const conditionLines = conditions.map((c) => {
      const syms = symptoms
        .filter((s) => s.condition_id === c.id)
        .map((s) => {
          const course = readings
            .filter((r) => r.symptom_id === s.id)
            .map((r) => `${r.severity} on ${new Date(r.recorded_at).toISOString().slice(0, 10)}`)
            .join(' -> ');
          return `${s.name}: now ${s.severity}/10${course ? ` (course: ${course})` : ''}`;
        });
      const qualifiers = [c.category, c.status].filter(Boolean).join(', ');
      return [
        `- ${c.name}${qualifiers ? ` (${qualifiers})` : ''}${c.started_on ? `, since ${String(c.started_on).slice(0, 10)}` : ''}`,
        c.is_contagious ? '  contagious' : null,
        c.isolation_required ? '  isolation required' : null,
        syms.length > 0 ? `  current symptoms (severity on a 1 to 10 scale): ${syms.join('; ')}` : null,
        ...careSoFarLines(care.get(c.id as string)),
      ]
        .filter(Boolean)
        .join('\n');
    });

    // Anything still recorded in the older health-status list is part of
    // the picture too, until it resolves.
    const statuses = await db('health_statuses')
      .where({ care_profile_id: profileId })
      .whereNot('status', 'resolved')
      .orderBy('onset_date', 'desc');
    const statusSymptoms = statuses.length
      ? await db('health_status_symptoms')
          .whereIn('health_status_id', statuses.map((s) => s.id as string))
          .whereNull('resolved_at')
      : [];
    const statusLines = statuses.map((s) => {
      const syms = statusSymptoms.filter((x) => x.health_status_id === s.id).map((x) => x.name);
      return [
        `- ${s.name} (${s.category}, ${s.status}, since ${String(s.onset_date).slice(0, 10)})`,
        s.is_contagious ? '  contagious' : null,
        s.isolation_required ? '  isolation required' : null,
        syms.length > 0 ? `  current symptoms: ${syms.join(', ')}` : null,
      ]
        .filter(Boolean)
        .join('\n');
    });

    const lines = [...conditionLines, ...statusLines];
    if (lines.length === 0) return null;
    const today = new Date().toISOString().slice(0, 10);
    return `Today is ${today}.\nCurrent health issues for ${careName}:\n${lines.join('\n')}`;
  }

  // cardKey === 'log'
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  const entries = await db('care_log_entries')
    .where({ care_profile_id: profileId })
    .where('occurred_at', '>=', since)
    .orderBy('occurred_at', 'desc')
    .limit(50);
  if (entries.length === 0) return null;
  const lines = entries.map(
    (e) => `- ${String(e.occurred_at).slice(0, 10)} [${e.entry_type}] ${e.title}${e.body ? `: ${String(e.body).slice(0, 200)}` : ''}`
  );
  return `Care log entries for ${careName} over the last 30 days, newest first:\n${lines.join('\n')}`;
}

const CARD_INSTRUCTIONS: Record<CardKey, string> = {
  neurotypes:
    'Summarise the diagnosis using only the facts given: the neurotype, its diagnosis status, and, if named, who ' +
    'diagnosed it and when. If a diagnosing provider is named, say that person diagnosed it; never say a diagnosis was ' +
    '"confirmed by" anyone, and never invent who was involved or add detail that is not in the context. Then, if traits, ' +
    'needs or supports are recorded, describe what they actually are for this person, drawing only on those recorded ' +
    'items and any notes on them. If none are recorded, do not describe the neurotype in generic terms and do not guess ' +
    'what the traits, needs or supports might be: state the diagnosis plainly and invite them to add their own traits, ' +
    'needs and supports on this page so the summary can reflect them. Write 2 to 4 sentences.',
  health:
    'Summarise the current health picture in two parts. First, how things are: the illnesses and how the symptoms ' +
    'are going. Second, the care already underway, drawn only from the visits, tests, hospital or emergency visits ' +
    'and open steps listed: say plainly what has been done and what is coming or being waited on, with counts and ' +
    'dates where they help (for example "three GP visits since 20 November"). Anything listed as still open is ' +
    'already in hand: name it as being waited on, never as something they should start. Never suggest seeing, ' +
    'contacting or booking a GP, doctor or specialist when a visit is already done, booked or being arranged for ' +
    'that illness. Suggest a step only when nothing listed covers it, such as a test the doctor wants to follow ' +
    'up with no visit booked. When no care is listed at all and symptoms are high, a gentle suggestion to talk to ' +
    'their GP is fine. Write 2 to 4 sentences.',
  log:
    'Summarise what has been happening lately based on the care log: patterns, notable events and anything ' +
    'worth knowing. Write 2 to 4 sentences.',
};

async function upsertSummary(
  profileId: string,
  cardKey: CardKey,
  content: string,
  source: 'ai' | 'edited',
  accountId: string
) {
  const [row] = await db('overview_card_summaries')
    .insert({
      care_profile_id: profileId,
      card_key: cardKey,
      content,
      source,
      ...(source === 'ai' ? { generated_at: db.fn.now() } : {}),
      updated_by: accountId,
    })
    .onConflict(['care_profile_id', 'card_key'])
    .merge({
      content,
      source,
      ...(source === 'ai' ? { generated_at: db.fn.now() } : {}),
      updated_by: accountId,
      updated_at: db.fn.now(),
    })
    .returning(['card_key', 'content', 'source', 'generated_at', 'updated_at']);
  return row;
}

overviewSummariesRouter.post('/:cardKey/generate', requireAuth, async (req, res) => {
  const cardKey = String(req.params['cardKey']);
  if (!isCardKey(cardKey)) {
    res.status(400).json({ error: 'Unknown overview card', code: 'VALIDATION_ERROR' });
    return;
  }
  const { isAiConfigured, complete } = await import('../services/aiProvider');
  if (!isAiConfigured()) {
    res.status(503).json({ error: 'AI assistant is not configured', code: 'AI_NOT_CONFIGURED' });
    return;
  }
  const profileId = String(req.params['id']);
  const profile = await db('care_profiles').where({ id: profileId }).first();
  const careName = profile?.preferred_name ?? profile?.first_name ?? profile?.full_name ?? 'This person';
  const context = await buildContext(cardKey, profileId, careName);
  if (!context) {
    res.status(404).json({ error: 'Nothing recorded to summarise yet', code: 'NOT_FOUND' });
    return;
  }
  const systemPrompt =
    'You are Pare, the assistant of a care coordination platform, writing a short summary for a card on a ' +
    "care profile's overview page. Use plain, warm, factual language, no jargon, no markdown, no headings, no " +
    `lists. Never invent facts that are not in the context.\n${toneGuidance(profile ?? { kind: 'person', contact_kind: null, owner_relationship: null }, careName)}\n${CARD_INSTRUCTIONS[cardKey]}`;
  try {
    const result = await complete(systemPrompt, [{ role: 'user', content: context }], 1024, 'chat');
    const content = result.text.trim();
    if (!content) {
      res.status(502).json({ error: 'The assistant returned an empty summary', code: 'AI_ERROR' });
      return;
    }
    const summary = await upsertSummary(profileId, cardKey, content, 'ai', req.account!.id);
    res.json({ summary: { ...summary, stale: false } });
  } catch (err) {
    // The AI provider's own status must not become the client's: an upstream
    // 401/403 (a bad or revoked key) would otherwise read as the user's
    // session expiring and log them out. Report any AI failure as 502.
    const upstream = (err as { status?: number }).status;
    const status = upstream && upstream !== 401 && upstream !== 403 ? upstream : 502;
    res.status(status).json({ error: 'Could not generate the summary', code: 'AI_ERROR' });
  }
});

const editSchema = z.object({ content: z.string().min(1).max(5000) });

overviewSummariesRouter.patch('/:cardKey', requireAuth, async (req, res) => {
  const cardKey = String(req.params['cardKey']);
  if (!isCardKey(cardKey)) {
    res.status(400).json({ error: 'Unknown overview card', code: 'VALIDATION_ERROR' });
    return;
  }
  const parsed = editSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request', code: 'VALIDATION_ERROR' });
    return;
  }
  const summary = await upsertSummary(
    String(req.params['id']),
    cardKey,
    parsed.data.content.trim(),
    'edited',
    req.account!.id
  );
  res.json({ summary: { ...summary, stale: false } });
});
