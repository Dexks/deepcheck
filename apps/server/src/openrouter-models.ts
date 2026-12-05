// Context window lookup for the OpenRouter model catalog (public, no credential).
// OpenAI and ChatGPT modes do not expose this value, so they report nothing.
const TTL = 60 * 60 * 1000;
let cache: { at: number; windows: Map<string, number> } | undefined;
let pending: Promise<Map<string, number>> | undefined;

async function load(fetcher: typeof fetch) {
  const response = await fetcher("https://openrouter.ai/api/v1/models", {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("catálogo OpenRouter indisponível");
  const body = (await response.json()) as {
    data?: { id?: string; context_length?: number }[];
  };
  const windows = new Map<string, number>();
  for (const model of body.data || [])
    if (model.id && Number.isFinite(model.context_length))
      windows.set(model.id, Number(model.context_length));
  return windows;
}

export async function openrouterContextWindow(
  model: string,
  fetcher: typeof fetch = fetch,
): Promise<number | null> {
  if (!model) return null;
  if (!cache || Date.now() - cache.at > TTL) {
    try {
      pending ||= load(fetcher);
      cache = { at: Date.now(), windows: await pending };
    } catch {
      return null;
    } finally {
      pending = undefined;
    }
  }
  return cache.windows.get(model) ?? null;
}
