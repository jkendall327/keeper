import { useContext, useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { SightContext, useSight, type Change, type Sight } from '../hooks/useSight.ts';
import { IMAGE_TYPES, MAX_IMAGE_BYTES, SIGHT_LIMIT, type NoteId, type SightNote } from '../db/types.ts';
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
  const label = active ? 'Remove from sight' : 'Keep in sight for 3 days';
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

function DraftImage({ file, remove, disabled }: { file: File | string; remove: () => void; disabled: boolean }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (typeof file === 'string') return;
    const url = URL.createObjectURL(file);
    if (ref.current !== null) ref.current.src = url;
    return () => { URL.revokeObjectURL(url); };
  }, [file]);
  const name = typeof file === 'string' ? 'GIF' : file.name;
  return (
    <div className={styles.thumbnail}>
      <img ref={ref} alt={name} src={typeof file === 'string' ? file : undefined} referrerPolicy="no-referrer" />
      <button type="button" aria-label={`Remove ${name}`} disabled={disabled} onClick={remove}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

function SightPage() {
  const sight = useContext(SightContext);
  const [body, setBody] = useState('');
  const [pinned, setPinned] = useState(false);
  const [images, setImages] = useState<(File | string)[]>([]);
  const [imageError, setImageError] = useState('');
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const caption = useRef<HTMLInputElement>(null);

  function attach(files: (File | string)[]) {
    if (files.length === 0 || sight === null || sight.busy || sight.replacement !== null) return;
    const next = [...images, ...files];
    if (files.some(file => typeof file !== 'string' && (!IMAGE_TYPES.includes(file.type) || file.size === 0))) {
      setImageError('Choose a PNG, JPEG, GIF, WebP, AVIF or BMP image.');
      return;
    }
    if (next.reduce((size, file) => size + (typeof file === 'string' ? 0 : file.size), 0) > MAX_IMAGE_BYTES) {
      setImageError('Images must total 50 MB or less.');
      return;
    }
    setImageError('');
    setImages(next);
    caption.current?.focus();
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
  const { notes, busy, ready, apply, now } = sight;
  const canSave = ready && !busy && (body.trim() !== '' || images.length > 0);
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
        {ready && notes.length === 0 && <p className={styles.empty}>Keep up to five notes here for three days each.</p>}
        <ul className={styles.list}>
          {notes.map(note => (
            <li key={note.id}>
              <SightContent note={note} />
              <button
                className={styles.renew} disabled={busy} aria-label="Renew for 3 days"
                title={`Renew for 3 days · Expires ${new Date(note.expiresAt).toLocaleString()}`}
                onClick={() => { apply({ action: 'keep', id: note.id }); }}
              >
                <Icon name="update" size={17} />
                {remaining(note.expiresAt - now)}
              </button>
              <button disabled={busy} title="Remove from sight" aria-label="Remove from sight"
                onClick={() => { apply({ action: 'dismiss', id: note.id }); }}>
                <Icon name="close" size={20} />
              </button>
            </li>
          ))}
        </ul>
        <form className={styles.capture} onSubmit={event => {
          event.preventDefault();
          if (!canSave) return;
          const links = images.filter(image => typeof image === 'string').map(url => `![GIF](${url})`);
          apply({
            action: 'create', pinned,
            body: [body.trim(), ...links].filter(part => part !== '').join('\n\n'),
            images: images.filter(image => typeof image !== 'string'),
            saved: () => { setBody(''); setPinned(false); setImages([]); setImageError(''); },
          });
        }}>
          {images.length > 0 && (
            <div className={styles.previews}>
              {images.map((image, index) => (
                <DraftImage key={index} file={image} disabled={busy} remove={() => {
                  setImages(images.filter((_, i) => i !== index));
                  setImageError('');
                }} />
              ))}
            </div>
          )}
          <input hidden type="file" multiple ref={picker} accept={IMAGE_TYPES.join(',')} aria-label="Choose images"
            onChange={event => {
              attach(Array.from(event.target.files ?? []));
              event.target.value = '';
            }} />
          <button type="button" disabled={busy} title="Add images" aria-label="Add images"
            onClick={() => { picker.current?.click(); }}>
            <Icon name="add_photo_alternate" size={22} />
          </button>
          <input ref={caption} placeholder="Add a thought…" aria-label="Add a thought" value={body} readOnly={busy}
            onChange={event => { setBody(event.target.value); }} />
          <button type="button" title="Pin in Keeper" aria-label="Pin in Keeper" aria-pressed={pinned} disabled={busy}
            onClick={() => { setPinned(!pinned); }}>
            <Icon name="push_pin" size={20} className={pinned ? styles.active : ''} />
          </button>
          <button type="submit" disabled={!canSave} title="Keep in sight for 3 days" aria-label="Keep in sight for 3 days">
            <Icon name="arrow_upward" size={20} />
          </button>
        </form>
        {imageError !== '' && <p role="alert" className={styles.imageError}>{imageError}</p>}
      </div>
    </main>
  );
}

export function NewTab() {
  return <SightProvider newTab><SightPage /></SightProvider>;
}
