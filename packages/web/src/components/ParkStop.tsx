import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from './ui/Button';
import { StatusPill } from './ui/StatusPill';
import { Input, Textarea } from './ui/Input';
import { Modal } from './ui/Modal';
import {
  KIND_GROUPS,
  KIND_LABELS,
  LOOK_AGAIN_CHOICES,
  candidateCaption,
  candidateKey,
  lookAgainWords,
  monthsAhead,
  parkStopApi,
  todayText,
  useParkStopCandidates,
  useParkStopRefresh,
  useVisitDecisions,
  type ParkOrStop,
  type ParkStopCandidate,
  type ParkStopKind,
} from '../lib/parkStop';

/**
 * When to look at something parked again: a month, three or six from now,
 * a day of their own, or no date. Three months is chosen to start with.
 */
export function LookAgainPicker({ value, onChange, idPrefix }: { value: string | null; onChange: (day: string | null) => void; idPrefix: string }) {
  const chosen = LOOK_AGAIN_CHOICES.find((c) => monthsAhead(c.months) === value);
  const [ownDay, setOwnDay] = useState(!!value && !chosen);
  const pill = (on: boolean) => `px-2.5 py-1 text-xs rounded transition-colors ${on ? 'bg-card text-ink font-medium shadow-sm' : 'text-muted hover:text-ink'}`;
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-ink">Look at it again</p>
      <div className="inline-flex flex-wrap rounded-md bg-surface-2 p-0.5" role="group" aria-label="Look at it again">
        {LOOK_AGAIN_CHOICES.map((c) => (
          <button
            key={c.months}
            type="button"
            className={pill(!ownDay && chosen?.months === c.months)}
            aria-pressed={!ownDay && chosen?.months === c.months}
            onClick={() => {
              setOwnDay(false);
              onChange(monthsAhead(c.months));
            }}
          >
            {c.label}
          </button>
        ))}
        <button type="button" className={pill(ownDay)} aria-pressed={ownDay} onClick={() => { setOwnDay(true); if (!value) onChange(monthsAhead(3)); }}>
          Pick date
        </button>
        <button type="button" className={pill(!ownDay && !value)} aria-pressed={!ownDay && !value} onClick={() => { setOwnDay(false); onChange(null); }}>
          No date
        </button>
      </div>
      {ownDay ? (
        <div className="max-w-[11rem]">
          <Input id={`${idPrefix}-day`} type="date" aria-label="The day to look at it again" min={todayText()} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} />
        </div>
      ) : null}
      <p className="text-xs text-muted">
        {value
          ? `On ${lookAgainWords(value)}, a task asks whether to start it again, keep it parked or stop it.`
          : 'It stays parked until someone starts it again. No reminder comes up.'}
      </p>
    </div>
  );
}

/**
 * The list to pick from when parking or stopping at a visit: everything
 * still open, grouped by kind, with those tied to this visit's contact or
 * condition first. Nothing is ticked to start with.
 */
