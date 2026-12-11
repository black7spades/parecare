import { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { Input } from './ui/Input';
import { isCurrentHealthCondition } from '../pages/app/profile/CurrentHealthSection';
import type { MedicalCondition } from '../lib/care';

/**
 * Which illness a visit, test or hospital trip was for. One piece, used by
 * every form that records one: the illnesses going on now as plain choices,
 * any other condition on file, something new found there, or not sure yet.
 *
 * When the person has not chosen, the likeliest illness is picked for them
 * and the form says so, so nobody is asked for what can be worked out and a
 * wrong guess is one tap to change. A new illness says what happens next:
 * treated with nothing more needed, or more to do, and can be part of an
 * illness already on file.
 */

export type NewIllnessOutcome = 'nothing_more' | 'more_to_do';

export type IllnessChoiceValue =
  | { mode: 'unset' }
  | { mode: 'existing'; conditionId: string; guessed?: boolean }
  | { mode: 'new'; name: string; outcome: NewIllnessOutcome | ''; relatedId: string }
  | { mode: 'none' };

export const unsetIllness: IllnessChoiceValue = { mode: 'unset' };

/** The choice as it starts for a record already filed, or not. */
export function illnessFrom(conditionId: string | null | undefined): IllnessChoiceValue {
  return conditionId ? { mode: 'existing', conditionId } : { mode: 'none' };
}

/** What the server is sent. Unset sends nothing, so the server works it out. */
export function illnessPayload(v: IllnessChoiceValue): Record<string, unknown> {
  switch (v.mode) {
    case 'existing':
      // A guess the person left alone is worked out again by the server,
      // which also knows the visit a test came from.
      return v.guessed ? {} : { medical_condition_id: v.conditionId };
    case 'none':
      return { medical_condition_id: null };
    case 'new':
      return {
        new_condition: {
          name: v.name.trim(),
          outcome: v.outcome || 'more_to_do',
          related_condition_id: v.relatedId || null,
        },
      };
    default:
      return {};
  }
}

/** What is missing before the form can save, or null. */
export function illnessMissing(v: IllnessChoiceValue): string | null {
  if (v.mode !== 'new') return null;
  if (!v.name.trim()) return 'Write what the new illness is, or choose one from the list.';
  if (!v.outcome) return 'Say whether it was treated with nothing more needed, or there is more to do.';
  return null;
}

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3);

/**
 * The likeliest illness, mirroring the server's guess: the only illness going
 * on by that day, else the one whose name or symptoms the words mention.
 */
export function guessIllness(current: MedicalCondition[], text: string, onDay: string | null): string | null {
  const began = (c: MedicalCondition) => (c.started_on ?? (c as { created_at?: string }).created_at ?? '').slice(0, 10);
  const candidates = current.filter((c) => !onDay || !began(c) || began(c) <= onDay);
  if (candidates.length === 1) return candidates[0]!.id;
  const said = new Set(words(text));
  if (candidates.length === 0 || said.size === 0) return null;
  const scored = candidates.map((c) => ({
    id: c.id,
    score: [c.name, ...(c.symptoms ?? []).filter((s) => !s.resolved_at).map((s) => s.name)].flatMap(words).filter((w) => said.has(w)).length,
  }));
  const best = Math.max(...scored.map((s) => s.score));
  const top = scored.filter((s) => s.score === best);
  return best > 0 && top.length === 1 ? top[0]!.id : null;
}

const radioClass = 'h-4 w-4 border-border text-primary focus:ring-primary';
const selectClass =
  'block w-full rounded-md border border-border bg-card px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary';

