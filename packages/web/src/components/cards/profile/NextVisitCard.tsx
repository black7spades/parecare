import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { Button } from '../../ui/Button';
import { CardEmpty, CardShell, CardTrouble, CardWaiting } from '../CardShell';
import type { CardProps } from '../types';
import { CONTACT_LINK } from '../../ContactStrip';
import { AddVisitQuestion } from '../../AddVisitQuestion';
import { browserTimeZone, formatDateOnly } from '../../../lib/datetime';
import { format } from '../../../lib/dateFormat';
import { useProfileCountry } from '../../../lib/country';
import { inputClass } from '../../../pages/app/profile/conditions/shared';

/**
 * The next visit, made ready. The same pack as the Get ready page, cut down
 * to what this visit needs: directions only to a place nobody has been, a
 * first-visit checklist only for someone new, and so on, as whoever is
 * looking has chosen. Far off it is one line; close to the day it opens out
 * and moves to the top of the overview.
 */

type ShowChoice = 'always' | 'new' | 'never';
type SectionKey =
  | 'directions' | 'phone' | 'attendees' | 'questions' | 'bring' | 'preparation' | 'cost'
  | 'first_visit_checklist' | 'last_visit' | 'what_changed' | 'test_results' | 'medicines' | 'other_appointments';

interface CardSettings {
  lead_days: number | null;
  show: Record<SectionKey, ShowChoice>;
}

interface PackSlice {
  appointment: {
    id: string;
    title: string;
    starts_at: string;
    provider_name: string | null;
    location: string | null;
    preparation: string | null;
    telehealth_link: string | null;
    interpreter_language: string | null;
    bring: Array<{ id: string; label: string }>;
  };
  last_visit: null | {
    id: string;
    starts_at: string;
    outcome: string | null;
    next_steps: Array<{ id: string; title: string; done: boolean }>;
  };
  current_medicines: Array<{ id: string; name: string; dose_amount: string | null; dose_unit: string | null }>;
  medicine_changes: unknown[];
  doses_not_given: Array<{ count: number }>;
  readings: Array<{ count: number }>;
  hospital_stays: unknown[];
  test_results: Array<{ id: string; test_name: string; to_discuss: boolean }>;
  care_log_notes: unknown[];
  condition_notes: unknown[];
  questions: Array<{ id: string; text: string }>;
}

export interface NextVisitData {
  settings: CardSettings;
  visit: null | {
    pack: PackSlice;
    is_new_place: boolean;
    is_new_doctor: boolean;
    known_place: boolean;
    place_key: string | null;
    directions_link: string | null;
    provider_phone: string | null;
    attendees: Array<{ name: string; is_driver: boolean }>;
    cost_estimate: number | null;
    first_visit_checklist: string[];
    sections: SectionKey[];
  };
  coming_up: Array<{ id: string; title: string; starts_at: string; provider_name: string | null }>;
}

const DAY_MS = 24 * 3600 * 1000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** The next visit for one person, shared by the card and the overview's ordering. */
export function useNextVisit(profileId: string) {
  const tz = browserTimeZone();
  return useQuery({
    queryKey: ['next-visit', profileId],
    queryFn: () => api.get<NextVisitData>(`/care-profiles/${profileId}/next-visit${tz ? `?tz=${encodeURIComponent(tz)}` : ''}`),
  });
}

/** Whether the next visit is close enough to lead, and whether it is today. */
export function nextVisitTiming(data: NextVisitData | undefined): { leads: boolean; today: boolean } {
  const starts = data?.visit?.pack.appointment.starts_at;
  if (!data || !starts) return { leads: false, today: false };
  const days = Math.round((startOfDay(new Date(starts)) - startOfDay(new Date())) / DAY_MS);
  return { leads: data.settings.lead_days != null && days <= data.settings.lead_days, today: days <= 0 };
}

