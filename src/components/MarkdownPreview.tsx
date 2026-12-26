import { useRef, useEffect } from 'react';
import { clsx } from 'clsx';
import { markdown } from '@motioneffector/markdown';
import { highlightHtml } from '../utils/search-highlights.ts';
import { escapeHtml } from '../utils/html.ts';
import styles from './MarkdownPreview.module.css';

interface MarkdownPreviewProps {
  content: string;
  requireImage?: boolean;
  searchQuery?: string;
  substringSearch?: boolean;
  /** Resolve to false if the change was not saved, to restore the checkbox. */
  onCheckboxToggle?: (newContent: string, markerIndex: number) => Promise<boolean> | undefined;
  className?: string;
}

interface TaskCheckboxMarker {
  index: number;
  checked: boolean;
}

const markdownOptions = {
  breaks: true,
  linkTarget: '_blank',
  gfm: true,
} as const;

// Keep previews across tag switches, where cards unmount and React's component
// memoization is lost. Bound both entry count and retained source/HTML size.
const previewCache = new Map<string, string>();
const MAX_CACHED_PREVIEWS = 2048;
const MAX_CACHE_CHARACTERS = 2_000_000;
let cachedCharacters = 0;

function renderPreview(content: string): string {
  const cached = previewCache.get(content);
  if (cached !== undefined) {
    previewCache.delete(content);
    previewCache.set(content, cached);
    return cached;
  }

  let rawHtml: string;
  try {
    rawHtml = markdown(content, markdownOptions);
  } catch (err: unknown) {
    console.warn('Markdown rendering failed, showing raw content:', err);
    return escapeHtml(content);
  }

  let html = rawHtml.replaceAll(/media:\/\/([a-f0-9-]+)/gi, '/api/media/$1');
  html = html.replaceAll(' target="_blank"', '');
  html = html.replaceAll('<a href=', '<a target="_blank" rel="noopener noreferrer" href=');

  const size = content.length + html.length;
  if (size <= MAX_CACHE_CHARACTERS) {
    while (previewCache.size >= MAX_CACHED_PREVIEWS || cachedCharacters + size > MAX_CACHE_CHARACTERS) {
      const oldest = previewCache.entries().next().value;
      if (oldest === undefined) break;
      previewCache.delete(oldest[0]);
      cachedCharacters -= oldest[0].length + oldest[1].length;
    }
    previewCache.set(content, html);
    cachedCharacters += size;
  }
  return html;
}

function taskCheckboxMarkers(content: string): TaskCheckboxMarker[] {
  const candidates: TaskCheckboxMarker[] = [];
  const checkboxPattern = /\[( |x|X)\](?=[ \t]+\S)/g;
  let match: RegExpExecArray | null;
  while ((match = checkboxPattern.exec(content)) !== null) {
    candidates.push({ index: match.index, checked: match[1] !== ' ' });
  }

  if (candidates.length === 0) return [];

  let markerPrefix = 'KEEPERTASKMARKER';
  while (content.includes(markerPrefix)) markerPrefix += 'X';

  let markedContent = content;
  for (const [candidateIndex, candidate] of [...candidates.entries()].reverse()) {
    const insertionIndex = candidate.index + 4;
    markedContent =
      markedContent.slice(0, insertionIndex) +
      `${markerPrefix}${String(candidateIndex)}END` +
      markedContent.slice(insertionIndex);
  }

  let markedHtml: string;
  try {
    markedHtml = markdown(markedContent, markdownOptions);
  } catch {
    return [];
  }

  const template = document.createElement('template');
  template.innerHTML = markedHtml;
  const markerPattern = new RegExp(`${markerPrefix}(\\d+)END`);

  return Array.from(template.content.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).flatMap(
    (checkbox) => {
      const markerMatch = checkbox.closest('li')?.textContent.match(markerPattern);
      if (markerMatch?.[1] === undefined) return [];
      const candidate = candidates[Number(markerMatch[1])];
      return candidate === undefined ? [] : [candidate];
    },
  );
}

export function MarkdownPreview({
  content,
  requireImage = false,
  onCheckboxToggle,
  className = '',
  searchQuery = '',
  substringSearch = false,
}: MarkdownPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const html = highlightHtml(renderPreview(content), searchQuery, substringSearch);

  // Add checkbox interactivity
  useEffect(() => {
    if (containerRef.current === null || onCheckboxToggle === undefined) return;

    const container = containerRef.current;
    const checkboxes = container.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    // Mapping rendered tasks back to source requires another Markdown parse.
    // Defer that work until a task is actually toggled, rather than doing it
    // for every checklist in a large note grid when the view opens.
    let markers: TaskCheckboxMarker[] | undefined;

    const handleCheckboxClick = (checkbox: HTMLInputElement, index: number) => {
      markers ??= taskCheckboxMarkers(content);
      const targetMatch = markers[index] ?? null;

      if (targetMatch !== null) {
        // Toggle the checkbox in the markdown
        const newContent =
          content.slice(0, targetMatch.index) +
          (targetMatch.checked ? '[ ]' : '[x]') +
          content.slice(targetMatch.index + 3);
        void onCheckboxToggle(newContent, targetMatch.index)?.then(saved => {
          if (!saved) checkbox.checked = targetMatch.checked;
        });
      }
    };

    // Attach click handlers — remove disabled attribute so clicks fire
    const handlers: (() => void)[] = [];
    checkboxes.forEach((checkbox, index) => {
      checkbox.removeAttribute('disabled');
      const handler = (event: Event) => {
        event.stopPropagation();
        handleCheckboxClick(checkbox, index);
      };
      checkbox.addEventListener('click', handler);
      handlers.push(() => {
        checkbox.removeEventListener('click', handler);
      });
    });

    return () => {
      handlers.forEach((cleanup) => { cleanup(); });
    };
  }, [content, onCheckboxToggle, html]);

  if (requireImage && !html.includes('<img ')) return null;

  return (
    <div
      ref={containerRef}
      className={clsx(styles.root, className)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
