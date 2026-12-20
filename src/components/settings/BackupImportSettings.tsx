import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { keeperKeys, useBackupNotice } from '../../hooks/useKeeperQuery.ts';
import { useKeeperServices } from '../../services.ts';
import { Icon } from '../Icon.tsx';
import styles from '../SettingsModal.module.css';

type Operation = 'backup' | 'restore' | 'resume' | null;

interface RestoreResult {
  preRestoreBackupPath?: string;
}

export function BackupImportSettings() {
  const { apiFetch } = useKeeperServices();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [includeMedia, setIncludeMedia] = useState(true);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [operation, setOperation] = useState<Operation>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const busy = operation !== null;
  const notice = useBackupNotice();

  const resume = async (id: string) => {
    if (!window.confirm('Resume Android sync? Pending edits will upload and the restored library will replace the phone’s synced copy.')) return;
    setOperation('resume');
    setError('');
    try {
      const result = await apiFetch('/api/backup/resume', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
      });
      if (!result.ok) throw new Error(await readResponseError(result, 'Unable to resume sync'));
      setStatus('Android sync can resume. Use Sync now on your phone to refresh.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resume sync');
    } finally {
      await notice.refetch();
      setOperation(null);
    }
  };

  const downloadBackup = async () => {
    setOperation('backup');
    setStatus('');
    setError('');
    try {
      const response = await apiFetch(`/api/backup?includeMedia=${String(includeMedia)}`);
      if (!response.ok) throw new Error(await readResponseError(response, 'Unable to create backup'));

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const today = new Date().toISOString().slice(0, 10);
      link.href = url;
      link.download = `keeper-backup-${today}.keeper.zip`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setStatus('Backup download started.');
      await queryClient.invalidateQueries({ queryKey: keeperKeys.systemStatus });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create backup');
    } finally {
      setOperation(null);
    }
  };

  const restoreBackup = async () => {
    if (selectedFile === null) return;
    const confirmed = window.confirm(
      'Restore this backup? Keeper will save a copy of the current library, replace it and pause connected Android devices for review.',
    );
    if (!confirmed) return;

    setOperation('restore');
    setStatus('');
    setError('');
    try {
      const form = new FormData();
      form.append('backup', selectedFile);
      const response = await apiFetch('/api/restore', { method: 'POST', body: form });
      if (!response.ok) throw new Error(await readResponseError(response, 'Unable to restore backup'));

      const result = await response.json() as RestoreResult;
      setStatus(
        result.preRestoreBackupPath != null
          ? `Restore complete. Previous data was backed up to ${result.preRestoreBackupPath}.`
          : 'Restore complete.',
      );
      setSelectedFile(null);
      if (fileInputRef.current !== null) fileInputRef.current.value = '';
      // Restore replaces every table. Refresh this tab even if its event stream
      // is disconnected, and invalidate inactive views before they reopen.
      await queryClient.invalidateQueries();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restore backup');
    } finally {
      setOperation(null);
    }
  };

  return (
    <div className={styles.section}>
      {notice.data?.pausedRestore != null && (
        <div className={styles.settingBlock}>
          <h3 className={styles.subheading}>Android sync paused</h3>
          <p className={styles.hint}>Check your phone for notes newer than the restored library. Save a separate copy of anything you need to keep and review Unsynced before resuming.</p>
          <button className={styles.saveBtn} disabled={busy} onClick={() => {
            if (notice.data?.pausedRestore != null) void resume(notice.data.pausedRestore);
          }}>Resume Android sync</button>
        </div>
      )}
      <div className={styles.settingBlock}>
        <div>
          <h3 className={styles.subheading}>Backup</h3>
          <p className={styles.hint}>
            Download an unencrypted ZIP. Keeper also saves a local copy.
          </p>
        </div>
        <label className={styles.toggleRow} htmlFor="backup-include-media">
          <input
            id="backup-include-media"
            type="checkbox"
            checked={includeMedia}
            disabled={busy}
            onChange={(e) => { setIncludeMedia(e.target.checked); }}
          />
          <span>
            <span className={styles.label}>Include media</span>
            <span className={styles.hint}>Keep this on for a self-contained backup. A database-only restore requires all referenced attachments on this computer.</span>
          </span>
        </label>
        <div className={styles.keyActions}>
          <button
            className={styles.saveBtn}
            onClick={() => { void downloadBackup(); }}
            disabled={busy}
          >
            <Icon name="download" size={16} /> {operation === 'backup' ? 'Preparing...' : 'Download Backup'}
          </button>
        </div>
      </div>

      <div className={styles.settingBlock}>
        <div>
          <h3 className={styles.subheading}>Restore</h3>
          <p className={styles.hint}>
            Choose a Keeper ZIP up to 512 MiB. Decrypt scheduled .age backups locally first. Keeper saves a copy of your current library before restoring.
          </p>
        </div>
        <input
          ref={fileInputRef}
          className={styles.fileInput}
          type="file"
          accept=".zip,.keeper.zip,application/zip"
          disabled={busy}
          aria-label="Backup archive"
          onChange={(e) => {
            setSelectedFile(e.target.files?.[0] ?? null);
            setStatus('');
            setError('');
          }}
        />
        <div className={styles.keyActions}>
          <button
            className={styles.clearBtn}
            onClick={() => { void restoreBackup(); }}
            disabled={busy || selectedFile === null}
          >
            <Icon name="restore" size={16} /> {operation === 'restore' ? 'Restoring...' : 'Restore Backup'}
          </button>
        </div>
      </div>

      {status !== '' && <p className={styles.statusOk}>{status}</p>}
      {error !== '' && <p className={styles.error}>{error}</p>}
    </div>
  );
}

async function readResponseError(response: Response, fallback: string): Promise<string> {
  try {
    const body = await response.json() as { error?: unknown };
    return typeof body.error === 'string' ? body.error : fallback;
  } catch {
    return fallback;
  }
}
