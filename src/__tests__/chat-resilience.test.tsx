import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ChatOptions, LLMClient, Message } from '@motioneffector/llm';
import { ChatView } from '../components/ChatView.tsx';
import { createHttpClient } from '../db/db-client.ts';
import { KeeperServicesProvider } from '../KeeperServicesProvider.tsx';
import { getTestApiFetch, getTestDB, renderApp } from './app-test-utils.tsx';

const HISTORY = 'keeper-chat-conversations';

/** A model whose reply arrives in pieces chosen by the test, against the real server. */
function setup(apiFetch = getTestApiFetch()) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }))));
  const replies: { push: (text: string) => void; end: () => void; signal: AbortSignal | undefined }[] = [];
  const requests: Message[][] = [];
  const client: LLMClient = {
    chat: vi.fn(),
    stream(messages: Message[], options?: ChatOptions) {
      requests.push(messages);
      const queue: (string | null)[] = [];
      let wake = () => { /* Replaced while the reader waits. */ };
      const add = (item: string | null) => { queue.push(item); wake(); };
      replies.push({ push: add, end: () => { add(null); }, signal: options?.signal });
      return (async function* () {
        for (;;) {
          const item = queue.shift();
          if (item === null) return;
          if (item !== undefined) yield item;
          else await new Promise<void>(resolve => { wake = resolve; });
        }
      })();
    },
    createConversation: vi.fn(),
    getModel: () => 'test-model',
    setModel: vi.fn(),
    estimateChat: vi.fn().mockReturnValue({ prompt: 0, available: 4096 }),
  };
  const keeper = createHttpClient(apiFetch);
  const onMutation = vi.fn();
  const view = render(
    <KeeperServicesProvider value={{ client: keeper, apiFetch }}>
      <ChatView client={client} keeper={keeper} apiKey="test-key" advancedModeEnabled={false} onMutation={onMutation} />
    </KeeperServicesProvider>,
  );
  const reply = async (index: number) => {
    await waitFor(() => { expect(replies.length).toBeGreaterThan(index); });
    const found = replies[index];
    if (found === undefined) throw new Error('Missing reply');
    return found;
  };
  return { ...view, reply, requests, onMutation, input: screen.getByPlaceholderText('Ask about your notes...') };
}

async function flush(action: () => void) {
  await act(async () => { action(); await new Promise(resolve => setTimeout(resolve, 0)); });
}

const deleteCall = (id: string) => `\`\`\`tool_call\n{"name":"delete_note","args":{"id":"${id}"}}\n\`\`\``;

