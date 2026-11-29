/**
 * Names go onto plain-text cards: a line break in one could fake a line of the
 * card. Format characters (\p{Cf}) include the bidi overrides and isolates: one
 * at the end of a name would reorder the rest of its card line.
 */
export const hasControlChars = (s: string) => /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s);

/**
 * One-line fields: every run of line breaks, tabs and spaces becomes a single
 * space, and any other control or format character is dropped.
 */
export const stripControlChars = (s: string) =>
  s.replace(/[\r\n\t\u00a0\u2028\u2029 ]+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '');
