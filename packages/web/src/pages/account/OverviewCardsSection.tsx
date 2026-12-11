import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Button } from '../../components/ui/Button';
import { PROFILE_CARDS, PROFILE_CARD_KEYS } from '../../components/cards/registry';
import { fillOrder, useOverviewLayout, useSaveOverviewLayout, type OverviewLayout } from '../../lib/overviewLayout';

/**
 * Which cards show on the overview, and in what order, for everyone this
 * person looks after. A tick shows a card; dragging the handle moves it. Each
 * change saves as it is made, and Pare changes the same list.
 *
 * Arranging lives here rather than on the overview, so the overview stays a
 * place for reading.
 */
export function OverviewCardsSection({ heading }: { heading: ReactNode }) {
  const { data, isError } = useOverviewLayout();
  const save = useSaveOverviewLayout();
  const [undo, setUndo] = useState<OverviewLayout | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const location = useLocation();

  // "Arrange cards" on an overview lands here.
  const loaded = !!data;
  useEffect(() => {
    if (location.hash === '#overview' && loaded) ref.current?.scrollIntoView({ block: 'start' });
  }, [location.hash, loaded]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  if (isError) {
    return (
      <div ref={ref} id="overview" className="card space-y-3 scroll-mt-4">
        {heading}
        <p className="text-sm text-red-600 dark:text-red-400">Your overview cards could not be loaded just now. Reload the page to try again.</p>
      </div>
    );
  }
  if (!data) return null;

  const order = data.order ? fillOrder(data.order, PROFILE_CARD_KEYS) : PROFILE_CARD_KEYS;
  const hidden = new Set(data.hidden);
  const changed = data.order !== null || data.hidden.length > 0;
  const labelOf = (key: string) => PROFILE_CARDS.find((c) => c.key === key)?.label ?? key;

  const put = (next: OverviewLayout) => {
    setUndo(null);
    save.mutate(next);
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const next = arrayMove(order, order.indexOf(String(active.id)), order.indexOf(String(over.id)));
    put({ order: next, hidden: data.hidden });
  };

  const toggle = (key: string) => {
    const next = new Set(hidden);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    put({ order: data.order, hidden: [...next] });
  };

  const reset = () => {
    const before = data;
    save.mutate({ order: null, hidden: [] }, { onSuccess: () => setUndo(before) });
  };

  return (
    <div ref={ref} id="overview" className="card space-y-3 scroll-mt-4">
      {heading}
      <p className="text-sm text-ink">
        Tick the cards to show on the overview of everyone you look after, and drag them into order. Needs attention always comes first.
      </p>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
        accessibility={{
          screenReaderInstructions: { draggable: 'To move a card, press space, use the up and down arrows, then press space again to drop it.' },
          announcements: {
            onDragStart: ({ active }) => `Picked up ${labelOf(String(active.id))}.`,
            onDragOver: ({ active, over }) => (over ? `${labelOf(String(active.id))} is now at place ${order.indexOf(String(over.id)) + 1} of ${order.length}.` : undefined),
            onDragEnd: ({ active, over }) => (over ? `Dropped ${labelOf(String(active.id))} at place ${order.indexOf(String(over.id)) + 1} of ${order.length}.` : `Dropped ${labelOf(String(active.id))}.`),
            onDragCancel: ({ active }) => `${labelOf(String(active.id))} was put back where it was.`,
          },
        }}
      >
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <ul className="divide-y divide-border rounded-md border border-border">
            {order.map((key) => (
              <CardRow key={key} id={key} label={labelOf(key)} shown={!hidden.has(key)} onToggle={() => toggle(key)} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <div className="flex flex-wrap items-center gap-3">
        {changed ? (
          <Button variant="ghost" size="sm" onClick={reset} disabled={save.isPending}>
            Reset
          </Button>
        ) : null}
        {undo ? (
          <span className="flex items-center gap-2 text-sm text-muted" role="status">
            Back to the usual order with every card showing.
            <Button variant="ghost" size="xs" onClick={() => put(undo)}>
              Undo
            </Button>
          </span>
        ) : save.isPending ? (
          <span className="text-xs text-muted">Saving.</span>
        ) : null}
      </div>
      {save.isError ? (
        <p className="text-sm text-red-600 dark:text-red-400" role="alert">
          That change was not saved, so your overview is as it was. Try it again in a moment.
        </p>
      ) : null}
    </div>
  );
}

function CardRow({ id, label, shown, onToggle }: { id: string; label: string; shown: boolean; onToggle: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex items-center gap-3 bg-card px-3 py-2 ${isDragging ? 'relative z-10 shadow-md' : ''}`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={`Move ${label}`}
        title="Drag to move"
        className="cursor-grab touch-none p-1 text-muted hover:text-ink active:cursor-grabbing"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="9" cy="6" r="1.6" />
          <circle cx="15" cy="6" r="1.6" />
          <circle cx="9" cy="12" r="1.6" />
          <circle cx="15" cy="12" r="1.6" />
          <circle cx="9" cy="18" r="1.6" />
          <circle cx="15" cy="18" r="1.6" />
        </svg>
      </button>
      <label className="flex flex-1 cursor-pointer items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
          checked={shown}
          onChange={onToggle}
        />
        {label}
      </label>
    </li>
  );
}
