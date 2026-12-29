/** Mail providers people here use, with their real endings. */
const PROVIDERS = [
  { name: "gmail", endings: ["com"] },
  { name: "yahoo", endings: ["com", "co.in", "in"] },
  { name: "ymail", endings: ["com"] },
  { name: "hotmail", endings: ["com"] },
  { name: "outlook", endings: ["com", "in"] },
  { name: "live", endings: ["com", "in"] },
  { name: "icloud", endings: ["com"] },
  { name: "rediffmail", endings: ["com"] },
  { name: "proton", endings: ["me"] },
  { name: "protonmail", endings: ["com"] },
];

const ENDING_TYPOS: Record<string, string> = {
  "": "com", co: "com", con: "com", cm: "com", om: "com", cim: "com", cpm: "com", vom: "com", xom: "com",
  comm: "com", coom: "com", cmo: "com", ocm: "com",
  coin: "co.in", "co.im": "co.in", "co.on": "co.in", "co.un": "co.in", "co.ni": "co.in",
  mee: "me", ne: "me", em: "me",
};

/** Real domains one letter away from a provider. */
const NOT_TYPOS = new Set(["gail", "grail", "incloud", "photon"]);

/** Edits (add, drop, change or swap a letter) that turn `a` into `b`. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

function isMisspelt(typed: string, name: string): boolean {
  // Short names have too many real neighbours ("live" and "hive", "olive").
  if (name.length < 5 || NOT_TYPOS.has(typed)) return false;
  // The first letter must fit, or email.com and mail.com would be taken for gmail.com.
  if (typed[0] !== name[0] && typed.slice(0, 2) !== name[1] + name[0]) return false;
  return distance(typed, name) <= (name.length > 8 ? 2 : 1);
}

/**
 * The address probably meant when the domain looks like a misspelt mail provider
 * ("asha@gamil.com" → "asha@gmail.com"), else null. When in doubt it says nothing.
 */
export function suggestEmail(email: string): string | null {
  const at = email.lastIndexOf("@");
  const domain = email.slice(at + 1).trim().toLowerCase();
  if (at < 1 || !domain) return null;
  const [name, ...rest] = (domain.includes(".") ? domain : domain.replace(/com$/, ".com")).split(".");
  const ending = rest.join(".");

  const provider = PROVIDERS.find(p => p.name === name) ?? PROVIDERS.find(p => isMisspelt(name, p.name));
  if (!provider) return null;
  // Gmail has one address only, so any other ending after the right name is a mistake.
  const fixed = provider.name === "gmail" && name === "gmail" ? "com"
    : provider.endings.includes(ending) ? ending
    : provider.endings.includes(ENDING_TYPOS[ending]) ? ENDING_TYPOS[ending]
    : null;
  if (!fixed || domain === `${provider.name}.${fixed}`) return null;
  return `${email.slice(0, at)}@${provider.name}.${fixed}`;
}
