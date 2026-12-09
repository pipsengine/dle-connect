export type AccountSearchFields = {
  username?: string | null;
  employeeCode?: string | null;
  employeeId?: string | null;
  fullName?: string | null;
  surname?: string | null;
  email?: string | null;
  department?: string | null;
  jobTitle?: string | null;
  unit?: string | null;
  status?: string | null;
  issues?: string[] | null;
};

const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Match a typed lookup against staff code, username, name, email, or department. */
export const accountMatchesQuery = (user: AccountSearchFields, rawQuery: string) => {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  const text = [
    user.username,
    user.employeeCode,
    user.employeeId,
    user.fullName,
    user.surname,
    user.email,
    user.department,
    user.jobTitle,
    user.unit,
    user.status,
    ...(user.issues || []),
  ].map((value) => String(value || '').toLowerCase()).join(' ');
  const compactText = compact(text);
  const compactQuery = compact(query);
  if (compactQuery && compactText.includes(compactQuery)) return true;
  const tokens = query.split(/\s+/).filter(Boolean);
  return tokens.every((token) => {
    if (text.includes(token)) return true;
    const compactToken = compact(token);
    return Boolean(compactToken) && compactText.includes(compactToken);
  });
};
