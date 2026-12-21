import { Fragment, useEffect, useId, useRef, useState, type RefObject } from 'react';
import type { SearchFilters, Tag } from '../db/types.ts';
import { useKeeperRouteState } from '../hooks/useKeeperRouteState.ts';
import { hasFilters, toggleTag, validateSearch } from '../search-filters.ts';
import { Icon } from './Icon.tsx';
import { SearchBar } from './SearchBar.tsx';
import styles from './NoteSearch.module.css';

interface NoteSearchProps {
  allTags: Tag[];
  clearSelection: () => void;
  isMobile: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
}

export function NoteSearch({ allTags, clearSelection, isMobile, searchInputRef }: NoteSearchProps) {
  const { filters, setFilters, searchQuery, searchNavigationKey, setSearchQuery } = useKeeperRouteState();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const active = hasFilters(filters);
  const selected = new Set(filters.tags);
  const selectedTags = allTags.filter(tag => selected.has(tag.id));
  const matchAny = filters.match === 'any';

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: Event) => {
      if (event.target instanceof Node && root.current?.contains(event.target) === false) setOpen(false);
    };
    // Collapsing on pointerdown would move the clicked note before mouseup.
    document.addEventListener('click', closeOutside, true);
    return () => {
      document.removeEventListener('click', closeOutside, true);
    };
  }, [open]);

  const change = (next: SearchFilters) => {
    clearSelection();
    void setFilters(next);
  };
  const properties = [
    { label: 'Untagged', selected: filters.count === 'none', key: 'count', value: 'none' },
    { label: '2+ tags', selected: filters.count === 'multiple', key: 'count', value: 'multiple' },
    { label: 'Has links', selected: filters.links === true, key: 'links', value: true },
    { label: 'Inbox', selected: filters.scope === 'inbox', key: 'scope', value: 'inbox' },
    { label: 'Archived', selected: filters.scope === 'archive', key: 'scope', value: 'archive' },
    { label: 'Trash', selected: filters.scope === 'trash', key: 'scope', value: 'trash' },
    { label: 'Duplicates', selected: filters.duplicates === true, key: 'duplicates', value: true },
  ] as const;
  const toggleProperty = (property: typeof properties[number]) => {
    change(validateSearch({ ...filters, [property.key]: property.selected ? undefined : property.value }));
  };
  const chip = (label: string, remove: () => void) => (
    <button className={styles.chip} title={label} aria-label={`Remove filter ${label}`} onClick={() => {
      remove();
      searchInputRef.current?.focus();
    }}>
      <span>{label}</span>
      <Icon name="close" size={15} />
    </button>
  );

  const chips = active && (
    <div className={styles.chips}>
      {selectedTags.map((tag, index) => (
        <Fragment key={tag.id}>
          {index > 0 && <small>{matchAny ? 'OR' : 'AND'}</small>}
          {chip(tag.name, () => { change(toggleTag(filters, tag)); })}
        </Fragment>
      ))}
      {properties.filter(item => item.selected).map(item => (
        <Fragment key={item.key}>{chip(item.label, () => { toggleProperty(item); })}</Fragment>
      ))}
    </div>
  );

  return (
    <div className={styles.root} ref={root} onKeyDownCapture={event => {
      if (open && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        if (event.target !== searchInputRef.current) toggle.current?.focus();
      }
    }}>
      <div className={styles.field}>
        {!isMobile && chips}
        <SearchBar
          ref={searchInputRef}
          isMobile={isMobile}
          value={searchQuery}
          navigationKey={searchNavigationKey}
          onChange={query => {
            clearSelection();
            return setSearchQuery(query);
          }}
        />
        <button
          ref={toggle}
          title="Filters"
          aria-label="Filters"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          className={styles.toggle}
          onClick={() => { setOpen(!open); }}
        >
          <Icon name="tune" size={20} />
        </button>
      </div>
      {isMobile && chips}
      {open && (
        <section className={styles.panel} id={panelId} aria-label="Search filters">
          <div className={styles.heading}>
            <span>Tags</span>
            <div className={styles.mode} role="group" aria-label="Match selected tags">
              <button aria-pressed={!matchAny} onClick={() => { change(validateSearch({ ...filters, match: undefined })); }}>Match all</button>
              <button aria-pressed={matchAny} disabled={filters.count === 'none'} onClick={() => { change({ ...filters, match: 'any' }); }}>Match any</button>
            </div>
            {active && <button className={styles.clear} onClick={() => { change({}); }}>Clear filters</button>}
          </div>
          <div className={styles.options} role="group" aria-label="Tags">
            {allTags.map(tag => (
              <button key={tag.id} aria-pressed={selected.has(tag.id)} onClick={() => { change(toggleTag(filters, tag)); }}>
                {selected.has(tag.id) && <Icon name="check" size={16} />}
                {tag.name}
              </button>
            ))}
          </div>
          <div className={styles.options} role="group" aria-label="Note properties">
            {properties.map(item => (
              <button key={item.label} aria-pressed={item.selected} onClick={() => { toggleProperty(item); }}>
                {item.selected && <Icon name="check" size={16} />}
                {item.label}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
