import { createContext, useContext, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { NoteId, TodoChange } from '../db/types.ts';
import { useKeeperServices } from '../services.ts';
import { ToastContext } from '../hooks/toast.ts';
import { keeperKeys } from '../hooks/keeper-keys.ts';
import { formatReminderDateTime } from '../utils/reminders.ts';
import { Icon } from './Icon.tsx';
import styles from './Todos.module.css';

interface Action { id: NoteId; label: string; change: TodoChange }
const TodoContext = createContext<{ busy: boolean; update: (action: Action) => void } | null>(null);

export function TodoProvider({ children }: { children: ReactNode }) {
  const { client } = useKeeperServices();
  const cache = useQueryClient();
  const notify = useContext(ToastContext);
  const mutation = useMutation({
    networkMode: 'always',
    mutationFn: ({ id, change }: Action) => client.todos.update(id, change),
    onSettled: async (_, error, { change }) => {
      if (error === null && 'snoozedUntil' in change) {
        await cache.invalidateQueries({ queryKey: keeperKeys.todos });
      } else {
        await Promise.all([keeperKeys.notes, keeperKeys.reminders].map(queryKey => cache.invalidateQueries({ queryKey })));
      }
    },
  });
  async function update(action: Action) {
    try {
      await mutation.mutateAsync(action);
      const completed = 'completed' in action.change;
      notify({
        message: completed ? <s>{action.label}</s> : 'Hidden until tomorrow at 9 AM',
        undo: () => mutation.mutateAsync({ ...action, change: completed ? { completed: false } : { snoozedUntil: null } }),
      });
    } catch {
      notify({ message: 'Couldn’t update TODO.', error: true });
    }
  }

  return (
    <TodoContext.Provider value={{ busy: mutation.isPending, update: action => { void update(action); } }}>
      {children}
    </TodoContext.Provider>
  );
}

export function TodoCheck({ id, label, card = false }: { id: NoteId; label: string; card?: boolean }) {
  const tasks = useContext(TodoContext);
  if (tasks === null) return null;
  return (
    <label className={styles.check} title="Complete and archive"
      onClick={event => { event.stopPropagation(); }} onTouchStart={event => { event.stopPropagation(); }}>
      <input type="checkbox" aria-label={`Complete ${label}`} disabled={tasks.busy} checked={false}
        onChange={() => { tasks.update({ id, label, change: { completed: true } }); }} />
      {card && 'Mark done'}
    </label>
  );
}

function tomorrowMorning() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return date.setHours(9, 0, 0, 0);
}

export function NewTabTodos({ add, busy }: { add: () => void; busy: boolean }) {
  const { client } = useKeeperServices();
  const tasks = useContext(TodoContext);
  const { data, dataUpdatedAt, isError, refetch } = useQuery({
    queryKey: keeperKeys.todos,
    queryFn: ({ signal }) => client.todos.preview({ signal }),
    refetchOnWindowFocus: 'always',
    refetchInterval: 60_000,
  });
  if (tasks === null) return null;
  return (
    <section className={styles.todos} aria-label="TODO" data-todos={data?.items.length ?? 0}>
      <div className={styles.heading}>
        <a href="/todos">TODO</a>
        <button type="button" onClick={add} disabled={busy} aria-label="Start a TODO" title="Start a TODO">
          <Icon name="add" size={18} />
        </button>
        {data !== undefined && data.total > 0 && <a href="/todos">See all ({data.total})</a>}
      </div>
      {isError && <button onClick={() => { void refetch(); }}>Couldn’t load TODOs. Retry</button>}
      {data?.items.map(({ id, label, dueAt }) => (
        <div className={styles.row} key={id}>
          <TodoCheck id={id} label={label} />
          <a className={styles.label} title={label} href={`/todos#${encodeURIComponent(id)}`}>{label}</a>
          {dueAt !== null && <time className={dueAt <= dataUpdatedAt ? styles.due : undefined}
            title={formatReminderDateTime(dueAt)} dateTime={new Date(dueAt).toISOString()}>
            {dueAt <= dataUpdatedAt ? 'Due' : new Date(dueAt).toLocaleString(undefined, {
              month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
            })}
          </time>}
          <button disabled={tasks.busy} aria-label={`Hide ${label} until tomorrow`} title="Hide from new tabs until tomorrow at 9 AM"
            onClick={() => { tasks.update({ id, label, change: { snoozedUntil: tomorrowMorning() } }); }}>
            <Icon name="schedule" size={18} />
          </button>
        </div>
      ))}
    </section>
  );
}
