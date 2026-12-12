// Klepsydra sync relay.
// Holds one encrypted vault copy per sync id. The app encrypts everything with a
// key that never leaves your devices, so this server only ever sees locked data.
//
//   GET /api/v?id=<32 hex>   Authorization: Bearer <token>   [If-None-Match: <etag>]
//       -> 200 body + ETag | 304 (unchanged since <etag>) | 404
//   PUT /api/v?id=<32 hex>   Authorization: Bearer <token>
//       If-Match: <etag>  (update)  or  If-None-Match: *  (first upload)
//       -> 200 {etag} | 401 | 412 (someone else synced first: pull, merge, retry)
import { get, put, BlobPreconditionFailedError } from "@vercel/blob";
import { createHash, timingSafeEqual } from "node:crypto";

// Vercel functions refuse request bodies over 4.5 MB before this code runs; this is a second check.
const MAX = 4.5 * 1024 * 1024;
const json = (status, obj, headers = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const sha = s => createHash("sha256").update(s).digest("hex");

function parse(req) {
  const id = new URL(req.url).searchParams.get("id") || "";
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!/^[0-9a-f]{32}$/.test(id) || token.length < 32 || token.length > 200) return null;
  return { id, token, dataPath: `v/${id}/data.json`, authPath: `v/${id}/auth` };
}

async function readText(path, ifNoneMatch) {
  const r = await get(path, { access: "private", useCache: false, ...(ifNoneMatch ? { ifNoneMatch } : {}) });
  if (r && r.statusCode === 304) return { same: true, etag: r.blob?.etag || ifNoneMatch };
  if (!r || r.statusCode !== 200) return null;
  return { text: await new Response(r.stream).text(), etag: r.blob.etag };
}

// Returns true (token matches), false (wrong token) or null (no vault yet).
async function checkAuth(p) {
  const a = await readText(p.authPath);
  if (!a) return null;
  const want = Buffer.from(a.text.trim(), "hex"), got = Buffer.from(sha(p.token), "hex");
  return want.length === got.length && timingSafeEqual(want, got);
}

export async function GET(req) {
  const p = parse(req);
  if (!p) return json(400, { error: "bad_request" });
  const ok = await checkAuth(p);
  if (ok === null) return json(404, { error: "not_found" });
  if (!ok) return json(401, { error: "unauthorized" });
  const known = (req.headers.get("if-none-match") || "").replace(/^W\//, "") || null;
  const d = await readText(p.dataPath, known);
  if (!d) return json(404, { error: "not_found" });
  if (d.same) return new Response(null, { status: 304, headers: { "cache-control": "no-store", etag: d.etag, "x-sync-etag": d.etag } });
  // Vercel's CDN may rewrite the standard ETag header (for example to a weak W/ form
  // when it compresses), so the version tag also travels in our own header.
  return new Response(d.text, { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store, no-transform", etag: d.etag, "x-sync-etag": d.etag } });
}

export async function PUT(req) {
  const p = parse(req);
  if (!p) return json(400, { error: "bad_request" });
  const body = await req.text();
  if (body.length > MAX) return json(413, { error: "too_large" });
  let doc; try { doc = JSON.parse(body); } catch { return json(400, { error: "bad_json" }); }
  if (doc?.app !== "Klepsydra" || typeof doc.data !== "string" || !doc.header) return json(400, { error: "not_klepsydra" });

  const ok = await checkAuth(p);
  if (ok === false) return json(401, { error: "unauthorized" });
  const ifMatch = (req.headers.get("if-match") || "").replace(/^W\//, "") || null;
  try {
    if (ok === null) {
      // First upload for this id: remember a fingerprint of the token, never the token itself.
      await put(p.authPath, sha(p.token), { access: "private", addRandomSuffix: false, contentType: "text/plain" });
    }
    const opts = { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" };
    if (ifMatch) opts.ifMatch = ifMatch;
    else if (ok !== null) return json(412, { error: "etag_required" });
    const r = await put(p.dataPath, body, opts);
    return json(200, { etag: r.etag });
  } catch (e) {
    if (e instanceof BlobPreconditionFailedError) return json(412, { error: "changed" });
    console.error(e);
    return json(500, { error: "server_error" });
  }
}
