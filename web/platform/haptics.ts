type Feedback = 'selection' | 'light' | 'medium' | 'rigid' | 'soft' | 'success' | 'warning' | 'error';
// Shared wallet controls call this adapter on press. Umbrel has no haptic output.
export function haptic(_kind: Feedback = 'light'): void {}
