import { isPublicHttpUrlByProtocolAndHost } from './url-safety.ts';

// Some browsers copy a single still PNG alongside the original GIF's <img>.
// Read only the source from an inert template. Never insert clipboard HTML.
function gifSource(clipboard: DataTransfer): string | null {
  const template = document.createElement('template');
  template.innerHTML = clipboard.getData('text/html');
  const images = template.content.querySelectorAll('img');
  const plain = clipboard.getData('text/plain').trim();
  const uri = clipboard.getData('text/uri-list').trim();
  const source = images.length === 1 && template.content.textContent.trim() === ''
    ? images[0]?.getAttribute('src') : null;
  for (const value of [source, uri, plain]) {
    if (value === null || value === undefined || !/^https?:\/\/\S+$/i.test(value)) continue;
    const url = URL.parse(value);
    if (url?.username !== '' || url.password !== '' || !isPublicHttpUrlByProtocolAndHost(url)) continue;
    if (/\.gif$/i.test(url.pathname) || url.searchParams.get('format')?.toLowerCase() === 'gif') {
      return url.href.replaceAll('(', '%28').replaceAll(')', '%29');
    }
  }
  return null;
}

export function clipboardImages(clipboard: DataTransfer): (File | string)[] {
  const files = Array.from(clipboard.items).flatMap(item => {
    const file = item.type.startsWith('image/') ? item.getAsFile() : null;
    return file === null ? [] : [file];
  });
  if (files.length > 1 || files[0]?.type === 'image/gif') return files;
  const source = gifSource(clipboard);
  return source === null ? files : [source];
}
