import { useState, useRef, useEffect, useCallback } from 'react';
import type { LLMClient } from '@motioneffector/llm';
import { useChatLoop, type ChatMessage } from '../llm/useChatLoop.ts';
import type { KeeperClient } from '../db/db-client.ts';
import { toNoteId, type NoteWithTags, type Tag } from '../db/types.ts';
import type { NoteCommands } from './note-commands.ts';
import { NoteModal } from './NoteModal.tsx';
import { ChatComposer } from './chat/ChatComposer.tsx';
import { ChatHeader } from './chat/ChatHeader.tsx';
import { ChatMessages } from './chat/ChatMessages.tsx';
import { fetchModels, type ModelOption } from './chat/chat-models.ts';
import {
  makeConversationId,
  readStoredConversations,
  resolveNoteLinks,
  type StoredChatConversation,
  upsertConversation,
  writeStoredConversations,
} from './chat/chat-storage.ts';
import styles from './ChatView.module.css';

interface ChatViewProps {
  client: LLMClient;
  keeper: KeeperClient;
  apiKey: string;
  advancedModeEnabled: boolean;
  onMutation: () => void;
}

export function ChatView({ client, keeper, apiKey, advancedModeEnabled, onMutation }: ChatViewProps) {
  const [conversations, setConversations] = useState<StoredChatConversation[]>(readStoredConversations);
  const initialConversation = conversations[0] ?? null;
  const initialConversationId = initialConversation?.id ?? null;
  const [input, setInput] = useState('');
  const [models, setModels] = useState<ModelOption[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState(client.getModel());
  const [activeConversationId, setActiveConversationId] = useState<string | null>(initialConversationId);
  const [editingMessageIndex, setEditingMessageIndex] = useState<number | null>(null);
  const [modalNote, setModalNote] = useState<NoteWithTags | null>(null);
  const [modalTags, setModalTags] = useState<Tag[]>([]);
  const [modalShowLinkPreviews, setModalShowLinkPreviews] = useState(true);
  const activeConversationIdRef = useRef<string | null>(initialConversationId);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const handleMessagesChange = useCallback((nextMessages: ChatMessage[]) => {
    if (nextMessages.length === 0) return;
    const id = activeConversationIdRef.current ?? makeConversationId();
    activeConversationIdRef.current = id;
    setActiveConversationId(id);
    setConversations((prevConversations) => upsertConversation(prevConversations, id, nextMessages));
  }, []);

  const {
    messages,
    loading,
    streaming,
    pendingConfirmation,
    send,
    replaceUserMessageAndRetry,
    regenerateAssistantMessage,
    confirmDelete,
    loadMessages,
    updateMessages,
  } = useChatLoop({
    client,
    keeper,
    onMutation,
    initialMessages: initialConversation?.messages ?? [],
    onMessagesChange: handleMessagesChange,
  });

  // Patch links in place: a reply, a confirmation or a newer message may be under way.
  const refreshNoteLinks = useCallback(async (isCurrent: () => boolean = () => true) => {
    const conversationId = activeConversationIdRef.current;
    const update = await resolveNoteLinks(keeper, messages);
    if (!isCurrent() || activeConversationIdRef.current !== conversationId) return;
    updateMessages(update);
    setConversations((previous) => previous.map((conversation) => {
      if (conversation.id !== conversationId) return conversation;
      const updated = update(conversation.messages);
      return updated === conversation.messages ? conversation : { ...conversation, messages: updated };
    }));
  }, [keeper, messages, updateMessages]);

  // Fetch available models
  useEffect(() => {
    let cancelled = false;
    void fetchModels(apiKey).then((result) => {
      if (cancelled) return;
      setModels(result.models);
      setModelError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, [apiKey]);

  useEffect(() => {
    writeStoredConversations(conversations);
  }, [conversations]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (loading) return;
    let cancelled = false;
    refreshNoteLinks(() => !cancelled).catch(() => {
      // Stored chat history is allowed to be stale if hydration fails.
    });
    return () => {
      cancelled = true;
    };
  }, [loading, refreshNoteLinks]);

  // Follow new text, unless the reader has scrolled up to read something else.
  const following = useRef(true);
  const lastScrollTop = useRef(0);
  const handleScroll = (list: HTMLElement) => {
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    if (atEnd) following.current = true;
    else if (list.scrollTop < lastScrollTop.current) following.current = false;
    lastScrollTop.current = list.scrollTop;
  };
  useEffect(() => {
    if (!following.current) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading, streaming]);

  const handleModelChange = (modelId: string) => {
    client.setModel(modelId);
    setSelectedModel(modelId);
  };

  const handleConversationChange = (conversationId: string) => {
    const conversation = conversations.find((item) => item.id === conversationId);
    if (conversation === undefined) return;
    activeConversationIdRef.current = conversation.id;
    setActiveConversationId(conversation.id);
    setEditingMessageIndex(null);
    following.current = true;
    loadMessages(conversation.messages);
  };

  const handleNewConversation = () => {
    activeConversationIdRef.current = null;
    setActiveConversationId(null);
    setEditingMessageIndex(null);
    loadMessages([]);
    inputRef.current?.focus();
  };

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (trimmed === '' || loading || pendingConfirmation !== null) return;
    setInput('');
    following.current = true;
    void send(trimmed);
  };

  const handleSaveEdit = (messageIndex: number, content: string) => {
    setEditingMessageIndex(null);
    void replaceUserMessageAndRetry(messageIndex, content);
  };

  const handleRegenerate = (messageIndex: number) => {
    setEditingMessageIndex(null);
    void regenerateAssistantMessage(messageIndex);
  };

  const handleOpenNote = async (id: string) => {
    const note = await keeper.notes.get(toNoteId(id));
    if (note === null) {
      await refreshNoteLinks();
      return;
    }
    const [tags, settings] = await Promise.all([keeper.tags.list(), keeper.settings.get()]);
    setModalTags(tags);
    setModalShowLinkPreviews(settings.linkPreviewDisplayEnabled);
    setModalNote(note);
    await refreshNoteLinks();
  };

  const modalNoteCommands: NoteCommands = {
    copy: async (input) => {
      const copy = await keeper.notes.create(input);
      onMutation();
      return copy;
    },
    update: async (noteInput) => {
      const updated = await keeper.notes.update(noteInput);
      setModalNote(updated);
      onMutation();
      await refreshNoteLinks();
      return updated;
    },
    delete: async (id) => {
      if (modalNote?.trashed === true) {
        if (!window.confirm('Permanently delete this note? This cannot be undone.')) return false;
        await keeper.notes.delete(id);
      } else {
        await keeper.notes.trash(id);
      }
      onMutation();
      await refreshNoteLinks();
      return true;
    },
    togglePin: async (id) => {
      const updated = await keeper.notes.togglePin(id);
      setModalNote(updated);
      onMutation();
      await refreshNoteLinks();
    },
    archiveOrRestore: async (id) => {
      if (modalNote?.trashed === true) {
        await keeper.notes.restore(id);
      } else {
        const updated = await keeper.notes.toggleArchive(id);
        setModalNote(updated);
      }
      onMutation();
      await refreshNoteLinks();
    },
    addTag: async (noteId, tagName) => {
      const updated = await keeper.tags.addToNote(noteId, tagName);
      setModalNote(updated);
      setModalTags(await keeper.tags.list());
      onMutation();
      await refreshNoteLinks();
    },
    removeTag: async (noteId, tagName) => {
      const updated = await keeper.tags.removeFromNote(noteId, tagName);
      setModalNote(updated);
      onMutation();
      await refreshNoteLinks();
    },
  };

  return (
    <div className={styles.view}>
      <ChatHeader
        models={models}
        selectedModel={selectedModel}
        conversations={conversations}
        activeConversationId={activeConversationId}
        loading={loading}
        onModelChange={handleModelChange}
        onConversationChange={handleConversationChange}
        onNewConversation={handleNewConversation}
      />
      {modelError !== null && (
        <div className={styles.modelError}>{modelError}</div>
      )}

      <ChatMessages
        messages={messages}
        loading={loading}
        streaming={streaming}
        pendingConfirmation={pendingConfirmation}
        editingMessageIndex={editingMessageIndex}
        messagesEndRef={messagesEndRef}
        onScroll={handleScroll}
        onOpenNote={(id) => { void handleOpenNote(id); }}
        onStartEdit={setEditingMessageIndex}
        onCancelEdit={() => { setEditingMessageIndex(null); }}
        onSaveEdit={handleSaveEdit}
        onRegenerate={handleRegenerate}
        onConfirmDelete={(confirmed) => { void confirmDelete(confirmed); }}
      />

      {modalNote !== null && (
        <NoteModal
          note={modalNote}
          allTags={modalTags}
          noteCommands={modalNoteCommands}
          showDebugDetails={advancedModeEnabled}
          showLinkPreviews={modalShowLinkPreviews}
          isTrashView={modalNote.trashed}
          onClose={() => { setModalNote(null); }}
        />
      )}

      <ChatComposer
        input={input}
        loading={loading}
        disabled={pendingConfirmation !== null}
        inputRef={inputRef}
        onInputChange={setInput}
        onSubmit={handleSubmit}
      />
    </div>
  );
}
