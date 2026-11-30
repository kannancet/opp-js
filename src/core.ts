// Load, validate and apply Open Privacy Protocol documents (https://openprivacyprotocol.com/spec/).
// A port of the reference Python implementation; behaviour must stay identical.
import { Ajv2020 } from "ajv/dist/2020.js";
import YAML from "yaml";
import { BASELINE_CATALOG, PRESETS_DOCUMENT, SCHEMAS } from "./data.js";

export const SPEC_VERSION = "0.1.0.dev0";
export const SENSITIVITY = ["public", "internal", "confidential", "restricted"] as const;
export const HANDLING = ["allow", "generalize", "pseudonymize", "redact", "block"] as const;
export const DESTINATIONS = ["internal", "partner", "external_ai", "public"] as const;
/** Strictness order of actions (spec section 5, step 4). */
export const ACTION_ORDER = ["allow", "generalize", "pseudonymize", "redact", "review", "block"] as const;

export type Sensitivity = (typeof SENSITIVITY)[number];
export type Handling = (typeof HANDLING)[number];
export type Destination = (typeof DESTINATIONS)[number];
export type Action = (typeof ACTION_ORDER)[number];
export type DocumentKind = "catalog" | "model" | "presets";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OppDocument = Record<string, any>;

type RuleCell = Action | "handling";
export const DEFAULT_RULES: Record<Sensitivity, Record<Destination, RuleCell>> = {
  public: { internal: "allow", partner: "allow", external_ai: "allow", public: "allow" },
  internal: { internal: "allow", partner: "allow", external_ai: "allow", public: "review" },
  confidential: { internal: "allow", partner: "handling", external_ai: "handling", public: "block" },
  restricted: { internal: "handling", partner: "block", external_ai: "block", public: "block" },
};

/** A document is invalid; `problems` lists every issue. */
export class OppError extends Error {
  readonly problems: string[];
  constructor(problems: string | string[]) {
    const list = Array.isArray(problems) ? problems : [problems];
    super(list.join("; "));
    this.name = "OppError";
    this.problems = list;
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
const validators = new Map<DocumentKind, ReturnType<typeof ajv.compile>>();

/** The JSON Schema for a document kind. */
export function schema(kind: DocumentKind): object {
  return (SCHEMAS as Record<string, object>)[kind];
}

/** A document from a YAML or JSON string, or an object. */
export function read(src: string | OppDocument): OppDocument {
  if (typeof src !== "string") return src;
  const doc = YAML.parse(src);
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) throw new OppError("an OPP document must be a mapping");
  return doc as OppDocument;
}

export function kindOf(doc: OppDocument): DocumentKind {
  if ("presets" in doc) return "presets";
  if ("classes" in doc) return "catalog";
  if ("catalog" in doc) return "model";
  throw new OppError("not an OPP document: no 'classes' (catalog) or 'catalog' (model) at the root");
}

export function schemaErrors(doc: OppDocument, kind?: DocumentKind): string[] {
  const k = kind ?? kindOf(doc);
  let v = validators.get(k);
  if (!v) {
    v = ajv.compile(schema(k));
    validators.set(k, v);
  }
  if (v(doc)) return [];
  return (v.errors ?? [])
    .map((e) => `${e.instancePath.replace(/^\//, "") || "(root)"}: ${e.message ?? "invalid"}`)
    .sort();
}

const idx = <T extends readonly string[]>(order: T, v: string) => order.indexOf(v as T[number]);

export class Catalog {
  readonly doc: OppDocument;
  readonly name: string;
  readonly version: string;
  readonly classes: Map<string, OppDocument>;

  constructor(doc: OppDocument) {
    const errs = schemaErrors(doc, "catalog");
    const groups = new Set((doc.groups ?? []).map((g: OppDocument) => g.id));
    const sources = new Set((doc.references ?? []).map((s: OppDocument) => s.id));
    const seen = new Set<string>();
    for (const c of doc.classes ?? []) {
      if (seen.has(c.id)) errs.push(`classes: duplicate id ${c.id}`);
      seen.add(c.id);
      if (!groups.has(c.group)) errs.push(`classes/${c.id}: unknown group ${c.group}`);
      else if (!c.id.startsWith(`${c.group}.`)) errs.push(`classes/${c.id}: id must start with its group '${c.group}.'`);
      for (const r of c.refs ?? []) if (!sources.has(r.source)) errs.push(`classes/${c.id}: unknown reference source ${r.source}`);
    }
    if (errs.length) throw new OppError(errs);
    this.doc = doc;
    this.name = doc.name;
    this.version = doc.version;
    this.classes = new Map(doc.classes.map((c: OppDocument) => [c.id, c]));
  }

  has(id: string): boolean {
    return this.classes.has(id);
  }

