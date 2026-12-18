/**
 * One colour for each state a record can be in, the same on every page.
 * The colour always comes with a word, never on its own.
 *
 * - open: grey, waiting to be done or still to come
 * - progress: blue, being worked on or going on now
 * - waiting: teal, done for now and waiting on someone else
 * - parked: amber, put aside for now
 * - overdue: red, late or missed
 * - done: green, finished
 * - stopped: violet, not going ahead
 */
export type StatusTone = 'open' | 'progress' | 'waiting' | 'parked' | 'overdue' | 'done' | 'stopped';

/** A soft pill: the state's colour, light in the light theme and deep in the dark one. */
export const TONE_PILL: Record<StatusTone, string> = {
  open: 'bg-neutral-200 text-neutral-800 dark:bg-neutral-700 dark:text-neutral-100',
  progress: 'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-100',
  waiting: 'bg-teal-100 text-teal-800 dark:bg-teal-900/50 dark:text-teal-100',
  parked: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-100',
  overdue: 'bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-100',
  done: 'bg-green-100 text-green-800 dark:bg-green-900/50 dark:text-green-100',
  stopped: 'bg-violet-100 text-violet-800 dark:bg-violet-900/50 dark:text-violet-100',
};

/** A button that moves a record into a state, at rest: tinted in that state's colour. */
export const TONE_BUTTON: Record<StatusTone, string> = {
  open: 'bg-neutral-200 text-neutral-800 hover:bg-neutral-300 dark:bg-neutral-700 dark:text-neutral-100 dark:hover:bg-neutral-600',
  progress: 'bg-blue-100 text-blue-800 hover:bg-blue-200 dark:bg-blue-800/80 dark:text-blue-50 dark:hover:bg-blue-700',
  waiting: 'bg-teal-100 text-teal-800 hover:bg-teal-200 dark:bg-teal-800/80 dark:text-teal-50 dark:hover:bg-teal-700',
  parked: 'bg-amber-100 text-amber-800 hover:bg-amber-200 dark:bg-amber-800/80 dark:text-amber-50 dark:hover:bg-amber-700',
  overdue: 'bg-red-100 text-red-700 hover:bg-red-200 dark:bg-red-800/80 dark:text-red-50 dark:hover:bg-red-700',
  done: 'bg-green-100 text-green-800 hover:bg-green-200 dark:bg-green-800/80 dark:text-green-50 dark:hover:bg-green-700',
  stopped: 'bg-violet-100 text-violet-800 hover:bg-violet-200 dark:bg-violet-800/80 dark:text-violet-50 dark:hover:bg-violet-700',
};

/** The same button when the record is in that state now: filled solid. */
export const TONE_BUTTON_ON: Record<StatusTone, string> = {
  open: 'bg-neutral-600 text-white hover:bg-neutral-700',
  progress: 'bg-blue-600 text-white hover:bg-blue-700',
  waiting: 'bg-teal-600 text-white hover:bg-teal-700',
  parked: 'bg-amber-500 text-amber-950 hover:bg-amber-600',
  overdue: 'bg-red-600 text-white hover:bg-red-700',
  done: 'bg-green-600 text-white hover:bg-green-700',
  stopped: 'bg-violet-600 text-white hover:bg-violet-700',
};

export interface StatusWord {
  label: string;
  tone: StatusTone;
}

/** An appointment's status, in its colour. */
export const appointmentStatus = (status: string): StatusWord => {
  switch (status) {
    case 'completed':
      return { label: 'Completed', tone: 'done' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'stopped' };
    case 'missed':
      return { label: 'Missed', tone: 'overdue' };
    case 'to_book':
      return { label: 'Not booked yet', tone: 'open' };
    default:
      return { label: 'Scheduled', tone: 'open' };
  }
};

/** A treatment's status, in its colour. */
export const treatmentStatus = (status: string | null | undefined, active: boolean): StatusWord => {
  switch (status) {
    case 'paused':
      return { label: 'Parked for now', tone: 'parked' };
    case 'completed':
      return { label: 'Completed', tone: 'done' };
    case 'discontinued':
      return { label: 'Stopped', tone: 'stopped' };
    case 'active':
      return { label: 'Active', tone: 'progress' };
    default:
      return active ? { label: 'Active', tone: 'progress' } : { label: 'Stopped', tone: 'stopped' };
  }
};

/** A medicine is being taken, or has been stopped. */
export const medicationStatus = (active: boolean): StatusWord =>
  active ? { label: 'Active', tone: 'progress' } : { label: 'Stopped', tone: 'stopped' };
