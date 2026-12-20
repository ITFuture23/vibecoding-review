import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAppServer, createDefaultService } from "../server.js";
import { createFakePortal } from "../test-support/fake-portal.js";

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

async function createFixture() {
  const portal = createFakePortal();
  const portalPort = await portal.listen();
  const config = {
    apiKey: "test-key",
    baseUrl: `http://127.0.0.1:${portalPort}/v1`,
    portalDomain: "b24.example.test",
    portalTimeoutMs: 5000,
    keyPresent: true,
    allowOwnerMode: false,
  };
  const app = createAppServer({
    service: createDefaultService(config),
    config,
    publicDir: path.join(__dirname, "..", "public"),
  });
  const appPort = await listen(app);
  return { portal, app, base: `http://127.0.0.1:${appPort}` };
}

async function waitForAnalytics(base, headers) {
  let response = await fetch(`${base}/api/analytics?preset=30d&limit=20`, { headers });
  let body = await response.json();
  for (let attempt = 0; attempt < 80 && response.status !== 200; attempt += 1) {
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

  const userHeaders = { "X-Vibe-Authorization": "Bearer user-token" };
  const user = await waitForAnalytics(fixture.base, userHeaders);
  assert.equal(user.response.status, 200);
  assert.equal(user.body.kpi.total.count, 6);
  assert.equal(user.body.identity.id, 42);
  assert.equal(user.body.identity.isAdmin, false);
  assert.equal(user.body.access.source, "bitrix24_user_session");
  assert.equal(user.body.access.mode, "portal_acl");
  assert.ok(user.body.recentDeals.every((deal) => deal.assignedId === 42));

  const managerHeaders = { "X-Vibe-Authorization": "Bearer manager-token" };
  const manager = await waitForAnalytics(fixture.base, managerHeaders);
  assert.equal(manager.response.status, 200);
  assert.equal(manager.body.kpi.total.count, 20);
  assert.equal(manager.body.identity.id, 7);
  assert.equal(manager.body.identity.isAdmin, true);
  assert.equal(manager.body.access.mode, "portal_acl");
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
      "X-Vibe-Authorization": "Bearer user-token",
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
