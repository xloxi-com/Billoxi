const EMBEDDED_QUERY_KEYS = [
  "shop",
  "host",
  "embedded",
  "id_token",
  "locale",
  "session",
] as const;

function withEmbeddedParams(path: string, source: URLSearchParams): string {
  const next = new URLSearchParams();
  for (const key of EMBEDDED_QUERY_KEYS) {
    const value = source.get(key);
    if (value) next.set(key, value);
  }
  const qs = next.toString();
  if (!qs) return path;
  return path.includes("?") ? `${path}&${qs}` : `${path}?${qs}`;
}

/** Keep Shopify embedded auth params when redirecting inside the admin iframe. */
export function embeddedAppPath(request: Request, path: string): string {
  return withEmbeddedParams(path, new URL(request.url).searchParams);
}

/** Client navigation that keeps Shopify embedded auth params. */
export function embeddedAppPathFromWindow(path: string): string {
  if (typeof window === "undefined") return path;
  return withEmbeddedParams(path, new URLSearchParams(window.location.search));
}
