import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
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

// --- OPP 0.2: protection-aware rules, checked against the shared conformance fixtures ---

const conf = (name) => readFileSync(new URL(`../conformance/${name}`, import.meta.url), "utf8");
const SUITE = JSON.parse(conf("cases.json"));
const MODEL = new opp.Model(conf(SUITE.model));
const REGISTRY = new opp.Destinations(conf(SUITE.destinations));

test("spec version and conformance fixtures", () => {
  assert.equal(opp.SPEC_VERSION, "0.2.0.dev0");
  assert.equal(SUITE.opp, opp.SPEC_VERSION);
  assert.deepEqual(opp.validate(conf(SUITE.model)), []);
  assert.deepEqual(opp.validate(conf(SUITE.destinations)), []);
  assert.equal(opp.kindOf(opp.read(conf(SUITE.destinations))), "destinations");
  assert.ok(SUITE.cases.length > 0);
});

for (const c of SUITE.cases) {
  test(`conformance: ${c.name}`, () => {
    const { category, mode } = REGISTRY.resolve(c.destination, c.mode);
    const got = MODEL.decide(c.class, category, { mode, purpose: c.purpose, today: c.today });
    for (const k of ["action", "rule", "unmet", "obligations"]) assert.ok(k in c.expect, `case expects ${k}`);
    assert.deepEqual(Object.fromEntries(Object.keys(c.expect).map((k) => [k, got[k]])), c.expect);
    assert.equal(typeof got.reason, "string");
    assert.equal(MODEL.action(c.class, category, { mode, purpose: c.purpose, today: c.today }), c.expect.action);
  });
}

test("every document in conformance/invalid is rejected", () => {
  const files = readdirSync(new URL("../conformance/invalid/", import.meta.url)).filter((f) => f.endsWith(".yaml")).sort();
  assert.ok(files.length >= 8);
  for (const f of files) assert.ok(opp.validate(conf(`invalid/${f}`)).length > 0, `${f} must be rejected`);
  const why = (f) => opp.validate(conf(`invalid/${f}`)).join("; ");
  assert.match(why("later-version.opp.yaml"), /written for OPP 0\.3\.0; this implementation supports up to 0\.2/);
  assert.match(why("feature-declared-as-0.1.opp.yaml"), /uses OPP 0\.2 features but declares 0\.1\.0/);
  assert.match(why("undeclared-purpose.opp.yaml"), /purpose 'research' is not declared in purposes/);
  assert.match(why("approved-without-evidence.destinations.yaml"), /assurance 'approved' needs evidence/);
  assert.match(why("verified-without-proof.destinations.yaml"), /'verified' needs attestation or client_build evidence/);
  assert.match(why("category-as-id.destinations.yaml"), /id is a duplicate or a category name/);
});

test("version rules and model checks of OPP 0.2", () => {
  const base = { name: "m", organization: "O", catalog: { name: "baseline", version: "0.1.0" }, sources: [] };
  const override = { target: "special.health", destination: "external_ai", action: "allow" };
  const problems = (doc) => opp.validate(doc).join("; ");
  assert.deepEqual(opp.validate({ opp: "0.1.0", ...base }), []);
  assert.deepEqual(opp.validate({ opp: "0.2", ...base, rules: { overrides: [{ ...override, id: "a" }] } }), []);
  assert.match(problems({ opp: "0.10.0", ...base }), /written for OPP 0\.10\.0/);        // compared as numbers, not text
  assert.match(problems({ opp: "1.0", ...base }), /written for OPP 1\.0/);
  assert.match(problems({ opp: "next", ...base }), /opp: not a version/);
  assert.match(problems({ opp: "0.1", ...base, purposes: [] }), /0\.2 features but declares 0\.1/);
  assert.match(problems({ opp: "0.1", name: "r", destinations: [] }), /0\.2 features but declares 0\.1/);
  assert.deepEqual(opp.versionErrors({ opp: "0.1", name: "r", destinations: [] }), ["opp: this document uses OPP 0.2 features but declares 0.1"]);
  const p = [{ id: "research", label: "Research" }];
  assert.match(problems({ opp: "0.2", ...base, purposes: [...p, ...p] }), /purposes: duplicate id/);
  assert.match(problems({ opp: "0.2", ...base, rules: { overrides: [{ ...override, id: "a" }, { ...override, id: "a" }] } }), /rules\/overrides\/a: duplicate id/);
  assert.match(problems({ opp: "0.2", ...base, rules: { overrides: [override, { ...override, on_unmet: "review" }] } }), /rules\/overrides\/1: on_unmet needs requires/);
});

