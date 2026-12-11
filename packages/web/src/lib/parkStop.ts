import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { browserTimeZone } from './datetime';
import { format } from './dateFormat';
import { refreshContacts } from '../stores/notice';

/**
 * Parking and stopping: "leave it for now" or "we are not doing this any
 * more", for a next step, an appointment, a repeating appointment, a
 * treatment or a medicine. Parked things can come back on a chosen day.
 */

export type ParkStopKind = 'task' | 'appointment' | 'series' | 'treatment' | 'medication';
export type ParkOrStop = 'park' | 'stop';

/** Something open that a decision could be about. */
export interface ParkStopCandidate {
  record_kind: ParkStopKind;
  id: string;
  title: string;
  when: string | null;
  provider_name: string | null;
  coming: number | null;
  related: boolean;
  can_park: boolean;
  owner_only: boolean;
}

/** A decision still standing, made at a visit. */
export interface ParkStopDecision {
  id: string;
  appointment_id: string | null;
  decision: ParkOrStop;
  record_kind: ParkStopKind;
  record_id: string;
  title: string;
  look_again_on: string | null;
  look_again_task_id: string | null;
  reason: string | null;
  decided_at: string;
}

export interface ParkStopItem {
  decision: ParkOrStop;
  record_kind: ParkStopKind;
  record_id: string;
  look_again_on: string | null;
  reason: string | null;
}

export const KIND_LABELS: Record<ParkStopKind, string> = {
  task: 'Next step',
  appointment: 'Appointment',
  series: 'Repeating appointment',
  treatment: 'Treatment',
  medication: 'Medicine',
};

/** The groups shown when picking, in this order. */
export const KIND_GROUPS: Array<{ kind: ParkStopKind; heading: string }> = [
  { kind: 'task', heading: 'Next steps' },
  { kind: 'appointment', heading: 'Appointments' },
  { kind: 'series', heading: 'Repeating appointments' },
  { kind: 'treatment', heading: 'Treatments' },
  { kind: 'medication', heading: 'Medicines' },
];

export const candidateKey = (c: { record_kind: ParkStopKind; id: string }) => `${c.record_kind}:${c.id}`;

/** One line under a candidate's name: when, who with, how many to come. */
export function candidateCaption(c: ParkStopCandidate): string {
  const bits: string[] = [];
  if (c.record_kind === 'task' && c.when) bits.push(`Due ${format(new Date(c.when), 'd MMM yyyy')}`);
  if (c.record_kind === 'appointment') bits.push(c.when ? format(new Date(c.when), 'EEE d MMM yyyy, HH:mm') : 'Not booked yet');
  if (c.record_kind === 'series' && c.when) bits.push(`Next ${format(new Date(c.when), 'd MMM yyyy')}`);
  if (c.record_kind === 'series' && c.coming) bits.push(`${c.coming} still to come`);
  if (c.provider_name) bits.push(c.provider_name);
  return bits.join(', ');
}

/** A date some months from today, as YYYY-MM-DD. */
export function monthsAhead(n: number): string {
  const d = new Date();
  d.setMonth(d.getMonth() + n);
  return format(d, 'yyyy-MM-dd');
}

export const todayText = () => format(new Date(), 'yyyy-MM-dd');

export const LOOK_AGAIN_CHOICES = [
  { months: 1, label: 'In a month' },
  { months: 3, label: 'In 3 months' },
  { months: 6, label: 'In 6 months' },
] as const;

/** The day chosen to look again, in words. */
export const lookAgainWords = (day: string | null) => (day ? format(new Date(`${day}T12:00:00`), 'd MMM yyyy') : null);

export const parkStopKey = (profileId: string, appointmentId: string) => ['park-stop', profileId, appointmentId];

export function useParkStopCandidates(profileId: string, appointmentId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['park-stop-candidates', profileId, appointmentId],
    queryFn: () =>
      api.get<{ candidates: ParkStopCandidate[] }>(`/care-profiles/${profileId}/park-stop/candidates${appointmentId ? `?appointment_id=${appointmentId}` : ''}`),
    enabled,
  });
}

export function useVisitDecisions(profileId: string, appointmentId: string) {
  return useQuery({
    queryKey: parkStopKey(profileId, appointmentId),
    queryFn: () => api.get<{ decisions: ParkStopDecision[] }>(`/care-profiles/${profileId}/park-stop?appointment_id=${appointmentId}`),
  });
}

/** Everything a park, stop or start again can change, read again. */
export function useParkStopRefresh(profileId: string) {
  const queryClient = useQueryClient();
  return () => {
    for (const key of ['park-stop', 'park-stop-candidates', 'appointments', 'tasks', 'reminders', 'calendar', 'calendar-events', 'treatments', 'medications', 'notifications', 'record-extras']) {
      void queryClient.invalidateQueries({ queryKey: [key, profileId] });
    }
    void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    void queryClient.invalidateQueries({ queryKey: ['care-profiles-summary'] });
    void queryClient.invalidateQueries({ queryKey: ['pare-attention'] });
    refreshContacts(queryClient);
  };
}

export const parkStopApi = {
  apply: (profileId: string, appointmentId: string | null, items: ParkStopItem[]) =>
    api.post<{ decisions: Array<{ id: string; title: string }> }>(`/care-profiles/${profileId}/park-stop`, {
      appointment_id: appointmentId,
      items,
      tz: browserTimeZone() ?? null,
    }),
  startAgain: (profileId: string, decisionId: string) => api.post<{ title: string }>(`/care-profiles/${profileId}/park-stop/${decisionId}/start-again`, {}),
  keepParked: (profileId: string, decisionId: string, lookAgainOn: string | null) =>
    api.post<{ title: string }>(`/care-profiles/${profileId}/park-stop/${decisionId}/keep-parked`, { look_again_on: lookAgainOn }),
  stop: (profileId: string, decisionId: string) => api.post<{ title: string }>(`/care-profiles/${profileId}/park-stop/${decisionId}/stop`, {}),
};
