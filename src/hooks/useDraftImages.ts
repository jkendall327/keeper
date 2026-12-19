import { useState } from 'react';
import { IMAGE_TYPES, MAX_IMAGE_BYTES } from '../db/types.ts';

export function useDraftImages() {
  const [images, setImages] = useState<(File | string)[]>([]);
  const [error, setError] = useState('');

  function attach(files: (File | string)[]) {
    if (files.length === 0) return false;
    const next = [...images, ...files];
    if (files.some(file => typeof file !== 'string' && (!IMAGE_TYPES.includes(file.type) || file.size === 0))) {
      setError('Choose a PNG, JPEG, GIF, WebP, AVIF or BMP image.');
      return false;
    }
    if (next.reduce((size, file) => size + (typeof file === 'string' ? 0 : file.size), 0) > MAX_IMAGE_BYTES) {
      setError('Images must total 50 MB or less.');
      return false;
    }
    setError('');
    setImages(next);
    return true;
  }

  function remove(index: number) {
    setImages(images.filter((_, i) => i !== index));
    setError('');
  }

  function clear() {
    setImages([]);
    setError('');
  }

  function withCaption(caption: string) {
    const links = images.filter(image => typeof image === 'string').map(url => `![GIF](${url})`);
    return {
      body: [caption.trim(), ...links].filter(part => part !== '').join('\n\n'),
      images: images.filter(image => typeof image !== 'string'),
    };
  }

  return { images, error, attach, remove, clear, withCaption };
}
