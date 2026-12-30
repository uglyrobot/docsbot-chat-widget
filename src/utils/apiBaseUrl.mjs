export function getApiBaseUrl(localDev, localApiBase) {
  if (!localDev) return 'https://api.docsbot.ai';
  const custom = typeof localApiBase === 'string' ? localApiBase.trim().replace(/\/+$/, '') : '';
  return custom || 'http://127.0.0.1:9000';
}
