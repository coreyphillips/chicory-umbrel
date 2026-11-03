import { useSyncExternalStore } from 'react';

export const DESKTOP_MIN_WIDTH = 1100;
export function desktopLayout(width: number) { return width >= DESKTOP_MIN_WIDTH; }
export function activityWidth(width: number, expanded = false) {
  return Math.round(Math.min(expanded ? 600 : 440, Math.max(350, width * (expanded ? 0.5 : 0.35))));
}
const query = `(min-width: ${DESKTOP_MIN_WIDTH}px)`;
const subscribe = (changed: () => void) => {
  const media = window.matchMedia(query);
  media.addEventListener('change', changed);
  return () => media.removeEventListener('change', changed);
};
export function useDesktopLayout() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}
