// localStorage wrapper for the Foes Royale keys (name, clan tag, token, skin, mute, wait, admin
// key). Reads fall back to the pre-rebrand "moo-*" keys once and copy the value across, so existing
// players keep their name, career token, skin and mute setting without any "moo" keys remaining in
// active use.

const LEGACY: Record<string, string> = {
  'foes-name': 'moo-name',
  'foes-token': 'moo-token',
  'foes-skin': 'moo-skin',
  'foes-muted': 'moo-muted',
};

export function loadStore(key: string): string | null {
  try {
    const cur = localStorage.getItem(key);
    if (cur !== null) return cur;
    const old = LEGACY[key];
    if (!old) return null;
    const legacy = localStorage.getItem(old);
    if (legacy !== null) localStorage.setItem(key, legacy);
    return legacy;
  } catch {
    return null;
  }
}

export function saveStore(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode / storage full */
  }
}

export function removeStore(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* private mode / storage full */
  }
}
