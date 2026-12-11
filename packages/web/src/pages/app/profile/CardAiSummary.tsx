import { usePareOn } from '../../../lib/aiStatus';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { Button } from '../../../components/ui/Button';
import { Textarea } from '../../../components/ui/Input';
import { CheckIcon, CrossIcon, PencilIcon, RefreshIcon } from '../../../components/ui/icons';

export interface OverviewCardSummary {
  card_key: string;
  content: string;
  source: 'ai' | 'edited';
  generated_at: string | null;
  updated_at: string;
  /** Written before the latest change to what it summarises, such as a new visit or result. */
  stale?: boolean;
}

/**
 * Cards whose first-load summary has already been asked for, as
 * "profileId:cardKey". Module level on purpose: it has to survive a card
 * being collapsed, which unmounts it.
 */
const alreadyAsked = new Set<string>();

/**
 * The stored Pare summary shown at the top of an overview card. Written
 * once by the assistant and kept; carers with edit access get icon controls
 * to regenerate, edit and save it. When the record behind a Pare-written
 * summary changes (a new visit, result or booking), it is rewritten once on
 * the next load. A summary a carer wrote is never replaced: it gets a note
 * that newer care is on file instead.
 */
export function CardAiSummary({
  profileId,
  cardKey,
  canEdit,
  autoGenerate = false,
}: {
  profileId: string;
  cardKey: string;
  canEdit: boolean;
  /** Generate on first load when nothing is stored yet. */
  autoGenerate?: boolean;
}) {
  const queryClient = useQueryClient();
  const pareOn = usePareOn();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['overview-summaries', profileId],
    queryFn: () => api.get<{ summaries: OverviewCardSummary[] }>(`/care-profiles/${profileId}/overview-summaries`),
  });
  const summary = data?.summaries.find((s) => s.card_key === cardKey) ?? null;

  const applySaved = (saved: OverviewCardSummary) => {
    queryClient.setQueryData<{ summaries: OverviewCardSummary[] }>(['overview-summaries', profileId], (prev) => {
      const rest = (prev?.summaries ?? []).filter((s) => s.card_key !== cardKey);
      return { summaries: [...rest, saved] };
    });
  };

  // True only while the automatic first-load attempt is in flight, so its
  // failure stays silent; a deliberate regenerate shows what went wrong.
  const silentAttempt = useRef(false);

  const generateMutation = useMutation({
    mutationFn: () =>
      api.post<{ summary: OverviewCardSummary }>(`/care-profiles/${profileId}/overview-summaries/${cardKey}/generate`, {}),
    onSuccess: (res) => {
      setError('');
      applySaved(res.summary);
    },
    onError: (err) => {
      if (silentAttempt.current) return;
      setError(err instanceof Error ? err.message : 'Could not generate the summary.');
    },
    onSettled: () => {
      silentAttempt.current = false;
    },
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      api.patch<{ summary: OverviewCardSummary }>(`/care-profiles/${profileId}/overview-summaries/${cardKey}`, {
        content: draft.trim(),
      }),
    onSuccess: (res) => {
      setError('');
      setEditing(false);
      applySaved(res.summary);
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Could not save the summary.'),
  });

  // First load only: if nothing is stored yet, ask Pare once. The result
  // is persisted, so later visits read the stored text instead.
  //
  // The record of having asked has to outlive this component. Collapsing a
  // card unmounts it, so a guard held in a ref reset every time somebody
  // folded the card away and opened it again, and each of those cost a real
  // AI call and a write. Remembered per card and per person for as long as
  // the app is open instead.
  useEffect(() => {
    const asked = `${profileId}:${cardKey}`;
    // With Pare off there is no one to ask, so nothing is sent.
    if (!pareOn || !autoGenerate || !canEdit || isLoading || summary || alreadyAsked.has(asked) || generateMutation.isPending) return;
    alreadyAsked.add(asked);
    silentAttempt.current = true;
    generateMutation.mutate();
  }, [pareOn, autoGenerate, canEdit, isLoading, summary, generateMutation, profileId, cardKey]);

  // Out of date: rewrite a Pare-written summary once, quietly. Keyed by when
  // it was written, so each version is only ever replaced once.
  useEffect(() => {
    if (!summary?.stale || summary.source !== 'ai') return;
    const asked = `${profileId}:${cardKey}:${summary.generated_at ?? summary.updated_at}`;
    // A summary already on file was asked for once, so no autoGenerate needed.
    if (!pareOn || !canEdit || alreadyAsked.has(asked) || generateMutation.isPending) return;
    alreadyAsked.add(asked);
    silentAttempt.current = true;
    generateMutation.mutate();
  }, [pareOn, canEdit, summary, generateMutation, profileId, cardKey]);

  if (isLoading) return null;
  if (!summary && !canEdit) return null;
  // With no assistant attached there is nothing to offer: the card itself is the summary.
  if (!summary && !pareOn) return null;
  if (!summary && !generateMutation.isPending && !error) {
    return (
      <div className="flex items-center gap-2">
        <p className="text-xs text-muted flex-1">Pare can write a short summary of this card.</p>
        <Button
          size="xs"
          variant="ghost"
          aria-label="Generate summary"
          title="Generate summary"
          onClick={() => generateMutation.mutate()}
        >
          <RefreshIcon />
        </Button>
      </div>
    );
  }

  return (
    <div className="rounded-md bg-surface-2 px-3 py-2">
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-xs text-muted mb-1">
            Pare summary
            {summary?.source === 'edited' ? ' · edited by a carer' : null}
          </p>
          {editing ? (
            <Textarea
              aria-label="Edit the summary"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={4}
            />
          ) : generateMutation.isPending ? (
            <p className="text-sm text-muted">Pare is writing a summary…</p>
          ) : summary ? (
            <p className="text-sm text-ink leading-relaxed whitespace-pre-wrap">{summary.content}</p>
          ) : null}
          {summary?.stale && summary.source === 'edited' && !editing && !generateMutation.isPending ? (
            <p className="mt-1 text-xs text-muted">
              {canEdit && pareOn
                ? 'Something new has been recorded since this was written. Regenerate it to have Pare include it.'
                : 'Something new has been recorded since this was written.'}
            </p>
          ) : null}
          {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : null}
        </div>
        {canEdit ? (
          <span className="flex items-center gap-1 shrink-0">
            {editing ? (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label="Save summary"
                  title="Save summary"
                  loading={saveMutation.isPending}
                  disabled={!draft.trim()}
                  onClick={() => saveMutation.mutate()}
                >
                  <CheckIcon />
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label="Cancel editing"
                  title="Cancel editing"
                  onClick={() => {
                    setEditing(false);
                    setError('');
                  }}
                >
                  <CrossIcon />
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label="Regenerate summary"
                  title="Regenerate summary"
                  loading={generateMutation.isPending}
                  onClick={() => generateMutation.mutate()}
                >
                  <RefreshIcon />
                </Button>
                {summary ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label="Edit summary"
                    title="Edit summary"
                    onClick={() => {
                      setDraft(summary.content);
                      setError('');
                      setEditing(true);
                    }}
                  >
                    <PencilIcon />
                  </Button>
                ) : null}
              </>
            )}
          </span>
        ) : null}
      </div>
    </div>
  );
}
