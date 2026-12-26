import { expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { useAutosizingTextarea } from '../components/note-modal/useAutosizingTextarea.ts';

function Editor({ body }: { body: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutosizingTextarea(ref, body);
  return <div data-testid="panel"><textarea ref={ref} readOnly value={body} /></div>;
}

it('stays where the reader was while a long note grows', () => {
  const { rerender } = render(<Editor body="one" />);
  const panel = screen.getByTestId('panel');
  const field = screen.getByRole('textbox');
  // The test DOM has no layout, so reproduce the clamp: a collapsed field leaves nothing to scroll.
  let top = 0;
  Object.defineProperty(panel, 'scrollTop', {
    get: () => top,
    set: (value: number) => { top = field.style.height === 'auto' ? 0 : value; },
  });
  Object.defineProperty(field, 'scrollHeight', {
    get: () => { if (field.style.height === 'auto') top = 0; return 3000; },
  });
  panel.scrollTop = 2500;
  rerender(<Editor body="one more" />);
  expect(panel.scrollTop).toBe(2500);
  expect(field.style.height).toBe('3000px');
});
