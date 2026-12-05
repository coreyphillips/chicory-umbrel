async function getString(): Promise<string> {
  if (!navigator.clipboard?.readText)
    throw new Error('Clipboard access needs a secure browser connection. Paste into the request field instead.');
  return navigator.clipboard.readText();
}

export async function copyText(value: string, container: HTMLElement = document.body): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch { /* A LAN origin or browser permission can require selection-based copying. */ }
  }
  if (!container.isConnected) return false;
  const previous = document.activeElement;
  const field = document.createElement('textarea');
  field.value = value;
  field.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
  field.readOnly = true;
  field.tabIndex = -1;
  // A modal dialog makes elements outside it inert, including a body-level selection.
  container.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
  }
}

function setString(value: string): void {
  void copyText(value);
}

export default { getString, setString };
