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

test("the real HTTP app serves analytics from a live fake portal", async (context) => {
  const managerHeaders = { "X-Vibe-Authorization": fixtureAuthorization(7) };
  const portal = createFakePortal({ appKey: "fixture" });
  const portalPort = await portal.listen();
  const config = {
    apiKey: "test-key",
    vibeAppKey: "fixture",
    baseUrl: `http://127.0.0.1:${portalPort}/v1`,
    portalDomain: "b24.example.test",
    portalTimeoutMs: 5000,
    keyPresent: true,
  };
  const service = createDefaultService(config, { now: () => new Date("2026-12-07T09:30:00.000Z") });
  const app = createAppServer({
    service,
    config,
    publicDir: path.join(__dirname, "..", "public"),
  });
  const appPort = await listen(app);
  context.after(async () => {
    await close(app);
    await portal.close();
  });

  const url = `http://127.0.0.1:${appPort}/api/analytics?preset=30d&limit=10`;
  let response = await fetch(url, { headers: managerHeaders });
  assert.equal(response.status, 202);
  assert.equal((await response.json()).kind, "loading");

  let body = null;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    response = await fetch(url, { headers: managerHeaders });
    body = await response.json();
    if (response.status === 200) break;
  }

  assert.equal(response.status, 200);
  assert.equal(body.portal.domain, "b24.example.test");
  assert.equal(body.identity.id, 7);
  assert.equal(body.identity.mode, "visitor");
  assert.equal(body.kpi.total.count, 20);
  assert.equal(body.kpi.won.count, 4);
  assert.equal(body.kpi.open.count, 13);
  assert.equal(body.kpi.lost.count, 3);
  assert.equal(body.stages.length, 15);
  assert.equal(body.recentDeals.length, 10);
  assert.ok(body.kpi.open.byCurrency.some((row) => row.currency === "USD"));
  assert.ok(body.kpi.open.byCurrency.some((row) => row.currency === "RUB"));
  assert.ok(body.stages.some((stage) => stage.stageId === "C7:PREPARATION" && stage.count === 1));
  assert.ok(body.recentDeals.some((deal) => deal.assignedName === "Пользователь не найден"));
});
