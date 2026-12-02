import { createHash } from "node:crypto";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function salt() {
  const value = process.env.ACCOUNT_SALT;
  if (value) return value;
  if (process.env.NODE_ENV === "production") throw new Error("ACCOUNT_SALT is not set");
  return "dev-salt";
}

/**
 * Scrambled id for an account. The same account always gets the same id, so
 * its behaviour can be followed, but the id cannot be turned back into a name.
 */
export function accountKey(platform: string, externalId: string) {
  return sha(`${salt()}:${platform}:${externalId.trim().toLowerCase()}`);
}

/** Lower-case, drop punctuation and links, squeeze spaces. Works for Cyrillic and Latin. */
export function normaliseText(text: string) {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Fingerprint for spotting copy-pasted text. Short lines ("thief", "shame")
 * are shared by many ordinary people, so they get no fingerprint.
 */
export function textFingerprint(text: string | null | undefined) {
  if (!text) return null;
  const norm = normaliseText(text);
  if (norm.length < 25 || norm.split(" ").length < 5) return null;
  return sha(norm);
}

export function commentKey(itemRef: string, authorKey: string, publishedAt: string, text: string | null | undefined) {
  return sha(`${itemRef}|${authorKey}|${publishedAt}|${normaliseText(text ?? "")}`);
}
