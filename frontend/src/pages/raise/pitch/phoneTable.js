/**
 * D6063 (#6063, PS-09): a Pitch table on a phone. Below 640px `PitchPage.css` draws each row as a block of
 * "label, value" lines instead of a table scrolled sideways. `display: block` takes a table's meaning away from a screen
 * reader, so the roles are written out and it is still announced as a table.
 */
export const PHONE_TABLE = Object.freeze({ role: 'table', 'data-phone-table': '' });
export const GROUP = Object.freeze({ role: 'rowgroup' });
export const ROW = Object.freeze({ role: 'row' });
export const HEAD = Object.freeze({ role: 'columnheader' });
/** One cell; `label` is its column's heading, drawn before the value on a phone. None for the row's title or its actions. */
export const cell = (label) => ({ role: 'cell', ...(label ? { 'data-label': label } : {}) });
