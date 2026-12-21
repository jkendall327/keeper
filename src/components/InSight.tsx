import { useContext, useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { SightContext, useSight, type Change, type Sight } from '../hooks/useSight.ts';
import { NewTabTodos, TodoProvider } from './Todos.tsx';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { keeperKeys } from '../hooks/keeper-keys.ts';
import { useKeeperServices } from '../services.ts';
import type { NoteDraft } from '../db/db-client.ts';
import { ImagePicker } from './ImagePicker.tsx';
import { useDraftImages } from '../hooks/useDraftImages.ts';
import { TODO_TAG, SIGHT_LIMIT, type NoteId, type SightNote } from '../db/types.ts';
import { Icon } from './Icon.tsx';
import { MarkdownPreview } from './MarkdownPreview.tsx';
import { clipboardImages } from '../utils/clipboard-images.ts';
import { getImageUrl } from '../utils/image-url.ts';
import styles from './InSight.module.css';

export function SightProvider({ children, newTab = false }: { children: ReactNode; newTab?: boolean }) {
  const sight = useSight(newTab);
  return (
    <SightContext.Provider value={sight}>
      {children}
      {sight.replacement !== null && <ReplaceDialog sight={sight} change={sight.replacement} />}
      {sight.error !== null && (
        <div role="alert" className={styles.error}>
          {sight.error}
          <button onClick={sight.retry} aria-label="Refresh notes in sight"><Icon name="refresh" /></button>
        </div>
      )}
    </SightContext.Provider>
  );
}

function ReplaceDialog({ sight, change }: { sight: Sight; change: Change }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  return (
    <dialog ref={ref} className={styles.dialog} aria-labelledby="replace-title" onCancel={sight.cancel}>
      <h2 id="replace-title">Which note should this replace?</h2>
      <p>The note you replace will stay in your inbox.</p>
      {sight.notes.map(note => {
        const thumbnail = getImageUrl(note.body) ?? embeddedImage(note.body);
        return (
          <button key={note.id} disabled={sight.busy} onClick={() => { sight.replace(change, note.id); }}>
            {thumbnail !== null && <img src={thumbnail} alt="" referrerPolicy="no-referrer" />}
            {note.title !== '' ? note.title : note.body.replace(/!\[[^\]]*\]\(media:\/\/[^)]+\)/g, 'Image')}
          </button>
        );
      })}
      <button onClick={sight.cancel} disabled={sight.busy}>Cancel</button>
    </dialog>
  );
}

export function SightButton({ id, className }: { id: NoteId; className: string | undefined }) {
  const sight = useContext(SightContext);
  if (sight === null) return null;
  const active = sight.notes.some(note => note.id === id);
  const label = active ? 'Remove from sight' : 'Keep in sight';
  return (
    <button
      type="button" className={className} disabled={!sight.ready || sight.busy}
      title={label} aria-label={label} aria-pressed={active}
      onClick={event => {
        event.stopPropagation();
        sight.apply({ action: active ? 'dismiss' : 'keep', id });
      }}
    >
      <Icon name="visibility" className={active ? styles.active : ''} />
    </button>
  );
}

function remaining(ms: number) {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes <= 60) return `${String(minutes)}m`;
  if (minutes <= 1440) return `${String(Math.ceil(minutes / 60))}h`;
  return `${String(Math.ceil(minutes / 1440))}d`;
}

