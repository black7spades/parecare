import { Link } from 'react-router-dom';
import { format } from '../lib/dateFormat';
import { formatDateOnly } from '../lib/datetime';
import { CONTACT_LINK } from './ContactStrip';
import type { CareSoFar, CareStay, CareTest } from '../lib/care';

/**
 * Care so far for one illness, as Current health shows it: a one-line
 * caption of what has been done, the things still being arranged with the
 * step that finishes each, and the tests and hospital visits behind it.
 * Built from the same picture the Pare summary and the health alerts read,
 * so all three always agree.
 */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const stayDays = (s: CareStay): string => {
  const inOn = formatDateOnly(s.admitted_on, 'd MMM');
  if (!s.discharged_on) return `in hospital since ${inOn}`;
  if (s.discharged_on === s.admitted_on) return inOn;
  return `${inOn} to ${formatDateOnly(s.discharged_on, 'd MMM')}`;
};

/** The parts of the caption line, each a plain phrase. */
export function careLineParts(care: CareSoFar | null | undefined): string[] {
  if (!care) return [];
  const parts: string[] = [];
  if (care.visits_done.length) parts.push(plural(care.visits_done.length, 'visit', 'visits'));
  const next = care.visits_ahead[0];
  if (next?.starts_at) parts.push(`next visit ${format(new Date(next.starts_at), 'd MMM')}`);
  if (care.tests.length) {
    const waiting = care.tests.filter((t) => !t.reported_on && !t.doctor_view).length;
    const followUp = care.tests.filter((t) => t.doctor_view === 'follow_up').length;
    parts.push(
      [
        plural(care.tests.length, 'test', 'tests'),
        waiting ? `${waiting} ${waiting === 1 ? 'result' : 'results'} to come` : null,
        followUp ? `${followUp} to follow up` : null,
      ]
        .filter(Boolean)
        .join(', ')
    );
  }
  const emergency = care.stays.filter((s) => s.visit_kind === 'emergency');
  const other = care.stays.filter((s) => s.visit_kind !== 'emergency');
  if (emergency.length === 1) parts.push(`emergency visit ${stayDays(emergency[0]!)}`);
  else if (emergency.length > 1) parts.push(plural(emergency.length, 'emergency visit', 'emergency visits'));
  if (other.length === 1) parts.push(other[0]!.discharged_on ? `hospital ${stayDays(other[0]!)}` : stayDays(other[0]!));
  else if (other.length > 1) parts.push(plural(other.length, 'hospital stay', 'hospital stays'));
  if (care.waits.length) parts.push(`${care.waits.length} being arranged`);
  return parts;
}

/** The caption under an illness's name. Nothing at all when no care is recorded. */
export function CareLine({ care }: { care: CareSoFar | null | undefined }) {
  const parts = careLineParts(care);
  if (parts.length === 0) return null;
  return <p className="text-xs text-muted">Care so far: {parts.join(' · ')}</p>;
}

/**
 * What is still being arranged, each with the step that finishes it: book
 * the appointment that has no date yet, or open the task.
 */
export function WaitingOn({ profileId, care }: { profileId: string; care: CareSoFar | null | undefined }) {
  const waits = care?.waits ?? [];
  if (waits.length === 0) return null;
  return (
    <div>
      <h4 className="text-xs font-semibold text-ink uppercase tracking-wide mb-1">Being arranged</h4>
      <ul className="space-y-1">
        {waits.map((w) => (
          <li key={`${w.source}-${w.id}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
            <span className="text-ink">{w.title}</span>
            {w.provider_name ? <span className="text-xs text-muted">with {w.provider_name}</span> : null}
            {w.kind ? <span className="text-xs text-muted">{w.kind}</span> : null}
            <span className="text-xs text-muted">open since {format(new Date(w.since), 'd MMM')}</span>
            {w.source === 'appointment' ? (
              <Link to={`/app/${profileId}/appointments?book=${w.id}`} className={`${CONTACT_LINK} text-xs`}>Book it</Link>
            ) : (
              <Link to={`/app/${profileId}/tasks?record=${w.id}`} className={`${CONTACT_LINK} text-xs`}>Open task</Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const testState = (t: CareTest): string =>
  t.doctor_view === 'normal'
    ? 'Doctor says normal'
    : t.doctor_view === 'follow_up'
      ? 'Doctor wants to follow up'
      : t.doctor_view === 'not_seen'
        ? 'Doctor has not seen it yet'
        : t.reported_on
          ? 'Result back'
          : 'Result to come';

/** The tests done for this illness, newest first. */
export function TestsForThis({ profileId, care }: { profileId: string; care: CareSoFar | null | undefined }) {
  const tests = [...(care?.tests ?? [])].reverse();
  return (
    <div className="border-t border-border pt-3">
      <h4 className="text-xs font-semibold text-ink uppercase tracking-wide mb-2">
        Tests for this
        <span className="font-normal text-muted ml-1 normal-case">What was tested and what it showed, also in Test results</span>
      </h4>
      {tests.length === 0 ? (
        <p className="text-xs text-muted">
          None recorded for this yet.{' '}
          <Link to={`/app/${profileId}/test-results`} className={CONTACT_LINK}>Add a result</Link> and choose this illness to tie it here.
        </p>
      ) : (
        <ul className="space-y-1">
          {tests.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
              <Link to={`/app/${profileId}/test-results?record=${t.id}`} className="text-ink font-medium hover:underline">{t.test_name}</Link>
              {t.collected_on ? <span className="text-xs text-muted">{formatDateOnly(t.collected_on, 'd MMM yyyy')}</span> : null}
              <span className="text-xs text-muted">{testState(t)}</span>
              {t.summary ? <span className="text-xs text-ink">{t.summary}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Hospital and emergency visits for this illness, newest first. */
export function StaysForThis({ profileId, care }: { profileId: string; care: CareSoFar | null | undefined }) {
  const stays = [...(care?.stays ?? [])].reverse();
  if (stays.length === 0) return null;
  return (
    <div className="border-t border-border pt-3">
      <h4 className="text-xs font-semibold text-ink uppercase tracking-wide mb-2">
        Hospital and emergency visits
        <span className="font-normal text-muted ml-1 normal-case">Also in Where they live</span>
      </h4>
      <ul className="space-y-1">
        {stays.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
            <span className="text-ink font-medium">
              {s.visit_kind === 'emergency' ? 'Emergency department' : s.visit_kind === 'admitted' ? 'Admitted to a ward' : 'Hospital'}
            </span>
            {s.hospital ? <span className="text-xs text-muted">{s.hospital}</span> : null}
            <span className="text-xs text-muted">
              {s.discharged_on && s.discharged_on === s.admitted_on
                ? `${formatDateOnly(s.admitted_on, 'd MMM yyyy')}, home the same day`
                : stayDays(s)}
            </span>
            {s.reason ? <span className="text-xs text-ink">{s.reason}</span> : null}
            {!s.filed ? (
              <Link to={`/app/${profileId}/where-they-live`} className={`${CONTACT_LINK} text-xs`}>Say what it was for</Link>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
