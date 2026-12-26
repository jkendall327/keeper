import { fireEvent, render, screen } from '@testing-library/react';
import * as fc from 'fast-check';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownPreview } from '../components/MarkdownPreview.tsx';
import { markdown } from '@motioneffector/markdown';

vi.mock('@motioneffector/markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@motioneffector/markdown')>();
  return { ...actual, markdown: vi.fn(actual.markdown) };
});

describe('MarkdownPreview task checkboxes', () => {
  it('renders a large checklist view with one parse per note until a task is clicked', async () => {
    const user = userEvent.setup();
    const onCheckboxToggle = vi.fn();
    vi.mocked(markdown).mockClear();
    const view = <>{Array.from({ length: 100 }, (_, index) => (
      <MarkdownPreview key={index} content={`- [ ] Task ${String(index)}`} onCheckboxToggle={onCheckboxToggle} />
    ))}</>;
    const { unmount } = render(view);

    expect(markdown).toHaveBeenCalledTimes(100);
    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes).toHaveLength(100);
    const task = checkboxes[50];
    if (task === undefined) throw new Error('Missing task');
    await user.click(task);
    expect(markdown).toHaveBeenCalledTimes(101);
    expect(onCheckboxToggle).toHaveBeenCalledWith('- [x] Task 50', 2);

    unmount();
    render(view);
    expect(screen.getAllByRole('checkbox')).toHaveLength(100);
    expect(markdown).toHaveBeenCalledTimes(101);
  });

  it('maps tasks against the latest content after a note update', async () => {
    const user = userEvent.setup();
    const onCheckboxToggle = vi.fn();
    const { rerender } = render(<MarkdownPreview content="- [ ] Original" onCheckboxToggle={onCheckboxToggle} />);
    await user.click(screen.getByRole('checkbox'));

    rerender(<MarkdownPreview content={'New introduction\n\n- [x] Revised'} onCheckboxToggle={onCheckboxToggle} />);
    await user.click(screen.getByRole('checkbox'));
    expect(onCheckboxToggle).toHaveBeenLastCalledWith('New introduction\n\n- [ ] Revised', 20);
  });

  it('toggles exactly the clicked task, whatever surrounds it', () => {
    // Each block says which of its lines are real tasks.
    const text = fc.constantFrom('Buy milk', '**bold** words', '[x] odd text', '[link](https://example.com)', '`code [ ] here`', 'task task', '✓ émoji 🎉');
    const mark = fc.constantFrom(' ', 'x', 'X');
    const task = fc.record({ bullet: fc.constantFrom('-', '*', '+'), mark, text })
      .map(({ bullet, mark, text }) => ({ line: `${bullet} [${mark}] ${text}`, at: bullet.length + 1 }));
    const block = fc.oneof(
      { weight: 4, arbitrary: task.map(({ line, at }) => ({ lines: [line], tasks: [{ line: 0, at }] })) },
      { weight: 1, arbitrary: fc.tuple(task, task).map(([a, b]) => ({
        lines: ['- parent', `  - child`, `    ${a.line}`, `    ${b.line}`],
        tasks: [{ line: 2, at: 4 + a.at }, { line: 3, at: 4 + b.at }],
      })) },
      { weight: 1, arbitrary: fc.tuple(mark, text).map(([m, t]) => ({ lines: [`[${m}] ${t}`], tasks: [] })) },
      { weight: 1, arbitrary: task.map(({ line }) => ({ lines: ['```', line, '```'], tasks: [] })) },
      { weight: 1, arbitrary: text.map(t => ({ lines: [`Notes on ${t}`], tasks: [] })) },
    );

    fc.assert(fc.property(fc.array(block, { minLength: 1, maxLength: 6 }), (blocks) => {
      const lines: string[] = [];
      const tasks: number[] = [];
      for (const { lines: added, tasks: found } of blocks) {
        for (const { line, at } of found) {
          tasks.push([...lines, ...added.slice(0, line), ''].join('\n').length + at);
        }
        lines.push(...added, '');
      }
      const content = lines.join('\n');
      const onCheckboxToggle = vi.fn();
      const { container, unmount } = render(<MarkdownPreview content={content} onCheckboxToggle={onCheckboxToggle} />);
      const boxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
      expect(boxes).toHaveLength(tasks.length);
      boxes.forEach((box, index) => {
        const at = tasks[index] ?? -1;
        fireEvent.click(box);
        const flipped = `${content.slice(0, at)}[${content[at + 1] === ' ' ? 'x' : ' '}]${content.slice(at + 3)}`;
        expect(onCheckboxToggle).toHaveBeenLastCalledWith(flipped, at);
      });
      unmount();
    }), { numRuns: 60 });
  });

  it('ignores task-like markers inside indented code blocks', () => {
    const onCheckboxToggle = vi.fn();
    render(<MarkdownPreview content={'    - [ ] code example\n\n- [ ] actual task'} onCheckboxToggle={onCheckboxToggle} />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onCheckboxToggle).toHaveBeenCalledWith('    - [ ] code example\n\n- [x] actual task', 26);
  });
});
