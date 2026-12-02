import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from '../../../lib/dateFormat';
import { api } from '../../../api/client';
import { Button } from '../../../components/ui/Button';
import { Input, Textarea } from '../../../components/ui/Input';
import { Modal } from '../../../components/ui/Modal';
import { LinkedText } from '../../../components/LinkedText';
import { RecordPanel } from '../../../components/record/RecordPanel';
import { RECORD_ROW_CLASS, useRecordPanel } from '../../../components/record/useRecordPanel';
import { useHiddenIds, useUndoStore } from '../../../stores/undo';
import { useAuthStore } from '../../../stores/auth';
import { CONTACT_LINK } from '../../../components/ContactStrip';
import { LOG_ENTRY_TYPES, SENTIMENTS, entryTypeLabel, sentimentEmoji, sentimentLabel, type CareLogEntry } from '../../../lib/care';

/**
 * The care log: everything that happened, filterable by kind, words and
 * dates, sortable oldest or newest first, and collapsible by day, month or
 * year. Entries can be ticked individually or all at once for bulk edits
 * (moving them to another kind) and bulk deletes, and each entry can be
 * edited or deleted on its own.
 *
 * It shows two ways. On its own page it is the whole log with every tool. On
 * the overview it is the short version: the box to add an entry, the latest
 * few, and a link to the rest, so the overview never grows without end.
 */

/** How many entries the overview card shows before linking to the rest. */
const CARD_LATEST = 5;

const selectClass =
  'rounded-md border border-border bg-card px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary';

type GroupBy = 'day' | 'month' | 'year';

const GROUP_LABELS: Record<GroupBy, string> = { day: 'Day', month: 'Month', year: 'Year' };

function groupKey(occurredAt: string, groupBy: GroupBy): string {
  const d = new Date(occurredAt);
  if (groupBy === 'day') return format(d, 'yyyy-MM-dd');
  if (groupBy === 'month') return format(d, 'yyyy-MM');
  return format(d, 'yyyy');
}

function groupLabel(key: string, groupBy: GroupBy): string {
  if (groupBy === 'day') return format(new Date(`${key}T12:00:00`), 'EEEE d MMMM yyyy');
  if (groupBy === 'month') return format(new Date(`${key}-15T12:00:00`), 'MMMM yyyy');
  return key;
}

