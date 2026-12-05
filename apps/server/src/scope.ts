export function normalizeUrl(input: string): string {
  const url = new URL(
    /^[a-z][a-z\d+.-]*:\/\//i.test(input.trim())
      ? input.trim()
      : `https://${input.trim()}`,
  );
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("URL deve usar HTTP/HTTPS sem credenciais.");
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  return url.href;
}

export function isAllowedUrl(input: string, allowed: string[]): boolean {
  try {
    const target = new URL(input);
    if (
      !["http:", "https:"].includes(target.protocol) ||
      target.username ||
      target.password
    )
      return false;
    // Decode before comparing so encoded separators cannot escape a path boundary.
    const path = decodeURIComponent(target.pathname).replace(/\\/g, "/");
    const canonical = new URL(path, target.origin).pathname;
    return allowed.some((entry) => {
      const base = new URL(normalizeUrl(entry));
      const prefix = decodeURIComponent(base.pathname).replace(/\/+$/, "");
      return (
        base.origin === target.origin &&
        (!prefix || canonical === prefix || canonical.startsWith(`${prefix}/`))
      );
    });
  } catch {
    return false;
  }
}

export function assertAllowedUrl(url: string, allowed: string[]): void {
  if (!isAllowedUrl(url, allowed))
    throw new Error(`URL fora do escopo permitido: ${url}`);
}
