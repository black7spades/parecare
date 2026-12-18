import { startOfDay } from 'date-fns';
import type { StatusWord } from './status';

/** The parts of a task, or a next step, that say where it stands. */
export interface StagedTask {
  completed: boolean;
  next_due_at: string;
  all_day?: boolean;
  in_progress?: boolean;
  in_progress_at?: string | null;
  waiting_since?: string | null;
  waiting_on?: string | null;
}

/** Open and waiting on someone else. */
export const isWaiting = (t: StagedTask): boolean => !t.completed && !!t.in_progress && !!t.waiting_since;

/** Open and being worked on, not waiting. */
export const isWorkingOn = (t: StagedTask): boolean => !t.completed && !!t.in_progress && !t.waiting_since;

/**
 * Late, the same rule the server uses. Any time that day is late only once
 * the day is over. A task being worked on is never late. A waiting task is
 * late once a date passes that was still ahead when the waiting began, like
 * the day the paperwork must be finished by.
 */
export function isLate(t: StagedTask, now = new Date()): boolean {
  if (t.completed) return false;
  const due = new Date(t.next_due_at);
  const past = t.all_day ? due < startOfDay(now) : due < now;
  if (!past || !t.in_progress) return past;
  if (!t.waiting_since) return false;
  const dueEnds = due.getTime() + (t.all_day ? 24 * 3600 * 1000 : 0);
  return dueEnds > new Date(t.waiting_since).getTime();
}

/** In progress or Waiting, for an open task at one of those stages. */
export function stageWord(t: StagedTask): StatusWord | null {
  if (isWaiting(t)) return { label: 'Waiting', tone: 'waiting' };
  if (isWorkingOn(t)) return { label: 'In progress', tone: 'progress' };
  return null;
}
