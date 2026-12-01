import { useEffect, useRef, useState } from 'react';
import { CONTACT_LINK } from '../ContactStrip';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { format } from '../../lib/dateFormat';
import { api } from '../../api/client';
import { browserTimeZone } from '../../lib/datetime';
import { DOSE_ENTITY, doseActivityWords } from '../../lib/care';

/**
 * The notification bell. Counts everything new across every care profile
 * this account can see — one notification per new thing in any section —
 * and clicking a notification marks it read and goes to the page where the
 * new thing lives.
 */

interface NotificationItem {
  key: string;
  kind: 'activity' | 'supply_low' | 'supply_out' | 'dose_overdue' | 'dose_not_given' | 'care_plan_ready' | 'outcome_due' | 'visit_ready';
  record_id?: string | null;
  profile_id: string;
  profile_name: string;
  actor_name: string | null;
  action: 'created' | 'updated' | 'deleted' | null;
  entity_type: string | null;
  summary: string | null;
  medication_name: string | null;
  missed_count: number | null;
  urgent: boolean;
  created_at: string;
  read: boolean;
  /** Supply alerts: who to call, the next thing to do, and about how many days are left. */
  contact?: { name: string; phone: string | null } | null;
  next_action?: { kind: string; label: string; href: string | null } | null;
  /** A dose found not in stock: the alert says who to call. */
  not_in_stock?: boolean;
  days_left?: number | null;
}

/** "Terry White Chemmart Box Hill, 03 9890 1234." after a supply alert. */
const whoLine = (item: { contact?: { name: string; phone: string | null } | null }) =>
  item.contact ? ` ${[item.contact.name, item.contact.phone].filter(Boolean).join(', ')}.` : '';

/** Where each kind of record lives, and what to call it in a sentence. */
const ENTITY_TARGETS: Record<string, { page: string; noun: string }> = {
  circle: { page: 'circle', noun: 'a care circle member' },
  log: { page: 'care-log', noun: 'a care log entry' },
  plan: { page: 'plan', noun: 'the care plan' },
  checklists: { page: 'journey', noun: 'a care journey item' },
  journeys: { page: 'journey', noun: 'a care journey' },
  allergies: { page: 'plan', noun: 'an allergy' },
  conditions: { page: '', noun: 'a condition' },
  questions: { page: 'questions', noun: 'a question' },
  documents: { page: 'documents', noun: 'a document' },
  providers: { page: 'providers', noun: 'a contact' },
  reminders: { page: 'tasks', noun: 'a task' },
  medications: { page: 'medications', noun: 'a treatment' },
  treatments: { page: 'medications', noun: 'a treatment' },
  messages: { page: 'messages', noun: 'a message' },
  'memory-book': { page: 'memory-book', noun: 'a memory' },
  records: { page: '', noun: 'a note' },
  calendar: { page: 'calendar', noun: 'a calendar event' },
};

const VERBS: Record<string, string> = { created: 'added', updated: 'updated', deleted: 'removed' };

