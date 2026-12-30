import { describe, expect, it } from "vitest";
import { suggestEmail } from "@/lib/email-typo";

describe("suggestEmail", () => {
  it.each([
    ["gamil.com", "gmail.com"], // the owner's first invite went here
    ["gmial.com", "gmail.com"],
    ["gmai.com", "gmail.com"],
    ["gmal.com", "gmail.com"],
    ["gmaill.com", "gmail.com"],
    ["gnail.com", "gmail.com"],
    ["mgail.com", "gmail.com"],
    ["gmail.con", "gmail.com"],
    ["gmail.co", "gmail.com"],
    ["gmail.cm", "gmail.com"],
    ["gmail.in", "gmail.com"],
    ["gmail.co.in", "gmail.com"],
    ["gmailcom", "gmail.com"],
    ["gmail", "gmail.com"],
    ["gamil.con", "gmail.com"],
    ["yaho.com", "yahoo.com"],
    ["yahooo.com", "yahoo.com"],
    ["yahoo.con", "yahoo.com"],
    ["yaho.co.in", "yahoo.co.in"],
    ["yahoo.co.im", "yahoo.co.in"],
    ["ymail.con", "ymail.com"],
    ["hotmial.com", "hotmail.com"],
    ["hotmal.com", "hotmail.com"],
    ["hotmail.co", "hotmail.com"],
    ["outlok.com", "outlook.com"],
    ["outloook.com", "outlook.com"],
    ["outlook.con", "outlook.com"],
    ["live.con", "live.com"],
    ["iclod.com", "icloud.com"],
    ["icloud.con", "icloud.com"],
    ["redifmail.com", "rediffmail.com"],
    ["reddifmail.com", "rediffmail.com"],
    ["rediffmail.con", "rediffmail.com"],
    ["protonmial.com", "protonmail.com"],
    ["proton.mee", "proton.me"],
  ])("%s → %s", (typed, meant) => {
    expect(suggestEmail(`asha.v@${typed}`)).toBe(`asha.v@${meant}`);
  });

  it.each([
    // Common providers, spelled correctly
    "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "yahoo.in", "yahoo.co.uk", "yahoo.fr", "ymail.com",
    "rocketmail.com", "outlook.com", "outlook.in", "hotmail.com", "hotmail.co.uk", "live.com", "live.in", "msn.com",
    "icloud.com", "me.com", "mac.com", "rediffmail.com", "rediff.com", "proton.me", "protonmail.com", "pm.me",
    "zoho.com", "zohomail.in", "aol.com", "gmx.com", "mail.com", "email.com", "fastmail.com",
    // Companies, some of them one letter away from a provider
    "atlastours.com", "atlastravelvns.com", "hotel-ganga-imperial.com", "example.com", "gail.co.in", "gail.com",
    "grail.com", "olive.com", "hive.com", "cloud.com", "incloud.com", "proton.com", "outlookindia.com", "gmall.in",
    "mail.atlastours.com", "banaras.ac.in",
  ])("does not question %s", (domain) => {
    expect(suggestEmail(`asha@${domain}`)).toBeNull();
  });

  it("keeps the part before the @ as typed and ignores case in the domain", () => {
    expect(suggestEmail("Asha.Verma+tours@GAMIL.com")).toBe("Asha.Verma+tours@gmail.com");
    expect(suggestEmail("asha@Gmail.com")).toBeNull();
  });

  it.each(["", "asha", "@gamil.com", "asha@"])("has nothing to say about %j", (text) => {
    expect(suggestEmail(text)).toBeNull();
  });
});
