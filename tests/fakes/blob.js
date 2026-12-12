// In-memory stand-in for the parts of @vercel/blob the relay uses.
export class BlobPreconditionFailedError extends Error {}
export const store = new Map(); let n = 0;
export const calls = { get: 0, bytesOut: 0 };
export async function put(path, body, opts = {}){
  const cur = store.get(path);
  if (opts.ifMatch && (!cur || cur.etag !== opts.ifMatch)) throw new BlobPreconditionFailedError();
  if (cur && !opts.allowOverwrite) throw new Error("exists");
  const etag = `"e${++n}"`; store.set(path, { body, etag }); return { etag };
}
export async function get(path, opts = {}){
  calls.get++; const cur = store.get(path); if (!cur) return null;
  if (opts.ifNoneMatch && opts.ifNoneMatch === cur.etag) return { statusCode: 304, stream: null, blob: { etag: cur.etag } };
  if (path.endsWith("data.json")) calls.bytesOut += cur.body.length;
  return { statusCode: 200, stream: new Response(cur.body).body, blob: { etag: cur.etag } };
}
