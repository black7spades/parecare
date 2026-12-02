import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { ToneBlockNotice, extractToneBlock, type ToneBlock } from './ToneBlockNotice';

/**
 * Add a question to ask at one visit. Shared by the Get ready page and the
 * Next visit card, so both save it the same way and both say why when it
 * does not save: the tone check's reason and rewrite, or the server's own
 * sentence, never a guess about the connection.
 */
export function AddVisitQuestion({ profileId, appointmentId, careName }: { profileId: string; appointmentId: string; careName: string }) {
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState('');
  const [toneBlock, setToneBlock] = useState<ToneBlock | null>(null);
  const [saveError, setSaveError] = useState('');
  const addQuestion = useMutation({
    mutationFn: () => api.post(`/care-profiles/${profileId}/questions`, { title: question.trim(), appointment_id: appointmentId, no_infer: true }),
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
      void queryClient.invalidateQueries({ queryKey: ['appointment-prep', profileId, appointmentId] });
      void queryClient.invalidateQueries({ queryKey: ['next-visit', profileId] });
      void queryClient.invalidateQueries({ queryKey: ['questions', profileId] });
      void queryClient.invalidateQueries({ queryKey: ['appointments', profileId] });
    },
  });

  return (
    <div className="space-y-2 print:hidden">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (question.trim()) addQuestion.mutate();
        }}
      >
        <div className="flex-1 min-w-[12rem]">
          <Input
            label="Add a question for this visit"
            value={question}
            onChange={(e) => {
              setQuestion(e.target.value);
              if (toneBlock) setToneBlock(null);
              if (saveError) setSaveError('');
            }}
            maxLength={255}
          />
        </div>
        <Button type="submit" variant="secondary" size="sm" disabled={!question.trim() || addQuestion.isPending}>
          Add question
        </Button>
      </form>
      {toneBlock ? (
        <ToneBlockNotice
          careName={careName}
          block={toneBlock}
          onUseRewrite={(rewrite) => {
            setQuestion(rewrite.slice(0, 255));
            setToneBlock(null);
          }}
          onDismiss={() => setToneBlock(null)}
        />
      ) : null}
      {saveError ? <p className="text-xs text-red-700 dark:text-red-300" role="alert">{saveError}</p> : null}
    </div>
  );
}
