import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAppServer } from "../server.js";
import { fixtureAuthorization } from "../test-support/fake-portal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "fixtures", "static");
const config = {
  keyPresent: true,
  vibeAppKey: "fixture",
  baseUrl: "https://proxy.example/v1",
  apiKey: "test-key",
  portalDomain: "b24.example",
  port: 0,
};
const managerHeaders = { "X-Vibe-Authorization": fixtureAuthorization(7) };
const readAsUser = (url) => fetch(url, { headers: managerHeaders });
function stubService(overrides = {}) {
  return {
    getHealth: () => ({ ok: true, keyPresent: true, portalDomain: "b24.example" }),
    getMeta: () => ({ keyPresent: true, portalDomain: "b24.example", defaultPeriod: "30d" }),
    getAnalytics: () => ({
      status: 202,
      body: { error: "loading", kind: "loading", meta: { building: true } },
      done: Promise.resolve(null),
    }),
    ...overrides,
  };
}

async function withServer(service, callback) {
  const server = createAppServer({ service, config, publicDir });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("health reports key and portal state without calling the portal", async () => {
  let analyticsCalls = 0;
  const service = stubService({
    getAnalytics: () => {
      analyticsCalls += 1;
      return { status: 500, body: {}, done: Promise.resolve(null) };
    },
  });

  await withServer(service, async (base) => {
    const response = await fetch(`${base}/api/health`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.baseConfigured, true);
    assert.equal(analyticsCalls, 0);
  });
});

test("analytics passes 202 and then 200 through to the browser", async () => {
  let calls = 0;
  const service = stubService({
    getAnalytics: () => {
      calls += 1;
      if (calls === 1) {
        return { status: 202, body: { kind: "loading", meta: { building: true } }, done: Promise.resolve(null) };
      }
      return {
        status: 200,
        body: { kpi: { open: { count: 0 } }, meta: { building: false } },
        done: Promise.resolve(null),
      };
    },
  });

  await withServer(service, async (base) => {
    const first = await readAsUser(`${base}/api/analytics?preset=today`);
    assert.equal(first.status, 202);
    assert.equal((await first.json()).kind, "loading");

    const second = await readAsUser(`${base}/api/analytics?preset=today`);
    assert.equal(second.status, 200);
    assert.equal((await second.json()).kpi.open.count, 0);
  });
});

test("invalid custom periods are rejected before the service is called", async () => {
  let called = false;
  const service = stubService({
    getAnalytics: () => {
      called = true;
      return { status: 200, body: {}, done: Promise.resolve(null) };
    },
  });

  await withServer(service, async (base) => {
    const response = await readAsUser(
      `${base}/api/analytics?preset=custom&from=2026-12-10&to=2026-12-01`,
    );
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.equal(body.kind, "invalid_filters");
    assert.equal(called, false);
  });
});

test("filters and force are parsed and passed to the service", async () => {
  let received = null;
  const service = stubService({
    getAnalytics: (args) => {
      received = args;
      return { status: 200, body: {}, done: Promise.resolve(null) };
    },
  });

  await withServer(service, async (base) => {
    const response = await readAsUser(
      `${base}/api/analytics?preset=7d&categoryId=7&assigned=me&limit=15&force=1`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(received.filters, {
      preset: "7d",
      from: null,
      to: null,
      categoryId: 7,
      assigned: "me",
      limit: 15,
    });
    assert.equal(received.force, true);
  });
});

test("static index is served from the public directory", async () => {
  await withServer(stubService(), async (base) => {
    const response = await fetch(`${base}/`);
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.match(text, /Test dashboard/);
  });
});

test("dotfiles outside the public area are forbidden", async () => {
  await withServer(stubService(), async (base) => {
    const response = await fetch(`${base}/.env`);
    assert.equal(response.status, 403);
  });
});

test("path traversal cannot read the project root", async () => {
  await withServer(stubService(), async (base) => {
    const response = await fetch(`${base}/%2e%2e%2fpackage.json`);
    const text = await response.text();
    assert.notEqual(response.status, 200);
    assert.doesNotMatch(text, /crm-deals-analytics/);
  });
});

test("API responses carry security headers and allow Bitrix24 framing", async () => {
  await withServer(stubService(), async (base) => {
    const response = await fetch(`${base}/api/health`);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), null);
    const csp = response.headers.get("content-security-policy");
    assert.match(csp, /frame-ancestors 'self' https:\/\/vibecode\.bitrix24\.tech https:\/\/b24\.example/);
    assert.doesNotMatch(csp, /frame-ancestors[^;]*\shttps:(?:\s|;|$)/);
  });
});

test("unknown API routes answer JSON 404 and non-GET analytics answers 405", async () => {
  await withServer(stubService(), async (base) => {
    const unknown = await fetch(`${base}/api/no-such-route`);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).kind, "not_found");

    const post = await fetch(`${base}/api/analytics`, { method: "POST" });
    assert.equal(post.status, 405);
  });
});

test("a missing key yields a clear 503 without touching the portal", async () => {
  let called = false;
  const service = stubService({
    getAnalytics: () => {
      called = true;
      return { status: 500, body: {}, done: Promise.resolve(null) };
    },
  });
  const noKeyConfig = { ...config, keyPresent: false, apiKey: "", baseUrl: "" };
  const server = createAppServer({ service, config: noKeyConfig, publicDir });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const url = `http://127.0.0.1:${port}/api/analytics?preset=today`;
    assert.equal((await fetch(url)).status, 401);
    const response = await readAsUser(url);
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.kind, "no_key");
    assert.equal(called, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
