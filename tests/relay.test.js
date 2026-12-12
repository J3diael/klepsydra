import { describe, it, expect, beforeEach } from "vitest";
import { GET, PUT } from "../sync-server/api/v.js";
import { store, calls } from "./fakes/blob.js";

const ID = "0123456789abcdef0123456789abcdef", TOKEN = "t".repeat(40), URL_ = `https://relay.test/api/v?id=${ID}`;
const req = (method, headers = {}, body) => new Request(URL_, { method, body, headers: { authorization: `Bearer ${TOKEN}`, ...headers } });
const doc = s => JSON.stringify({ app: "Klepsydra", header: {}, data: s });
beforeEach(() => { store.clear(); calls.get = 0; calls.bytesOut = 0; });

describe("sync relay", () => {
  it("first upload, then 304 while unchanged, 200 after a change", async () => {
    const r1 = await PUT(req("PUT", { "if-none-match": "*" }, doc("one")));
    expect(r1.status).toBe(200);
    const { etag } = await r1.json();
    const g1 = await GET(req("GET"));
    expect(g1.status).toBe(200); expect(g1.headers.get("x-sync-etag")).toBe(etag);
    const before = calls.bytesOut;
    const g2 = await GET(req("GET", { "if-none-match": etag }));
    expect(g2.status).toBe(304); expect(g2.headers.get("x-sync-etag")).toBe(etag);
    expect(calls.bytesOut).toBe(before); // nothing downloaded from storage
    const r2 = await PUT(req("PUT", { "if-match": etag }, doc("two")));
    expect(r2.status).toBe(200);
    const g3 = await GET(req("GET", { "if-none-match": etag }));
    expect(g3.status).toBe(200); expect(JSON.parse(await g3.text()).data).toBe("two");
  });
  it("rejects a stale If-Match with 412", async () => {
    const { etag } = await (await PUT(req("PUT", {}, doc("one")))).json();
    await PUT(req("PUT", { "if-match": etag }, doc("two")));
    expect((await PUT(req("PUT", { "if-match": etag }, doc("three")))).status).toBe(412);
  });
  it("rejects a wrong token", async () => {
    await PUT(req("PUT", {}, doc("one")));
    const bad = new Request(URL_, { headers: { authorization: `Bearer ${"x".repeat(40)}` } });
    expect((await GET(bad)).status).toBe(401);
  });
  it("refuses bodies over the Vercel limit with 413", async () => {
    expect((await PUT(req("PUT", {}, doc("x".repeat(4.6 * 1024 * 1024))))).status).toBe(413);
  });
});