export function IllnessChoice({
  profileId,
  idPrefix,
  legend,
  value,
  onChange,
  contextText = '',
  onDay = null,
  allowNew = true,
}: {
  profileId: string;
  idPrefix: string;
  legend: string;
  value: IllnessChoiceValue;
  onChange: (v: IllnessChoiceValue) => void;
  /** The record's own words, such as why they went in, to guess from. */
  contextText?: string;
  /** The day it happened, so an illness that began later is never guessed. */
  onDay?: string | null;
  /** Offer "Something new", which adds an illness when saved. */
  allowNew?: boolean;
}) {
  const { data } = useQuery({
    queryKey: ['conditions', profileId],
    queryFn: () => api.get<{ conditions: MedicalCondition[] }>(`/care-profiles/${profileId}/conditions`),
  });
  const all = useMemo(() => data?.conditions ?? [], [data]);
  const current = useMemo(() => all.filter(isCurrentHealthCondition), [all]);
  const others = useMemo(
    () => all.filter((c) => !current.some((x) => x.id === c.id) && c.status !== 'resolved' && !c.resolved_on),
    [all, current]
  );

  // Not chosen yet: pick the likeliest, and keep following the words until
  // the person chooses something themselves.
  useEffect(() => {
    if (!data) return;
    if (value.mode !== 'unset' && !(value.mode === 'existing' && value.guessed)) return;
    const guess = guessIllness(current, contextText, onDay);
    if (guess && !(value.mode === 'existing' && value.conditionId === guess)) onChange({ mode: 'existing', conditionId: guess, guessed: true });
    if (!guess && value.mode === 'existing') onChange(unsetIllness);
  }, [data, current, contextText, onDay, value, onChange]);

  const chosenExisting = value.mode === 'existing' ? value.conditionId : '';
  const otherChosen = others.some((o) => o.id === chosenExisting);
  const guessedName = value.mode === 'existing' && value.guessed ? all.find((c) => c.id === value.conditionId)?.name : null;

  return (
    <fieldset className="space-y-2">
      <legend className="block text-sm font-medium text-ink mb-1">{legend}</legend>
      {current.map((c) => (
        <label key={c.id} className="flex items-center gap-2 text-sm text-ink">
          <input
            type="radio"
            className={radioClass}
            name={`${idPrefix}-illness`}
            checked={chosenExisting === c.id}
            onChange={() => onChange({ mode: 'existing', conditionId: c.id })}
          />
          {c.name}
        </label>
      ))}
      {others.length > 0 ? (
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="radio"
              className={radioClass}
              name={`${idPrefix}-illness`}
              checked={otherChosen}
              onChange={() => onChange({ mode: 'existing', conditionId: others[0]!.id })}
            />
            Another condition on file
          </label>
          {otherChosen ? (
            <select
              aria-label="Which condition"
              className={`${selectClass} ml-6 max-w-sm`}
              value={chosenExisting}
              onChange={(e) => onChange({ mode: 'existing', conditionId: e.target.value })}
            >
              {others.map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
          ) : null}
        </div>
      ) : null}
      {allowNew ? (
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="radio"
            className={radioClass}
            name={`${idPrefix}-illness`}
            checked={value.mode === 'new'}
            onChange={() => onChange({ mode: 'new', name: '', outcome: '', relatedId: '' })}
          />
          Something new
        </label>
      ) : null}
      <label className="flex items-center gap-2 text-sm text-ink">
        <input
          type="radio"
          className={radioClass}
          name={`${idPrefix}-illness`}
          checked={value.mode === 'none' || value.mode === 'unset'}
          onChange={() => onChange({ mode: 'none' })}
        />
        Not sure yet
      </label>
      {guessedName ? (
        <p className="text-xs text-muted">Filed under {guessedName}, the likeliest match. Choose another if that is wrong.</p>
      ) : null}

      {value.mode === 'new' ? (
        <div className="ml-6 space-y-3 rounded-md border border-border p-3">
          <Input
            id={`${idPrefix}-new-name`}
            label="What was it"
            value={value.name}
            placeholder="e.g. Sprained wrist"
            onChange={(e) => onChange({ ...value, name: e.target.value })}
          />
          <fieldset className="space-y-1">
            <legend className="block text-sm font-medium text-ink mb-1">What happens now</legend>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="radio"
                className={radioClass}
                name={`${idPrefix}-new-outcome`}
                checked={value.outcome === 'nothing_more'}
                onChange={() => onChange({ ...value, outcome: 'nothing_more' })}
              />
              Treated, nothing more needed
            </label>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="radio"
                className={radioClass}
                name={`${idPrefix}-new-outcome`}
                checked={value.outcome === 'more_to_do'}
                onChange={() => onChange({ ...value, outcome: 'more_to_do' })}
              />
              Treated, more to do
            </label>
            <p className="text-xs text-muted">
              {value.outcome === 'nothing_more'
                ? 'It is kept on file as treated and does not show in Current health.'
                : value.outcome === 'more_to_do'
                  ? 'It shows in Current health so its symptoms and visits can be tracked.'
                  : 'Choose one.'}
            </p>
          </fieldset>
          {current.length + others.length > 0 ? (
            <label className="block">
              <span className="block text-sm font-medium text-ink mb-1">Part of</span>
              <select
                id={`${idPrefix}-new-related`}
                className={`${selectClass} max-w-sm`}
                value={value.relatedId}
                onChange={(e) => onChange({ ...value, relatedId: e.target.value })}
              >
                <option value="">Nothing else on file</option>
                {[...current, ...others].map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <span className="block text-xs text-muted mt-1">Such as a fall caused by dizzy spells. Its care then counts toward that illness too.</span>
            </label>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}