test("decide applies section 5 step by step", () => {
  const doc = opp.read(conf(SUITE.model));
  const { mode: enclave } = REGISTRY.resolve("vendor-x", "enclave");
  const today = "2026-12-03";
  // on_unmet: review is the action of an unmet requirement, with no obligations
  doc.rules.overrides[0].on_unmet = "review";
  let d = new opp.Model(doc).decide("special.health", "external_ai", { purpose: "medical_analysis", today });
  assert.deepEqual([d.action, d.rule, d.unmet, d.obligations], ["review", "health-private-compute", true, []]);
  // a conditional grant never lifts an unconditional block, wherever the block is listed
  d = MODEL.decide("special.genetic", "external_ai", { mode: REGISTRY.resolve("vendor-y-fhe").mode, today });
  assert.deepEqual([d.action, d.rule, d.unmet, d.reason], ["block", "genetic-never", false, "Genetic data never leaves the organization."]);
  // dataset names match overrides, and `handling` resolves to the class's handling
  doc.rules.overrides.push({ target: "crm.contacts", destination: "public", action: "handling" });
  d = new opp.Model(doc).decide("personal.email", "public", { targetNames: ["crm.contacts"] });
  assert.deepEqual([d.action, d.rule], ["pseudonymize", `overrides[${doc.rules.overrides.length - 1}]`]);
  assert.equal(MODEL.decide("personal.email", "public").rule, "default.confidential.public");
  assert.throws(() => MODEL.decide("personal.email", "vendor-x"), /unknown destination vendor-x/);
  assert.throws(() => MODEL.decide("personal.email", "external_ai", { purpose: "marketing" }), /unknown purpose marketing/);
  // the default date is today's: evidence that expired long ago no longer counts
  const old = { ...enclave, evidence: [{ kind: "attestation", ref: "a", expires: "2020-01-01" }] };
  assert.equal(opp.effectiveAssurance(old), "asserted");
  assert.equal(opp.effectiveAssurance(old, "2019-12-31"), "verified");
  assert.equal(opp.effectiveAssurance(enclave, today), "verified");
  assert.equal(opp.effectiveAssurance({ ...enclave, evidence: [{ kind: "contract", ref: "c" }] }, today), "approved");
  assert.equal(opp.satisfies(enclave, { mechanism: "tee", plaintext_access: "enclave", retention: "transient", regions: ["eu"] }, today), true);
  assert.equal(opp.satisfies(enclave, { plaintext_access: "none" }, today), false);
  assert.equal(opp.satisfies(enclave, { regions: ["us"] }, today), false);
  assert.equal(opp.satisfies(opp.PLAINTEXT_MODE, { mechanism: "plaintext" }, today), false);     // asserted never satisfies
});

test("a 0.1 model still loads and gives the same actions", () => {
  const m = new opp.Model(EX);
  assert.ok(m.doc.opp.startsWith("0.1"));
  assert.deepEqual(opp.versionErrors(m.doc), []);
  assert.equal(m.action("personal.email", "external_ai"), "pseudonymize");
  assert.equal(m.action("special.health", "external_ai"), "block");
  assert.equal(m.action("org.coachee_notes", "internal"), "pseudonymize");
  // with no mode and no purpose, decide is the 0.1 lookup: first matching override, else the matrix
  for (const id of [...m.catalog.classes.keys(), ...m.concepts.keys()])
    for (const dest of opp.DESTINATIONS) {
      const o = m.overrides.find((x) => x.destination === dest && x.target === id);
      const cell = o ? o.action : m.rules[m.profile(id)[0]][dest];
      assert.equal(m.action(id, dest), cell === "handling" ? m.profile(id)[1] : cell, `${id} -> ${dest}`);
    }
  // a caller that only knows the 0.1 call gets the plaintext answer, never the conditional grant
  assert.equal(MODEL.action("special.health", "external_ai"), "block");
  assert.equal(MODEL.action("personal.email", "external_ai"), "pseudonymize");
});

