import { StyleSheet } from 'react-native';
import { colors } from '../../theme';
import { STATUS_ROW } from '../layout';

/** The gap between the desktop heading and the Activity panel. */
export const HEADING_GAP = 24;
/** The room a test network's flask takes beside the mark. */
export const FLASK_ROOM = 24;

/**
 * What the desktop draws around Overview: the heading in the status row and
 * the Activity panel at the right. The canvas and the loading page both draw
 * from these, so the one replaces the other with nothing moving.
 */
export const desktopStyles = StyleSheet.create({
  heading: { position: 'absolute', top: 0, height: STATUS_ROW, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 17, fontWeight: '500', color: colors.text, letterSpacing: 0.1 },
  control: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  activity: { position: 'absolute', top: 0, right: 0, bottom: 0, backgroundColor: colors.surface, borderLeftWidth: 1, borderColor: '#302822', paddingTop: 12 },
  activityHeader: { height: 76, paddingHorizontal: 24, justifyContent: 'center', gap: 6 },
  caption: { color: colors.muted, fontSize: 12 },
});

/** Where the heading starts, past the mark and whatever stands beside it. */
export const headingLeft = (test: boolean, tileRoom: number) =>
  82 + (test ? FLASK_ROOM : 0) + tileRoom;