export function NextVisitCard({ profileId, canEdit, careName }: CardProps) {
  const { data, isLoading, isError } = useNextVisit(profileId);
  // The card turns over to show its own choices: what it shows, and when it
  // moves to the top.
  const [choosing, setChoosing] = useState(false);

  let body: ReactNode;
  if (isLoading) body = <CardWaiting />;
  else if (isError || !data) body = <CardTrouble what="The next visit" />;
  else if (choosing) body = <CardChoices profileId={profileId} settings={data.settings} careName={careName} />;
  else if (!data.visit) {
    body = (
      <CardEmpty says="No visits booked. Add an appointment and this card gets everything ready for it.">
        {canEdit ? <Link to="appointments" className={`${CONTACT_LINK} text-sm`}>Add an appointment</Link> : null}
      </CardEmpty>
    );
  } else {
    const { leads } = nextVisitTiming(data);
    body = leads || data.settings.lead_days == null ? (
      <FullVisit profileId={profileId} data={data} canEdit={canEdit} careName={careName} />
    ) : (
      <OneLine data={data} />
    );
  }
  const action = data ? (
    <Button variant="ghost" size="xs" onClick={() => setChoosing((v) => !v)}>
      {choosing ? 'Done' : 'Change card'}
    </Button>
  ) : null;
  return <CardShell action={action}>{body}</CardShell>;
}

const when = (iso: string) => format(new Date(iso), 'EEE d MMM, h:mm a');

function Heading({ data }: { data: NextVisitData }) {
  const v = data.visit!;
  const a = v.pack.appointment;
  const tag = v.is_new_doctor ? 'First visit' : v.is_new_place && !v.known_place ? 'New place' : null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className="text-sm font-semibold text-ink">{a.title}</span>
      <span className="text-sm text-ink">{when(a.starts_at)}</span>
      {a.provider_name ? <span className="text-sm text-ink">with {a.provider_name}</span> : null}
      {tag ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">{tag}</span> : null}
    </div>
  );
}

/** Far off: one line, and the way to the full page. */
function OneLine({ data }: { data: NextVisitData }) {
  const v = data.visit!;
  const n = v.pack.questions.length;
  return (
    <div className="space-y-1">
      <Heading data={data} />
      <p className="text-xs text-muted">{n === 0 ? 'No questions written yet' : n === 1 ? '1 question written' : `${n} questions written`}</p>
      <Link to={`appointments/${v.pack.appointment.id}/ready`} className={`${CONTACT_LINK} text-sm`}>Open Get ready</Link>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted">{title}</p>
      {children}
    </div>
  );
}