  get(id: string): OppDocument {
    const c = this.classes.get(id);
    if (!c) throw new OppError(`unknown class ${id}`);
    return c;
  }
}

let baselineCache: Catalog | undefined;
/** The baseline catalog that ships with this version of the standard. */
export function baseline(): Catalog {
  return (baselineCache ??= new Catalog(BASELINE_CATALOG));
}

function stricter<T extends readonly string[]>(a: string, b: string, order: T): string {
  return idx(order, a) >= idx(order, b) ? a : b;
}

/** A privacy model bound to its catalog, with every id resolved. */
export class Model {
  readonly doc: OppDocument;
  readonly catalog: Catalog;
  readonly settings = new Map<string, OppDocument>();
  readonly concepts = new Map<string, OppDocument>();
  readonly identifiers = new Map<string, OppDocument>();
  readonly patterns = new Map<string, RegExp>();
  readonly rules: Record<Sensitivity, Record<Destination, RuleCell>>;
  readonly overrides: OppDocument[];

  constructor(src: string | OppDocument, catalog?: Catalog) {
    const doc = read(src);
    const schemaProblems = schemaErrors(doc, "model");
    if (schemaProblems.length) throw new OppError(schemaProblems);
    this.doc = doc;
    this.catalog = catalog ?? baseline();
    const errs: string[] = [];
    if (doc.catalog.name !== this.catalog.name)
      errs.push(`catalog: model uses '${doc.catalog.name}', loaded catalog is '${this.catalog.name}'`);
    for (const st of doc.classifications ?? []) {
      const cid = st.class;
      if (!this.catalog.has(cid)) {
        errs.push(`classifications/${cid}: not a class of the '${this.catalog.name}' catalog`);
        continue;
      }
      if (this.settings.has(cid)) errs.push(`classifications/${cid}: listed more than once`);
      const base = this.catalog.get(cid);
      if ("sensitivity" in st && idx(SENSITIVITY, st.sensitivity) < idx(SENSITIVITY, base.sensitivity))
        errs.push(`classifications/${cid}: sensitivity lower than the catalog's`);
      if ("handling" in st && idx(HANDLING, st.handling) < idx(HANDLING, base.handling))
        errs.push(`classifications/${cid}: handling less protective than the catalog's`);
      this.settings.set(cid, st);
    }
    for (const c of doc.concepts ?? []) {
      if (this.catalog.has(c.id) || this.concepts.has(c.id)) errs.push(`concepts/${c.id}: id already used`);
      if (!this.catalog.has(c.extends)) {
        errs.push(`concepts/${c.id}: extends unknown class ${c.extends}`);
        continue;
      }
      const st = this.settings.get(c.extends) ?? {};
      const base = { ...this.catalog.get(c.extends), ...(st.sensitivity ? { sensitivity: st.sensitivity } : {}), ...(st.handling ? { handling: st.handling } : {}) };
      if ("sensitivity" in c && idx(SENSITIVITY, c.sensitivity) < idx(SENSITIVITY, base.sensitivity))
        errs.push(`concepts/${c.id}: sensitivity lower than ${c.extends}`);
      if ("handling" in c && idx(HANDLING, c.handling) < idx(HANDLING, base.handling))
        errs.push(`concepts/${c.id}: handling less protective than ${c.extends}`);
      this.concepts.set(c.id, c);
    }
    for (const i of doc.identifiers ?? []) {
      if (!this.known(i.class)) errs.push(`identifiers/${i.id}: unknown class ${i.class}`);
      try {
        this.patterns.set(i.id, new RegExp(i.pattern));
      } catch (e) {
        errs.push(`identifiers/${i.id}: invalid pattern (${(e as Error).message})`);
      }
      this.identifiers.set(i.id, i);
    }
    for (const t of doc.terms ?? []) if (!this.known(t.class)) errs.push(`terms/${t.term}: unknown class ${t.class}`);
    for (const s of doc.sources) {
      if (/:\/\/[^/@\s]*:[^/@\s]*@/.test(s.locator)) errs.push(`sources/${s.id}: locator contains credentials`);
      for (const d of s.datasets) {
        for (const f of d.fields ?? []) {
          for (const c of f.classes ?? [])
            if (!this.known(c.class)) errs.push(`sources/${s.id}/${d.name}/${f.name}: unknown class ${c.class}`);
          if ("identifier" in f && !this.identifiers.has(f.identifier))
            errs.push(`sources/${s.id}/${d.name}/${f.name}: unknown identifier ${f.identifier}`);
        }
        for (const c of d.topics ?? [])
          if (!this.known(c.class)) errs.push(`sources/${s.id}/${d.name}: unknown topic class ${c.class}`);
      }
    }
    if (errs.length) throw new OppError(errs);
    const rules = doc.rules ?? {};
    this.rules = Object.fromEntries(
      SENSITIVITY.map((s) => [s, { ...DEFAULT_RULES[s], ...(rules.default?.[s] ?? {}) }]),
    ) as Record<Sensitivity, Record<Destination, RuleCell>>;
    this.overrides = rules.overrides ?? [];
  }

