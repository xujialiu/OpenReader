import { createContext } from 'react';

/** Shared by Drawer presenters inside the held Reading and inside the navigator. */
export const PhoneLandscape = createContext(false);

/** Height of the two floating buttons with their vertical padding (#748, #749).
 * Messages clear this area. The Document still fills it. */
export const LANDSCAPE_BUTTON_HEIGHT = 44 + 2 * 2;
