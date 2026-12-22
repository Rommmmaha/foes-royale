// Display-name sanitisation shared by the client (before sending "hello") and the server
// (which never trusts the client). Pure TypeScript so both sides and the unit tests agree.

export const MAX_NAME_LEN = 14;

/** Names that must stay unambiguous in the kill feed (kill sources, roles, bot prefix). */
export const RESERVED_NAMES = new Set([
  'the storm', 'the fall', 'nobody', 'system', 'the zone',
  'admin', 'mod', 'moderator', 'owner', 'operator', 'host', 'bot',
]);

// Control characters, DEL/C1, angle brackets and square brackets (prevents fake "[TAG] Name").
const STRIP_RE = /[\u0000-\u001f\u007f-\u009f<>[\]]/g;
// Invisible/format characters: zero-width, bidi, variation selectors, soft hyphen, CGJ, etc.
const INVISIBLE_RE = /\p{Default_Ignorable_Code_Point}/gu;

/**
 * Normalise a user-supplied display name: NFKC-normalise, strip invisible format characters,
 * control characters and brackets, drop lone UTF-16 surrogates, collapse whitespace, cap at 14
 * code points, strip a leading bot emoji, and require at least one letter or digit. Reserved
 * names (and names with no visible letters) return "" so callers fall back to a generated name.
 */
export function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let cleaned = raw.normalize('NFKC')
    .replace(INVISIBLE_RE, '')
    .replace(STRIP_RE, '')
    .replace(/^(?:\u{1F916}\s*)+/u, '')
    .replace(/\s+/g, ' ')
    .trim();
  cleaned = cleaned.trim();
  const chars: string[] = [];
  for (const ch of cleaned) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0xd800 && cp <= 0xdfff) continue; // lone surrogate (a valid pair arrives as one code point)
    chars.push(ch);
    if (chars.length >= MAX_NAME_LEN) break;
  }
  const name = chars.join('').trim();
  if (!/[\p{L}\p{N}]/u.test(name)) return '';
  if (RESERVED_NAMES.has(name.toLowerCase())) return '';
  return name;
}

/** Return `wanted` if unused (case-insensitive), otherwise try "Name 2", "Name 3", … within 14 chars. */
export function uniqueName(wanted: string, takenLower: ReadonlySet<string>): string {
  const clean = sanitizeName(wanted) || wanted;
  if (!takenLower.has(clean.toLowerCase())) return clean;
  const cps = Array.from(clean);
  for (let n = 2; n < 100; n++) {
    const suffix = ` ${n}`;
    const base = cps.slice(0, MAX_NAME_LEN - suffix.length).join('').trimEnd();
    const candidate = `${base}${suffix}`;
    if (!takenLower.has(candidate.toLowerCase())) return candidate;
  }
  return clean;
}

export const MAX_TEAM_LEN = 5;

/**
 * Normalise a clan/team tag: uppercase A-Z and 0-9 only, capped at 5 characters. Empty (or no
 * letters/digits) means "no team" — two tagless players are never teammates.
 */
export function sanitizeTeamTag(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned.slice(0, MAX_TEAM_LEN);
}

/** Nickname line shown in-world: `[TAG] Nickname` when a clan tag is set, otherwise just the name. */
export function formatNickname(name: string, team: string): string {
  return team ? `[${team}] ${name}` : name;
}
