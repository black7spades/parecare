import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { Button } from './ui/Button';
import { CONTACT_LINK } from './ContactStrip';
import { format } from '../lib/dateFormat';
import { formatDateOnly } from '../lib/datetime';

/**
 * What changed: a short catch-up across everyone in someone's care, worry
 * first. One block per person, one line for anyone with nothing new. The
 * only choice is how far back to look.
 */

type Days = 7 | 14 | 30;

interface PersonCatchUp {
  person: { id: string; name: string };
  worrying: boolean;
  doses_not_given: Array<{ medication: string; status: string; count: number }>;
  high_readings: Array<{ symptom: string; condition: string; highest: number }>;
  hospital_stays: Array<{ id: string; hospital: string | null; admitted_on: string; discharged_on: string | null }>;
  overdue_tasks: { count: number; titles: Array<{ id: string; title: string }> };
  medicine_changes: Array<{ id: string; medication: string; change_kind: string; changed_on: string }>;
  appointments_done: Array<{ id: string; title: string; starts_at: string; outcome: string | null }>;
  appointments_coming: Array<{ id: string; title: string; starts_at: string; provider_name: string | null }>;
  new_documents: Array<{ id: string; label: string }>;
  new_questions: Array<{ id: string; title: string }>;
  concerns: Array<{ id: string; title: string | null; body: string }>;
  care_log_count: number;
  message_count: number;
  changes_by_others: Array<{ name: string; count: number }>;
}

interface CatchUp {
  days: Days;
  people: PersonCatchUp[];
}

const PERIODS: Array<{ days: Days; label: string }> = [
  { days: 7, label: 'This week' },
  { days: 14, label: 'Two weeks' },
  { days: 30, label: 'This month' },
];

const CHANGE_WORDS: Record<string, string> = {
  started: 'started',
  dose: 'dose changed',
  times: 'times changed',
  stopped: 'stopped',
  restarted: 'restarted',
  other: 'changed',
};

const DOSE_WORDS: Record<string, string> = {
  refused: 'refused',
  omitted: 'left out',
  held: 'held back',
  not_in_stock: 'not in stock',
};

