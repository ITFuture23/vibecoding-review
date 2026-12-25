import { createAppServer, createDefaultService } from "../server.js";
import { createFakePortal, fixtureAuthorization } from "../test-support/fake-portal.js";

const portal = createFakePortal({ appKey: "fixture" });
const portalPort = await portal.listen(4100);
const config = {
  vibeAppKey: "fixture",
  baseUrl: `http://127.0.0.1:${portalPort}/v1`,
  portalDomain: "b24.example.test",
  portalTimeoutMs: 5000,
  keyPresent: true,
};
const app = createAppServer({
  service: createDefaultService(config, { now: () => new Date("2026-12-07T09:30:00Z") }),
  config,
});

// The local preview uses the same visitor path as production, against the fake
// portal only. Its credentials are valid exclusively in this test process.
app.prependListener("request", (req) => {
  if (req.url === "/") req.headers["x-vibe-authorization"] = fixtureAuthorization(7);
});
app.listen(3100, "127.0.0.1", () => {
  console.log(`visual app: http://127.0.0.1:3100/`);
  console.log(`fake portal: http://127.0.0.1:${portalPort}/v1`);
});

const stop = () => {
  app.close(() => portal.close().then(() => process.exit(0)));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
