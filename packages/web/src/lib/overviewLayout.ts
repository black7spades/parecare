import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';

/**
 * How someone has arranged the overview: the order of its cards and which
 * ones they have hidden. One arrangement for everyone they look after, kept
 * on their account so it is the same on every device. Settings edits it and
 * Pare can change it too.
 *
 * A null order means they have not arranged anything, and the overview keeps
 * choosing its own order from what is going on.
 */
export interface OverviewLayout {
  order: string[] | null;
  hidden: string[];
}

export const OVERVIEW_LAYOUT_KEY = ['overview-layout'] as const;

export function useOverviewLayout() {
  return useQuery({
    queryKey: OVERVIEW_LAYOUT_KEY,
    queryFn: async () => (await api.get<{ layout: OverviewLayout }>('/auth/me/overview')).layout,
    staleTime: 60_000,
  });
}

/**
 * Saves the arrangement, showing it straight away and putting the last one
 * back if the save fails, so nothing on screen claims a change that was lost.
 */
export function useSaveOverviewLayout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (layout: OverviewLayout) => (await api.put<{ layout: OverviewLayout }>('/auth/me/overview', layout)).layout,
    onMutate: async (layout) => {
      await queryClient.cancelQueries({ queryKey: OVERVIEW_LAYOUT_KEY });
      const previous = queryClient.getQueryData<OverviewLayout>(OVERVIEW_LAYOUT_KEY);
      queryClient.setQueryData(OVERVIEW_LAYOUT_KEY, layout);
      return { previous };
    },
    onError: (_err, _layout, context) => {
      if (context?.previous) queryClient.setQueryData(OVERVIEW_LAYOUT_KEY, context.previous);
    },
    onSuccess: (saved) => queryClient.setQueryData(OVERVIEW_LAYOUT_KEY, saved),
  });
}

/**
 * A saved order with any card added since it was saved put back where it sits
 * by default, not lost at the bottom where nobody would find it.
 */
export function fillOrder(saved: string[], all: string[]): string[] {
  const order = saved.filter((k) => all.includes(k));
  all.forEach((k, i) => {
    if (!order.includes(k)) order.splice(Math.min(i, order.length), 0, k);
  });
  return order;
}