export function SightExpiry({ id, compact = false }: { id: NoteId; compact?: boolean }) {
  const sight = useContext(SightContext);
  const dialog = useRef<HTMLDialogElement>(null);
  const note = sight?.notes.find(item => item.id === id);
  if (sight === null || note === undefined) return null;
  const { expiresAt } = note;
  const summary = expiresAt === null ? 'No expiry' : remaining(expiresAt - sight.now);
  const detail = expiresAt === null
    ? 'In sight until you remove it.'
    : `Leaves In sight on ${new Date(expiresAt).toLocaleString()}.`;
  function setExpiry(autoExpire: boolean) {
    dialog.current?.close();
    sight?.apply({ action: 'keep', id, autoExpire });
  }
  return (
    <>
      <button type="button" className={compact ? styles.renew : styles.editorExpiry}
        disabled={sight.busy} aria-label="Change In sight expiry" aria-haspopup="dialog"
        title={detail} onClick={() => { dialog.current?.showModal(); }}>
        <Icon name="update" size={17} />
        {compact ? summary : `In sight · ${summary}`}
      </button>
      <dialog ref={dialog} className={styles.dialog} aria-label="In sight expiry"
        onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
        <h2>In sight</h2>
        <p>{detail}</p>
        <button type="button" onClick={() => { setExpiry(true); }}>
          {expiresAt === null ? 'Expire in 7 days' : 'Renew for 7 days'}
        </button>
        {expiresAt !== null && (
          <button type="button" onClick={() => { setExpiry(false); }}>Keep until removed</button>
        )}
        <button type="button" onClick={() => { dialog.current?.close(); }}>Cancel</button>
      </dialog>
    </>
  );
}

function embeddedImage(body: string) {
  const source = /!\[[^\]]*\]\(((?:https?:\/\/|media:\/\/)[^\s)]+)\)/i.exec(body)?.[1];
  return source?.replace(/^media:\/\//i, '/api/media/') ?? null;
}

function SightContent({ note }: { note: SightNote }) {
  const image = getImageUrl(note.body);
  const [failed, setFailed] = useState<string | null>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  const fullImage = useRef<HTMLImageElement>(null);
  return (
    <div className={styles.content} onClick={event => {
      const target = event.target;
      if (!(target instanceof HTMLImageElement) || target.closest('a, dialog') !== null || fullImage.current === null) return;
      fullImage.current.src = target.src;
      fullImage.current.alt = target.alt;
      viewer.current?.showModal();
    }}>
      {note.title !== '' && <strong>{note.title}</strong>}
      {image !== null && failed !== image ? (
        <a href={image} rel="noreferrer">
          <img src={image} alt={note.title !== '' ? note.title : 'Image note'} referrerPolicy="no-referrer" onError={() => { setFailed(image); }} />
        </a>
      ) : <MarkdownPreview content={note.body} />}
      <dialog className={styles.viewer} aria-label="Image preview" ref={viewer}
        onClick={() => { viewer.current?.close(); }} onClose={() => { fullImage.current?.removeAttribute('src'); }}>
        <img ref={fullImage} alt="" referrerPolicy="no-referrer" />
      </dialog>
    </div>
  );
}

const TODO_PREFIX = /^\s*todo:\s*/i;

