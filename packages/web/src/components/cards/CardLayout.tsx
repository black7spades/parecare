import { useMemo } from 'react';
import { CardSlotProvider } from './CardShell';
import type { CardContext, CardDefinition } from './types';

/**
 * Draws a set of cards in the order given.
 *
 * It owns the chrome and nothing else: which card sits where and which are
 * folded away. It never knows what any card contains, which is the whole
 * point, because it means the set of cards can later be decided from the
 * record rather than written down here.
 */
export function CardLayout({
  cards,
  ctx,
  order,
  collapsed,
  fresh,
  onToggle,
}: {
  cards: CardDefinition[];
  ctx: CardContext;
  order: string[];
  collapsed: Set<string>;
  /** Cards with something new since the last visit, marked with a dot. */
  fresh?: Set<string>;
  onToggle: (key: string) => void;
}) {
  const byKey = useMemo(() => new Map(cards.map((c) => [c.key, c])), [cards]);
  const existing = useMemo(
    () => order.filter((k) => byKey.has(k) && (byKey.get(k)!.shows?.(ctx) ?? true)),
    [order, byKey, ctx]
  );

  return (
    <>
      {existing.map((key) => {
        const card = byKey.get(key)!;
        return (
          <CardSlotProvider
            key={key}
            value={{
              cardKey: key,
              label: card.label,
              fresh: fresh?.has(key) ?? false,
              collapsed: collapsed.has(key),
              onToggle,
            }}
          >
            <card.Component
              profileId={ctx.profileId}
              canEdit={ctx.canEdit}
              isOwner={ctx.isOwner}
              careName={ctx.careName}
              voice={ctx.voice}
            />
          </CardSlotProvider>
        );
      })}
    </>
  );
}
