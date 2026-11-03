/** Authentication is enforced by the Umbrel host. Browser preferences cannot gate a wallet. */
export type BiometryKind = 'face' | 'fingerprint' | 'iris' | 'passcode';
export const BIOMETRY_NAMES: Record<BiometryKind, string> = {
  face: 'Face ID', fingerprint: 'fingerprint', iris: 'iris recognition', passcode: 'your device passcode',
};
export async function supportedBiometry(): Promise<null> { return null; }
export async function isLockEnabled(): Promise<boolean> { return false; }
export function onLockChanged(_listener: (enabled: boolean) => void): () => void { return () => {}; }
export async function setLockEnabled(enabled: boolean): Promise<void> {
  if (enabled) throw new Error('Device biometric lock is unavailable in this browser. Use Umbrel login to protect access.');
}
export async function authenticate(_prompt: string): Promise<boolean> { return false; }
/** No browser lock exists. The authenticated host authorizes this request. */
export async function requireUnlock(_prompt: string): Promise<boolean> { return true; }
