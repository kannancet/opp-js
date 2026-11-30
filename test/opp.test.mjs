import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import * as opp from "../dist/index.js";

const EX = readFileSync(new URL("../examples/northwind-coaching.opp.yaml", import.meta.url), "utf8");

test("baseline catalog and presets", () => {
  const c = opp.baseline();
  assert.ok(c.classes.size >= 170);
  assert.ok(c.has("special.health"));
  assert.equal(opp.presets().size, 15);
  assert.equal(opp.presetForNaics("622110").id, "healthcare");
  assert.equal(opp.presetForNaics("999999").id, "generic");
});

test("the example model validates and resolves actions like the Python reference", () => {
  assert.deepEqual(opp.validate(EX), []);
  const m = new opp.Model(EX);
  assert.equal(m.action("personal.email", "external_ai"), "pseudonymize");
  assert.equal(m.action("special.health", "external_ai"), "block");
  assert.equal(m.action("org.coachee_notes", "internal"), "pseudonymize");
  assert.equal(m.label("org.coachee_notes"), "Coachee session notes");
  assert.equal(opp.strictestAction(["allow", "redact", "review"]), "review");
  assert.equal(opp.strictestAction([]), "allow");
});

test("invalid documents list their problems", () => {
  const doc = opp.read(EX);
  doc.concepts[0].extends = "personal.nope";
  doc.sources[0].locator = "postgresql://u:secret@db/crm";
  const errs = opp.validate(doc);
  assert.ok(errs.some((e) => e.includes("extends unknown class personal.nope")));
  assert.ok(errs.some((e) => e.includes("locator contains credentials")));
  assert.ok(opp.validate({ opp: "0.1", catalog: { name: "baseline" } }).length > 0);
  assert.throws(() => opp.kindOf({ foo: 1 }), opp.OppError);
});

test("EngineClient talks to an OPP Engine server", async () => {
  const srv = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer t0k") { res.writeHead(401); return res.end("no"); }
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/healthz") return res.end(JSON.stringify({ ok: true, model: "acme" }));
      const b = JSON.parse(body);
      res.end(JSON.stringify({ verdict: "pseudonymize", destination: b.destination, summary: "", findings: [], safe_content: "<EMAIL_1>", model: "acme" }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const c = new opp.EngineClient(url, { token: "t0k" });
    assert.equal((await c.health()).ok, true);
    const r = await c.check("jane@example.com", "partner");
    assert.equal(r.verdict, "pseudonymize");
    assert.equal(r.destination, "partner");
    await assert.rejects(new opp.EngineClient(url).health(), /HTTP 401/);
    assert.throws(() => c.check("x", "moon"), /unknown destination/);
  } finally {
    srv.close();
  }
});

test("classification settings make a class stricter and cannot loosen one", () => {
  const doc = opp.read(EX);
  assert.equal(new opp.Model(doc).profile("confidential.revenue")[0], "restricted");   // set in the example
  delete doc.classifications;
  assert.equal(new opp.Model(doc).action("confidential.revenue", "internal"), "allow");
  doc.classifications = [{ class: "special.health", sensitivity: "public", reason: "x", status: "proposed" }];
  assert.ok(opp.validate(doc).some((e) => e.includes("special.health: sensitivity lower")));
});
