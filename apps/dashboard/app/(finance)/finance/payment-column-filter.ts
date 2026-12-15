export const COLUMN_FILTER_NONE = '__none__';

const unique = (values: string[]) => Array.from(new Set(values));

/** null means every value is selected, so the column is not filtering. */
export const columnSelectionList = (selected: string[] | null | undefined, options: string[]) => {
  if (!selected || selected.length === 0) return options.slice();
  if (selected[0] === COLUMN_FILTER_NONE) return [];
  if (options.length > 0 && options.every((option) => selected.includes(option))) return options.slice();
  return selected.filter((value) => value !== COLUMN_FILTER_NONE);
};

export const normalizeColumnSelection = (values: string[], options: string[]): string[] | null => {
  const next = unique(values);
  if (!next.length) return [COLUMN_FILTER_NONE];
  if (options.length > 0 && options.every((option) => next.includes(option)) && next.every((value) => options.includes(value))) {
    return null;
  }
  return next;
};

export const toggleColumnSelection = (
  selected: string[] | null | undefined,
  options: string[],
  value: string,
) => {
  const current = columnSelectionList(selected, options);
  const next = current.includes(value)
    ? current.filter((item) => item !== value)
    : [...current, value];
  return normalizeColumnSelection(next, options);
};

/** Select every value currently shown in the menu. A blank search selects the whole column. */
export const selectVisibleColumnValues = (
  options: string[],
  visible: string[],
) => {
  if (!options.length) return null;
  return normalizeColumnSelection(visible, options);
};

/** Uncheck the values currently shown. Hidden values stay selected. */
export const clearVisibleColumnValues = (
  selected: string[] | null | undefined,
  options: string[],
  visible: string[],
) => {
  const current = columnSelectionList(selected, options);
  return normalizeColumnSelection(current.filter((value) => !visible.includes(value)), options);
};
