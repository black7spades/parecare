import { AtAGlance } from '../../AtAGlance';
import type { CardProps } from '../types';

/**
 * The four tiles at the top of an overview, as a card that can be moved or
 * hidden like the rest. It draws its own tiles rather than a titled box.
 */
export function GlanceCard({ profileId }: CardProps) {
  return <AtAGlance profileId={profileId} />;
}
