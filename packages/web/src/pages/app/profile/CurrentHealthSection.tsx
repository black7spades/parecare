import { useState } from 'react';
import { voiceFor, type Voice } from '../../../lib/voice';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { Button } from '../../../components/ui/Button';
import { ConditionModal } from '../../../components/QuickAddModals';
import {
  CONDITION_CATEGORIES,
  conditionCategoryLabel,
  conditionStatusLabel,
  type MedicalCondition,
} from '../../../lib/care';
import { SymptomsSection } from './ConditionSymptoms';
import { ConditionTracking } from './ConditionTracking';
import { formatDateOnly } from '../../../lib/datetime';
import { CONTACT_LINK } from '../../../components/ContactStrip';
import { CareLine, WaitingOn } from '../../../components/CareSoFar';

/** The passing-health kinds offered when recording from this card. */
const CURRENT_HEALTH_CATEGORIES = CONDITION_CATEGORIES.filter((c) =>
  ['illness', 'injury', 'post_operative', 'recovery', 'chronic_flare', 'acute_illness'].includes(c.value)
);

/**
 * A condition that belongs in Current Health: something the person is going
 * through right now (an illness, an injury, a recovery), not a permanent or
 * long-term condition. Mirrors the server-side classification in
 * services/healthAlerts.ts.
 */
const TEMPORARY_CATEGORIES = new Set(['illness', 'injury', 'post_operative', 'recovery', 'chronic_flare', 'acute_illness']);

export function isCurrentHealthCondition(c: MedicalCondition): boolean {
  if (c.status === 'resolved' || c.resolved_on) return false;
  if (c.is_permanent) return false;
  if (c.category === 'neurotype' || c.category === 'disability') return false;
  if (c.category && TEMPORARY_CATEGORIES.has(c.category)) return true;
  if (c.is_temporary) return true;
  if (c.condition_type === 'acute') return true;
  if (c.expected_duration === 'self_limiting' || c.expected_duration === 'short_term') return true;
  return false;
}

const STATUS_DOT: Record<string, string> = {
  active: 'bg-red-500',
  improving: 'bg-blue-500',
  managed: 'bg-amber-500',
};

/**
 * What the person is going through right now: every unresolved illness,
 * injury or recovery from Conditions, each with its symptom sliders so a
 * change can be logged on the spot. Every slider move is kept as a dated
 * reading against that specific illness, which is what drives the GP
 * alert banners.
 */
export function CurrentHealthSection({
  profileId,
  canEdit,
  careName,
  voice,
}: {
  profileId: string;
  canEdit: boolean;
  careName: string;
  voice?: Voice;
}) {
  voice = voice ?? voiceFor(careName, false);
  const [adding, setAdding] = useState(false);
  // Which condition has its tracking thread open. Collapsed by default so the
  // card stays a glance, and opens into the full history on demand.
  const [openTracking, setOpenTracking] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['conditions', profileId] });
  };
  const { data } = useQuery({
    queryKey: ['conditions', profileId],
    queryFn: () => api.get<{ conditions: MedicalCondition[] }>(`/care-profiles/${profileId}/conditions`),
  });
  const current = (data?.conditions ?? [])
    .filter(isCurrentHealthCondition)
    .sort((a, b) => (b.started_on ?? '').localeCompare(a.started_on ?? '') || a.name.localeCompare(b.name));

  const addModal = (
    <ConditionModal
      profileId={profileId}
      open={adding}
      onClose={() => setAdding(false)}
      title="Add illness or injury"
      defaultCategory="illness"
      categories={CURRENT_HEALTH_CATEGORIES}
    />
  );

  if (current.length === 0) {
    return (
      <div className="flex items-center gap-2 flex-wrap">
        <p className="text-sm text-muted">
          Nothing going on right now. When {voice.subject} {voice.isSelf ? 'have' : 'has'} an illness or injury, record it and it will show
          here with its symptoms.
        </p>
        {canEdit ? (
          <>
            <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
              Add illness or injury
            </Button>
            {addModal}
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted">
          Illnesses and injuries {voice.subject} {voice.isSelf ? 'are' : 'is'} going through right now. Slide a symptom to log how it is
          today; every change is kept as a dated reading for that illness.
        </p>
        <span className="flex items-center gap-2 whitespace-nowrap">
          {canEdit ? (
            <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
              Add illness or injury
            </Button>
          ) : null}
          <Link to="conditions" className={`${CONTACT_LINK} text-xs`}>
            Manage conditions
          </Link>
        </span>
      </div>
      {addModal}
      {current.map((c) => (
        <div key={c.id} className="rounded-md border border-border p-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`w-2 h-2 rounded-full shrink-0 ${STATUS_DOT[c.status] ?? 'bg-surface-2'}`} />
            <span className="text-sm font-medium text-ink">{c.name}</span>
            {c.category ? <span className="text-xs text-muted">{conditionCategoryLabel(c.category)}</span> : null}
            <span className="text-xs text-muted">{conditionStatusLabel(c.status)}</span>
            {c.started_on ? (
              <span className="text-xs text-muted">since {formatDateOnly(c.started_on, 'd MMM yyyy')}</span>
            ) : null}
            {c.related_condition ? <span className="text-xs text-muted">part of {c.related_condition.name}</span> : null}
            {c.is_contagious ? (
              <span className="text-xs text-red-600 dark:text-red-400 font-medium">Contagious</span>
            ) : null}
            {c.region ? <span className="text-xs text-muted">{c.region}</span> : null}
          </div>
          {/* What has been done and what is being arranged, before the symptoms. */}
          <div className="mt-1">
            <CareLine care={c.care} />
          </div>
          {(c.care?.waits.length ?? 0) > 0 ? (
            <div className="mt-2">
              <WaitingOn profileId={profileId} care={c.care} />
            </div>
          ) : null}
          <div className="mt-3">
            <SymptomsSection profileId={profileId} conditionId={c.id} canEdit={canEdit} showIntro={false} />
          </div>

          <div className="mt-3 flex items-center gap-2 flex-wrap">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setOpenTracking(openTracking === c.id ? null : c.id)}
            >
              {openTracking === c.id ? 'Hide tracking' : 'Track this'}
            </Button>
            <span className="text-xs text-muted">
              {[
                `${c.log_entries?.length ?? 0} logged`,
                (c.appointments?.length ?? 0) > 0
                  ? `${c.appointments!.length} appointment${c.appointments!.length === 1 ? '' : 's'}`
                  : null,
                (c.care?.tests.length ?? 0) > 0
                  ? `${c.care!.tests.length} test${c.care!.tests.length === 1 ? '' : 's'}`
                  : null,
                (c.care?.stays.length ?? 0) > 0
                  ? `${c.care!.stays.length} hospital or emergency visit${c.care!.stays.length === 1 ? '' : 's'}`
                  : null,
                (c.documents?.length ?? 0) > 0
                  ? `${c.documents!.length} document${c.documents!.length === 1 ? '' : 's'}`
                  : null,
              ]
                .filter(Boolean)
                .join(', ')}
            </span>
          </div>

          {openTracking === c.id ? (
            <div className="mt-3 space-y-3">
              <ConditionTracking profileId={profileId} condition={c} canEdit={canEdit} onChanged={refresh} />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
