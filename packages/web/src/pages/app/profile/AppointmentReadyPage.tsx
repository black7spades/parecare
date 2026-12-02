import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { Button } from '../../../components/ui/Button';
import { Input } from '../../../components/ui/Input';
import { SortableTh } from '../../../components/data/SortableTh';
import { useDataView, type DataSort } from '../../../components/data/useDataView';
import { CONTACT_LINK } from '../../../components/ContactStrip';
import { ToneBlockNotice, extractToneBlock, type ToneBlock } from '../../../components/ToneBlockNotice';
import { browserTimeZone, formatDateOnly } from '../../../lib/datetime';
import { format } from '../../../lib/dateFormat';
import { useProfile } from './ProfileLayout';

/**
 * Getting ready for one appointment: what changed since the last visit with
 * the same contact, what to ask and what to bring, on one page that prints.
 * Built on the server from the record as it is now, so it is never out of
 * date and there is nothing to fill in.
 */

interface PrepPack {
  person: { id: string; name: string };
  appointment: {
    id: string;
    title: string;
    starts_at: string;
    status: string;
    provider_name: string | null;
    provider_type: string | null;
    location: string | null;
    preparation: string | null;
    telehealth_link: string | null;
    interpreter_language: string | null;
    bring: Array<{ id: string; label: string }>;
  };
  since: { from: string; to: string; basis: 'last_visit' | 'default'; days: number };
  last_visit: null | {
    id: string;
    title: string;
    starts_at: string;
    outcome: string | null;
    next_steps: Array<{ id: string; title: string; done: boolean; due_at: string | null }>;
  };
  current_medicines: Array<{ id: string; name: string; dose_amount: string | null; dose_unit: string | null; route: string | null; schedule_times: string[]; as_needed: boolean }>;
  medicine_changes: Array<{
    id: string;
    changed_on: string;
    medication: string;
    change_kind: string;
    dose_amount_before: string | null;
    dose_unit_before: string | null;
    dose_amount_after: string | null;
    dose_unit_after: string | null;
    reason: string | null;
  }>;
  doses_not_given: Array<{ medication: string; status: string; count: number }>;
  readings: Array<{ symptom: string; condition: string; count: number; first: number; latest: number; lowest: number; highest: number; first_at: string; latest_at: string }>;
  care_log_counts: Array<{ entry_type: string; count: number }>;
  care_log_notes: Array<{ id: string; occurred_at: string; entry_type: string; title: string | null; body: string }>;
  condition_notes: Array<{ id: string; occurred_at: string; condition: string; title: string | null; body: string }>;
  hospital_stays: Array<{ id: string; hospital: string | null; admitted_on: string; discharged_on: string | null; reason: string | null }>;
  test_results: Array<{
    id: string;
    test_name: string;
    collected_on: string | null;
    reported_on: string | null;
    summary: string | null;
    flagged: Array<{ name: string; value: string | null; unit: string | null; flag: string }>;
    to_discuss: boolean;
  }>;
  questions: Array<{ id: string; text: string }>;
}

const CHANGE_WORDS: Record<string, string> = {
  started: 'Started',
  dose: 'Dose changed',
  times: 'Times changed',
  stopped: 'Stopped',
  restarted: 'Restarted',
  other: 'Changed',
};

const DOSE_WORDS: Record<string, string> = {
  refused: 'Refused',
  omitted: 'Left out',
  held: 'Held back',
  not_in_stock: 'Not in stock',
};

const LOG_WORDS: Record<string, string> = {
  visit: 'Visit',
  medication: 'Medicine note',
  medical_appointment: 'Appointment note',
  phone_call: 'Phone call',
  decision_made: 'Decision',
  concern_raised: 'Concern',
  observation: 'Observation',
  handover: 'Handover',
};

const when = (iso: string) => format(new Date(iso), 'EEE d MMM yyyy, h:mm a');
const text = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').localeCompare(b ?? '');
const num = (a: number, b: number) => a - b;

interface Column<T> {
  key: string;
  label: string;
  compare: (a: T, b: T) => number;
  cell: (row: T) => ReactNode;
}

