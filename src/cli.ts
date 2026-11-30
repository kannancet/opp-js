#!/usr/bin/env node
// opp validate FILE... | opp classes [--group G]
import { readFileSync } from "node:fs";
import { baseline, validate } from "./core.js";

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "validate" && rest.length) {
  let bad = 0;
  for (const f of rest) {
    const errs = validate(readFileSync(f, "utf8"));
    console.log(`${f}: ${errs.length ? "INVALID" : "ok"}`);
    for (const e of errs) console.log(`  - ${e}`);
    bad += errs.length ? 1 : 0;
  }
  process.exit(bad ? 1 : 0);
} else if (cmd === "classes") {
  const gi = rest.indexOf("--group");
  const group = gi >= 0 ? rest[gi + 1] : undefined;
  for (const [id, c] of baseline().classes)
    if (!group || c.group === group) console.log(`${id.padEnd(34)} ${c.sensitivity.padEnd(13)} ${c.handling.padEnd(13)} ${c.label}`);
} else {
  console.error("usage: opp validate FILE... | opp classes [--group G]");
  process.exit(2);
}