function itemText(item: NotificationItem): string {
  if (item.kind === 'visit_ready') {
    return `${item.profile_name} has ${item.summary ?? 'an appointment'} coming up. The notes to take along are ready.`;
  }
  if (item.kind === 'outcome_due') {
    return `How did ${item.profile_name}'s appointment go? ${item.summary ?? ''}`.trim();
  }
  if (item.kind === 'dose_overdue') {
    const n = item.missed_count ?? 1;
    return n === 1
      ? `${item.profile_name}'s dose of ${item.medication_name} is due and has not been given.`
      : `${item.profile_name} has ${n} doses of ${item.medication_name} due today that have not been given.`;
  }
  if (item.kind === 'dose_not_given' && item.not_in_stock) {
    const at = format(new Date(item.created_at), 'HH:mm');
    return item.contact
      ? `${item.profile_name}'s ${item.medication_name} was not in stock at ${at}. Call ${[item.contact.name, item.contact.phone].filter(Boolean).join(', ')}.`
      : `${item.profile_name}'s ${item.medication_name} was not in stock at ${at}. No supplier on file. Add one so the alert can say who to call.`;
  }
  if (item.kind === 'dose_not_given') {
    return `${item.actor_name ?? 'Someone'} recorded ${item.profile_name}'s ${item.medication_name} as ${item.summary ?? 'not given'}.`;
  }
  if (item.kind === 'supply_out') {
    return `${item.profile_name}'s ${item.medication_name} has run out.${whoLine(item)}`;
  }
  if (item.kind === 'supply_low') {
    const d = item.days_left;
    const left = d == null ? '' : d === 0 ? ', less than a day left' : `, about ${d} ${d === 1 ? 'day' : 'days'} left`;
    return `${item.profile_name}'s ${item.medication_name} is running low${left}.${whoLine(item)}`;
  }
  if (item.kind === 'care_plan_ready') {
    return `${item.profile_name}'s care plan is ready to review.`;
  }
  const who = item.actor_name ?? 'Someone';
  if (item.entity_type === 'messages' && item.action === 'created') {
    return `${who} posted in Messages.`;
  }
  if (item.entity_type === DOSE_ENTITY) return `${who} ${doseActivityWords(item.action, item.summary, item.profile_name)}.`;
  const target = ENTITY_TARGETS[item.entity_type ?? ''];
  const noun = target?.noun ?? 'a record';
  const verb = VERBS[item.action ?? ''] ?? 'changed';
  return `${who} ${verb} ${noun} for ${item.profile_name}${item.summary ? `: ${item.summary}` : ''}.`;
}

function itemPath(item: NotificationItem): string {
  // An unrecorded dose is logged on the Medication record page, not the list.
  if (item.kind === 'dose_overdue' || item.kind === 'dose_not_given' || item.entity_type === DOSE_ENTITY) return `/app/${item.profile_id}/mar`;
  // How an appointment went is recorded on the appointment itself.
  if (item.kind === 'outcome_due') return `/app/${item.profile_id}/appointments?outcome=${item.record_id ?? ''}`;
  // The night before a visit: the notes to take along.
  if (item.kind === 'visit_ready') return `/app/${item.profile_id}/appointments/${item.record_id ?? ''}/ready`;
  const page = ENTITY_TARGETS[item.entity_type ?? '']?.page ?? '';
  // A supply alert opens the medicine itself.
  const record = page && item.record_id && (item.kind === 'supply_low' || item.kind === 'supply_out') ? `?record=${item.record_id}` : '';
  return `/app/${item.profile_id}${page ? `/${page}` : ''}${record}`;
}

