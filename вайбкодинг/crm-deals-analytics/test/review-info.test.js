import assert from "node:assert/strict";
import test from "node:test";
import { collectReviewInfo } from "../scripts/review-info.js";

const env = { VIBE_APP_KEY: "fixture", VIBE_SERVER_ID: "demo-1" };
const me = { type: "oauth_app", accessMode: "READONLY", scopes: ["crm", "user", "placement", "vibe:infra"] };

test("review metadata contains only allowed fields and never sends visitor authorization", async () => {
  const urls = [];
  const result = await collectReviewInfo(env, async (url, opts) => {
    assert.equal(opts.headers.Authorization, undefined);
    assert.equal(opts.method, "GET");
    assert.equal(opts.redirect, "error");
    urls.push(url);
    const data = url.endsWith("/me") ? { ...me, ignored: true } : { accessPolicy: "PORTAL", ignored: true };
    return Response.json({ data });
  });
  assert.deepEqual(urls, [
    "https://vibecode.bitrix24.tech/v1/me",
    "https://vibecode.bitrix24.tech/v1/infra/servers/demo-1",
  ]);
  assert.deepEqual(result, { me, accessPolicy: "PORTAL" });
});

test("the helper never guesses the published policy when infra is unavailable", async () => {
  const result = await collectReviewInfo(env, async url => url.endsWith("/me")
    ? Response.json({ data: me })
    : Response.json({ error: { code: "SCOPE_DENIED" } }, { status: 403 }));
  assert.deepEqual(result, { me });
});

test("no key or malformed scopes cannot produce review evidence", async () => {
  await assert.rejects(collectReviewInfo({}, () => assert.fail()), /Missing application key/);
  await assert.rejects(collectReviewInfo(env, async () =>
    Response.json({ data: { ...me, scopes: [{ extra: true }] } })), /Unexpected key metadata/);
});
