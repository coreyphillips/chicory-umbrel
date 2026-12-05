import React, { useEffect, useState } from 'react';
import { phoneAdmin } from './phoneAdmin';

type ReceiptSettings = { enabled: boolean; origins: string[] };
const settingsPath = '/api/receipt-settings';
const ntfy = 'https://ntfy.sh';

export function AndroidReceiptSettings() {
  const [settings, setSettings] = useState<ReceiptSettings | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    phoneAdmin<ReceiptSettings>(settingsPath).then(result => {
      if (active) setSettings(result);
    }).catch(() => {
      if (active) setError('Could not load notification settings.');
    });
    return () => { active = false; };
  }, [attempt]);

  async function save(enabled: boolean, origins: string[]) {
    setSaving(true);
    setError('');
    try {
      const result = await phoneAdmin<ReceiptSettings>(settingsPath, 'PUT', { enabled, origins });
      setSettings(result);
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save notification settings.');
    } finally {
      setSaving(false);
    }
  }

  const origins = settings?.origins ?? [];
  const useDefault = !origins.length || (origins.length === 1 && origins[0] === ntfy);
  return <section className="android-receipts" aria-labelledby="android-receipts-title">
    <h3 id="android-receipts-title">Android payment notifications</h3>
    {settings ? <>
      <p role="status">{settings.enabled
        ? 'On for this Umbrel. Encrypted alerts can be delivered through ' + origins.join(', ') + '.'
        : useDefault ? 'Off for this Umbrel. The public ntfy.sh server can deliver encrypted alerts while Chicory is closed.'
        : 'Off for this Umbrel. Saved push servers include ' + origins.join(', ') + '.'}</p>
      {settings.enabled && <p>
        {useDefault ? 'Install and open ntfy on your phone.' : 'Configure your phone’s UnifiedPush app to use an allowed server.'}
        {' In Chicory Settings, tap '}<strong>Enable incoming payment notifications</strong>,
        choose your push app if prompted and allow notifications.
      </p>}
      {!editing && <>
        <button type="button" className="receipt-settings-action" disabled={saving}
          onClick={() => void save(!settings.enabled, origins.length ? origins : [ntfy])}>
          {saving ? 'Saving…' : settings.enabled ? 'Turn off notifications' : useDefault ? 'Enable with ntfy.sh' : 'Enable notifications'}
        </button>
      </>}
      {editing && <form onSubmit={event => {
        event.preventDefault();
        void save(true, draft.split(/\r?\n/).map(line => line.trim()).filter(Boolean));
      }}>
        <label htmlFor="receipt-servers">Allowed push servers</label>
        <textarea id="receipt-servers" aria-describedby="receipt-server-format" rows={2} autoCapitalize="none" autoCorrect="off"
          spellCheck={false} placeholder="https://ntfy.example.org" value={draft} disabled={saving} required onChange={event => setDraft(event.target.value)} />
        <p id="receipt-server-format">Enter one HTTPS server address per line, without a path.</p>
        <button type="submit" className="receipt-settings-action" disabled={saving || !draft.trim()}>
          {saving ? 'Saving…' : settings.enabled ? 'Save servers' : 'Save and enable'}
        </button>
      </form>}
      <button type="button" className="host-dialog-link" aria-expanded={editing} disabled={saving}
        onClick={() => { setError(''); setDraft(origins.join('\n')); setEditing(!editing); }}>
        {editing ? 'Cancel' : origins.length ? 'Change servers' : 'Use a custom server'}
      </button>
    </> : !error && <p role="status">Loading notification settings…</p>}
    {error && <p role="alert">{error}</p>}
    {!settings && error && <button type="button" className="host-dialog-link"
      onClick={() => { setError(''); setAttempt(attempt + 1); }}>Try again</button>}
  </section>;
}
