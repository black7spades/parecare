import { Router, type Response } from 'express';
import { z } from 'zod';
import { db } from '../config/database';
import { requireAuth } from '../middleware/auth';
import {
  DecisionProblem,
  applyDecisions,
  candidatesFor,
  decisionItemSchema,
  decisionsForVisits,
  keepParked,
  startAgain,
  stopParked,
} from '../services/parkStop';

/**
 * Parking and stopping: put a next step, an appointment, a repeating
 * appointment, a treatment or a medicine on hold, or stop it for good, and
 * start it again later. Mounted at /care-profiles/:id/park-stop.
 */
export const parkStopRouter = Router({ mergeParams: true });

const tzOf = (req: { account?: unknown }) => (req.account as { timezone?: string | null } | undefined)?.timezone ?? null;

function sendProblem(res: Response, err: unknown): boolean {
  if (err instanceof DecisionProblem) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

/** What could be parked or stopped, those tied to the visit first. */
parkStopRouter.get('/candidates', requireAuth, async (req, res) => {
  const visit = typeof req.query['appointment_id'] === 'string' && /^[0-9a-f-]{36}$/i.test(req.query['appointment_id']) ? req.query['appointment_id'] : null;
  res.json({ candidates: await candidatesFor(db, String(req.params['id']), visit) });
});

/** Decisions made at one visit, still standing. */
parkStopRouter.get('/', requireAuth, async (req, res) => {
  const visit = typeof req.query['appointment_id'] === 'string' && /^[0-9a-f-]{36}$/i.test(req.query['appointment_id']) ? req.query['appointment_id'] : null;
  if (!visit) {
    res.json({ decisions: [] });
    return;
  }
  const map = await decisionsForVisits(db, String(req.params['id']), [visit]);
  res.json({ decisions: map.get(visit) ?? [] });
});

const applySchema = z.object({
  appointment_id: z.string().uuid().optional().nullable(),
  items: z.array(decisionItemSchema).min(1).max(50),
  tz: z.string().max(64).optional().nullable(),
});

/** Park or stop one thing or several. */
parkStopRouter.post('/', requireAuth, async (req, res) => {
  const parsed = applySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Pick what to park or stop, then try again.', code: 'VALIDATION_ERROR' });
    return;
  }
  try {
    const applied = await db.transaction((trx) =>
      applyDecisions(trx, {
        profileId: String(req.params['id']),
        actorId: req.account!.id,
        accessLevel: req.careAccess?.level,
        appointmentId: parsed.data.appointment_id ?? null,
        items: parsed.data.items,
        timeZone: parsed.data.tz ?? tzOf(req),
      })
    );
    res.status(201).json({ decisions: applied });
  } catch (err) {
    if (!sendProblem(res, err)) throw err;
  }
});

/** Put it back as it was before it was parked or stopped. */
parkStopRouter.post('/:decisionId/start-again', requireAuth, async (req, res) => {
  try {
    const out = await db.transaction((trx) =>
      startAgain(trx, { profileId: String(req.params['id']), decisionId: String(req.params['decisionId']), actorId: req.account!.id, accessLevel: req.careAccess?.level, timeZone: tzOf(req) })
    );
    res.json(out);
  } catch (err) {
    if (!sendProblem(res, err)) throw err;
  }
});

/** Keep it parked, with a new day to look again or none. */
parkStopRouter.post('/:decisionId/keep-parked', requireAuth, async (req, res) => {
  const parsed = z.object({ look_again_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Pick a day to look again, or No date.', code: 'VALIDATION_ERROR' });
    return;
  }
  try {
    const out = await db.transaction((trx) =>
      keepParked(trx, { profileId: String(req.params['id']), decisionId: String(req.params['decisionId']), actorId: req.account!.id, lookAgainOn: parsed.data.look_again_on, timeZone: tzOf(req) })
    );
    res.json(out);
  } catch (err) {
    if (!sendProblem(res, err)) throw err;
  }
});

/** Stop something that was parked. */
parkStopRouter.post('/:decisionId/stop', requireAuth, async (req, res) => {
  try {
    const out = await db.transaction((trx) =>
      stopParked(trx, { profileId: String(req.params['id']), decisionId: String(req.params['decisionId']), actorId: req.account!.id, accessLevel: req.careAccess?.level })
    );
    res.json(out);
  } catch (err) {
    if (!sendProblem(res, err)) throw err;
  }
});
