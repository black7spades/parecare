import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { isValidTimeZone } from '../lib/timezone';
import { buildNextVisit, forgetPlace, knowPlace, resetSettings, saveSettings, settingsInputSchema } from '../services/nextVisit';

/**
 * The Next visit card. Its choices belong to whoever is signed in, not to the
 * person's record, so a viewer keeps their own like everyone else.
 */
export const nextVisitRouter = Router({ mergeParams: true });

const tzFrom = (req: { query: Record<string, unknown>; account?: { timezone?: string | null } }) => {
  const asked = typeof req.query['tz'] === 'string' ? req.query['tz'] : null;
  return isValidTimeZone(asked) ? asked : req.account?.timezone ?? null;
};

nextVisitRouter.get('/', requireAuth, async (req, res) => {
  const out = await buildNextVisit(req.account!.id, String(req.params['id']), req.careAccess ?? null, tzFrom(req as never));
  res.json(out);
});

nextVisitRouter.put('/settings', requireAuth, async (req, res) => {
  const parsed = settingsInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'That choice was not saved. Pick it again.', code: 'VALIDATION_ERROR' });
    return;
  }
  res.json({ settings: await saveSettings(req.account!.id, String(req.params['id']), parsed.data) });
});

nextVisitRouter.delete('/settings', requireAuth, async (req, res) => {
  res.json({ settings: await resetSettings(req.account!.id, String(req.params['id'])) });
});

const placeSchema = z.object({ place_key: z.string().trim().min(1).max(500) });

nextVisitRouter.post('/known-places', requireAuth, async (req, res) => {
  const parsed = placeSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'That place was not saved. Try again in a moment.', code: 'VALIDATION_ERROR' });
    return;
  }
  await knowPlace(req.account!.id, parsed.data.place_key);
  res.status(201).json({ ok: true });
});

nextVisitRouter.delete('/known-places', requireAuth, async (req, res) => {
  const parsed = placeSchema.safeParse({ place_key: req.query['place_key'] });
  if (!parsed.success) {
    res.status(400).json({ error: 'That place was not changed. Try again in a moment.', code: 'VALIDATION_ERROR' });
    return;
  }
  await forgetPlace(req.account!.id, parsed.data.place_key);
  res.json({ ok: true });
});