function FullVisit({ profileId, data, canEdit, careName }: { profileId: string; data: NextVisitData; canEdit: boolean; careName: string }) {
  const v = data.visit!;
  const p = v.pack;
  const a = p.appointment;
  const on = new Set(v.sections);
  const ready = `appointments/${a.id}/ready`;
  // The way back appears straight after "I know the way", not on every visit after.
  const [justHidden, setJustHidden] = useState<string | null>(null);
  const { config } = useProfileCountry(profileId);
  const money = (n: number) => {
    try {
      return new Intl.NumberFormat(config.locale, { style: 'currency', currency: config.currency }).format(n);
    } catch {
      return n.toFixed(2);
    }
  };

  // What changed since the last visit, one line per kind, only where there is something.
  const changed: Array<{ label: string; anchor: string }> = [];
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (p.medicine_changes.length) changed.push({ label: plural(p.medicine_changes.length, 'medicine change', 'medicine changes'), anchor: 'medicine-changes' });
  const missed = p.doses_not_given.reduce((s, d) => s + d.count, 0);
  if (missed) changed.push({ label: plural(missed, 'dose not given', 'doses not given'), anchor: 'doses-not-given' });
  const readings = p.readings.reduce((s, r) => s + r.count, 0);
  if (readings) changed.push({ label: plural(readings, 'symptom reading', 'symptom readings'), anchor: 'symptom-readings' });
  if (p.hospital_stays.length) changed.push({ label: plural(p.hospital_stays.length, 'hospital stay', 'hospital stays'), anchor: 'hospital-stays' });
  if (p.test_results.length) changed.push({ label: plural(p.test_results.length, 'test result', 'test results'), anchor: 'test-results' });
  const notes = p.care_log_notes.length + p.condition_notes.length;
  if (notes) changed.push({ label: plural(notes, 'concern or note', 'concerns and notes'), anchor: 'concerns-and-notes' });

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Heading data={data} />
        {a.location && !on.has('directions') ? <p className="text-xs text-muted">{a.location}</p> : null}
      </div>

      {on.has('directions') ? <Directions profileId={profileId} data={data} onKnown={setJustHidden} /> : null}
      {!on.has('directions') && v.known_place && justHidden && justHidden === v.place_key ? (
        <KnownPlace profileId={profileId} placeKey={justHidden} onRestored={() => setJustHidden(null)} />
      ) : null}

      {on.has('phone') && v.provider_phone ? (
        <Block title="Phone">
          <a href={`tel:${v.provider_phone.replace(/[^0-9+]/g, '')}`} className={`${CONTACT_LINK} text-sm`}>{v.provider_phone}</a>
        </Block>
      ) : null}

      {a.telehealth_link ? (
        <Block title="Video call">
          <a href={a.telehealth_link} target="_blank" rel="noopener noreferrer" className={`${CONTACT_LINK} text-sm`}>Join the video call</a>
        </Block>
      ) : null}

      {a.interpreter_language ? (
        <Block title="Interpreter">
          <p className="text-sm text-ink">Booked for {a.interpreter_language}</p>
        </Block>
      ) : null}

      {on.has('attendees') ? (
        <Block title="Going">
          <ul className="text-sm text-ink">
            {v.attendees.map((x, i) => <li key={i}>{x.name}{x.is_driver ? ', driving' : ''}</li>)}
          </ul>
        </Block>
      ) : null}

      {on.has('questions') ? (
        <Block title={`Questions to ask: ${p.questions.length}`}>
          {p.questions.length ? (
            <ul className="list-disc pl-5 text-sm text-ink space-y-0.5">
              {p.questions.map((q) => <li key={q.id}>{q.text}</li>)}
            </ul>
          ) : (
            <p className="text-sm text-muted">No questions written down yet.</p>
          )}
          {canEdit ? <AddVisitQuestion profileId={profileId} appointmentId={a.id} careName={careName} /> : null}
        </Block>
      ) : null}

      {on.has('first_visit_checklist') ? (
        <Block title="For a first visit, take">
          <ul className="list-disc pl-5 text-sm text-ink space-y-0.5">
            {v.first_visit_checklist.map((x) => <li key={x}>{x}</li>)}
          </ul>
        </Block>
      ) : null}

      {on.has('bring') ? (
        <Block title="Bring">
          <ul className="list-disc pl-5 text-sm text-ink space-y-0.5">
            {a.bring.map((b) => <li key={b.id}>{b.label}</li>)}
          </ul>
        </Block>
      ) : null}

      {on.has('preparation') ? (
        <Block title="How to prepare">
          <p className="text-sm text-ink whitespace-pre-line">{a.preparation}</p>
        </Block>
      ) : null}

      {on.has('cost') && v.cost_estimate != null ? (
        <Block title="Expected cost">
          <p className="text-sm text-ink">{money(v.cost_estimate)}</p>
        </Block>
      ) : null}

      {on.has('last_visit') && p.last_visit ? (
        <Block title={`Last visit, ${formatDateOnly(p.last_visit.starts_at.slice(0, 10))}`}>
          <p className="text-sm text-ink">{p.last_visit.outcome ?? 'No notes recorded on how it went.'}</p>
          {p.last_visit.next_steps.length ? (
            <ul className="list-disc pl-5 text-sm text-ink space-y-0.5">
              {p.last_visit.next_steps.map((s) => <li key={s.id}>{s.title}: {s.done ? 'done' : 'not done yet'}</li>)}
            </ul>
          ) : null}
        </Block>
      ) : null}

      {on.has('what_changed') ? (
        <Block title={p.last_visit ? 'What changed since the last visit' : 'What changed lately'}>
          {changed.length ? (
            <ul className="text-sm space-y-0.5">
              {changed.map((c) => (
                <li key={c.anchor}><Link to={`${ready}#${c.anchor}`} className={CONTACT_LINK}>{c.label}</Link></li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">Nothing new recorded.</p>
          )}
        </Block>
      ) : null}

      {on.has('test_results') ? (
        <Block title="Test results to discuss">
          <ul className="list-disc pl-5 text-sm text-ink space-y-0.5">
            {p.test_results.filter((r) => r.to_discuss).map((r) => <li key={r.id}>{r.test_name}</li>)}
          </ul>
        </Block>
      ) : null}

      {on.has('medicines') ? (
        <Block title={`Medicines now: ${p.current_medicines.length}`}>
          {p.current_medicines.length ? (
            <ul className="list-disc pl-5 text-sm text-ink space-y-0.5">
              {p.current_medicines.map((m) => <li key={m.id}>{m.name}{m.dose_amount ? `, ${[m.dose_amount, m.dose_unit].filter(Boolean).join(' ')}` : ''}</li>)}
            </ul>
          ) : (
            <p className="text-sm text-muted">No medicines on the list.</p>
          )}
        </Block>
      ) : null}

      {on.has('other_appointments') ? (
        <Block title="Also coming up">
          <ul className="text-sm text-ink space-y-0.5">
            {data.coming_up.slice(1, 4).map((u) => (
              <li key={u.id}>{when(u.starts_at)}, {u.title}{u.provider_name ? ` with ${u.provider_name}` : ''}</li>
            ))}
          </ul>
          <Link to="appointments" className={`${CONTACT_LINK} text-xs`}>All appointments</Link>
        </Block>
      ) : null}

      <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
        <Link to={ready} className={`${CONTACT_LINK} text-sm`}>Open Get ready</Link>
        <Link to={`${ready}?print=1`} className={`${CONTACT_LINK} text-sm`}>Print</Link>
      </div>
    </div>
  );
}

/** Where it is, the way there, and a way to say the way is known. */
function Directions({ profileId, data, onKnown }: { profileId: string; data: NextVisitData; onKnown: (key: string) => void }) {
  const v = data.visit!;
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState('');
  const know = useMutation({
    mutationFn: () => api.post(`/care-profiles/${profileId}/next-visit/known-places`, { place_key: v.place_key }),
    onSuccess: () => {
      onKnown(v.place_key!);
      void queryClient.invalidateQueries({ queryKey: ['next-visit', profileId] });
    },
    onError: () => setFailed('That was not saved. Try again in a moment.'),
  });
  return (
    <Block title="Getting there">
      {v.pack.appointment.location ? <p className="text-sm text-ink">{v.pack.appointment.location}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        {v.directions_link ? (
          <a href={v.directions_link} target="_blank" rel="noopener noreferrer" className={`${CONTACT_LINK} text-sm`}>Directions</a>
        ) : null}
        {v.place_key && data.settings.show.directions === 'new' ? (
          <Button variant="ghost" size="xs" onClick={() => { setFailed(''); know.mutate(); }} disabled={know.isPending}>
            I know the way
          </Button>
        ) : null}
      </div>
      {failed ? <p className="text-xs text-red-700 dark:text-red-300" role="alert">{failed}</p> : null}
    </Block>
  );
}

/** Shown once the way is known, so the choice is never a trap. */
function KnownPlace({ profileId, placeKey, onRestored }: { profileId: string; placeKey: string; onRestored: () => void }) {
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState('');
  const undo = useMutation({
    mutationFn: () => api.delete(`/care-profiles/${profileId}/next-visit/known-places?place_key=${encodeURIComponent(placeKey)}`),
    onSuccess: () => {
      onRestored();
      void queryClient.invalidateQueries({ queryKey: ['next-visit', profileId] });
    },
    onError: () => setFailed('Directions did not come back. Try again in a moment.'),
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-xs text-muted">Directions hidden for this place from now on.</p>
      <Button variant="ghost" size="xs" onClick={() => { setFailed(''); undo.mutate(); }} disabled={undo.isPending}>
        Undo
      </Button>
      {failed ? <p className="text-xs text-red-700 dark:text-red-300" role="alert">{failed}</p> : null}
    </div>
  );
}

const LEAD_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '1', label: 'The day before' },
  { value: '3', label: '3 days before' },
  { value: '7', label: 'A week before' },
  { value: '14', label: 'Two weeks before' },
  { value: 'never', label: 'Never, keep it where I put it' },
];

const GROUPS: Array<{ heading: string; rows: Array<{ key: SectionKey; label: string; place?: boolean }> }> = [
  {
    heading: 'Getting there',
    rows: [
      { key: 'directions', label: 'Address and directions', place: true },
      { key: 'phone', label: 'Phone number' },
      { key: 'attendees', label: "Who's going and who's driving" },
    ],
  },
  {
    heading: 'Before you go',
    rows: [
      { key: 'questions', label: 'Questions to ask' },
      { key: 'bring', label: 'What to bring' },
      { key: 'preparation', label: 'How to prepare' },
      { key: 'cost', label: 'Expected cost' },
      { key: 'first_visit_checklist', label: 'First-visit checklist' },
    ],
  },
  {
    heading: 'Since the last visit',
    rows: [
      { key: 'last_visit', label: 'Outcome and next steps from the last visit' },
      { key: 'what_changed', label: 'What changed' },
      { key: 'test_results', label: 'Test results to discuss' },
      { key: 'medicines', label: 'Medicines now' },
      { key: 'other_appointments', label: 'Other appointments coming up' },
    ],
  },
];

/** The card turned over: what it shows, and when it leads. */
function CardChoices({ profileId, settings, careName }: { profileId: string; settings: CardSettings; careName: string }) {
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState('');
  const save = useMutation({
    mutationFn: (body: Partial<{ lead_days: number | null; show: Partial<Record<SectionKey, ShowChoice>> }>) =>
      api.put<{ settings: CardSettings }>(`/care-profiles/${profileId}/next-visit/settings`, body),
    onMutate: () => setFailed(''),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['next-visit', profileId] }),
    onError: () => setFailed('That choice was not saved. Pick it again in a moment.'),
  });
  const reset = useMutation({
    mutationFn: () => api.delete(`/care-profiles/${profileId}/next-visit/settings`),
    onMutate: () => setFailed(''),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['next-visit', profileId] }),
    onError: () => setFailed('The card did not go back to the usual. Try again in a moment.'),
  });

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink">Each choice for {careName} saves as you pick it.</p>
      <label className="block space-y-1">
        <span className="text-sm text-ink">Move it to the top</span>
        <select
          className={inputClass}
          value={settings.lead_days == null ? 'never' : String(settings.lead_days)}
          onChange={(e) => save.mutate({ lead_days: e.target.value === 'never' ? null : Number(e.target.value) })}
        >
          {LEAD_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
      {GROUPS.map((g) => (
        <fieldset key={g.heading} className="space-y-2">
          <legend className="text-sm font-semibold text-ink">{g.heading}</legend>
          {g.rows.map((r) => (
            <label key={r.key} className="grid grid-cols-1 sm:grid-cols-2 items-center gap-1 sm:gap-3">
              <span className="text-sm text-ink">{r.label}</span>
              <select
                className={inputClass}
                value={settings.show[r.key]}
                onChange={(e) => save.mutate({ show: { [r.key]: e.target.value as ShowChoice } })}
              >
                <option value="always">Always</option>
                <option value="new">{r.place ? 'Only at a new place' : 'Only on a first visit'}</option>
                <option value="never">Never</option>
              </select>
            </label>
          ))}
          {g.heading === 'Getting there' ? (
            <p className="text-xs text-muted">The video call link and a booked interpreter always show, so neither gets missed.</p>
          ) : null}
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" onClick={() => reset.mutate()} disabled={reset.isPending}>
          Reset to the usual
        </Button>
        {save.isPending ? <span className="text-xs text-muted">Saving.</span> : save.isSuccess && !failed ? <span className="text-xs text-muted">Saved.</span> : null}
      </div>
      {failed ? <p className="text-xs text-red-700 dark:text-red-300" role="alert">{failed}</p> : null}
    </div>
  );
}
