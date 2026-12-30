// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Does something for every entry of a list, a few at a time. They start in their order.
 *
 * @module services/documents/accessibility/engine/sideBySide
 * @param {Array} list
 * @param {number} atOnce
 * @param {(entry: any, at: number) => Promise<any>} work
 * @returns {Promise<Array>} The results in the order of the list.
 */
export async function sideBySide(list, atOnce, work) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const at = next;
      next += 1;
      results[at] = await work(list[at], at);
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, list.length) }, worker));
  return results;
}
