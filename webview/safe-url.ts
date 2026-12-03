/** The URL when it is an absolute http(s) URL, otherwise undefined. Links built
 *  from data that came off the network (registry metadata, advisories) go through
 *  this, so a `javascript:` / `data:` / `file:` value is never put in an href. */
export function httpUrl(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}
