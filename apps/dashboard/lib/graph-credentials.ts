const compact = (value: unknown) => String(value || '').trim();

export const isPlaceholderSecret = (value: unknown) => {
  const cleaned = compact(value);
  if (!cleaned) return true;
  return /^(YOUR_|MY_|CHANGE_ME|placeholder|<)/i.test(cleaned);
};

export const graphAppConfigured = () => Boolean(
  !isPlaceholderSecret(process.env.MS_GRAPH_TENANT_ID)
  && !isPlaceholderSecret(process.env.MS_GRAPH_CLIENT_ID)
  && !isPlaceholderSecret(process.env.MS_GRAPH_CLIENT_SECRET),
);
