/**
 * The row a manager modal lists, and its equality gate. A leaf: the Sections
 * modal and the Manage-categories modal both render it.
 */

import { sameFields } from '../ui/equals'

/**
 * One row of a manager modal: a name and how many cards it currently covers.
 * The Sections modal and the Manage-categories modal render the same row markup
 * (`.section-manager-row`) from this one model, so the two cannot drift apart.
 */
export type ManagerRow = { name: string; count: number }

/** Whether two manager rows carry the same name and count. */
export const sameManagerRow: (a: ManagerRow, b: ManagerRow) => boolean = sameFields<ManagerRow>({
  name: Object.is,
  count: Object.is,
})
