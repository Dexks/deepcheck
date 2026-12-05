import { load } from "cheerio";

const marker = "\n...[conteúdo omitido]...\n";
export function trimMiddle(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit <= marker.length) return text.slice(0, limit);
  const head = Math.floor((limit - marker.length) / 3);
  return (
    text.slice(0, head) + marker + text.slice(-(limit - marker.length - head))
  );
}

// These are context limits, not download or execution limits.
export function prepareToolOutput(name: string, raw: any) {
  const original = JSON.stringify(raw);
  let value = raw;
  if (name === "http_request" && raw.body !== undefined) {
    value = {
      ...raw,
      headers: Object.fromEntries(
        Object.entries(raw.headers || {}).filter(([key]) =>
          /^(content-type|location|retry-after|etag|content-security-policy|strict-transport-security|x-content-type-options|x-frame-options|access-control-.+)$/i.test(
            key,
          ),
        ),
      ),
      chain: raw.chain?.map((entry: any) => ({
        url: entry.request?.url,
        method: entry.request?.method,
        status: entry.response?.status,
        location: entry.response?.headers?.location,
      })),
    };
    const cookies = raw.headers?.["set-cookie"];
    if (cookies)
      value.cookieAttributes = String(cookies).replace(
        /(^|,\s*)([^=;,\s]+)=[^; ,]*/g,
        "$1$2=[omitido]",
      );
  }
  const html =
    name === "crawl_ajax"
      ? raw.html
      : name === "http_request" &&
          /html/i.test(raw.headers?.["content-type"] || "")
        ? raw.body
        : undefined;
  if (typeof html === "string") {
    const $ = load(html);
    const title = $("title").text().trim();
    const forms = $("form")
      .map((_, el) => ({
        action: $(el).attr("action"),
        method: $(el).attr("method") || "GET",
        fields: $(el)
          .find("input,select,textarea")
          .map((_, field) => ({
            name: $(field).attr("name"),
            type: $(field).attr("type"),
          }))
          .get(),
      }))
      .get();
    const scripts = $("script[src]")
      .map((_, el) => $(el).attr("src"))
      .get();
    const links = $("a[href]")
      .map((_, el) => $(el).attr("href"))
      .get();
    $("script,style,noscript,svg").remove();
    value = {
      ...value,
      title,
      forms,
      scripts,
      links,
      content: $("body").text().replace(/\s+/g, " ").trim(),
    };
    delete value.body;
    delete value.html;
  }
  const limit = name.startsWith("browser_") ? 16000 : 6000;
  // Reduce strings and lists before serialization, keeping valid JSON and field names.
  const reduce = (v: any, size: number): any => {
    if (typeof v === "string") return trimMiddle(v, size);
    if (Array.isArray(v))
      return v
        .slice(0, Math.max(1, Math.floor(size / 100)))
        .map((item) => reduce(item, size));
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v).map(([k, item]) => [
          k,
          ["evidenceId", "observationId", "ref"].includes(k)
            ? item
            : reduce(item, size),
        ]),
      );
    return v;
  };
  const semantic = JSON.stringify(value);
  const totals =
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, item]) => Array.isArray(item))
            .slice(0, 12)
            .map(([key, item]) => [
              key.slice(0, 80),
              (item as unknown[]).length,
            ]),
        )
      : undefined;
  for (
    let size = 2000;
    JSON.stringify(value).length > limit - 350 && size >= 16;
    size = Math.floor(size / 2)
  )
    value = reduce(value, size);
  if (JSON.stringify(value).length > limit - 350)
    value = {
      preview: trimMiddle(JSON.stringify(value), 1000),
      evidenceId: raw?.evidenceId,
    };
  const changed = JSON.stringify(value) !== original;
  if (!changed) return value;
  return {
    result: value,
    truncated: JSON.stringify(value) !== semantic,
    optimized: true,
    rawBytes: Buffer.byteLength(original),
    totals,
    evidenceId: raw?.evidenceId,
    detail:
      "Consulte read_evidence para conteúdo original, campos omitidos ou próximos trechos.",
  };
}

export function evidenceExcerpt(
  value: unknown,
  input: { field?: string; offset: number; limit: number; query?: string },
) {
  let selected: any = value;
  for (const key of input.field?.split(".") || []) {
    if (!selected || !Object.hasOwn(selected, key))
      throw new Error("Campo não encontrado na evidência.");
    selected = selected[key];
  }
  const text =
    typeof selected === "string" ? selected : JSON.stringify(selected);
  const match = input.query
    ? text
        .toLocaleLowerCase()
        .indexOf(input.query.toLocaleLowerCase(), input.offset)
    : input.offset;
  const offset = match < 0 ? input.offset : Math.max(input.offset, match - 200);
  let end = Math.min(text.length, offset + input.limit);
  while (JSON.stringify(text.slice(offset, end)).length > 5000)
    end = offset + Math.floor((end - offset) * 0.8);
  return {
    field: input.field,
    offset,
    totalChars: text.length,
    content: text.slice(offset, end),
    nextOffset: end < text.length ? end : null,
    matched: input.query ? match >= 0 : undefined,
  };
}
