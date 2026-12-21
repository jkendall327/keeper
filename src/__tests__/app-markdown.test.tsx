import { describe, it, expect } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getTestDB, renderApp } from './app-test-utils';

describe('App markdown editing', () => {
  async function openModalWithBody(user: ReturnType<typeof userEvent.setup>, body: string) {
    const createInput = await screen.findByPlaceholderText('Take a note...');
    await user.type(createInput, 'opener');
    await user.keyboard('{Enter}');

    const noteCard = await screen.findByText('opener');
    await user.click(noteCard);

    const bodyInput = await screen.findByPlaceholderText('Note');
    await user.clear(bodyInput);
    await user.type(bodyInput, body);
    return bodyInput;
  }

  it('pressing Enter on a list item inserts a new bullet on the next line', async () => {
    const user = userEvent.setup();
    await renderApp();

    const bodyInput = await openModalWithBody(user, '- first item');

    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(bodyInput).toHaveValue('- first item\n- ');
    });
  });

  it('pressing Enter on an empty bullet removes the bullet', async () => {
    const user = userEvent.setup();
    await renderApp();

    const bodyInput = await openModalWithBody(user, '- item');

    await user.keyboard('{Enter}'); // creates "- item\n- "
    await user.keyboard('{Enter}'); // empty bullet → removed

    await waitFor(() => {
      expect(bodyInput).toHaveValue('- item\n');
    });
  });

  it('replaces selected text when continuing a bullet list', async () => {
    const user = userEvent.setup();
    await renderApp();
    const bodyInput = await openModalWithBody(user, '- first selected tail') as HTMLTextAreaElement;
    bodyInput.setSelectionRange(7, 16);
    await user.keyboard('{Enter}');
    expect(bodyInput).toHaveValue('- first\n-  tail');
  });

  it('shows the same linked GIF in the grid and the editor until the image markup is removed', async () => {
    const user = userEvent.setup();
    const url = 'https://example.com/loop.gif?x=1&y=2';
    const image = `![GIF](${url})`;
    await getTestDB().updateAppSettings({ linkPreviewFetchEnabled: false });
    await getTestDB().createNote({ body: `Caption\n\n${image}` });
    await renderApp();

    const thumbnail = await screen.findByAltText('GIF');
    expect(thumbnail).toHaveAttribute('src', url);
    await user.click(thumbnail);
    const editor = within(screen.getByRole('dialog', { name: 'Edit note' }));
    expect(editor.getByAltText('GIF')).toHaveAttribute('src', url);

    fireEvent.change(editor.getByPlaceholderText('Note'), { target: { value: '`' + image + '`' } });
    expect(editor.queryByAltText('GIF')).toBeNull();
    expect(editor.queryByText(image)).toBeNull();
  });

  it('keeps text typed while an image paste is still loading', async () => {
    const user = userEvent.setup();
    await renderApp();
    const bodyInput = await openModalWithBody(user, 'Original') as HTMLTextAreaElement;
    let resolveBuffer!: (buffer: ArrayBuffer) => void;
    const pendingBuffer = new Promise<ArrayBuffer>((resolve) => { resolveBuffer = resolve; });
    const image = new File(['image'], 'pasted.png', { type: 'image/png' });
    image.arrayBuffer = () => pendingBuffer;
    fireEvent.paste(bodyInput, {
      clipboardData: { items: [{ type: 'image/png', getAsFile: () => image }] },
    });
    await user.type(bodyInput, ' typed during upload');
    await act(async () => { resolveBuffer(new ArrayBuffer(1)); await pendingBuffer; });
    await waitFor(() => { expect(bodyInput.value).toContain('media://'); });
    expect(bodyInput.value).toContain('Original typed during upload');
  });
});
