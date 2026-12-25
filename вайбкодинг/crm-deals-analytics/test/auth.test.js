import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAppServer, createDefaultService } from "../server.js";
import { createFakePortal, fixtureAuthorization } from "../test-support/fake-portal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function createFixture(configOverrides = {}, portalOptions = {}) {
  const portal = createFakePortal({ appKey: "test-app-key", ...portalOptions });
  const portalPort = await portal.listen();
  const config = {
    apiKey: "test-key",
    vibeAppKey: "test-app-key",
    baseUrl: `http://127.0.0.1:${portalPort}/v1`,
    portalDomain: "b24.example.test",
    portalTimeoutMs: 5000,
    keyPresent: true,
    ...configOverrides,
  };
  const app = createAppServer({
    service: createDefaultService(config, { now: () => new Date("2026-12-07T09:30:00.000Z") }),
    config,
    publicDir: path.join(__dirname, "..", "public"),
  });
  const appPort = await listen(app);
  return { portal, app, base: `http://127.0.0.1:${appPort}` };
}

async function waitForAnalytics(base, headers) {
  let response = await fetch(`${base}/api/analytics?preset=30d&limit=20`, { headers });
  let body = await response.json();
  for (let attempt = 0; attempt < 80 && response.status === 202; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    response = await fetch(`${base}/api/analytics?preset=30d&limit=20`, { headers });
    body = await response.json();
  }
  return { response, body };
}

test("analytics requires a user session and the portal applies its ACL", async (context) => {
  const fixture = await createFixture();
  context.after(async () => {
    await close(fixture.app);
    await fixture.portal.close();
  });

  const anonymous = await fetch(`${fixture.base}/api/analytics?preset=30d&limit=20`);
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).kind, "auth_required");

  const userHeaders = { "X-Vibe-Authorization": fixtureAuthorization(42) };
  const user = await waitForAnalytics(fixture.base, userHeaders);
  assert.equal(user.response.status, 200);
  assert.equal(user.body.kpi.total.count, 6);
  assert.equal(user.body.identity.id, 42);
  assert.equal(user.body.identity.isAdmin, false);
  assert.equal(user.body.access.source, "bitrix24_user_session");
  assert.equal(user.body.access.mode, "portal_acl");
  assert.ok(user.body.recentDeals.every((deal) => deal.assignedId === 42));
  assert.deepEqual(user.body.employees.map((employee) => employee.id), [42]);

  const managerHeaders = { "X-Vibe-Authorization": fixtureAuthorization(7) };
  const manager = await waitForAnalytics(fixture.base, managerHeaders);
  assert.equal(manager.response.status, 200);
  assert.equal(manager.body.kpi.total.count, 20);
  assert.equal(manager.body.identity.id, 7);
  assert.equal(manager.body.identity.isAdmin, true);
  assert.equal(manager.body.access.mode, "portal_acl");
  assert.ok(manager.body.employees.some((employee) => employee.id === 7));
  assert.ok(manager.body.employees.some((employee) => employee.id === 12));
  assert.ok(!manager.body.employees.some((employee) => employee.id === 999));
});

test("the document session bridge authenticates subsequent API requests", async (context) => {
  const fixture = await createFixture();
  context.after(async () => {
    await close(fixture.app);
    await fixture.portal.close();
  });

  const documentResponse = await fetch(`${fixture.base}/`, {
    headers: {
      Accept: "text/html",
      "X-Vibe-Authorization": fixtureAuthorization(42),
    },
  });
  assert.equal(documentResponse.status, 200);
  const setCookie = documentResponse.headers.get("set-cookie");
  assert.match(setCookie, /itf_crm_session=/);
  const cookie = setCookie.split(";")[0];

  const analytics = await waitForAnalytics(fixture.base, { Cookie: cookie });
  assert.equal(analytics.response.status, 200);
  assert.equal(analytics.body.identity.id, 42);
  assert.equal(analytics.body.kpi.total.count, 6);
});

test("legacy configuration cannot enable anonymous analytics", async (context) => {
  const fixture = await createFixture({ allowOwnerMode: true });
  context.after(async () => {
    await close(fixture.app);
    await fixture.portal.close();
  });

  const analytics = await waitForAnalytics(fixture.base, {});
  assert.equal(analytics.response.status, 401);
  assert.equal(analytics.body.kind, "auth_required");
  assert.equal(analytics.body.kpi, undefined);
  const { auth } = await (await fetch(`${fixture.base}/api/meta`)).json();
  assert.equal(auth.required, true);
  assert.equal(auth.authenticated, false);
});

test("a visitor session without VIBE_APP_KEY is refused instead of falling back to the owner", async (context) => {
  const fixture = await createFixture({ allowOwnerMode: true, vibeAppKey: "" });
  context.after(async () => {
    await close(fixture.app);
    await fixture.portal.close();
  });

  const response = await fetch(`${fixture.base}/api/analytics?preset=30d`, {
    headers: { "X-Vibe-Authorization": fixtureAuthorization(42) },
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).kind, "per_user_unavailable");
});

test("a user id without a session never enables direct access", async (context) => {
  const fixture = await createFixture({ allowOwnerMode: true });
  context.after(async () => {
    await close(fixture.app);
    await fixture.portal.close();
  });

  const analytics = await waitForAnalytics(fixture.base, { "X-Vibe-User-Id": "7" });
  assert.equal(analytics.response.status, 401);
  assert.equal(analytics.body.kind, "auth_required");
});