function SightPage() {
  const sight = useContext(SightContext);
  const [body, setBody] = useState('');
  const [pinned, setPinned] = useState(false);
  const draft = useDraftImages();
  const [dragging, setDragging] = useState(false);
  const caption = useRef<HTMLInputElement>(null);

  const { client } = useKeeperServices();
  const cache = useQueryClient();
  const todo = TODO_PREFIX.test(body);
  const text = body.replace(TODO_PREFIX, '');
  const createTodo = useMutation({
    networkMode: 'always',
    mutationFn: (input: NoteDraft) => client.notes.create({ ...input, initialTagNames: [TODO_TAG] }),
    onSuccess: async () => {
      clearDraft();
      await cache.invalidateQueries({ queryKey: keeperKeys.todos });
    },
  });

  const resetTodo = createTodo.reset;
  useEffect(() => {
    if (!createTodo.isSuccess) return;
    const timer = window.setTimeout(resetTodo, 3000);
    return () => { window.clearTimeout(timer); };
  }, [createTodo.isSuccess, resetTodo]);

  function clearDraft() {
    setBody('');
    setPinned(false);
    draft.clear();
  }

  function attach(files: (File | string)[]) {
    if (sight === null || sight.busy || createTodo.isPending || sight.replacement !== null) return;
    if (draft.attach(files)) caption.current?.focus();
  }

  const pasteImages = useEffectEvent((event: ClipboardEvent) => {
    const clipboard = event.clipboardData;
    if (clipboard === null || document.querySelector('dialog[open]') !== null) return;
    const files = clipboardImages(clipboard);
    if (files.length === 0) return;
    event.preventDefault();
    attach(files);
  });
  useEffect(() => {
    const paste = (event: ClipboardEvent) => { pasteImages(event); };
    window.addEventListener('paste', paste);
    return () => { window.removeEventListener('paste', paste); };
  }, []);

  if (sight === null) return null;
  const { notes, ready, apply } = sight;
  const busy = sight.busy || createTodo.isPending;
  const submitLabel = todo ? 'Add TODO' : 'Keep in sight';
  const canSave = (todo || ready) && !busy && (text.trim() !== '' || draft.images.length > 0);
  return (
    <main className={styles.page} data-dragging={dragging}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }}
      onDrop={event => {
        setDragging(false);
        if (event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        attach(Array.from(event.dataTransfer.files));
      }}
    >
      <title>In sight · Keeper</title>
      <div className={styles.sheet} style={{ '--slots': notes.length } as CSSProperties}>
        <header>
          <Icon name="visibility" size={28} className={styles.eye} />
          <h1>In sight</h1>
          <span className={styles.count}>{notes.length} / {SIGHT_LIMIT}</span>
          <a href="/inbox">Open Keeper <Icon name="north_east" size={16} /></a>
        </header>
        {ready && notes.length === 0 && <p className={styles.empty}>Keep up to five notes here.</p>}
        <ul className={styles.list}>
          {notes.map(note => (
            <li key={note.id}>
              <SightContent note={note} />
              <SightExpiry id={note.id} compact />
              <button disabled={busy} title="Remove from sight" aria-label="Remove from sight"
                onClick={() => { apply({ action: 'dismiss', id: note.id }); }}>
                <Icon name="close" size={20} />
              </button>
            </li>
          ))}
        </ul>
        <NewTabTodos busy={busy} add={() => {
          if (!todo) setBody(`todo: ${body}`);
          caption.current?.focus();
        }} />
        <form className={styles.capture} onSubmit={event => {
          event.preventDefault();
          if (!canSave) return;
          const input = { pinned, ...draft.withCaption(text) };
          if (todo) createTodo.mutate(input);
          else apply({ action: 'create', ...input, saved: clearDraft });
        }}>
          <ImagePicker draft={draft} disabled={busy} onPick={attach} />
          <input ref={caption} placeholder="Add a thought…" aria-label="Add a thought" value={body} readOnly={busy} spellCheck
            onChange={event => { if (!createTodo.isIdle) resetTodo(); setBody(event.target.value); }} />
          <button type="button" title="Pin in Keeper" aria-label="Pin in Keeper" aria-pressed={pinned} disabled={busy}
            onClick={() => { setPinned(!pinned); }}>
            <Icon name="push_pin" size={20} className={pinned ? styles.active : ''} />
          </button>
          <button type="submit" disabled={!canSave} title={submitLabel} aria-label={submitLabel}>
            <Icon name="arrow_upward" size={20} />
          </button>
        </form>
        {createTodo.isSuccess && <p role="status" className={styles.saved}>Saved to TODO</p>}
        {createTodo.isError && <p role="alert" className={styles.imageError}>Couldn’t save TODO. Try again.</p>}
        {draft.error !== '' && <p role="alert" className={styles.imageError}>{draft.error}</p>}
      </div>
    </main>
  );
}

export function NewTab() {
  return <TodoProvider><SightProvider newTab><SightPage /></SightProvider></TodoProvider>;
}
