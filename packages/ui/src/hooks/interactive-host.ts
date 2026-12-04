import * as React from 'react';

/**
 * Whether the parts below render inside another interactive element (a menu, whose rows are themselves the controls).
 * A part that is a button elsewhere renders as plain content here, so a row never holds a second, nested control.
 * Internal: `dropdown-menu` provides it and `info-tooltip` reads it.
 */
export const interactiveHostContext = React.createContext(false);

/**
 * Whether the caller renders inside another interactive element, such as a dropdown menu row.
 *
 * @returns True inside an interactive host; false elsewhere.
 */
export const useIsInsideInteractiveHost = (): boolean => React.useContext(interactiveHostContext);
