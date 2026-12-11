import { useState } from 'react';
import { Button } from './ui/Button';
import { useStarNextStepType, type NextStepType } from '../lib/nextSteps';

/**
 * Every kind of next step as a one-tap choice. The ones this person starred
 * come first; Show all opens the rest. The star on each chip keeps it up top,
 * and stars belong to the person, so a carer's favourites never change
 * anyone else's screen.
 */
export function NextStepChips({ profileId, types, onPick }: { profileId: string; types: NextStepType[]; onPick: (name: string) => void }) {
  const star = useStarNextStepType(profileId);
  const [showAll, setShowAll] = useState(false);
  // The last one taken off, so a slip of the finger is one tap to put back.
  const [unstarred, setUnstarred] = useState<NextStepType | null>(null);
  const [error, setError] = useState('');

  const starred = types.filter((t) => t.starred);
  const rest = types.filter((t) => !t.starred);
  // With nothing starred, everything shows: there is nothing to hide it behind.
  const open = showAll || starred.length === 0;

  const toggle = (t: NextStepType) => {
    const next = !t.starred;
    setError('');
    setUnstarred(next ? null : t);
    star.mutate(
      { id: t.id, starred: next },
      { onError: () => setError(`${t.name} did not ${next ? 'get its star' : 'lose its star'}. Check your connection and tap the star again.`) }
    );
  };

  const chip = (t: NextStepType) => (
    <span key={t.id} className="inline-flex">
      <Button size="xs" variant="secondary" className="rounded-r-none" onClick={() => onPick(t.name)}>
        + {t.name}
      </Button>
      <Button
        size="xs"
        variant="secondary"
        className="rounded-l-none border-l border-black/10 px-1.5"
        aria-label={t.starred ? `Unstar ${t.name}` : `Star ${t.name} to keep it up top`}
        title={t.starred ? 'Starred: always shown. Tap to unstar.' : 'Star to keep it up top'}
        aria-pressed={!!t.starred}
        onClick={() => toggle(t)}
      >
        <span aria-hidden className="leading-none">{t.starred ? '★' : '☆'}</span>
      </Button>
    </span>
  );

  return (
    <div className="space-y-2">
      {starred.length > 0 ? <div className="flex flex-wrap gap-2">{starred.map(chip)}</div> : null}

      {open && rest.length > 0 ? (
        <div className="space-y-2">
          {starred.length > 0 ? <p className="text-xs text-muted">Everything else. Star the ones you use most to keep them up top.</p> : (
            <p className="text-xs text-muted">Star the ones you use most and only those show here, with the rest a tap away.</p>
          )}
          <div className="flex flex-wrap gap-2">{rest.map(chip)}</div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {starred.length > 0 && rest.length > 0 ? (
          <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setShowAll((v) => !v)}>
            {open ? 'Show starred only' : `Show all ${types.length} kinds`}
          </Button>
        ) : null}
        {unstarred && types.some((t) => t.id === unstarred.id && !t.starred) ? (
          <span className="inline-flex items-center gap-2" role="status">
            <span className="text-xs text-muted">Unstarred {unstarred.name}.</span>
            <Button size="xs" variant="ghost" onClick={() => toggle({ ...unstarred, starred: false })}>Undo</Button>
          </span>
        ) : null}
      </div>

      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
    </div>
  );
}