export function CareLogSection({
  profileId,
  canEdit,
  variant = 'full',
  intro,
}: {
  profileId: string;
  canEdit: boolean;
  /** 'card' is the short overview version; 'full' is the care log page. */
  variant?: 'full' | 'card';
  /** A line under the heading on the full page. */
  intro?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const card = variant === 'card';

  // Add-entry form
  const [entryType, setEntryType] = useState('observation');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [formError, setFormError] = useState('');

  // Filters, sort and grouping
  const [typeFilter, setTypeFilter] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sort, setSort] = useState<'desc' | 'asc'>('desc');
  const [groupBy, setGroupBy] = useState<GroupBy>('day');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  // Selection and bulk actions
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkType, setBulkType] = useState('');
  const [editing, setEditing] = useState<CareLogEntry | null>(null);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  // The card asks only for the latest few; the page for everything it filters to.
  const params = card ? new URLSearchParams({ limit: String(CARD_LATEST), sort: 'desc' }) : new URLSearchParams({ limit: '500', sort });
  if (!card) {
    if (typeFilter.length > 0) params.set('types', typeFilter.join(','));
    if (debouncedQ) params.set('q', debouncedQ);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
  }

  const { data, isLoading } = useQuery({
    queryKey: card ? ['care-log', profileId, 'latest'] : ['care-log', profileId, sort, typeFilter.join(','), debouncedQ, from, to],
    queryFn: () => api.get<{ entries: CareLogEntry[]; total: number }>(`/care-profiles/${profileId}/log?${params.toString()}`),
  });
  // Deleting is held back a few seconds with Undo, never a "sure?" box.
  const hidden = useHiddenIds();
  const allEntries = data?.entries ?? [];
  const entries = useMemo(() => allEntries.filter((e) => !hidden.has(e.id)), [allEntries, hidden]);
  const panel = useRecordPanel(entries, (e) => e.id);
  const total = data?.total ?? 0;
  const pagePath = `/app/${profileId}/care-log`;

  // A link saved from before the care log had its own page opens an entry on
  // the overview. When that entry is not among the latest few, look it up and,
  // if it is a care log entry, open it on the care log page instead.
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const askedFor = search.get('record');
  const olderEntry = useQuery({
    queryKey: ['care-log-entry', profileId, askedFor],
    queryFn: () => api.get<{ entry: CareLogEntry }>(`/care-profiles/${profileId}/log/${askedFor}`),
    enabled: card && !!askedFor && !!data && !entries.some((e) => e.id === askedFor),
    retry: false,
  });
  useEffect(() => {
    if (olderEntry.data?.entry && askedFor) navigate(`${pagePath}?record=${askedFor}`, { replace: true });
  }, [olderEntry.data, askedFor, navigate, pagePath]);

  const groups = useMemo(() => {
    const map = new Map<string, CareLogEntry[]>();
    for (const entry of entries) {
      const key = groupKey(entry.occurred_at, groupBy);
      const arr = map.get(key) ?? [];
      arr.push(entry);
      map.set(key, arr);
    }
    return [...map.entries()];
  }, [entries, groupBy]);

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['care-log', profileId] });

  const addMutation = useMutation({
    mutationFn: () =>
      api.post(`/care-profiles/${profileId}/log`, {
        entry_type: entryType,
        title: title.trim() || null,
        body: body.trim(),
      }),
    onSuccess: () => {
      setTitle('');
      setBody('');
      setFormError('');
      invalidate();
      // The tone is read in the background, so refresh shortly after to pick
      // up the analysed sentiment once it lands.
      setTimeout(invalidate, 4000);
    },
    onError: (err) => setFormError(err instanceof Error ? err.message : 'Failed to add entry'),
  });

  // Set or clear a person's own rating on one entry.
  // The tone is set from the opened entry, so a failure is said there too.
  const setSentiment = useMutation({
    mutationFn: (vars: { id: string; sentiment: number | null }) =>
      api.patch(`/care-profiles/${profileId}/log/${vars.id}`, { sentiment: vars.sentiment }),
    onSuccess: invalidate,
  });
  const myId = useAuthStore((s) => s.account?.id);

  const editMutation = useMutation({
    mutationFn: (entry: { id: string; entry_type: string; title: string | null; body: string; occurred_at: string }) =>
      api.patch(`/care-profiles/${profileId}/log/${entry.id}`, {
        entry_type: entry.entry_type,
        title: entry.title,
        body: entry.body,
        occurred_at: entry.occurred_at,
      }),
    onSuccess: () => {
      setEditing(null);
      setActionError('');
      invalidate();
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Failed to save'),
  });

  const deferDelete = useUndoStore((s) => s.deferDelete);
  const deleteEntries = (items: CareLogEntry[]) => {
    if (items.length === 0) return;
    setActionError('');
    deferDelete({
      message: items.length === 1 ? 'Deleted the log entry.' : `Deleted ${items.length} log entries.`,
      ids: items.map((e) => e.id),
      commit: () =>
        items.length === 1
          ? api.delete(`/care-profiles/${profileId}/log/${items[0].id}`)
          : api.post(`/care-profiles/${profileId}/log/bulk-delete`, { ids: items.map((e) => e.id) }),
      onCommitted: invalidate,
    });
  };

  const bulkTypeMutation = useMutation({
    mutationFn: () => api.post(`/care-profiles/${profileId}/log/bulk-update`, { ids: [...selected], patch: { entry_type: bulkType } }),
    onSuccess: () => {
      setSelected(new Set());
      setBulkType('');
      setActionError('');
      invalidate();
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Failed to update entries'),
  });

  const toggleType = (value: string) =>
    setTypeFilter((prev) => (prev.includes(value) ? prev.filter((t) => t !== value) : [...prev, value]));

  const toggleGroup = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // One entry as a row: what kind, when, its tone if it has one, then what
  // happened. Tapping it opens the whole entry, with Edit, Delete and the
  // tone, so the row carries no controls of its own and reads cleanly on a
  // phone. The writer is named only when it is someone else. The full page
  // keeps the tick box for acting on several at once; the card keeps a long
  // entry to three lines.
  const renderRow = (entry: CareLogEntry) => {
    const at = new Date(entry.occurred_at);
    const when = format(at, at.getFullYear() === new Date().getFullYear() ? 'EEE d MMM, h:mm a' : 'EEE d MMM yyyy, h:mm a');
    const byOther = entry.author_name && entry.author_account_id !== myId ? entry.author_name : null;
    return (
      <li key={entry.id} {...panel.rowProps(entry.id)} className={`flex gap-3 py-3 ${card ? 'px-0 sm:px-3' : 'px-3'} ${RECORD_ROW_CLASS}`}>
        {canEdit && !card ? (
          <input
            type="checkbox"
            aria-label={`Select entry ${entry.title ?? entryTypeLabel(entry.entry_type)}`}
            className="mt-1 h-4 w-4 shrink-0 rounded border-border text-primary focus:ring-primary"
            checked={selected.has(entry.id)}
            onClick={(e) => e.stopPropagation()}
            onChange={() => toggleSelected(entry.id)}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
            <span className="badge bg-primary-50 text-primary text-xs">{entryTypeLabel(entry.entry_type)}</span>
            <span className="whitespace-nowrap">{when}</span>
            {byOther ? <span>by {byOther}</span> : null}
            {entry.sentiment != null ? (
              <span className="text-sm leading-none" title={`Tone: ${sentimentLabel(entry.sentiment)}`} aria-label={`Tone: ${sentimentLabel(entry.sentiment)}`}>
                {sentimentEmoji(entry.sentiment)}
              </span>
            ) : null}
          </p>
          {entry.title ? <p className="text-sm font-medium text-ink">{entry.title}</p> : null}
          <div className={`text-sm text-ink whitespace-pre-wrap break-words ${card ? 'line-clamp-3' : ''}`}><LinkedText text={entry.body} profileId={profileId} canEdit={canEdit} /></div>
        </div>
      </li>
    );
  };

  const hasFilters = typeFilter.length > 0 || debouncedQ !== '' || from !== '' || to !== '';

  return (
    // On the overview the card already draws the box and the heading, so a
    // second of each inside it only took width away from the entries.
    <div className={card ? '' : 'card'}>
      {card ? null : <h2 className={`text-base font-semibold text-ink ${intro ? 'mb-1' : 'mb-4'}`}>Care log</h2>}
      {intro ? <div className="mb-4">{intro}</div> : null}

      {canEdit ? (
        <form
          className="space-y-3 mb-6"
          onSubmit={(e) => {
            e.preventDefault();
            // Save always answers: an empty entry says what to write.
            if (!body.trim()) {
              setFormError('Write what happened, then add the entry.');
              document.getElementById('care-log-body')?.focus();
              return;
            }
            setFormError('');
            addMutation.mutate();
          }}
        >
          <div className="flex flex-col gap-2 sm:flex-row">
            <select aria-label="Entry type" className={selectClass} value={entryType} onChange={(e) => setEntryType(e.target.value)}>
              {LOG_ENTRY_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            <div className="flex-1">
              <Input placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
          </div>
          <Textarea id="care-log-body" aria-label="What happened?" placeholder="What happened?" value={body} onChange={(e) => setBody(e.target.value)} rows={2} />
          {formError ? <p className="text-sm text-red-600">{formError}</p> : null}
          <div className="flex justify-end">
            <Button type="submit" size="sm" loading={addMutation.isPending}>
              Add entry
            </Button>
          </div>
        </form>
      ) : null}

      {/* Filters, sort and grouping */}
      {!card ? (
      <div className="space-y-2 mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Search the care log"
            placeholder="Search entries…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="w-48"
          />
          <Input aria-label="Show entries from this date" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <span className="text-xs text-muted">to</span>
          <Input aria-label="Show entries up to this date" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <select aria-label="Sort order" className={selectClass} value={sort} onChange={(e) => setSort(e.target.value as 'asc' | 'desc')}>
            <option value="desc">Newest first</option>
            <option value="asc">Oldest first</option>
          </select>
          <select aria-label="Group entries by" className={selectClass} value={groupBy} onChange={(e) => { setGroupBy(e.target.value as GroupBy); setCollapsed(new Set()); }}>
            {(Object.keys(GROUP_LABELS) as GroupBy[]).map((g) => (
              <option key={g} value={g}>
                By {GROUP_LABELS[g].toLowerCase()}
              </option>
            ))}
          </select>
          {hasFilters ? (
            <button
              type="button"
              className="text-xs text-primary hover:underline"
              onClick={() => {
                setTypeFilter([]);
                setQ('');
                setFrom('');
                setTo('');
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {LOG_ENTRY_TYPES.map((t) => {
            const active = typeFilter.includes(t.value);
            return (
              <button
                key={t.value}
                type="button"
                aria-pressed={active}
                onClick={() => toggleType(t.value)}
                className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                  active ? 'border-primary bg-primary-50 text-primary font-medium' : 'border-border text-muted hover:text-ink'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>
      ) : null}

      {/* Selection and bulk actions */}
      {!card && canEdit && entries.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 mb-3 text-sm">
          <Button size="xs" variant="ghost" onClick={() => setSelected(new Set(entries.map((e) => e.id)))}>
            Select all
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setSelected(new Set())}>
            Select none
          </Button>
          {selected.size > 0 ? (
            <>
              <span className="text-muted">{selected.size} selected</span>
              <select aria-label="Change the kind of the selected entries" className={selectClass} value={bulkType} onChange={(e) => setBulkType(e.target.value)}>
                <option value="">Change kind to…</option>
                {LOG_ENTRY_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
              <Button size="sm" variant="secondary" disabled={!bulkType} loading={bulkTypeMutation.isPending} onClick={() => bulkTypeMutation.mutate()}>
                Apply
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  deleteEntries(entries.filter((e) => selected.has(e.id)));
                  setSelected(new Set());
                }}
              >
                Delete selected
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      {actionError ? <p className="mb-2 text-sm text-red-600">{actionError}</p> : null}

      {isLoading ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted">
          {!card && hasFilters
            ? 'Nothing matches these filters.'
            : 'No entries yet. Log visits, calls, and decisions so the whole family stays up to date.'}
        </p>
      ) : card ? (
        <div className="space-y-2">
          <ul className="divide-y divide-border border-y border-border sm:rounded-md sm:border">{entries.map((entry) => renderRow(entry))}</ul>
          <p className="text-sm">
            <Link to={pagePath} className={CONTACT_LINK}>
              {total > entries.length ? `See the whole care log, all ${total} entries` : 'Open the care log'}
            </Link>
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map(([key, groupEntries]) => {
            const isCollapsed = collapsed.has(key);
            return (
              <div key={key} className="rounded-md border border-border">
                <button
                  type="button"
                  onClick={() => toggleGroup(key)}
                  aria-expanded={!isCollapsed}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-sm font-medium text-ink hover:bg-surface-2 transition-colors"
                >
                  <span>
                    {groupLabel(key, groupBy)}
                    <span className="ml-2 text-xs font-normal text-muted">
                      {groupEntries.length} {groupEntries.length === 1 ? 'entry' : 'entries'}
                    </span>
                  </span>
                  <span aria-hidden className="text-muted">{isCollapsed ? '▸' : '▾'}</span>
                </button>
                {!isCollapsed ? (
                  <ul className="border-t border-border divide-y divide-border">
                    {groupEntries.map((entry) => renderRow(entry))}
                  </ul>
                ) : null}
              </div>
            );
          })}
          {total > entries.length ? (
            <p className="text-xs text-muted">
              Showing the most recent {entries.length} of {total} entries. Narrow the filters to find older ones.
            </p>
          ) : null}
        </div>
      )}

      {editing ? (
        <EditEntryModal
          entry={editing}
          saving={editMutation.isPending}
          error={actionError}
          onClose={() => setEditing(null)}
          onSave={(values) => editMutation.mutate({ id: editing.id, ...values })}
        />
      ) : null}

      {panel.current ? (
        <RecordPanel
          key={panel.current.id}
          kindLabel="Care log entry"
          title={panel.current.title || entryTypeLabel(panel.current.entry_type)}
          subtitle={format(new Date(panel.current.occurred_at), 'EEEE d MMMM yyyy, HH:mm')}
          kind="log"
          recordId={panel.current.id}
          profileId={profileId}
          canEdit={canEdit}
          fields={[
            { label: 'Kind', value: entryTypeLabel(panel.current.entry_type) },
            { label: 'When it happened', value: format(new Date(panel.current.occurred_at), 'EEE d MMM yyyy, HH:mm') },
            { label: 'Written by', value: panel.current.author_name ?? null },
            { label: 'Title', value: panel.current.title },
            { label: 'What happened', value: panel.current.body },
            {
              // Anyone who can edit sees the tone on the faces below instead.
              label: 'Tone',
              value: !canEdit && panel.current.sentiment != null
                ? `${sentimentEmoji(panel.current.sentiment)} ${sentimentLabel(panel.current.sentiment)}`
                : null,
            },
            {
              label: 'Tone set by',
              value: panel.current.sentiment == null
                ? null
                : panel.current.sentiment_source === 'manual'
                  ? 'A carer'
                  : panel.current.sentiment_source === 'ai'
                    ? 'Pare'
                    : null,
            },
            { label: 'Added', value: format(new Date(panel.current.created_at), 'EEE d MMM yyyy, HH:mm') },
          ]}
          onEdit={() => { setActionError(''); setEditing(panel.current); }}
          onDelete={() => {
            deleteEntries([panel.current!]);
            panel.close();
          }}
          onClose={panel.close}
        >
          {canEdit ? (
            <ToneChoice
              value={panel.current.sentiment}
              saving={setSentiment.isPending}
              failed={setSentiment.isError}
              onSet={(sentiment) => setSentiment.mutate({ id: panel.current!.id, sentiment })}
            />
          ) : null}
        </RecordPanel>
      ) : null}
    </div>
  );
}

/**
 * The emotional tone of an entry, set from the opened entry: one tap on a
 * face. Pare reads a tone from the note in the background; a carer's choice
 * always wins over it. Tapping the chosen face again clears it.
 */
function ToneChoice({
  value,
  saving,
  failed,
  onSet,
}: {
  value: number | null;
  saving: boolean;
  failed: boolean;
  onSet: (sentiment: number | null) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted">Tone</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tone for this entry">
        {SENTIMENTS.map((s) => {
          const chosen = value === s.value;
          return (
            <Button
              key={s.value}
              type="button"
              size="xs"
              variant={chosen ? 'secondary' : 'ghost'}
              aria-pressed={chosen}
              disabled={saving}
              onClick={() => onSet(chosen ? null : s.value)}
            >
              <span className="mr-1 text-sm leading-none" aria-hidden>{s.emoji}</span>
              {s.label}
            </Button>
          );
        })}
      </div>
      {failed ? <p className="text-xs text-red-700 dark:text-red-300" role="alert">The tone was not saved. Tap it again in a moment.</p> : null}
    </div>
  );
}

/** Edit one entry: its kind, title, what happened, and when it happened. */
function EditEntryModal({
  entry,
  saving,
  error,
  onClose,
  onSave,
}: {
  entry: CareLogEntry;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSave: (values: { entry_type: string; title: string | null; body: string; occurred_at: string }) => void;
}) {
  const [entryType, setEntryType] = useState(entry.entry_type as string);
  const [title, setTitle] = useState(entry.title ?? '');
  const [body, setBody] = useState(entry.body);
  const [occurredAt, setOccurredAt] = useState(format(new Date(entry.occurred_at), "yyyy-MM-dd'T'HH:mm"));

  return (
    <Modal open onClose={onClose} title="Edit care log entry">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!body.trim()) return;
          onSave({
            entry_type: entryType,
            title: title.trim() || null,
            body: body.trim(),
            occurred_at: new Date(occurredAt).toISOString(),
          });
        }}
      >
        <div>
          <label htmlFor="edit-entry-type" className="block text-sm font-medium text-ink mb-1">
            Kind of entry
          </label>
          <select id="edit-entry-type" className={`${selectClass} w-full`} value={entryType} onChange={(e) => setEntryType(e.target.value)}>
            {LOG_ENTRY_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Optional" />
        <Textarea label="What happened" value={body} onChange={(e) => setBody(e.target.value)} rows={3} required />
        <Input label="When it happened" type="datetime-local" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} required />
        {error ? <p className="text-sm text-red-600">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={saving} disabled={!body.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
