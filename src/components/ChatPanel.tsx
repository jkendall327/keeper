import { useSyncExternalStore } from 'react';
import { ChatView } from './ChatView.tsx';
import { Icon } from './Icon.tsx';
import { useKeeperServices } from '../services.ts';
import { getApiKey, getLLMClient, subscribeToApiKey } from '../llm/client.ts';
import { useRefreshKeeperData } from '../hooks/useKeeperQuery.ts';
import styles from './ChatPanel.module.css';

interface ChatPanelProps {
  advancedModeEnabled: boolean;
}

export function ChatPanel({ advancedModeEnabled }: ChatPanelProps) {
  const { client } = useKeeperServices();
  const refresh = useRefreshKeeperData();
  // Settings can change the key while this panel is open.
  const apiKey = useSyncExternalStore(subscribeToApiKey, getApiKey);
  const llmClient = getLLMClient(apiKey);

  if (llmClient === null || apiKey === null) {
    return (
      <div className={styles.emptyState}>
        <Icon name="key" size={48} />
        <p className={styles.emptyStateText}>API key required</p>
        <p className={styles.emptyStateHint}>Configure your OpenRouter API key in Settings to use chat</p>
      </div>
    );
  }

  return (
    <ChatView
      key={apiKey}
      client={llmClient}
      keeper={client}
      apiKey={apiKey}
      advancedModeEnabled={advancedModeEnabled}
      onMutation={() => { void refresh(); }}
    />
  );
}