export function NotificationsBell() {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // The browser's zone rides along so "a scheduled time has passed today"
  // is judged on the user's clock, not the server's.
  const tz = browserTimeZone();
  const { data } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get<{ items: NotificationItem[]; unread: number }>(`/notifications${tz ? `?tz=${encodeURIComponent(tz)}` : ''}`),
    refetchInterval: 60_000,
  });
  const items = data?.items ?? [];
  const unread = data?.unread ?? 0;

  type Feed = { items: NotificationItem[]; unread: number };

  // Update the badge the instant a notification is opened, dismissed, or all are
  // cleared, rather than waiting for the next fetch: the count is corrected from
  // the server on settle, but it must never look like nothing happened.
  const patchFeed = (patch: (feed: Feed) => Feed) => {
    const prev = queryClient.getQueryData<Feed>(['notifications']);
    if (prev) queryClient.setQueryData<Feed>(['notifications'], patch(prev));
    return prev;
  };

  const markRead = useMutation({
    mutationFn: (keys: string[]) => api.post('/notifications/read', { keys }),
    onMutate: async (keys: string[]) => {
      await queryClient.cancelQueries({ queryKey: ['notifications'] });
      const keySet = new Set(keys);
      const prev = patchFeed((feed) => {
        const newlyRead = feed.items.filter((it) => keySet.has(it.key) && !it.read).length;
        return {
          items: feed.items.map((it) => (keySet.has(it.key) ? { ...it, read: true } : it)),
          unread: Math.max(0, feed.unread - newlyRead),
        };
      });
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(['notifications'], ctx.prev);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const markAllRead = useMutation({
    mutationFn: () => api.post('/notifications/read-all', {}),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['notifications'] });
      const prev = patchFeed((feed) => ({ items: feed.items.map((it) => ({ ...it, read: true })), unread: 0 }));
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(['notifications'], ctx.prev);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });

  // Dismiss a single notification: mark it read in place and let the badge drop,
  // without leaving the panel or opening the page it points to.
  const dismiss = (item: NotificationItem, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!item.read) markRead.mutate([item.key]);
  };

  // Close when clicking anywhere outside the panel.
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const openItem = (item: NotificationItem) => {
    if (!item.read) markRead.mutate([item.key]);
    setOpen(false);
    navigate(itemPath(item));
  };

  return (
    <div className="relative" ref={panelRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
        className="relative p-2 rounded-md text-muted hover:text-ink hover:bg-surface-2 transition-colors"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread > 0 ? (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] rounded-full bg-red-600 text-white text-[10px] font-semibold flex items-center justify-center px-1">
            {unread > 99 ? '99+' : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="absolute right-0 mt-2 w-80 sm:w-96 max-h-[70vh] overflow-y-auto rounded-lg border border-border bg-card shadow-xl z-50">
          <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-border sticky top-0 bg-card">
            <span className="text-sm font-semibold text-ink">Notifications</span>
            <span className="flex items-center gap-3">
              {unread > 0 ? (
                <button
                  type="button"
                  onClick={() => markAllRead.mutate()}
                  className="text-xs text-primary hover:underline"
                >
                  Mark all read
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  navigate('/app/whats-new');
                }}
                className="text-xs text-muted hover:text-ink"
              >
                See all
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  navigate('/account/notifications');
                }}
                className="text-xs text-muted hover:text-ink"
              >
                Settings
              </button>
            </span>
          </div>
          {items.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted">Nothing new. Anything added anywhere in your care circles will show up here.</p>
          ) : (
            <ul className="divide-y divide-border">
              {items.map((item) => (
                <li key={item.key} className={`flex items-stretch ${item.read ? 'opacity-60' : ''}`}>
                  <div className="flex-1 min-w-0">
                  <button
                    type="button"
                    onClick={() => openItem(item)}
                    className="w-full min-w-0 text-left px-4 py-3 hover:bg-surface-2 transition-colors flex gap-2"
                  >
                    {!item.read ? (
                      <span aria-hidden className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                    ) : (
                      <span aria-hidden className="mt-1.5 h-2 w-2 shrink-0" />
                    )}
                    <span className="min-w-0">
                      <span className={`block text-sm ${item.kind === 'supply_low' || item.kind === 'supply_out' || item.kind === 'dose_overdue' || item.kind === 'dose_not_given' ? 'text-red-700 dark:text-red-300' : 'text-ink'}`}>
                        {item.urgent ? (
                          <span className="mr-1.5 align-middle rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-200">
                            Urgent
                          </span>
                        ) : null}
                        {itemText(item)}
                      </span>
                      <span className="block text-xs text-muted mt-0.5">
                        {formatDistanceToNow(new Date(item.created_at), { addSuffix: true })}
                      </span>
                    </span>
                  </button>
                  {item.next_action?.href && item.next_action.kind !== 'open' ? (
                    <a
                      href={item.next_action.href}
                      {...(item.next_action.kind === 'order_online' ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                      className={`${CONTACT_LINK} block px-8 pb-3 -mt-1 text-xs`}
                    >
                      {item.next_action.label}
                    </a>
                  ) : null}
                  </div>
                  {!item.read ? (
                    <button
                      type="button"
                      onClick={(e) => dismiss(item, e)}
                      aria-label="Dismiss this notification"
                      title="Dismiss"
                      className="shrink-0 px-2 text-muted hover:text-ink hover:bg-surface-2 transition-colors"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                        <line x1="6" y1="6" x2="18" y2="18" />
                        <line x1="18" y1="6" x2="6" y2="18" />
                      </svg>
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
