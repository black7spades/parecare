import { z } from 'zod';
import { db } from '../config/database';
import type { Account } from '../types';

/**
 * The cards on somebody's overview, in their usual order, with the names
 * people see. The keys match the web app's card registry
 * (packages/web/src/components/cards/registry.ts) and never change once
 * shipped, because saved arrangements hold them.
 *
 * Needs attention is not here on purpose: it always comes first and cannot
 * be hidden, because it is where a missed dose or an overdue task shows.
 */
export const OVERVIEW_CARDS = [
  { key: 'glance', label: 'At a glance' },
  { key: 'recent', label: 'Recent activity' },
  { key: 'shift', label: 'Before you start' },
  { key: 'profile', label: 'Contact details' },
  { key: 'conditions', label: 'Conditions' },
  { key: 'neurotypes', label: 'Neurotypes' },
  { key: 'substance-use', label: 'Substance use' },
  { key: 'poa', label: 'Power of attorney' },
  { key: 'next-visit', label: 'Next visit' },
  { key: 'upcoming', label: 'Coming up' },
  { key: 'health', label: 'Current health' },
  { key: 'health-spend', label: 'Health spend' },
  { key: 'log', label: 'Care log' },
] as const;

export type OverviewCardKey = (typeof OVERVIEW_CARDS)[number]['key'];

const CARD_KEYS: string[] = OVERVIEW_CARDS.map((c) => c.key);
const labelOf = (key: string) => OVERVIEW_CARDS.find((c) => c.key === key)?.label ?? key;

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[-_]/g, ' ')
    .replace(/\b(the|card|cards|box|section|panel)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The card someone meant, by its key or the name they see, so "Health spend",
 * "the health spend box" and "health-spend" all land on the same card.
 */
export function cardKeyFor(asked: string): string | null {
  const want = plain(asked);
  if (!want) return null;
  const exact = OVERVIEW_CARDS.find((c) => plain(c.key) === want || plain(c.label) === want);
  if (exact) return exact.key;
  const partial = OVERVIEW_CARDS.filter((c) => plain(c.label).includes(want) || want.includes(plain(c.label)));
  return partial.length === 1 ? partial[0]!.key : null;
}

/** Null order means not arranged: the overview picks its own order. */
export interface OverviewLayout {
  order: string[] | null;
  hidden: string[];
}

const keyList = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.filter((k): k is string => typeof k === 'string' && CARD_KEYS.includes(k)))] : [];

/**
 * A saved arrangement, tidied: unknown keys dropped, and any card added since
 * it was saved put back where it sits by default rather than lost.
 */
export function layoutOf(account: Pick<Account, 'overview_layout'>): OverviewLayout {
  const raw = account.overview_layout ?? null;
  const hidden = keyList(raw?.hidden);
  if (!raw || !Array.isArray(raw.order)) return { order: null, hidden };
  const order = keyList(raw.order);
  CARD_KEYS.forEach((k, i) => {
    if (!order.includes(k)) order.splice(Math.min(i, order.length), 0, k);
  });
  return { order, hidden };
}

export const layoutInputSchema = z.object({
  order: z.array(z.string().max(40)).max(50).nullable(),
  hidden: z.array(z.string().max(40)).max(50),
});

export async function saveLayout(accountId: string, input: z.infer<typeof layoutInputSchema>): Promise<OverviewLayout> {
  const tidy = layoutOf({ overview_layout: input });
  // Nothing arranged and nothing hidden is the same as never having arranged.
  const stored = tidy.order === null && tidy.hidden.length === 0 ? null : JSON.stringify(tidy);
  await db('accounts').where({ id: accountId }).update({ overview_layout: stored, updated_at: db.fn.now() });
  return tidy;
}

export const OVERVIEW_CHANGES = ['hide', 'show', 'top', 'bottom', 'up', 'down'] as const;
export type OverviewChange = (typeof OVERVIEW_CHANGES)[number];

/**
 * One change Pare makes for someone: hide or show a card, or move it. The
 * same arrangement Settings edits, so the two never disagree. Returns the line
 * shown in the chat.
 */
export async function changeOverviewCard(account: Account, asked: string, change: OverviewChange): Promise<string> {
  if (/attention/i.test(asked)) return 'Needs attention always comes first on the overview, so it stays where it is.';
  const card = cardKeyFor(asked);
  if (!card) return `No overview card is called "${asked}". The cards are ${OVERVIEW_CARDS.map((c) => c.label).join(', ')}.`;
  const label = labelOf(card);
  const fresh = await db<Account>('accounts').where({ id: account.id }).first('overview_layout');
  const layout = layoutOf({ overview_layout: fresh?.overview_layout ?? null });
  const hidden = new Set(layout.hidden);

  if (change === 'hide' || change === 'show') {
    if (change === 'hide') hidden.add(card);
    else hidden.delete(card);
    await saveLayout(account.id, { order: layout.order, hidden: [...hidden] });
    return change === 'hide'
      ? `${label} is hidden on every overview. Ask me to show it, or tick it in Settings, to bring it back.`
      : `${label} shows on every overview again.`;
  }

  const order = [...(layout.order ?? CARD_KEYS)].filter((k) => k !== card);
  const at = (layout.order ?? CARD_KEYS).indexOf(card);
  const index =
    change === 'top' ? 0 : change === 'bottom' ? order.length : change === 'up' ? Math.max(0, at - 1) : Math.min(order.length, at + 1);
  order.splice(index, 0, card);
  // Moving a hidden card means they want it, so it shows again.
  hidden.delete(card);
  await saveLayout(account.id, { order, hidden: [...hidden] });
  const where = change === 'top' ? 'to the top' : change === 'bottom' ? 'to the bottom' : change === 'up' ? 'up one place' : 'down one place';
  return `Moved ${label} ${where} on every overview.`;
}

/** The card list as the assistant prompts give it: key, then the name people use. */
export const OVERVIEW_CARD_LIST = OVERVIEW_CARDS.map((c) => `${c.key} (${c.label})`).join(' | ');
