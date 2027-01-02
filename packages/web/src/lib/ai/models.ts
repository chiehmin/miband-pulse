/**
 * Filters a provider model list using multi-token case-insensitive substring matching
 * while preserving the list's existing ranking order (e.g. OpenRouter popularity or newest).
 */
export function filterAiModels(models: readonly string[], query: string): string[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return models as string[];
  return models.filter((id) => {
    const lower = id.toLowerCase();
    for (let i = 0; i < tokens.length; i++) {
      if (!lower.includes(tokens[i])) return false;
    }
    return true;
  });
}
