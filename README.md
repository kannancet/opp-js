<p align="center">
  <a href="https://openprivacyprotocol.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kannancet/opp-js/main/assets/brand/logo-transparent-white.png">
      <img src="https://raw.githubusercontent.com/kannancet/opp-js/main/assets/brand/logo-transparent-dark.png" alt="Open Privacy Protocol" width="440">
    </picture>
  </a>
</p>

<h3 align="center">OPP for JavaScript and TypeScript</h3>

<p align="center"><b>The privacy context layer for AI</b></p>

<p align="center">
  <a href="https://www.npmjs.com/package/open-privacy-protocol"><img alt="npm" src="https://img.shields.io/npm/v/open-privacy-protocol?color=8964F4&style=flat-square"></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-5689F5?style=flat-square"></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/types-included-4C5FD7?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Node.js 18+" src="https://img.shields.io/badge/node-18%2B-0B1025?style=flat-square&logo=node.js&logoColor=white">
</p>

<!-- opp-nav:start -->
<p align="center">
  <a href="https://openprivacyprotocol.com/">openprivacyprotocol.com</a> &nbsp;·&nbsp; <a href="https://openprivacyprotocol.com/guide/"><b>Step-by-step guide</b></a> &nbsp;|&nbsp; <a href="https://github.com/kannancet/open-privacy-protocol">Spec</a> &nbsp;·&nbsp; <a href="https://github.com/kannancet/open-privacy-protocol-engine">Engine</a> &nbsp;·&nbsp; <a href="https://github.com/kannancet/open-privacy-protocol-model">Model</a> &nbsp;·&nbsp; <a href="https://github.com/kannancet/opp-python">Python</a> &nbsp;·&nbsp; <b>JavaScript</b>
</p>
<!-- opp-nav:end -->

---