export function ParkStopPicker({
  profileId,
  appointmentId,
  mode,
  picks,
  onPicks,
  takenByOther,
  canChangeOwnerItems,
  lookAgain,
  onLookAgain,
  why,
  onWhy,
  onRemove,
  missing,
}: {
  profileId: string;
  appointmentId: string;
  mode: ParkOrStop;
  picks: ParkStopCandidate[];
  onPicks: (next: ParkStopCandidate[]) => void;
  /** Picked in the other list, so not offered here. */
  takenByOther: Set<string>;
  canChangeOwnerItems: boolean;
  lookAgain: string | null;
  onLookAgain: (day: string | null) => void;
  why: string;
  onWhy: (text: string) => void;
  onRemove: () => void;
  /** Save was pressed with nothing ticked. */
  missing: boolean;
}) {
  const { data, isLoading, isError } = useParkStopCandidates(profileId, appointmentId, true);
  const [find, setFind] = useState('');
  const all = useMemo(() => {
    const list = (data?.candidates ?? []).filter((c) => mode === 'stop' || c.can_park);
    return [...list].sort((a, b) => Number(b.related) - Number(a.related) || a.title.localeCompare(b.title));
  }, [data, mode]);
  const needle = find.trim().toLowerCase();
  const shown = needle ? all.filter((c) => c.title.toLowerCase().includes(needle) || (c.provider_name ?? '').toLowerCase().includes(needle)) : all;
  const picked = new Set(picks.map(candidateKey));
  const toggle = (c: ParkStopCandidate) =>
    onPicks(picked.has(candidateKey(c)) ? picks.filter((p) => candidateKey(p) !== candidateKey(c)) : [...picks, c]);
  const heading = mode === 'park' ? 'Park for now' : 'Stop';
  const idBase = `${mode}-pick`;

  return (
    <div className="rounded-md border border-border p-3 space-y-3" id={idBase}>
      <div className="flex items-center gap-2">
        <p className="text-sm font-medium text-ink flex-1">{heading}</p>
        <Button size="xs" variant="ghost" aria-label={`Remove ${heading.toLowerCase()}`} title="Remove" onClick={onRemove}>
          ✕
        </Button>
      </div>
      <p className="text-xs text-muted">
        {mode === 'park'
          ? 'Parked things come off the to-do list and the calendar, and are kept so they can start again just as they were.'
          : 'Stopped things come off the to-do list, the calendar and the active lists. Start again brings any of them back from this visit.'}
      </p>

      {isLoading ? <p className="text-sm text-muted">Finding what is still open…</p> : null}
      {isError ? <p className="text-sm text-red-600">The list did not load. Check your connection, then close this and open it again.</p> : null}
      {data && all.length === 0 ? (
        <p className="text-sm text-muted">
          Nothing is open to {mode === 'park' ? 'park' : 'stop'} yet. Next steps, appointments still to come, treatments{mode === 'stop' ? ' and medicines' : ''} show here once they are on file.
        </p>
      ) : null}

      {all.length > 8 ? (
        <div className="max-w-sm">
          <Input id={`${idBase}-find`} aria-label={`Find something to ${mode}`} placeholder="Find by name" value={find} onChange={(e) => setFind(e.target.value)} />
        </div>
      ) : null}

      {all.length > 0 ? (
        <div className={`space-y-3 ${missing && picks.length === 0 ? 'rounded-md ring-1 ring-red-400 p-2' : ''}`}>
          {KIND_GROUPS.map((g) => {
            const items = shown.filter((c) => c.record_kind === g.kind);
            if (items.length === 0) return null;
            return (
              <div key={g.kind}>
                <p className="text-xs text-muted mb-1">{g.heading}</p>
                <ul className="space-y-1">
                  {items.map((c) => {
                    const key = candidateKey(c);
                    const id = `${idBase}-${key.replace(':', '-')}`;
                    const other = takenByOther.has(key);
                    const locked = c.owner_only && !canChangeOwnerItems;
                    const caption = [
                      candidateCaption(c),
                      other ? (mode === 'park' ? 'Already on the stop list' : 'Already on the park list') : null,
                      locked ? 'Only the person who manages this profile can change this' : null,
                    ]
                      .filter(Boolean)
                      .join('. ');
                    return (
                      <li key={key}>
                        <label htmlFor={id} className={`flex items-start gap-2 ${other || locked ? 'opacity-60' : 'cursor-pointer'}`}>
                          <input
                            id={id}
                            type="checkbox"
                            className="mt-0.5 h-4 w-4 rounded border-border text-primary focus:ring-primary"
                            checked={picked.has(key)}
                            disabled={other || locked}
                            onChange={() => toggle(c)}
                          />
                          <span className="min-w-0">
                            <span className="block text-sm text-ink break-words">{c.title}</span>
                            {caption ? <span className="block text-xs text-muted">{caption}</span> : null}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          {needle && shown.length === 0 ? <p className="text-sm text-muted">Nothing open matches “{find.trim()}”.</p> : null}
        </div>
      ) : null}

      {mode === 'park' ? <LookAgainPicker value={lookAgain} onChange={onLookAgain} idPrefix={idBase} /> : null}
      <Textarea
        id={`${idBase}-why`}
        label="Why"
        hint="Optional. Kept with each one, so whoever looks later knows."
        placeholder={mode === 'park' ? 'e.g. Ankle feels fine now' : 'e.g. Chose comfort care instead'}
        rows={2}
        maxLength={1000}
        value={why}
        onChange={(e) => onWhy(e.target.value)}
      />
    </div>
  );
}

type ModalTarget =
  | { kind: 'new'; mode: ParkOrStop; record_kind: ParkStopKind; record_id: string; title: string; appointmentId: string | null }
  | { kind: 'keep'; decisionId: string; title: string; lookAgainOn: string | null };

/**
 * Park or stop one thing straight away, such as a next step already on file,
 * or keep something parked with a new day. Acts as soon as it is chosen;
 * Start again puts it back.
 */
export function ParkStopModal({ profileId, target, onClose, onDone }: { profileId: string; target: ModalTarget; onClose: () => void; onDone?: (message: string) => void }) {
  const refresh = useParkStopRefresh(profileId);
  const [lookAgain, setLookAgain] = useState<string | null>(target.kind === 'keep' ? target.lookAgainOn ?? monthsAhead(3) : monthsAhead(3));
  const [why, setWhy] = useState('');
  const [error, setError] = useState('');
  const go = useMutation({
    mutationFn: async () => {
      if (target.kind === 'keep') return parkStopApi.keepParked(profileId, target.decisionId, lookAgain);
      return parkStopApi.apply(profileId, target.appointmentId, [
        { decision: target.mode, record_kind: target.record_kind, record_id: target.record_id, look_again_on: target.mode === 'park' ? lookAgain : null, reason: why.trim() || null },
      ]);
    },
    onSuccess: () => {
      refresh();
      const parked = target.kind === 'keep' || target.mode === 'park';
      onDone?.(
        parked
          ? `${target.title} is parked${lookAgain ? ` until ${lookAgainWords(lookAgain)}` : ''}.`
          : `${target.title} is stopped.`
      );
      onClose();
    },
    onError: (err) => setError(err instanceof Error && err.message ? err.message : 'That did not save. Check your connection and try again.'),
  });
  const parking = target.kind === 'keep' || target.mode === 'park';
  const title = target.kind === 'keep' ? 'Keep it parked' : parking ? 'Park for now' : 'Stop';

  return (
    <Modal open onClose={onClose} title={title}>
      <div className="space-y-4">
        <p className="text-sm text-ink break-words">{target.title}</p>
        {parking ? (
          <LookAgainPicker value={lookAgain} onChange={setLookAgain} idPrefix="park-one" />
        ) : (
          <p className="text-xs text-muted">It comes off the to-do list and the calendar. Start again brings it back just as it was.</p>
        )}
        {target.kind === 'new' ? (
          <Textarea
            id="park-one-why"
            label="Why"
            hint="Optional."
            placeholder={parking ? 'e.g. Ankle feels fine now' : 'e.g. Chose comfort care instead'}
            rows={2}
            maxLength={1000}
            value={why}
            onChange={(e) => setWhy(e.target.value)}
          />
        ) : null}
        {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button tone={target.kind === 'keep' || parking ? 'parked' : 'stopped'} filled loading={go.isPending} onClick={() => { setError(''); go.mutate(); }}>
            {target.kind === 'keep' ? 'Keep parked' : parking ? 'Park' : 'Stop'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * What was parked or stopped at this visit, still standing, each with Start
 * again, and for something parked, a new day or Stop.
 */
export function VisitDecisions({ profileId, appointmentId, canEdit }: { profileId: string; appointmentId: string; canEdit: boolean }) {
  const { data } = useVisitDecisions(profileId, appointmentId);
  const refresh = useParkStopRefresh(profileId);
  const [keeping, setKeeping] = useState<{ id: string; title: string; look_again_on: string | null } | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const act = useMutation({
    mutationFn: ({ id, how }: { id: string; how: 'start' | 'stop' }) => (how === 'start' ? parkStopApi.startAgain(profileId, id) : parkStopApi.stop(profileId, id)),
    onSuccess: (res, v) => {
      setError('');
      setNote(v.how === 'start' ? `${res.title} has started again, just as it was.` : `${res.title} is stopped.`);
      refresh();
    },
    onError: (err) => setError(err instanceof Error && err.message ? err.message : 'That did not save. Check your connection and try again.'),
  });
  const list = data?.decisions ?? [];
  if (list.length === 0 && !note) return null;

  return (
    <div>
      <p className="text-sm font-medium text-ink mb-2">Parked or stopped at this visit</p>
      {list.length > 0 ? (
        <ul className="divide-y divide-border rounded-md border border-border">
          {list.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm text-ink break-words">{d.title}</p>
                <p className="text-xs text-muted">
                  <StatusPill tone={d.decision === 'stop' ? 'stopped' : 'parked'} className="mr-1.5">
                    {d.decision === 'stop' ? 'Stopped' : d.look_again_on ? `Parked until ${lookAgainWords(d.look_again_on)}` : 'Parked'}
                  </StatusPill>
                  {KIND_LABELS[d.record_kind]}.
                  {d.decision === 'park' && !d.look_again_on ? ' No date to look again.' : ''}
                  {d.reason ? ` Why: ${d.reason}` : ''}
                </p>
              </div>
              {canEdit ? (
                <span className="flex gap-1">
                  {d.decision === 'park' ? (
                    <Button size="xs" tone="parked" onClick={() => setKeeping({ id: d.id, title: d.title, look_again_on: d.look_again_on })}>Change date</Button>
                  ) : null}
                  {d.decision === 'park' ? (
                    <Button size="xs" tone="stopped" loading={act.isPending && act.variables?.id === d.id && act.variables.how === 'stop'} onClick={() => act.mutate({ id: d.id, how: 'stop' })}>Stop</Button>
                  ) : null}
                  <Button size="xs" variant="secondary" loading={act.isPending && act.variables?.id === d.id && act.variables.how === 'start'} onClick={() => act.mutate({ id: d.id, how: 'start' })}>Start again</Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {note ? <p className="text-xs text-muted mt-2" role="status">{note}</p> : null}
      {error ? <p className="text-sm text-red-600 mt-2" role="alert">{error}</p> : null}
      {keeping ? (
        <ParkStopModal
          profileId={profileId}
          target={{ kind: 'keep', decisionId: keeping.id, title: keeping.title, lookAgainOn: keeping.look_again_on }}
          onClose={() => setKeeping(null)}
          onDone={setNote}
        />
      ) : null}
    </div>
  );
}
