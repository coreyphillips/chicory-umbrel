import type { ReactNode } from 'react';
import React, { useEffect, useRef, useState } from 'react';
import { Glyph } from '../chicory/src/design/glyphs';

type BackupKind = 'full' | 'identity';
type WalletPreview = {
  id: string;
  name: string;
  network: string;
  action: 'restore' | 'present' | 'incomplete' | 'duplicate';
  databases?: string[];
};
type Preview = { wallets: WalletPreview[]; conflicts: unknown[]; settings: boolean };
type Restored = { restored: unknown[]; failed?: Array<{ name: string; message: string }>; settings: boolean };

async function post(kind: BackupKind, action: 'export' | 'inspect' | 'restore', body: object) {
  const endpoint = kind === 'full' ? `/api/backup/full/${action}` : `/api/backup/${action}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Chicory-Backup': '1' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const packet = await response.json().catch(() => null);
    throw new Error(packet?.error?.message || 'The host could not open the backup.');
  }
  return response;
}

function readArchive(file: File, kind: BackupKind): Promise<string> {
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
  const [preview, setPreview] = useState<(Preview & { archive: string }) | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  function clear() {
    setPassphrase('');
    setConfirmation('');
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

  async function submit() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setNotice('');
    try {
      if (mode === 'export') {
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
        if (preview) {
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

  const minLength = kind === 'full' ? 12 : 8;
  const valid =
    mode === 'export'
      ? [...passphrase.normalize('NFKC')].length >= minLength && confirmation === passphrase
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
              ? 'Save a passphrase-encrypted full backup (.chicory) containing recovery phrases, settings, and channel databases. You can store this encrypted file in any local folder or cloud drive. Restored channels stay held until reopened unless protected by Quorum Guardians.'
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
              Export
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
          <form
            onSubmit={e => {
              e.preventDefault();
              void submit();
            }}
          >
            {mode === 'restore' && (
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
