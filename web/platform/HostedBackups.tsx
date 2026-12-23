import type { ReactNode } from 'react';
import React, { useEffect, useRef, useState } from 'react';
import { Glyph } from '../chicory/src/design/glyphs';

type BackupKind = 'full' | 'cloud' | 'identity';
type WalletPreview = {
  id: string;
  name: string;
  network: string;
  action: 'restore' | 'present' | 'incomplete' | 'duplicate';
  databases?: string[];
};
type Preview = { wallets: WalletPreview[]; conflicts: unknown[]; settings: boolean };
type Restored = { restored: unknown[]; failed?: Array<{ name: string; message: string }>; settings: boolean };
type CloudStatus = {
  enabled: boolean;
  url: string;
  username: string;
  hasPassword: boolean;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  lastWalletCount: number;
};

async function backupRequest(endpoint: string, method: 'GET' | 'POST' | 'PUT', body?: object) {
  const response = await fetch(endpoint, {
    method,
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      'X-Chicory-Backup': '1',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    const packet = await response.json().catch(() => null);
    throw new Error(packet?.error?.message || 'The host could not complete the backup request.');
  }
  return response;
}

async function post(kind: 'full' | 'identity', action: 'export' | 'inspect' | 'restore', body: object) {
  const endpoint = kind === 'full' ? `/api/backup/full/${action}` : `/api/backup/${action}`;
  return backupRequest(endpoint, 'POST', body);
}

function readArchive(file: File, kind: 'full' | 'identity'): Promise<string> {
  const maxBytes = kind === 'full' ? 256 * 1024 * 1024 : 23 * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new Error(
      kind === 'full'
        ? 'Choose a full backup file smaller than 256 MiB.'
        : 'Choose an identity and settings backup smaller than 23 MiB.',
    );
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}

export function HostedBackups({
  onRestored,
  children,
}: {
  onRestored: () => void;
  children: (open: () => void) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<BackupKind>('full');
  const [mode, setMode] = useState<'export' | 'restore'>('export');
  const [passphrase, setPassphrase] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<(Preview & { archive?: string }) | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Opt-in seed-encrypted cloud backup (WebDAV / Nextcloud) state: no extra password!
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const [cloudUrl, setCloudUrl] = useState('');
  const [cloudUser, setCloudUser] = useState('');
  const [cloudPassword, setCloudPassword] = useState('');
  const [cloudAutoSync, setCloudAutoSync] = useState(true);
  const [cloudMnemonic, setCloudMnemonic] = useState('');
  const [cloudNetwork, setCloudNetwork] = useState<'mainnet' | 'testnet' | 'regtest'>('mainnet');

  const active = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (open) {
      dialog.current?.showModal();
      void backupRequest('/api/backup/cloud', 'GET')
        .then(r => r.json())
        .then((packet: { result?: CloudStatus }) => {
          if (!mounted.current || !packet?.result) return;
          setCloud(packet.result);
          setCloudUrl(packet.result.url || '');
          setCloudUser(packet.result.username || '');
          setCloudAutoSync(packet.result.autoSync !== false);
        })
        .catch(() => {});
    }
  }, [open]);

  function clear() {
    setPassphrase('');
    setConfirmation('');
    setCloudMnemonic('');
    setPreview(null);
    setFile(null);
    setNotice('');
  }
  function close() {
    if (!active.current) {
      dialog.current?.close();
      clear();
      setOpen(false);
    }
  }
  function changeMode(value: 'export' | 'restore') {
    clear();
    setMode(value);
  }
  function changeKind(value: BackupKind) {
    clear();
    setKind(value);
  }

  async function syncCloudNow() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setNotice('');
    try {
      const res = (await (await backupRequest('/api/backup/cloud/sync', 'POST', {})).json()) as {
        result: CloudStatus;
      };
      if (!mounted.current) return;
      setCloud(res.result);
      setNotice(`Encrypted backup uploaded (${res.result.lastWalletCount} wallet(s)).`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Cloud backup sync failed.');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  async function disableCloud() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setNotice('');
    try {
      const res = (await (await backupRequest('/api/backup/cloud', 'PUT', {
        enabled: false,
        clearSecrets: true,
      })).json()) as { result: CloudStatus };
      if (!mounted.current) return;
      setCloud(res.result);
      setCloudPassword('');
      setPassphrase('');
      setConfirmation('');
      setNotice('Automatic encrypted cloud backup turned off.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not disable cloud backup.');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  async function submit() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setNotice('');
    try {
      if (kind === 'cloud') {
        if (mode === 'export') {
          const payload: Record<string, unknown> = {
            enabled: true,
            url: cloudUrl.trim(),
            username: cloudUser.trim(),
            autoSync: cloudAutoSync,
            syncNow: true,
          };
          if (cloudPassword) payload.password = cloudPassword;
          const res = (await (await backupRequest('/api/backup/cloud', 'PUT', payload)).json()) as {
            result: CloudStatus;
          };
          if (!mounted.current) return;
          setCloud(res.result);
          setCloudPassword('');
          setNotice(
            res.result.lastSyncAt
              ? 'Seed-encrypted cloud backup enabled and synced. No extra password needed.'
              : 'Seed-encrypted cloud backup saved.',
          );
        } else if (preview) {
          const body: Record<string, unknown> = {
            url: cloudUrl.trim() || undefined,
            username: cloudUser.trim() || undefined,
            ...(cloudPassword ? { password: cloudPassword } : {}),
            mnemonic: cloudMnemonic.trim(),
            network: cloudNetwork,
          };
          const result: Restored = (
            await (await backupRequest('/api/backup/cloud/restore', 'POST', body)).json()
          ).result;
          if (!mounted.current) return;
          clear();
          const failedMsg =
            result.failed && result.failed.length
              ? ` ${result.failed.map(f => `${f.name}: ${f.message}`).join('; ')}`
              : '';
          setNotice(
            `Restored ${result.restored.length} stopped wallet(s) from cloud backup.${failedMsg}`,
          );
          if (result.restored.length > 0) onRestored();
        } else {
          const body: Record<string, unknown> = {
            url: cloudUrl.trim() || undefined,
            username: cloudUser.trim() || undefined,
            ...(cloudPassword ? { password: cloudPassword } : {}),
            mnemonic: cloudMnemonic.trim(),
            network: cloudNetwork,
          };
          const result: Preview = (
            await (await backupRequest('/api/backup/cloud/inspect', 'POST', body)).json()
          ).result;
          if (mounted.current) setPreview(result);
        }
      } else if (mode === 'export') {
        const response = await post(kind, 'export', { passphrase });
        const blob = await response.blob();
        const expectedMagic = kind === 'full' ? 'CHICORYFULL1' : 'BEIGNET-BACKUP';
        if (
          !response.headers.get('content-type')?.startsWith('application/octet-stream') ||
          (await blob.slice(0, expectedMagic.length).text()) !== expectedMagic
        ) {
          throw new Error(
            'The host returned an unreadable archive. Reopen Chicory and export the backup again.',
          );
        }
        if (!mounted.current) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download =
          response.headers.get('Content-Disposition')?.match(/filename="([\w.-]+)"/)?.[1] ||
          (kind === 'full' ? 'chicory-full-backup.chicory' : 'chicory-identity-settings.beignet');
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        setPassphrase('');
        setConfirmation('');
        setNotice(
          kind === 'full'
            ? 'The encrypted full backup is ready in your downloads. You can store this encrypted file in iCloud Drive, Google Drive, Nextcloud, or a USB drive.'
            : 'The encrypted backup is ready in your downloads.',
        );
      } else if (file) {
        if (preview && preview.archive) {
          const result: Restored = (
            await (await post(kind, 'restore', { passphrase, archive: preview.archive })).json()
          ).result;
          if (!mounted.current) return;
          clear();
          const failedMsg =
            result.failed && result.failed.length
              ? ` ${result.failed.map(f => `${f.name}: ${f.message}`).join('; ')}`
              : '';
          setNotice(
            `Restored ${result.restored.length} stopped wallet(s).${
              result.settings ? ' Host settings were restored.' : ''
            }${failedMsg}`,
          );
          if (result.restored.length > 0) onRestored();
        } else {
          const archive = await readArchive(file, kind);
          if (!mounted.current) return;
          const result: Preview = (
            await (await post(kind, 'inspect', { passphrase, archive })).json()
          ).result;
          if (mounted.current) setPreview({ ...result, archive });
        }
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not complete the backup operation.');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  const minLength = kind === 'identity' ? 8 : 12;
  const passphraseOk = [...passphrase.normalize('NFKC')].length >= minLength;
  const cloudWordsOk = cloudMnemonic.trim().split(/\s+/).filter(Boolean).length >= 12;
  const valid =
    kind === 'cloud'
      ? mode === 'export'
        ? Boolean(cloudUrl.trim())
        : Boolean(cloudUrl.trim()) &&
          cloudWordsOk &&
          (!preview ||
            (!preview.conflicts.length &&
              preview.wallets.some(w => w.action === 'restore')))
      : mode === 'export'
        ? passphraseOk && confirmation === passphrase
        : !!file &&
          !!passphrase &&
          (!preview ||
            (!preview.conflicts.length &&
              (preview.settings || preview.wallets.some(w => w.action === 'restore'))));

  return (
    <>
      {children(() => setOpen(true))}
      {open && (
        <dialog
          className="host-wallet-dialog hosted-backups"
          ref={dialog}
          onCancel={e => {
            e.preventDefault();
            close();
          }}
          aria-labelledby="hosted-backup-title"
        >
          <header>
            <h2 id="hosted-backup-title">Wallet backups</h2>
            <button
              type="button"
              className="host-dialog-close"
              aria-label="Close"
              disabled={busy}
              onClick={close}
            >
              <Glyph name="close" size={20} />
            </button>
          </header>
          <p>
            {kind === 'full'
              ? 'Save a passphrase-encrypted full backup (.chicory) containing recovery phrases, guardian credentials, settings, payment notes, and channel databases. Quorum Guardian wallets automatically sync their latest live channels from guardians on restore; other channels stay held until reopened.'
              : kind === 'cloud'
                ? 'Optionally sync your wallet settings, Quorum Guardian credentials, and static channel backups to Nextcloud or any HTTPS WebDAV folder. Each backup is encrypted with a key derived from its own recovery phrase (no extra password needed), and your seed phrase is never stored in the cloud.'
                : 'Save the recovery phrases, API tokens and settings (.beignet) for every wallet on this host. Live Lightning channels require separate channel recovery.'}
          </p>
          <div role="group" aria-label="Backup type">
            <button
              type="button"
              disabled={busy}
              aria-pressed={kind === 'full'}
              onClick={() => changeKind('full')}
            >
              Full wallet (.chicory)
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={kind === 'cloud'}
              onClick={() => changeKind('cloud')}
            >
              Cloud sync{cloud?.enabled ? ' (On)' : ''}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={kind === 'identity'}
              onClick={() => changeKind('identity')}
            >
              Identity only (.beignet)
            </button>
          </div>
          <div role="group" aria-label="Backup action">
            <button
              type="button"
              disabled={busy}
              aria-pressed={mode === 'export'}
              onClick={() => changeMode('export')}
            >
              {kind === 'cloud' ? 'Configure & Sync' : 'Export'}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={mode === 'restore'}
              onClick={() => changeMode('restore')}
            >
              Restore
            </button>
          </div>
          {kind === 'cloud' && cloud?.enabled && mode === 'export' && (
            <section aria-label="Cloud backup status">
              <p>
                {cloud.lastSyncAt
                  ? `Last synced ${new Date(cloud.lastSyncAt).toLocaleString()} (${cloud.lastWalletCount} wallet(s)).`
                  : 'Cloud backup enabled; waiting for first sync.'}
                {cloud.lastError ? ` Last error: ${cloud.lastError}` : ''}
              </p>
              <div role="group" aria-label="Cloud backup actions">
                <button type="button" disabled={busy} onClick={() => void syncCloudNow()}>
                  Back up now
                </button>
                <button type="button" disabled={busy} onClick={() => void disableCloud()}>
                  Turn off cloud sync
                </button>
              </div>
            </section>
          )}
          <form
            onSubmit={e => {
              e.preventDefault();
              void submit();
            }}
          >
            {kind === 'cloud' && (
              <>
                <label>
                  Nextcloud or WebDAV URL
                  <input
                    type="url"
                    placeholder="https://cloud.example/remote.php/dav/files/user/Chicory/"
                    value={cloudUrl}
                    disabled={busy}
                    onChange={e => {
                      setCloudUrl(e.target.value);
                      setPreview(null);
                      setNotice('');
                    }}
                  />
                </label>
                <label>
                  Username (optional)
                  <input
                    type="text"
                    autoComplete="username"
                    value={cloudUser}
                    disabled={busy}
                    onChange={e => setCloudUser(e.target.value)}
                  />
                </label>
                <label>
                  {cloud?.hasPassword ? 'App password (leave blank to keep saved)' : 'App password (optional)'}
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={cloudPassword}
                    disabled={busy}
                    onChange={e => setCloudPassword(e.target.value)}
                  />
                </label>
                {mode === 'export' ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={cloudAutoSync}
                      disabled={busy}
                      onChange={e => setCloudAutoSync(e.target.checked)}
                    />{' '}
                    Automatically upload seed-encrypted backup when wallets or guardians change
                  </label>
                ) : (
                  <>
                    <label>
                      Network
                      <select
                        value={cloudNetwork}
                        disabled={busy}
                        onChange={e => {
                          setCloudNetwork(e.target.value as 'mainnet' | 'testnet' | 'regtest');
                          setPreview(null);
                        }}
                      >
                        <option value="mainnet">mainnet</option>
                        <option value="testnet">testnet</option>
                        <option value="regtest">regtest</option>
                      </select>
                    </label>
                    <label>
                      Recovery phrase (unlocks your cloud backup automatically)
                      <textarea
                        rows={2}
                        value={cloudMnemonic}
                        disabled={busy}
                        onChange={e => {
                          setCloudMnemonic(e.target.value);
                          setPreview(null);
                          setNotice('');
                        }}
                      />
                    </label>
                  </>
                )}
              </>
            )}
            {kind !== 'cloud' && mode === 'restore' && (
              <label>
                {kind === 'full' ? 'Full backup file (.chicory)' : 'Identity and settings archive (.beignet)'}
                <input
                  type="file"
                  accept={kind === 'full' ? '.chicory,application/octet-stream' : '.beignet,application/octet-stream'}
                  disabled={busy}
                  onChange={e => {
                    setFile(e.target.files?.[0] || null);
                    setPreview(null);
                    setNotice('');
                  }}
                />
              </label>
            )}
            {kind !== 'cloud' && (
              <>
                <label>
                  {mode === 'export'
                    ? `New backup passphrase (at least ${minLength} characters)`
                    : 'Backup passphrase'}
                  <input
                    type="password"
                    autoComplete={mode === 'export' ? 'new-password' : 'off'}
                    value={passphrase}
                    disabled={busy}
                    onChange={e => {
                      setPassphrase(e.target.value);
                      setPreview(null);
                      setNotice('');
                    }}
                  />
                </label>
                {mode === 'export' && (
                  <label>
                    Confirm passphrase
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={confirmation}
                      disabled={busy}
                      onChange={e => setConfirmation(e.target.value)}
                    />
                  </label>
                )}
              </>
            )}
            {preview && (
              <section aria-label="Restore preview">
                <h3>Restore preview</h3>
                <ul>
                  {preview.wallets.map(wallet => (
                    <li key={wallet.id}>
                      {wallet.name} ({wallet.network}):{' '}
                      {wallet.action === 'restore'
                        ? wallet.databases?.length
                          ? `restore stopped (${wallet.databases.length} database${wallet.databases.length === 1 ? '' : 's'})`
                          : 'restore stopped'
                        : wallet.action === 'present'
                          ? 'already on this host'
                          : wallet.action === 'duplicate'
                            ? 'duplicate seed or node identity on this host'
                            : 'missing recovery files'}
                    </li>
                  ))}
                </ul>
                {preview.settings && <p>Restoring also applies the archived host settings.</p>}
                {!!preview.conflicts.length && (
                  <p>
                    A wallet uses a recovery phrase or node identity already in this restore or on
                    this host. Resolve the duplicate before restoring.
                  </p>
                )}
              </section>
            )}
            <button type="submit" className="host-dialog-primary" disabled={busy || !valid}>
              {busy
                ? 'Please wait...'
                : kind === 'cloud'
                  ? mode === 'export'
                    ? 'Save and sync encrypted backup'
                    : preview
                      ? 'Restore from cloud backup'
                      : 'Inspect cloud backup'
                  : mode === 'export'
                    ? kind === 'full'
                      ? 'Download encrypted full backup'
                      : 'Download encrypted backup'
                    : preview
                      ? 'Restore from this archive'
                      : 'Inspect archive'}
            </button>
          </form>
          {notice && <p role="status">{notice}</p>}
        </dialog>
      )}
    </>
  );
}