  known(id: string): boolean {
    return this.catalog.has(id) || this.concepts.has(id);
  }

  /** The catalog class behind a class or concept id. */
  baseClass(id: string): OppDocument {
    const c = this.concepts.get(id);
    return c ? this.catalog.get(c.extends) : this.catalog.get(id);
  }

  /** [sensitivity, handling] of a class or concept. */
  /** [sensitivity, handling] of a class or concept, after the model's classification settings. */
  profile(id: string): [Sensitivity, Handling] {
    const base = this.baseClass(id);
    const st = this.settings.get(base.id) ?? {};
    const s = st.sensitivity ?? base.sensitivity;
    const h = st.handling ?? base.handling;
    const c = this.concepts.get(id) ?? {};
    return [stricter(c.sensitivity ?? s, s, SENSITIVITY) as Sensitivity, stricter(c.handling ?? h, h, HANDLING) as Handling];
  }

  label(id: string): string {
    return (this.concepts.get(id) ?? this.catalog.get(id)).label;
  }

  /** Action for content of class or concept `id` going to `destination` (spec section 5). */
  action(id: string, destination: Destination, opts: { sensitivity?: Sensitivity; handling?: Handling; targetNames?: string[] } = {}): Action {
    if (!DESTINATIONS.includes(destination)) throw new OppError(`unknown destination ${destination}`);
    const [s0, h0] = this.profile(id);
    const s = opts.sensitivity ?? s0;
    const h = opts.handling ?? h0;
    const targets = [id, ...(opts.targetNames ?? [])];
    for (const o of this.overrides) {
      if (o.destination === destination && targets.includes(o.target)) return (o.action === "handling" ? h : o.action) as Action;
    }
    const a = this.rules[s][destination];
    return (a === "handling" ? h : a) as Action;
  }

  /** [sensitivity, handling] of a field: its overrides, else the strictest of its classes. */
  fieldProfile(field: OppDocument): [Sensitivity, Handling] {
    let sens = "public";
    let hand = "allow";
    for (const c of field.classes ?? []) {
      const [s, h] = this.profile(c.class);
      sens = stricter(s, sens, SENSITIVITY);
      hand = stricter(h, hand, HANDLING);
    }
    return [(field.sensitivity ?? sens) as Sensitivity, (field.handling ?? hand) as Handling];
  }
}

/** The strictest of several actions ('allow' when there are none). */
export function strictestAction(actions: readonly string[]): Action {
  return (actions.length ? actions.reduce((a, b) => (idx(ACTION_ORDER, b) > idx(ACTION_ORDER, a) ? b : a)) : "allow") as Action;
}

function presetErrors(doc: OppDocument, catalog?: Catalog): string[] {
  const errs = schemaErrors(doc, "presets");
  const cat = catalog ?? baseline();
  for (const p of doc.presets ?? [])
    for (const c of p.focus_classes ?? []) if (!cat.has(c)) errs.push(`presets/${p.id}: unknown class ${c}`);
  return errs;
}

let presetsCache: Map<string, OppDocument> | undefined;
/** The industry presets that ship with the standard, by id. */
export function presets(): Map<string, OppDocument> {
  if (!presetsCache) {
    const errs = presetErrors(PRESETS_DOCUMENT);
    if (errs.length) throw new OppError(errs);
    presetsCache = new Map(PRESETS_DOCUMENT.presets.map((p: OppDocument) => [p.id, p]));
  }
  return presetsCache;
}

/** The preset whose longest NAICS prefix matches a 2- to 6-digit code, or 'generic'. */
export function presetForNaics(code: string | number): OppDocument {
  const c = String(code);
  let best = "generic";
  let length = 0;
  for (const [id, p] of presets())
    for (const pre of p.naics_prefixes) if (c.startsWith(pre) && pre.length > length) [best, length] = [id, pre.length];
  return presets().get(best)!;
}

/** Problems in a catalog, model or presets document; empty when it conforms. */
export function validate(src: string | OppDocument, catalog?: Catalog): string[] {
  const doc = read(src);
  try {
    const kind = kindOf(doc);
    if (kind === "presets") return presetErrors(doc, catalog);
    if (kind === "catalog") new Catalog(doc);
    else new Model(doc, catalog);
  } catch (e) {
    if (e instanceof OppError) return e.problems;
    throw e;
  }
  return [];
}
