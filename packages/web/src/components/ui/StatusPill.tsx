import { TONE_PILL, type StatusTone } from '../../lib/status';

/**
 * A record's state as a coloured word: Open, In progress, Parked, Overdue,
 * Done or Stopped. Every page shows state with this one pill, so each colour
 * means the same thing everywhere. See STYLE_GUIDE.md, Status colours.
 */
export function StatusPill({ tone, children, className = '' }: { tone: StatusTone; children: React.ReactNode; className?: string }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${TONE_PILL[tone]} ${className}`}>
      {children}
    </span>
  );
}