The JavaScript and TypeScript SDK for the [Open Privacy Protocol](https://openprivacyprotocol.com/) (OPP), the privacy context layer for AI:
an open standard for what is private, where it may go, how it must be protected there and for which purpose. Use it in agents, LLM gateways and web services to validate
privacy models, resolve how sensitive information may be used and shared, whatever protects it (redaction,
pseudonymization, blocking, or routing to confidential or encrypted compute), and call
an [OPP Engine](https://github.com/kannancet/open-privacy-protocol-engine) query server.

```bash
npm install open-privacy-protocol
```

Works in Node.js 18+, Bun and Deno. ESM, fully typed, two small dependencies (`ajv`, `yaml`).

## Start here

This library validates privacy models and calls OPP Engine. To set up the engine and a privacy model for your own data first, follow the **[step-by-step guide](https://openprivacyprotocol.com/guide/)**; each step ends with a check that it worked.

| Step | |
|---|---|
| 1 | [Install](https://openprivacyprotocol.com/guide/install/) |
| 2 | [Connect your data](https://openprivacyprotocol.com/guide/connect/) |
| 3 | [Generate the privacy model](https://openprivacyprotocol.com/guide/generate/) |
| 4 | [Review and customize](https://openprivacyprotocol.com/guide/customize/) |
| 5 | [Test decisions](https://openprivacyprotocol.com/guide/test/) |
| 6 | [Serve to agents over MCP](https://openprivacyprotocol.com/guide/mcp/) |
| 7 | [Deploy as a service](https://openprivacyprotocol.com/guide/deploy/) |

New to the ideas? Read [Core concepts](https://openprivacyprotocol.com/get-started/concepts/). Want a five-minute try on example data first? See [Get started](https://openprivacyprotocol.com/get-started/).

## Quick start

```ts
import { Model, validate, strictestAction, presetForNaics } from "open-privacy-protocol";
import { readFileSync } from "node:fs";

const model = new Model(readFileSync("acme.opp.yaml", "utf8"));  // validated against the bundled schemas
model.action("personal.email", "external_ai");   // "pseudonymize"
model.action("special.health", "external_ai");   // "block"
strictestAction(["allow", "redact", "review"]);   // "review"
presetForNaics("622110").id;                      // "healthcare"
validate(readFileSync("acme.opp.yaml", "utf8"));  // [] when the document conforms
```

```bash
npx open-privacy-protocol validate acme.opp.yaml
```

### Protection-aware rules (OPP 0.2)

Since OPP 0.2 a rule can depend on how a destination processes the content and on the purpose of the request.
A destination registry lists the services behind each category and the modes they offer.

```ts
import { Destinations, Model } from "open-privacy-protocol";
import { readFileSync } from "node:fs";

const model = new Model(readFileSync("acme.opp.yaml", "utf8"));
const registry = new Destinations(readFileSync("acme.destinations.yaml", "utf8"));

// A registry id and one of its modes, or a bare category for an ordinary plaintext API.
const { category, mode } = registry.resolve("vendor-x", "enclave");
const decision = model.decide("special.health", category, { mode, purpose: "medical_analysis" });

decision.action;        // "allow" when the mode meets the rule's requirement, otherwise "block"
decision.rule;          // the override id, or "default.restricted.external_ai"
decision.obligations;   // e.g. ["enforce_mode", "no_plaintext_fallback"]: fulfil each one before sending
```

Pass only a purpose the caller is authorised for. `model.action(id, destination)` still returns the action alone.

### Ask OPP Engine before an agent shares

```ts
import { EngineClient } from "open-privacy-protocol";

const engine = new EngineClient("http://127.0.0.1:8765", { token: process.env.OPP_TOKEN });
const result = await engine.check("Email jane.doe@example.com about CE-204817", "external_ai");

if (result.verdict === "block" || result.verdict === "review") throw new Error(result.summary);
await sendToLlm(result.safe_content ?? original);   // pseudonymized when needed
```

## What is included

| | |
|---|---|
| `Model`, `Catalog` | Load a privacy model or catalog, validate it, resolve every class and concept |
| `model.action(id, destination)` | The action for content of a class going to `internal`, `partner`, `external_ai` or `public` |
| `model.decide(id, destination, { mode, purpose })` | The action with the rule that produced it, whether its requirement was unmet, and the obligations |
| `Destinations` | Load a destination registry; `resolve(destination, mode)` and `forEndpoint(host)` |
| `validate`, `schemaErrors` | Conformance checks, with every problem listed |
| `baseline()`, `presets()`, `presetForNaics()` | The baseline catalog (179 classes) and 15 industry presets, bundled |
| `EngineClient` | `check`, `explain`, `classes`, `model`, `health` against OPP Engine, using `fetch` |
| `mustEnforce(result)` | The obligations of a check result, to fulfil before sending |
| `opp` CLI | `opp validate`, `opp classes` |

Behaviour matches the [Python package](https://github.com/kannancet/opp-python); both bundle the schemas, catalog
and presets from the [specification repository](https://github.com/kannancet/open-privacy-protocol).

<!-- opp-project:start -->
## The Open Privacy Protocol project

| Part | Repository | What it is |
|---|---|---|
| **OPP Spec** | [`open-privacy-protocol`](https://github.com/kannancet/open-privacy-protocol) | Specification, JSON Schemas, baseline catalog, industry presets |
| **OPP Engine** | [`open-privacy-protocol-engine`](https://github.com/kannancet/open-privacy-protocol-engine) | Generates privacy models from your sources and serves them over MCP and HTTP |
| **OPP Model** | [`open-privacy-protocol-model`](https://github.com/kannancet/open-privacy-protocol-model) | Open-weight detector for private values and confidential topics |
| **OPP for Python** | [`opp-python`](https://github.com/kannancet/opp-python) | `pip install open-privacy-protocol` |
| **OPP for JavaScript** | [`opp-js`](https://github.com/kannancet/opp-js) **(this repository)** | `npm install open-privacy-protocol` |

Website and documentation: **[openprivacyprotocol.com](https://openprivacyprotocol.com/)**
<!-- opp-project:end -->

## Development

```bash
npm install && npm test
npm run sync-spec -- ../open-privacy-protocol   # refresh the bundled spec data
```

Releases are published to npm from a `v*` tag by [`.github/workflows/release.yml`](.github/workflows/release.yml).

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