describe('chat', () => {
  it('starts as soon as a key is saved in settings and stops when it is cleared', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }))));
    expect(await screen.findByText('API key required')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Open settings' }));
    await user.type(screen.getByLabelText('OpenRouter API Key'), 'sk-or-test');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByPlaceholderText('Ask about your notes...')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear key' }));
    expect(await screen.findByText('API key required')).toBeInTheDocument();
  });

  it('keeps a reply in progress when a linked note is opened', async () => {
    const note = await getTestDB().createNote({ title: 'Current title', body: 'Body' });
    localStorage.setItem(HISTORY, JSON.stringify([{
      id: 'chat', title: 'Old', updatedAt: 1,
      messages: [{ role: 'tool', content: 'Displayed 1 note.', toolResult: {
        name: 'display_notes', result: 'Displayed 1 note.', needsConfirmation: false,
        noteLinks: [{ id: note.id, status: 'found', note: {
          id: note.id, title: 'Old title', bodyPreview: 'Body', tags: [], pinned: false, archived: false, trashed: false,
          updated_at: note.updated_at,
        } }],
      } }],
    }]));
    const { input, reply } = setup();
    const badge = await screen.findByRole('button', { name: /Open note Current title/ });
    fireEvent.change(input, { target: { value: 'And now?' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const answer = await reply(0);
    // Opening a note refreshes every link, here because it was renamed elsewhere.
    await getTestDB().updateNote({ id: note.id, title: 'Newer title' });
    fireEvent.click(badge);
    expect(await screen.findByRole('dialog', { name: 'Edit note' })).toBeVisible();
    await screen.findByRole('button', { name: /Open note Newer title/ });
    await flush(() => { answer.push('Here you go'); answer.end(); });
    expect(await screen.findByText('Here you go')).toBeVisible();
    expect(screen.getAllByText('And now?').length).toBeGreaterThan(0);
    await waitFor(() => { expect(localStorage.getItem(HISTORY)).toContain('Here you go'); });
  });

  it('keeps what it did, and carries on, after a confirmed delete', async () => {
    const note = await getTestDB().createNote({ body: 'Old list' });
    const { input, reply, onMutation } = setup();
    fireEvent.change(input, { target: { value: 'Replace my list' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const first = await reply(0);
    await flush(() => { first.push(deleteCall(note.id)); first.end(); });
    expect(onMutation).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, delete' }));
    // The model may need another tool before it is finished.
    const second = await reply(1);
    await flush(() => { second.push('```tool_call\n{"name":"create_note","args":{"body":"New list"}}\n```'); second.end(); });
    const third = await reply(2);
    expect((await getTestDB().getAllNotes()).map(item => item.body)).toEqual(['New list']);
    await flush(() => { third.push('Done'); third.end(); });
    expect(await screen.findByText('Done')).toBeVisible();
    expect(onMutation).toHaveBeenCalledTimes(2);
  });

  it('still shows a completed delete when the next request fails', async () => {
    const note = await getTestDB().createNote({ body: 'Old list' });
    const api = getTestApiFetch();
    let failing = false;
    const { input, reply } = setup((request, init) => failing && request === '/api/tags'
      ? Promise.reject(new TypeError('Disconnected')) : api(request, init));
    fireEvent.change(input, { target: { value: 'Delete it' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const first = await reply(0);
    await flush(() => { first.push(deleteCall(note.id)); first.end(); });
    failing = true;
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, delete' }));
    expect(await screen.findByText(/Error: Disconnected/)).toBeVisible();
    expect(screen.getByText(`Note "${note.id}" moved to trash.`)).toBeVisible();
  });

  it('stops the model when the chat closes', async () => {
    const { input, reply, unmount } = setup();
    fireEvent.change(input, { target: { value: 'Write a lot' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const answer = await reply(0);
    await flush(() => { answer.push('```tool_call\n{"name":"create_note","args":{"body":"Unseen"}}\n```'); });
    unmount();
    expect(answer.signal?.aborted).toBe(true);
    await flush(() => { answer.end(); });
    expect(await getTestDB().getAllNotes()).toEqual([]);
  });

  it('refreshes the library after changes but not after lookups', async () => {
    const { input, reply, onMutation } = setup();
    fireEvent.change(input, { target: { value: 'Look, then write' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const first = await reply(0);
    await flush(() => { first.push('```tool_call\n{"name":"list_tags","args":{}}\n```'); first.end(); });
    const second = await reply(1);
    expect(onMutation).not.toHaveBeenCalled();
    await flush(() => { second.push('```tool_call\n{"name":"create_note","args":{"body":"New"}}\n```'); second.end(); });
    await reply(2);
    expect(onMutation).toHaveBeenCalledTimes(1);
  });

  it('keeps the cursor in the message box and leaves unfinished input-method text alone', async () => {
    const { input, reply, requests } = setup();
    input.focus();
    fireEvent.change(input, { target: { value: '日本' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(input).toHaveValue('日本');
    fireEvent.keyDown(input, { key: 'Enter' });
    const answer = await reply(0);
    expect(input).toHaveFocus();
    expect(input).toBeEnabled();
    await flush(() => { answer.push('Yes'); answer.end(); });
    await screen.findByText('Yes');
    expect(input).toHaveFocus();
    expect(requests).toHaveLength(1);
  });

  it('follows a reply only while the reader is at the end', async () => {
    const scroll = vi.fn();
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
    try {
      const { input, reply, container } = setup();
      const list = container.querySelector<HTMLElement>('[aria-live="polite"]');
      if (list === null) throw new Error('Missing messages');
      Object.defineProperties(list, { scrollHeight: { value: 2000 }, clientHeight: { value: 400 } });
      const scrollTo = (top: number) => { list.scrollTop = top; fireEvent.scroll(list); };
      scrollTo(1600);
      fireEvent.change(input, { target: { value: 'Long answer' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      const answer = await reply(0);
      scroll.mockClear();
      scrollTo(300);
      await flush(() => { answer.push('First part'); });
      await screen.findByText('First part');
      expect(scroll).not.toHaveBeenCalled();
      scrollTo(1590);
      await flush(() => { answer.end(); });
      await waitFor(() => { expect(scroll).toHaveBeenCalled(); });
    } finally {
      if (original === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      else Object.defineProperty(Element.prototype, 'scrollIntoView', original);
    }
  });
});
