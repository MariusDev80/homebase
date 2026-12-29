/** `upstream_status` to `upstreamStatus` (Rust error kinds to i18n keys). */
export function snakeToCamel(text: string): string {
  return text.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}
