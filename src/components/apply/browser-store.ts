/** Small notes kept in this browser tab only. Every read and write may fail in private mode. */

const SIBLING_KEY = "mec_apply_sibling_v1";
const EMAILED_KEY = "mec_apply_link_emailed_v1";

export interface SiblingStart {
  sameFamilyToken: string;
  name: string;
  phone: string;
  email: string;
}

function read(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // The page works without it
  }
}

export function saveSiblingStart(value: SiblingStart) {
  write(SIBLING_KEY, JSON.stringify(value));
}

export function readSiblingStart(): SiblingStart | null {
  const raw = read(SIBLING_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SiblingStart;
  } catch {
    return null;
  }
}

export function clearSiblingStart() {
  try {
    window.sessionStorage.removeItem(SIBLING_KEY);
  } catch {
    // Nothing to clear
  }
}

/** Remembers that the link for this page was also drafted as an email. */
export function rememberLinkEmailed(path: string) {
  write(EMAILED_KEY, path);
}

export function wasLinkEmailed(path: string): boolean {
  return read(EMAILED_KEY) === path;
}
