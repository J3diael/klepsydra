// RFC 6238 time-based one-time codes. cfg = {secret (base32), digits, period, algo ("SHA-1" | "SHA-256" | "SHA-512")}.
export function base32(s){
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, val = 0; const out = [];
  for (const c of s){ val = (val << 5) | A.indexOf(c); bits += 5; if (bits >= 8){ out.push((val >>> (bits-8)) & 255); bits -= 8; } }
  return new Uint8Array(out);
}
export async function totpCode(cfg, t = Date.now()){
  const counter = Math.floor(t/1000/cfg.period), msg = new Uint8Array(8);
  let c = counter; for (let i = 7; i >= 0; i--){ msg[i] = c & 255; c = Math.floor(c/256); }
  const key = await crypto.subtle.importKey("raw", base32(cfg.secret), {name:"HMAC", hash:cfg.algo}, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = mac[mac.length-1] & 15;
  const bin = ((mac[o] & 127) << 24) | (mac[o+1] << 16) | (mac[o+2] << 8) | mac[o+3];
  return String(bin % 10 ** cfg.digits).padStart(cfg.digits, "0");
}