const times = (n: number) => `${n} ${n === 1 ? 'time' : 'times'}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function quiet(p: PersonCatchUp): boolean {
  return (
    !p.worrying &&
    p.hospital_stays.length === 0 &&
    p.medicine_changes.length === 0 &&
    p.appointments_done.length === 0 &&
    p.appointments_coming.length === 0 &&
    p.new_documents.length === 0 &&
    p.new_questions.length === 0 &&
    p.care_log_count === 0 &&
    p.message_count === 0 &&
    p.changes_by_others.length === 0
  );
}

/** One line per fact, worry first; each opens the page it is about. */
function lines(p: PersonCatchUp): Array<{ key: string; text: string; to: string; worry?: boolean }> {
  const base = `/app/${p.person.id}`;
  const out: Array<{ key: string; text: string; to: string; worry?: boolean }> = [];
  for (const s of p.hospital_stays) {
    out.push({
      key: `stay-${s.id}`,
      worry: !s.discharged_on,
      text: s.discharged_on
        ? `Home from ${s.hospital ?? 'hospital'} on ${formatDateOnly(s.discharged_on)}`
        : `In ${s.hospital ?? 'hospital'} since ${formatDateOnly(s.admitted_on)}`,
      to: base,
    });
  }
  for (const d of p.doses_not_given) {
    out.push({ key: `dose-${d.medication}-${d.status}`, worry: true, text: `${d.medication} ${DOSE_WORDS[d.status] ?? d.status.replace(/_/g, ' ')} ${times(d.count)}`, to: `${base}/mar` });
  }
  for (const h of p.high_readings) {
    out.push({ key: `reading-${h.symptom}`, worry: true, text: `${h.symptom} reached ${h.highest} out of 10, ${h.condition}`, to: `${base}/conditions` });
  }
  for (const c of p.concerns) {
    out.push({ key: `concern-${c.id}`, worry: true, text: `Concern: ${c.title ?? c.body}`, to: `${base}/care-log?record=${c.id}` });
  }
  if (p.overdue_tasks.count) {
    out.push({
      key: 'overdue',
      worry: true,
      text: `${plural(p.overdue_tasks.count, 'task', 'tasks')} overdue${p.overdue_tasks.titles[0] ? `, ${p.overdue_tasks.titles[0].title}${p.overdue_tasks.count > 1 ? ' and more' : ''}` : ''}`,
      to: `${base}/tasks`,
    });
  }
  for (const m of p.medicine_changes) {
    out.push({ key: `med-${m.id}`, text: `${m.medication} ${CHANGE_WORDS[m.change_kind] ?? 'changed'}, ${formatDateOnly(m.changed_on)}`, to: `${base}/medications` });
  }
  for (const a of p.appointments_done) {
    out.push({
      key: `seen-${a.id}`,
      text: `Seen: ${a.title}, ${format(new Date(a.starts_at), 'EEE d MMM')}${a.outcome ? '' : '. How it went is not written down yet'}`,
      to: `${base}/appointments?record=${a.id}`,
    });
  }
  for (const a of p.appointments_coming) {
    out.push({
      key: `coming-${a.id}`,
      text: `Coming up: ${a.title}${a.provider_name ? ` with ${a.provider_name}` : ''}, ${format(new Date(a.starts_at), 'EEE d MMM, h:mm a')}`,
      to: `${base}/appointments/${a.id}/ready`,
    });
  }
  if (p.new_questions.length) out.push({ key: 'questions', text: `New ${p.new_questions.length === 1 ? 'question' : 'questions'}: ${p.new_questions.map((q) => q.title).join('; ')}`, to: `${base}/questions` });
  if (p.new_documents.length) out.push({ key: 'docs', text: `New ${p.new_documents.length === 1 ? 'document' : 'documents'}: ${p.new_documents.map((d) => d.label).join('; ')}`, to: `${base}/documents` });
  if (p.care_log_count) out.push({ key: 'log', text: plural(p.care_log_count, 'care log entry', 'care log entries'), to: `${base}/care-log` });
  if (p.message_count) out.push({ key: 'messages', text: plural(p.message_count, 'message', 'messages'), to: `${base}/messages` });
  if (p.changes_by_others.length) {
    out.push({ key: 'others', text: `Changes by ${p.changes_by_others.map((o) => `${o.name}, ${o.count}`).join('; ')}`, to: `${base}/logs` });
  }
  return out;
}

export function CatchUpCard() {
  const [days, setDays] = useState<Days>(() => {
    try {
      const v = Number(window.localStorage.getItem('pc-catch-up-days'));
      return v === 14 || v === 30 ? v : 7;
    } catch {
      return 7;
    }
  });
  const choose = (d: Days) => {
    setDays(d);
    try {
      window.localStorage.setItem('pc-catch-up-days', String(d));
    } catch {
      // Storage blocked: the choice lasts for this visit only.
    }
  };
  const [shown, setShown] = useState(true);
  const { data, isLoading, isError } = useQuery({
    queryKey: ['catch-up', days],
    queryFn: () => api.get<CatchUp>(`/ai/dashboard/catch-up?days=${days}`),
  });

  const people = data?.people ?? [];
  const busy = people.filter((p) => !quiet(p));
  const still = people.filter((p) => quiet(p));

  return (
    <section className="card space-y-3" aria-labelledby="catch-up-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="catch-up-heading" className="text-sm font-semibold text-ink">What changed</h2>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md bg-surface-2 p-0.5" role="group" aria-label="How far back">
            {PERIODS.map((p) => (
              <button
                key={p.days}
                type="button"
                className={`px-2.5 py-1 text-xs rounded transition-colors ${days === p.days ? 'bg-card text-ink font-medium shadow-sm' : 'text-muted hover:text-ink'}`}
                aria-pressed={days === p.days}
                onClick={() => choose(p.days)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <Button size="xs" variant="ghost" onClick={() => setShown((s) => !s)}>{shown ? 'Hide' : 'Show'}</Button>
        </div>
      </div>

      {!shown ? null : isLoading ? (
        <p className="text-xs text-muted">Looking back over the record…</p>
      ) : isError ? (
        <p className="text-sm text-ink">What changed could not be loaded just now. It tries again when this page next opens.</p>
      ) : busy.length === 0 ? (
        <p className="text-sm text-ink">Nothing new for anyone in this time.</p>
      ) : (
        <div className="space-y-3">
          {busy.map((p) => (
            <div key={p.person.id} className={p.worrying ? 'border-l-4 border-l-red-500 pl-3' : 'pl-4'}>
              <div className="flex flex-wrap items-baseline gap-2">
                <Link to={`/app/${p.person.id}`} className={`${CONTACT_LINK} text-sm font-semibold`}>{p.person.name}</Link>
                {p.worrying ? <span className="badge bg-red-50 text-red-700 dark:bg-red-900/10 dark:text-red-300 uppercase">Worth a look</span> : null}
              </div>
              <ul className="mt-1 space-y-0.5">
                {lines(p).map((l) => (
                  <li key={l.key} className="flex items-baseline gap-2 text-sm">
                    <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${l.worry ? 'bg-red-500' : 'bg-border'}`} />
                    <Link to={l.to} className={CONTACT_LINK}>{l.worry ? <span className="sr-only">Worth a look: </span> : null}{l.text}</Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {still.length ? (
            <p className="text-xs text-muted">Nothing new: {still.map((p) => p.person.name).join(', ')}.</p>
          ) : null}
        </div>
      )}
    </section>
  );
}
