/**
 * The college picker: a curated list plus an "Other college" choice with a
 * free-text value. Pure helpers shared by sign-up and the account page.
 */

export const DEFAULT_OTHER_VALUE = '__other__';

/**
 * Select options for the directory.
 * @param {string[]} items
 * @param {string} otherValue the API's otherValue sentinel
 * @returns {{value: string, label: string}[]}
 */
export function collegeOptions(items, otherValue = DEFAULT_OTHER_VALUE) {
  return [
    { value: '', label: 'Select your college or university' },
    ...items.map((name) => ({ value: name, label: name })),
    { value: otherValue, label: 'Other college' },
  ];
}

/**
 * How a stored college shows in the picker: a known entry is selected,
 * anything else is "Other" with the text filled in.
 * @returns {{select: string, other: string}}
 */
export function collegeSelection(value, items, otherValue = DEFAULT_OTHER_VALUE) {
  const text = String(value ?? '').trim();
  if (!text) return { select: '', other: '' };
  const known = items.find((name) => name.toLocaleLowerCase() === text.toLocaleLowerCase());
  return known ? { select: known, other: '' } : { select: otherValue, other: text };
}

/**
 * The college value to send.
 * @param {string} select the selected option value
 * @param {string} other the free-text value
 */
export function resolveCollege(select, other, otherValue = DEFAULT_OTHER_VALUE) {
  return (select === otherValue ? String(other ?? '') : String(select ?? '')).trim();
}