/** A small sortable table: every column sorts, and it fits any screen. */
function PrepTable<T>({ rows, columns, getId, defaultSort }: { rows: T[]; columns: Column<T>[]; getId: (r: T) => string; defaultSort?: string }) {
  const sorts: DataSort<T>[] = columns.map((c) => ({ key: c.key, label: c.label, compare: c.compare }));
  if (defaultSort) {
    const i = sorts.findIndex((s) => s.key === defaultSort);
    if (i > 0) sorts.unshift(...sorts.splice(i, 1));
    // A date column given as the default reads newest first.
    if (i >= 0) sorts[0] = { ...sorts[0], defaultDir: 'desc' };
  }
  const dv = useDataView({ rows, getId, sorts, defaultPageSize: 100 });
  return (
    <div className="fit-table rounded-md border border-border">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted border-b border-border">
            {columns.map((c) => (
              <SortableTh key={c.key} label={c.label} sortKey={c.key} activeKey={dv.sortKey} dir={dv.sortDir} onToggle={dv.toggleSort} />
            ))}
          </tr>
        </thead>
        <tbody>
          {dv.view.map((r) => (
            <tr key={getId(r)} className="border-b border-border last:border-0 align-top">
              {columns.map((c) => (
                <td key={c.key} className="px-3 py-2 text-ink">{c.cell(r)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card space-y-3 break-inside-avoid">
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

export function AppointmentReadyPage() {
  const { appointmentId = '' } = useParams();
  const { profile, canEdit, careName } = useProfile();
  const queryClient = useQueryClient();
  const tz = browserTimeZone();
  const key = ['appointment-prep', profile.id, appointmentId];
  const { data, isLoading, isError } = useQuery({
    queryKey: key,
    queryFn: () => api.get<{ pack: PrepPack }>(`/care-profiles/${profile.id}/appointments/${appointmentId}/prep${tz ? `?tz=${encodeURIComponent(tz)}` : ''}`),
  });
  const [question, setQuestion] = useState('');
  // A failed save always says why: the tone check's reason and rewrite, or
  // the server's own sentence, never a guess about the connection.
  const [toneBlock, setToneBlock] = useState<ToneBlock | null>(null);
  const [saveError, setSaveError] = useState('');
  const addQuestion = useMutation({
    mutationFn: () => api.post(`/care-profiles/${profile.id}/questions`, { title: question.trim(), appointment_id: appointmentId, no_infer: true }),
    onMutate: () => {
      setToneBlock(null);
      setSaveError('');
    },
    onError: (err) => {
      const block = extractToneBlock(err);
      if (block) setToneBlock(block);
      else setSaveError(err instanceof Error && err.message ? err.message : 'The question was not saved. Add it again in a moment.');
    },
    onSuccess: () => {
      setQuestion('');
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: ['questions', profile.id] });
    },
  });

  const back = (
    <Link to={`/app/${profile.id}/appointments?record=${appointmentId}`} className={`${CONTACT_LINK} text-sm`}>
      Back to the appointment
    </Link>
  );

  if (isLoading) return <p className="text-sm text-muted">Putting the notes together…</p>;
  if (isError || !data) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-ink">This appointment could not be found. It may have been deleted, or moved to someone else.</p>
        {back}
      </div>
    );
  }

  const p = data.pack;
  const a = p.appointment;
  const withWho = a.provider_name ?? 'this contact';
  const sinceLine =
    p.since.basis === 'last_visit' && p.last_visit
      ? `Everything since the last visit with ${withWho} on ${formatDateOnly(p.since.from)}.`
      : `Everything from the last ${p.since.days} days. There is no earlier visit with ${withWho} on record.`;
  const nothingNew =
    p.medicine_changes.length === 0 &&
    p.doses_not_given.length === 0 &&
    p.readings.length === 0 &&
    p.hospital_stays.length === 0 &&
    p.test_results.length === 0 &&
    p.care_log_notes.length === 0 &&
    p.condition_notes.length === 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {back}
        <Button onClick={() => window.print()}>Print</Button>
      </div>

      <div className="print-sheet space-y-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-ink">Getting ready: {a.title}</h1>
          <p className="text-sm text-ink">
            {p.person.name}, {when(a.starts_at)}
            {a.provider_name ? `, with ${a.provider_name}` : ''}
          </p>
          {a.location ? <p className="text-xs text-muted">{a.location}</p> : null}
          <p className="text-xs text-muted">{sinceLine}</p>
        </div>

        <Section title={`Questions to ask: ${p.questions.length}`}>
          {p.questions.length ? (
            <ul className="list-disc pl-5 text-sm text-ink space-y-1">
              {p.questions.map((q) => <li key={q.id}>{q.text}</li>)}
            </ul>
          ) : (
            <p className="text-sm text-muted">No questions written down yet.</p>
          )}
          {canEdit ? (
            <form
              className="flex flex-wrap items-end gap-2 print:hidden"
              onSubmit={(e) => {
                e.preventDefault();
                if (question.trim()) addQuestion.mutate();
              }}
            >
              <div className="flex-1 min-w-[12rem]">
                <Input label="Add a question for this visit" value={question} onChange={(e) => { setQuestion(e.target.value); if (toneBlock) setToneBlock(null); if (saveError) setSaveError(''); }} maxLength={255} />
              </div>
              <Button type="submit" variant="secondary" size="sm" disabled={!question.trim() || addQuestion.isPending}>Add question</Button>
            </form>
          ) : null}
          {toneBlock ? (
            <div className="print:hidden">
              <ToneBlockNotice
                careName={careName}
                block={toneBlock}
                onUseRewrite={(rewrite) => { setQuestion(rewrite.slice(0, 255)); setToneBlock(null); }}
                onDismiss={() => setToneBlock(null)}
              />
            </div>
          ) : null}
          {saveError ? <p className="text-xs text-red-700 dark:text-red-300 print:hidden" role="alert">{saveError}</p> : null}
        </Section>

        {a.preparation || a.bring.length || a.interpreter_language ? (
          <Section title="Before you go">
            {a.preparation ? <p className="text-sm text-ink whitespace-pre-line">{a.preparation}</p> : null}
            {a.bring.length ? (
              <div>
                <p className="text-xs text-muted">Bring</p>
                <ul className="list-disc pl-5 text-sm text-ink">
                  {a.bring.map((b) => <li key={b.id}>{b.label}</li>)}
                </ul>
              </div>
            ) : null}
            {a.interpreter_language ? <p className="text-sm text-ink">Interpreter booked for {a.interpreter_language}.</p> : null}
          </Section>
        ) : null}

        {p.last_visit ? (
          <Section title={`Last visit, ${formatDateOnly(p.last_visit.starts_at.slice(0, 10))}`}>
            <p className="text-sm text-ink">{p.last_visit.outcome ?? 'Nothing was written down about how it went.'}</p>
            {p.last_visit.next_steps.length ? (
              <PrepTable
                rows={p.last_visit.next_steps}
                getId={(s) => s.id}
                columns={[
                  { key: 'step', label: 'Next step', compare: (x, y) => text(x.title, y.title), cell: (s) => s.title },
                  { key: 'done', label: 'Done', compare: (x, y) => Number(x.done) - Number(y.done), cell: (s) => (s.done ? 'Yes' : <span className="font-medium text-red-700 dark:text-red-300">Not yet</span>) },
                  { key: 'due', label: 'Due', compare: (x, y) => text(x.due_at, y.due_at), cell: (s) => (s.due_at ? formatDateOnly(s.due_at.slice(0, 10)) : '') },
                ]}
              />
            ) : null}
          </Section>
        ) : null}

        {nothingNew ? (
          <Section title="What changed">
            <p className="text-sm text-ink">Nothing new was recorded in this time. The medicines list below is what {p.person.name} takes now.</p>
          </Section>
        ) : null}

        {p.medicine_changes.length ? (
          <Section title={`Medicine changes: ${p.medicine_changes.length}`}>
            <PrepTable
              rows={p.medicine_changes}
              getId={(c) => c.id}
              defaultSort="on"
              columns={[
                { key: 'on', label: 'Date', compare: (x, y) => text(x.changed_on, y.changed_on), cell: (c) => formatDateOnly(c.changed_on) },
                { key: 'med', label: 'Medicine', compare: (x, y) => text(x.medication, y.medication), cell: (c) => c.medication },
                { key: 'kind', label: 'Change', compare: (x, y) => text(CHANGE_WORDS[x.change_kind], CHANGE_WORDS[y.change_kind]), cell: (c) => CHANGE_WORDS[c.change_kind] ?? 'Changed' },
                { key: 'before', label: 'Dose before', compare: (x, y) => text(x.dose_amount_before, y.dose_amount_before), cell: (c) => c.dose_amount_before ?? '' },
                { key: 'unit_before', label: 'Measure before', compare: (x, y) => text(x.dose_unit_before, y.dose_unit_before), cell: (c) => c.dose_unit_before ?? '' },
                { key: 'after', label: 'Dose after', compare: (x, y) => text(x.dose_amount_after, y.dose_amount_after), cell: (c) => c.dose_amount_after ?? '' },
                { key: 'unit_after', label: 'Measure after', compare: (x, y) => text(x.dose_unit_after, y.dose_unit_after), cell: (c) => c.dose_unit_after ?? '' },
                { key: 'why', label: 'Why', compare: (x, y) => text(x.reason, y.reason), cell: (c) => c.reason ?? '' },
              ]}
            />
          </Section>
        ) : null}

        {p.doses_not_given.length ? (
          <Section title="Doses not given">
            <PrepTable
              rows={p.doses_not_given}
              getId={(d) => `${d.medication}:${d.status}`}
              columns={[
                { key: 'med', label: 'Medicine', compare: (x, y) => text(x.medication, y.medication), cell: (d) => d.medication },
                { key: 'what', label: 'What happened', compare: (x, y) => text(x.status, y.status), cell: (d) => DOSE_WORDS[d.status] ?? d.status.replace(/_/g, ' ') },
                { key: 'times', label: 'Times', compare: (x, y) => num(x.count, y.count), cell: (d) => d.count },
              ]}
            />
          </Section>
        ) : null}

        {p.readings.length ? (
          <Section title="Symptom readings, out of 10">
            <PrepTable
              rows={p.readings}
              getId={(r) => `${r.condition}:${r.symptom}`}
              columns={[
                { key: 'symptom', label: 'Symptom', compare: (x, y) => text(x.symptom, y.symptom), cell: (r) => r.symptom },
                { key: 'condition', label: 'Condition', compare: (x, y) => text(x.condition, y.condition), cell: (r) => r.condition },
                { key: 'count', label: 'Readings', compare: (x, y) => num(x.count, y.count), cell: (r) => r.count },
                { key: 'first', label: 'First', compare: (x, y) => num(x.first, y.first), cell: (r) => r.first },
                { key: 'latest', label: 'Latest', compare: (x, y) => num(x.latest, y.latest), cell: (r) => r.latest },
                { key: 'lowest', label: 'Lowest', compare: (x, y) => num(x.lowest, y.lowest), cell: (r) => r.lowest },
                { key: 'highest', label: 'Highest', compare: (x, y) => num(x.highest, y.highest), cell: (r) => r.highest },
              ]}
            />
          </Section>
        ) : null}

        {p.hospital_stays.length ? (
          <Section title="Hospital stays">
            <PrepTable
              rows={p.hospital_stays}
              getId={(s) => s.id}
              columns={[
                { key: 'hospital', label: 'Hospital', compare: (x, y) => text(x.hospital, y.hospital), cell: (s) => s.hospital ?? '' },
                { key: 'in', label: 'Went in', compare: (x, y) => text(x.admitted_on, y.admitted_on), cell: (s) => formatDateOnly(s.admitted_on) },
                { key: 'out', label: 'Came home', compare: (x, y) => text(x.discharged_on, y.discharged_on), cell: (s) => (s.discharged_on ? formatDateOnly(s.discharged_on) : 'Still there') },
                { key: 'why', label: 'Why', compare: (x, y) => text(x.reason, y.reason), cell: (s) => s.reason ?? '' },
              ]}
            />
          </Section>
        ) : null}

        {p.test_results.length ? (
          <Section title="Test results">
            <PrepTable
              rows={p.test_results}
              getId={(r) => r.id}
              columns={[
                { key: 'test', label: 'Test', compare: (x, y) => text(x.test_name, y.test_name), cell: (r) => r.test_name },
                { key: 'taken', label: 'Taken on', compare: (x, y) => text(x.collected_on, y.collected_on), cell: (r) => formatDateOnly(r.collected_on) },
                {
                  key: 'flagged',
                  label: 'Outside the normal range',
                  compare: (x, y) => num(x.flagged.length, y.flagged.length),
                  cell: (r) => (r.flagged.length ? r.flagged.map((f) => `${f.name} ${f.flag}`).join(', ') : 'None'),
                },
                { key: 'discuss', label: 'To talk about at this visit', compare: (x, y) => Number(x.to_discuss) - Number(y.to_discuss), cell: (r) => (r.to_discuss ? 'Yes' : '') },
              ]}
            />
          </Section>
        ) : null}

        {p.care_log_notes.length || p.condition_notes.length ? (
          <Section title="Concerns and notes">
            <PrepTable
              rows={[
                ...p.care_log_notes.map((n) => ({ id: n.id, at: n.occurred_at, kind: LOG_WORDS[n.entry_type] ?? 'Note', about: '', note: [n.title, n.body].filter(Boolean).join(': ') })),
                ...p.condition_notes.map((n) => ({ id: n.id, at: n.occurred_at, kind: 'Condition note', about: n.condition, note: [n.title, n.body].filter(Boolean).join(': ') })),
              ]}
              getId={(n) => n.id}
              defaultSort="at"
              columns={[
                { key: 'at', label: 'When', compare: (x, y) => text(x.at, y.at), cell: (n) => when(n.at) },
                { key: 'kind', label: 'Kind', compare: (x, y) => text(x.kind, y.kind), cell: (n) => n.kind },
                { key: 'about', label: 'Condition', compare: (x, y) => text(x.about, y.about), cell: (n) => n.about },
                { key: 'note', label: 'Note', compare: (x, y) => text(x.note, y.note), cell: (n) => n.note },
              ]}
            />
          </Section>
        ) : null}

        <Section title={`Medicines now: ${p.current_medicines.length}`}>
          {p.current_medicines.length ? (
            <PrepTable
              rows={p.current_medicines}
              getId={(m) => m.id}
              columns={[
                { key: 'name', label: 'Medicine', compare: (x, y) => text(x.name, y.name), cell: (m) => m.name },
                { key: 'dose', label: 'Dose', compare: (x, y) => text(x.dose_amount, y.dose_amount), cell: (m) => m.dose_amount ?? '' },
                { key: 'measure', label: 'Measure', compare: (x, y) => text(x.dose_unit, y.dose_unit), cell: (m) => m.dose_unit ?? '' },
                { key: 'route', label: 'Route', compare: (x, y) => text(x.route, y.route), cell: (m) => m.route ?? '' },
                {
                  key: 'times',
                  label: 'When',
                  compare: (x, y) => text(x.as_needed ? 'zz' : x.schedule_times.join(','), y.as_needed ? 'zz' : y.schedule_times.join(',')),
                  cell: (m) => (m.as_needed ? 'As needed' : m.schedule_times.join(', ')),
                },
              ]}
            />
          ) : (
            <p className="text-sm text-muted">No medicines on the list.</p>
          )}
        </Section>

        {p.care_log_counts.length ? (
          <p className="text-xs text-muted">
            Care log in this time: {p.care_log_counts.map((c) => `${(LOG_WORDS[c.entry_type] ?? 'Note').toLowerCase()}s ${c.count}`).join(', ')}.
          </p>
        ) : null}
      </div>
    </div>
  );
}
