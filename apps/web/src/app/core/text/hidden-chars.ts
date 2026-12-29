/**
 * Write side: what Rust `has_hidden_char` (data/validate.rs) refuses in labels and titles
 * (goals, reminders, habits, timers, app launcher, network targets): control characters (C0, DEL,
 * C1) and U+061C, U+180E, U+200B..U+200F, U+2028, U+2029, U+202A..U+202E, U+2060..U+2064,
 * U+2066..U+2069, U+FEFF. Keep in sync with Rust.
 */
export const HIDDEN_CHARS =
  /[\p{Cc}\u061C\u180E\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/u;

/**
 * Read side (feed and probe responses, rss filter entries): the characters the Rust text
 * sanitiser removes (`is_removed` in feed/text.rs). Deliberately separate from `HIDDEN_CHARS`:
 * it parses what Rust already returned, and must never become stricter than it was.
 */
export const REMOVED_TEXT_CHARS =
  /[\p{Cc}\u202A-\u202E\u2066-\u2069\u200B-\u200F\u2028\u2029\uFEFF\u061C\u00AD\u2060-\u2064\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/u;
