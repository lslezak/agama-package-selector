/**
 * Removes credentials from a repository URL before it is published (SPECIFICATION.md §10):
 * the userinfo (`user:pass@`), the query string (SCC tokens, `credentials=`) and the fragment.
 *
 * The URL is not parsed with the WHATWG parser on purpose: it would normalise the URL (percent-
 * encode repo variables such as `${releasever}`, lowercase the host), while the page should show
 * the URL as it is written in the `.repo` file.
 */
export function sanitizeUrl(url: string): string {
  let out = url.trim();
  const cut = out.search(/[?#]/);
  if (cut >= 0) out = out.slice(0, cut);
  // scheme://[userinfo@]host...
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/]*)/.exec(out);
  if (m) {
    const authority = m[2]!;
    const at = authority.lastIndexOf("@");
    if (at >= 0) out = m[1] + authority.slice(at + 1) + out.slice(m[0].length);
  }
  return out;
}
