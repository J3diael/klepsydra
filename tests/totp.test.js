import { describe, it, expect } from "vitest";
import { totpCode, base32 } from "../src/lib/totp.js";

// RFC 6238 appendix B test vectors (8 digits, 30 s). Secrets are the ASCII seeds, base32-encoded.
const enc = s => { const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = "", out = ""; for (const c of s) bits += c.charCodeAt(0).toString(2).padStart(8,"0"); for (let i = 0; i < bits.length; i += 5) out += A[parseInt(bits.slice(i,i+5).padEnd(5,"0"),2)]; return out; };
const SEED = {"SHA-1":"12345678901234567890", "SHA-256":"12345678901234567890123456789012", "SHA-512":"1234567890123456789012345678901234567890123456789012345678901234"};
const V = [[59,"94287082","46119246","90693936"],[1111111109,"07081804","68084774","25091201"],[1234567890,"89005924","91819424","93441116"],[2000000000,"69279037","90698825","38618901"],[20000000000,"65353130","77737706","47863826"]];

describe("totp", () => {
  it("decodes base32", () => { expect([...base32("MZXW6===".replace(/=/g,""))]).toEqual([102,111,111]); });
  for (const [t, s1, s256, s512] of V) it(`matches RFC 6238 at t=${t}`, async () => {
    for (const [algo, want] of [["SHA-1",s1],["SHA-256",s256],["SHA-512",s512]])
      expect(await totpCode({secret:enc(SEED[algo]), digits:8, period:30, algo}, t*1000)).toBe(want);
  });
  it("pads 6-digit codes", async () => { expect(await totpCode({secret:enc(SEED["SHA-1"]), digits:6, period:30, algo:"SHA-1"}, 59000)).toBe("287082"); });
});
