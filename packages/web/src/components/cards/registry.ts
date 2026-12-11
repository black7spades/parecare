import { GlanceCard } from './profile/GlanceCard';
import { ProfileContactCard } from './profile/ProfileContactCard';
import { ConditionsCard } from './profile/ConditionsCard';
import { NeurotypesCard } from './profile/NeurotypesCard';
import { SubstanceUseCard } from './profile/SubstanceUseCard';
import { PoaCardSlot } from './profile/PoaCard';
import { UpcomingCard } from './profile/UpcomingCard';
import { NextVisitCard } from './profile/NextVisitCard';
import { HealthCard } from './profile/HealthCard';
import { HealthSpendCard } from './profile/HealthSpendCard';
import { CareLogCard } from './profile/CareLogCard';
import { RecentActivityCard } from './profile/RecentActivityCard';
import { ShiftCard } from './profile/ShiftCard';
import type { CardDefinition } from './types';

/**
 * The cards that make up somebody's overview, in the order they appear
 * before anybody rearranges them.
 *
 * Each key is kept in whatever arrangement somebody has saved, so a key
 * never changes once it has shipped. Same rule as the sections in the
 * sidebar, and for the same reason. The API keeps the same list, with the
 * same keys and names, for Pare (packages/api/src/services/overviewLayout.ts):
 * a card added here is added there too.
 *
 * Needs attention is not a card here: it always comes first and cannot be
 * hidden, because it is where a missed dose or an overdue task shows.
 */
export const PROFILE_CARDS: CardDefinition[] = [
  // Four tiles: what is next, due today, still open, filed last.
  { key: 'glance', label: 'At a glance', Component: GlanceCard, bare: true },
  // What changed since this person last looked leads, so a busy week shows.
  { key: 'recent', label: 'Recent activity', Component: RecentActivityCard },
  // What someone starting a shift needs before anything else. It leads for
  // helpers and comes second for the owner (see ordering.ts).
  { key: 'shift', label: 'Before you start', Component: ShiftCard, shows: (ctx) => ctx.profile.kind !== 'pet' },
  { key: 'profile', label: 'Contact details', Component: ProfileContactCard },
  { key: 'conditions', label: 'Conditions', Component: ConditionsCard },
  // A pet has no neurotypes or substance use; only people do.
  { key: 'neurotypes', label: 'Neurotypes', Component: NeurotypesCard, shows: (ctx) => ctx.profile.kind !== 'pet' },
  // Not for a pet, nor for an unborn baby or an infant.
  {
    key: 'substance-use',
    label: 'Substance use',
    Component: SubstanceUseCard,
    shows: (ctx) => ctx.profile.kind !== 'pet' && ctx.situation?.life_stage !== 'expecting' && ctx.situation?.life_stage !== 'infant',
  },
  {
    key: 'poa',
    label: 'Power of attorney',
    Component: PoaCardSlot,
    // A cat cannot appoint anybody.
    shows: (ctx) => ctx.profile.kind !== 'pet',
  },
  // The soonest visit made ready; it leads in the days before (see OverviewPage).
  { key: 'next-visit', label: 'Next visit', Component: NextVisitCard },
  { key: 'upcoming', label: 'Coming up', Component: UpcomingCard },
  { key: 'health', label: 'Current health', Component: HealthCard },
  {
    key: 'health-spend',
    label: 'Health spend',
    Component: HealthSpendCard,
    // What care costs is for whoever carries it, not the whole circle.
    shows: (ctx) => ctx.access === 'owner' || ctx.access === 'admin',
  },
  { key: 'log', label: 'Care log', Component: CareLogCard },
];

export const PROFILE_CARD_KEYS = PROFILE_CARDS.map((c) => c.key);
