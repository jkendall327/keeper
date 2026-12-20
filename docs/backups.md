# Keeper data backups

## Recovering the library

1. Keep the phone offline until you have compared any newer notes and queued edits with the restored library. Close other desktop tabs before restoring.
2. Retrieve a dated `.keeper.zip.age` from **Documents → Keeper Backups** or the off-device copy. Retrieve the **Keeper data recovery key** from your password manager. It is a single line beginning with `AGE-SECRET-KEY-1`. The Android signing backup has its own password.
3. On a trusted machine, place that line in an owner-only text file outside any synced folder. The default path is `~/.local/share/keeper-backup/recovery.txt`. You can supply another file path with `KEEPER_RECOVERY_FILE`. Never pass the key itself on the command line.
4. From a Keeper checkout with dependencies installed, decrypt to a new file in a private local folder. On a fresh installation, start Keeper once to create the data directory before running the verification step.

```sh
umask 077
mkdir -p .scratch/recovery
export TMPDIR="$PWD/.scratch/recovery"
file="$HOME/Documents/Keeper Backups/REPLACE-WITH-FILENAME.keeper.zip.age"
node --import tsx server/backup-cli.ts verify "$file"
node --import tsx server/backup-cli.ts decrypt "$file" .scratch/recovery/restore.keeper.zip
```

The standard [age CLI](https://github.com/FiloSottile/age) can also decrypt these files independently of Keeper.

```sh
age --decrypt -i "$HOME/.local/share/keeper-backup/recovery.txt" -o .scratch/recovery/restore.keeper.zip "$file"
```

5. Open **Settings → Backup & Import**. Choose the decrypted ZIP and **Restore Backup**. The upload limit is 512 MiB. Use only your own trusted archives. Keeper checks the inventory, stages and migrates the database, checks SQLite integrity and foreign keys, then saves a full local pre-restore ZIP before switching databases. Database-only ZIPs need every referenced attachment to already exist. If the live library is damaged and a complete pre-restore copy cannot be made, restore into an empty Keeper installation and retain the damaged original separately.
6. Verify notes, tags and images. With the mobile listener enabled, restores pause phone sync until you choose **Resume Android sync** in **Backup & Import**. Review the phone's local copy, including **Unsynced**. Preserve newer notes separately before resuming. Pending edits can upload again and the next snapshot replaces the phone's previously synced copy. Re-pair if the host or pairing key changed.
7. Remove local plaintext recovery files when finished. Check **Settings → System** and verify a fresh scheduled backup.

## Daily operation

The user timer runs at 03:00 local time and catches up after missed runs. It uses SQLite's online backup API and inventories media from that snapshot. Missing attachments fail the run. Each run stages a recovery in a private temporary directory, including migrations and database checks, before encryption. An unchanged run checks the existing encrypted file's digest and updates the last successful check time. A changed run encrypts a complete archive to the age public recipient, checks the written bytes and publishes the finished file by rename.

The public recipient in `data/backup-recipient.txt` suffices for unattended backups. The recovery key is required for decryption and a full encrypted recovery drill. Save it separately and verify the saved copy before removing the local private key. When changing keys, preserve old recovery keys for prior archives. Do not replace the public recipient in place.

Rotation keeps the newest archive for each of 14 distinct days, 8 weeks and 12 months in UTC. Overlapping slots share a file. Only dated automatic backups for this recipient in the configured folder are rotated. Manual and pre-restore ZIPs are unencrypted and remain in `data/backups`. The backup covers server data, including saved attachments. External links, drafts on the phone, unsynced changes, browser settings, signing credentials and machine configuration need separate protection.

Keeper warns on a failed check, an inaccessible archive or a gap of more than 72 hours. The local service cannot confirm that a sync provider has finished uploading. Periodically retrieve a remote copy and run the verification command above using the independently saved key.

```sh
systemctl --user list-timers keeper-backup.timer
systemctl --user start keeper-backup.service
journalctl --user -u keeper-backup.service -n 20
```

## Installing on another machine

The example units assume a checkout at `~/src/keeper`, Node in `/usr/bin` and data in `./data`. Adjust the units for other paths. Override `KEEPER_BACKUP_DIR` for a different destination. On a new installation create a new identity once and store the recovery key. To keep using an existing key, provision the corresponding public recipient file instead of running init. The timer uses only the public file.

```sh
mkdir -p .scratch/tmp ~/.config/systemd/user
export TMPDIR="$PWD/.scratch/tmp"
node --import tsx server/backup-cli.ts init
install -m 644 keeper-backup.service keeper-backup.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now keeper-backup.timer
systemctl --user start keeper-backup.service
```

Verify the first encrypted archive using the recovery procedure. Keep the local status file `data/backup-state.json` outside synced folders.