test("destination registry: forEndpoint and resolve", () => {
  assert.equal(REGISTRY.forEndpoint(REGISTRY.items.get("vendor-x").endpoints[0]).id, "vendor-x");
  const wildcard = REGISTRY.items.get("vendor-x").endpoints.find((e) => e.startsWith("*."));
  assert.equal(REGISTRY.forEndpoint(wildcard.replace("*", "eu")).id, "vendor-x");
  assert.equal(REGISTRY.forEndpoint(wildcard.replace("*", "EU").toUpperCase()).id, "vendor-x");
  assert.equal(REGISTRY.forEndpoint(wildcard.slice(2)), null);            // "*." needs a label in front
  assert.equal(REGISTRY.forEndpoint("unknown.invalid"), null);
  assert.equal(REGISTRY.forEndpoint(REGISTRY.items.get("vendor-x").endpoints[0].replace(".", "x")), null);   // "." is literal
  assert.ok(REGISTRY.has("vendor-x") && !REGISTRY.has("external_ai"));

  assert.throws(() => REGISTRY.resolve("vendor-x"), (e) => e instanceof opp.OppError && /several modes; name one of \['api', 'enclave'\]/.test(e.message));
  assert.throws(() => REGISTRY.resolve("external_ai", "enclave"), (e) => e instanceof opp.OppError && /needs a destination id, not the category/.test(e.message));
  assert.throws(() => REGISTRY.resolve("vendor-x", "nope"), /has no mode 'nope'/);
  assert.throws(() => REGISTRY.resolve("vendor-q"), /unknown destination vendor-q/);
  const bare = REGISTRY.resolve("external_ai");
  assert.deepEqual([bare.category, bare.entry, bare.mode.mechanism, bare.mode.assurance], ["external_ai", null, "plaintext", "asserted"]);
  assert.equal(REGISTRY.resolve("partner", "plaintext").mode, opp.PLAINTEXT_MODE);
  const single = REGISTRY.resolve("vendor-y-fhe");
  assert.deepEqual([single.category, single.entry.id, single.mode.id], ["external_ai", "vendor-y-fhe", "fhe"]);
  assert.equal(REGISTRY.resolve("vendor-x", "enclave").mode.mechanism, "tee");
});

test("EngineClient.check sends 0.2 options and reads the decision", async () => {
  const bodies = [];
  const decision = { id: "d1", opp: "0.2.0", at: "t", expires: "t", destination: { category: "external_ai", id: "vendor-x", mode: "enclave", mechanism: "tee", assurance: "verified" },
    model: { name: "acme", digest: "sha256:0" }, content_digest: "sha256:1", rules: ["health-private-compute"], obligations: ["enforce_mode", "record_decision"] };
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const b = JSON.parse(body);
      bodies.push(b);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ verdict: "allow", destination: "external_ai", summary: "", findings: [], safe_content: null, model: "acme", ...(b.mode ? { decision } : {}) }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const c = new opp.EngineClient(`http://127.0.0.1:${srv.address().port}`);
    const r = await c.check("x", "vendor-x", { dataset: "crm.contacts", mode: "enclave", purpose: "medical_analysis", stage: "tool_call" });
    assert.deepEqual(bodies[0], { content: "x", destination: "vendor-x", dataset: "crm.contacts", obligations_supported: true, mode: "enclave", purpose: "medical_analysis", stage: "tool_call" });
    assert.equal(r.decision.destination.mode, "enclave");
    assert.deepEqual(opp.mustEnforce(r), ["enforce_mode", "record_decision"]);
    assert.deepEqual(opp.mustEnforce(await c.check("x", "partner", "crm.contacts")), []);       // the old positional call
    assert.deepEqual(bodies[1], { content: "x", destination: "partner", dataset: "crm.contacts", obligations_supported: true });
    await c.check("x");
    assert.deepEqual(bodies[2], { content: "x", destination: "external_ai", dataset: null, obligations_supported: true });
    await c.check("x", "moon");                                                                  // the engine validates the destination
    assert.equal(bodies[3].destination, "moon");
  } finally {
    srv.close();
  }
});
