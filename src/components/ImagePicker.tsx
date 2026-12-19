import { useEffect, useRef } from 'react';
import { IMAGE_TYPES } from '../db/types.ts';
import type { useDraftImages } from '../hooks/useDraftImages.ts';
import { Icon } from './Icon.tsx';
import styles from './ImagePicker.module.css';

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

interface ImagePickerProps {
  draft: ReturnType<typeof useDraftImages>;
  disabled: boolean;
  onPick: (files: File[]) => void;
}

export function ImagePicker({ draft, disabled, onPick }: ImagePickerProps) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      {draft.images.length > 0 && (
        <div className={styles.previews} data-image-previews>
          {draft.images.map((image, index) => (
            <DraftImage key={index} file={image} disabled={disabled} remove={() => { draft.remove(index); }} />
          ))}
        </div>
      )}
      <input hidden type="file" multiple ref={picker} accept={IMAGE_TYPES.join(',')} aria-label="Choose images"
        onChange={event => {
          onPick(Array.from(event.target.files ?? []));
          event.target.value = '';
        }} />
      <button type="button" disabled={disabled} title="Add images" aria-label="Add images"
        onMouseDown={event => { event.preventDefault(); }}
        onClick={() => { picker.current?.click(); }}>
        <Icon name="add_photo_alternate" size={22} />
      </button>
    </>
  );
}
