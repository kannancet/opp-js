// Load, validate and apply Open Privacy Protocol documents (https://openprivacyprotocol.com/spec/).
// A port of the reference Python implementation; behaviour must stay identical.
import { Ajv2020 } from "ajv/dist/2020.js";
import YAML from "yaml";
import { BASELINE_CATALOG, PRESETS_DOCUMENT, SCHEMAS } from "./data.js";

export const SPEC_VERSION = "0.2.0.dev0";
export const SENSITIVITY = ["public", "internal", "confidential", "restricted"] as const;
export const HANDLING = ["allow", "generalize", "pseudonymize", "redact", "block"] as const;
export const DESTINATIONS = ["internal", "partner", "external_ai", "public"] as const;
/** Strictness order of actions (spec section 5, step 4). */
export const ACTION_ORDER = ["allow", "generalize", "pseudonymize", "redact", "review", "block"] as const;

export type Sensitivity = (typeof SENSITIVITY)[number];
export type Handling = (typeof HANDLING)[number];
export type Destination = (typeof DESTINATIONS)[number];
export type Action = (typeof ACTION_ORDER)[number];
/** How a destination processes content (spec section 2.6). */
export const MECHANISMS = ["plaintext", "tee", "fhe", "mpc", "local"] as const;
/** How far a capability claim is backed, lowest first (spec section 2.7). */
export const ASSURANCE = ["asserted", "approved", "verified"] as const;
/** Who can read the content while it is processed, most protective first. */
export const PLAINTEXT_ACCESS = ["none", "enclave", "provider"] as const;
export const RETENTION = ["none", "transient", "retained"] as const;
/** What the sender must do when a decision carries it (spec section 2.8). */
export const OBLIGATIONS = ["enforce_mode", "no_plaintext_fallback", "check_output", "record_decision", "human_approval"] as const;
const VERIFIABLE_EVIDENCE: readonly string[] = ["attestation", "client_build"];

export type Mechanism = (typeof MECHANISMS)[number];
export type Assurance = (typeof ASSURANCE)[number];
export type PlaintextAccess = (typeof PLAINTEXT_ACCESS)[number];
export type Retention = (typeof RETENTION)[number];
export type Obligation = (typeof OBLIGATIONS)[number];
export type KeyCustody = "client" | "provider" | "shared";
export type OnUnmet = "block" | "review" | "fall_through";
export type DocumentKind = "catalog" | "model" | "presets" | "destinations";
/** Every bundled schema: the document kinds, and the Decision an engine returns. */
export type SchemaKind = DocumentKind | "decision";

/** Evidence behind a mode's assurance. Dates are ISO `YYYY-MM-DD` strings. */
export interface Evidence {
  kind: "admin_approval" | "contract" | "audit_report" | "attestation" | "client_build";
  ref: string;
  issued?: string;
  expires?: string;
  verifier?: string;
}

/** One way a destination processes content (spec section 5.1). */
export interface Mode {
  id: string;
  mechanism: Mechanism;
  plaintext_access: PlaintextAccess;
  key_custody: KeyCustody;
  retention: Retention;
  assurance: Assurance;
  region?: string;
  operations?: string[];
  evidence?: Evidence[];
}

/** What an override requires of the mode used (spec section 5). */
export interface Requirement {
  mechanism?: Mechanism;
  key_custody?: KeyCustody;
  plaintext_access?: PlaintextAccess;
  retention?: Retention;
  regions?: string[];
  assurance?: "approved" | "verified";
}
/** One Requirement, or `any_of` a list of them. */
export type Requires = Requirement | { any_of: Requirement[] };

/** An entry of `rules.overrides`. */
export interface Override {
  target: string;
  destination: Destination;
  action: Action | "handling";
  reason?: string;
  id?: string;
  purpose?: string;
  requires?: Requires;
  obligations?: Obligation[];
  on_unmet?: OnUnmet;
}

export interface Purpose {
  id: string;
  label: string;
  description?: string;
}

/** An entry of a destination registry. */
export interface DestinationEntry {
  id: string;
  label?: string;
  category: Destination;
  endpoints?: string[];
  modes: Mode[];
}

/** What `Destinations.resolve` returns: the category, the registry entry (null for a bare category) and the mode. */
export interface ResolvedDestination {
  category: Destination;
  entry: DestinationEntry | null;
  mode: Mode;
}

/** What `Model.decide` returns. */
export interface DecideResult {
  action: Action;
  /** The override `id`, `overrides[N]`, or `default.<sensitivity>.<destination>`. */
  rule: string;
  /** True when the rule's `requires` was not met by the mode. */
  unmet: boolean;
  obligations: Obligation[];
  reason: string;
}

export interface DecideOptions {
  /** How the destination will process the content: a mode of a registry entry. An ordinary plaintext API when omitted. */
  mode?: Mode | null;
  /** The purpose the caller is authorised for. */
  purpose?: string | null;
  sensitivity?: Sensitivity;
  handling?: Handling;
  targetNames?: readonly string[];
  /** Evaluation date for evidence expiry, `YYYY-MM-DD`. The current UTC date when omitted. */
  today?: string;
}

/** The mode assumed when a request names only a destination category: an ordinary API that reads the content. */
export const PLAINTEXT_MODE: Readonly<Mode> = Object.freeze({
  id: "plaintext",
  mechanism: "plaintext",
  plaintext_access: "provider",
  key_custody: "provider",
  retention: "retained",
  assurance: "asserted",
});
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
const validators = new Map<SchemaKind, ReturnType<typeof ajv.compile>>();

/** The JSON Schema for a document kind. */
export function schema(kind: SchemaKind): object {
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
  if ("destinations" in doc) return "destinations";
  if ("presets" in doc) return "presets";
  if ("classes" in doc) return "catalog";
  if ("catalog" in doc) return "model";
  throw new OppError("not an OPP document: no 'classes' (catalog), 'catalog' (model), 'presets' or 'destinations' at the root");
}

function minor(version: unknown): [number, number] | null {
  const m = /^(\d+)\.(\d+)/.exec(String(version));
  return m ? [Number(m[1]), Number(m[2])] : null;
}

const isMapping = (v: unknown): v is OppDocument => v !== null && typeof v === "object" && !Array.isArray(v);

/** True when a privacy model uses a field that 0.1 implementations do not know. */
function uses02(doc: OppDocument): boolean {
  const fresh = ["id", "purpose", "requires", "obligations", "on_unmet"];
  const overrides: unknown = (doc.rules || {}).overrides || [];
  const top = ["purposes", "industry", "frameworks", "data_types"];
  return top.some((k) => k in doc) || (Array.isArray(overrides) && overrides.some((o) => isMapping(o) && fresh.some((f) => f in o)));
}

/** Spec section 1.1: reject documents written for a later version, and 0.2 features declared as 0.1. */
export function versionErrors(doc: OppDocument, kind?: SchemaKind): string[] {
  const v = minor(doc.opp ?? "");
  const mine = minor(SPEC_VERSION)!;
  if (!v) return ["opp: not a version (expected MAJOR.MINOR...)"];
  if (v[0] > mine[0] || (v[0] === mine[0] && v[1] > mine[1]))
    return [`opp: written for OPP ${doc.opp}; this implementation supports up to ${mine[0]}.${mine[1]}`];
  const k = kind ?? kindOf(doc);
  const before02 = v[0] === 0 && v[1] < 2;
  if (before02 && (k === "destinations" || (k === "model" && uses02(doc))))
    return [`opp: this document uses OPP 0.2 features but declares ${doc.opp}`];
  return [];
}

export function schemaErrors(doc: OppDocument, kind?: SchemaKind): string[] {
  const k = kind ?? kindOf(doc);
  let v = validators.get(k);
  if (!v) {
    v = ajv.compile(schema(k));
    validators.set(k, v);
  }
  const errs = v(doc)
    ? []
    : (v.errors ?? []).map((e) => `${e.instancePath.replace(/^\//, "") || "(root)"}: ${e.message ?? "invalid"}`).sort();
  return typeof doc.opp === "string" ? [...errs, ...versionErrors(doc, k)] : errs;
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
  readonly overrides: Override[];
  readonly purposes = new Map<string, Purpose>();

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
    const rules = doc.rules ?? {};
    // The overview (4.11): the ids it uses resolve.
    const listed = new Set<string>((doc.frameworks ?? []).map((f: OppDocument) => f.id));
    if (listed.size !== (doc.frameworks ?? []).length) errs.push("frameworks: duplicate id");
    const seen = new Set<string>();
    for (const t of doc.data_types ?? []) {
      if (!this.known(t.class)) errs.push(`data_types/${t.class}: unknown class ${t.class}`);
      if (seen.has(t.class)) errs.push(`data_types/${t.class}: listed more than once`);
      seen.add(t.class);
      for (const f of t.frameworks ?? [])
        if ("frameworks" in doc && !listed.has(f.id)) errs.push(`data_types/${t.class}: framework '${f.id}' is not listed in frameworks`);
    }
    for (const p of doc.purposes ?? []) this.purposes.set(p.id, p);
    if (this.purposes.size !== (doc.purposes ?? []).length) errs.push("purposes: duplicate id");
    const ids = new Set<string>();
    (rules.overrides ?? []).forEach((o: Override, n: number) => {
      const where = `rules/overrides/${o.id ?? n}`;
      if ("id" in o) {
        if (ids.has(o.id!)) errs.push(`${where}: duplicate id`);
        ids.add(o.id!);
      }
      if ("purpose" in o && !this.purposes.has(o.purpose!)) errs.push(`${where}: purpose '${o.purpose}' is not declared in purposes`);
      if ("on_unmet" in o && !("requires" in o)) errs.push(`${where}: on_unmet needs requires`);
    });
    if (errs.length) throw new OppError(errs);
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

  /**
   * The decision for content of class or concept `id` going to `destination` (spec section 5).
   *
   * `destination` is a category. `opts.mode` is how the destination will process the content: a mode of a
   * destination registry entry, or nothing for an ordinary plaintext API. `opts.purpose` is the purpose the
   * caller is authorised for, if any.
   */
  decide(id: string, destination: Destination, opts: DecideOptions = {}): DecideResult {
    if (!DESTINATIONS.includes(destination)) throw new OppError(`unknown destination ${destination}`);
    const purpose = opts.purpose ?? null;
    if (purpose !== null && !this.purposes.has(purpose)) throw new OppError(`unknown purpose ${purpose}`);
    const mode = opts.mode && Object.keys(opts.mode).length ? opts.mode : PLAINTEXT_MODE;
    const [s0, h0] = this.profile(id);
    const s = opts.sensitivity || s0;
    const h = opts.handling || h0;
    const targets = [id, ...(opts.targetNames ?? [])];

    const result = (action: string, rule: string, o?: Override, unmet = false): DecideResult => ({
      action: (action === "handling" ? h : action) as Action,
      rule,
      unmet,
      obligations: unmet || !o ? [] : [...(o.obligations ?? [])],
      reason: unmet ? "" : (o?.reason ?? ""),
    });
    const name = (n: number, o: Override) => o.id ?? `overrides[${n}]`;
    const conditional = (o: Override) => "requires" in o || "purpose" in o;

    const matches: [number, Override][] = [];
    this.overrides.forEach((o, n) => {
      if (o.destination === destination && targets.includes(o.target)) matches.push([n, o]);
    });
    const hardBlock = matches.find(([, o]) => o.action === "block" && !conditional(o));
    for (const [n, o] of matches) {
      const rule = name(n, o);
      if (conditional(o) && hardBlock) continue; // a conditional override never lifts a plain block
      if ("purpose" in o && o.purpose !== purpose) continue; // a grant for another purpose does not apply
      if ("requires" in o && !satisfies(mode, o.requires!, opts.today)) {
        const onUnmet = o.on_unmet ?? "block";
        if (onUnmet === "fall_through") continue;
        return result(onUnmet, rule, o, true);
      }
      return result(o.action, rule, o);
    }
    return result(this.rules[s][destination], `default.${s}.${destination}`);
  }

  /** Action for content of class or concept `id` going to `destination` (spec section 5). */
  action(id: string, destination: Destination, opts: DecideOptions = {}): Action {
    return this.decide(id, destination, opts).action;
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

/** The assurance a mode can claim today: its evidence must be present, unexpired and of the right kind. */
export function effectiveAssurance(mode: Partial<Mode>, today?: string): Assurance {
  const day = today || new Date().toISOString().slice(0, 10);
  const level = mode.assurance ?? "asserted";
  const live = (mode.evidence ?? []).filter((e) => (e.expires ?? "9999-12-31") >= day);
  if (level === "asserted" || !live.length) return "asserted";
  if (level === "verified" && !live.some((e) => VERIFIABLE_EVIDENCE.includes(e.kind))) return "approved";
  return level;
}

function meets(mode: Partial<Mode>, req: Requirement, today?: string): boolean {
  if ("mechanism" in req && mode.mechanism !== req.mechanism) return false;
  if ("key_custody" in req && mode.key_custody !== req.key_custody) return false;
  const ordered = [["plaintext_access", PLAINTEXT_ACCESS], ["retention", RETENTION]] as const;
  for (const [key, order] of ordered)
    if (key in req && idx(order, mode[key] ?? order[order.length - 1]) > idx(order, req[key]!)) return false;
  if ("regions" in req && !(mode.region !== undefined && req.regions!.includes(mode.region))) return false;
  const need = req.assurance ?? "approved"; // a bare provider assertion never satisfies a rule
  return idx(ASSURANCE, effectiveAssurance(mode, today)) >= idx(ASSURANCE, need);
}

/** True when `mode` meets `requires` (one Requirement, or `any_of` a list of them). */
export function satisfies(mode: Partial<Mode>, requires: Requires, today?: string): boolean {
  const any = "any_of" in requires ? requires.any_of : [requires];
  return any.some((r) => meets(mode, r, today));
}

/** `*` matches any run of characters; everything else is literal (spec section 5.1). */
function hostMatches(host: string, pattern: string): boolean {
  const re = pattern.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${re}$`, "s").test(host);
}

/** A destination registry: the actual services behind the destination categories (spec section 5.1). */
export class Destinations {
  readonly doc: OppDocument;
  readonly name: string;
  readonly items: Map<string, DestinationEntry>;

  constructor(src: string | OppDocument) {
    const doc = read(src);
    const errs = schemaErrors(doc, "destinations");
    const seen = new Set<string>();
    for (const d of (errs.length ? [] : doc.destinations) as DestinationEntry[]) {
      if (seen.has(d.id) || (DESTINATIONS as readonly string[]).includes(d.id))
        errs.push(`destinations/${d.id}: id is a duplicate or a category name`);
      seen.add(d.id);
      if (new Set(d.modes.map((m) => m.id)).size !== d.modes.length) errs.push(`destinations/${d.id}: duplicate mode id`);
      for (const m of d.modes) {
        const kinds = (m.evidence ?? []).map((e) => e.kind);
        if (m.assurance !== "asserted" && !kinds.length)
          errs.push(`destinations/${d.id}/${m.id}: assurance '${m.assurance}' needs evidence`);
        if (m.assurance === "verified" && !kinds.some((k) => VERIFIABLE_EVIDENCE.includes(k)))
          errs.push(`destinations/${d.id}/${m.id}: 'verified' needs attestation or client_build evidence`);
        if (m.mechanism === "plaintext" && m.plaintext_access !== "provider")
          errs.push(`destinations/${d.id}/${m.id}: a plaintext mode gives the provider plaintext access`);
      }
    }
    if (errs.length) throw new OppError(errs);
    this.doc = doc;
    this.name = doc.name;
    this.items = new Map((doc.destinations as DestinationEntry[]).map((d) => [d.id, d]));
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  /**
   * The category, registry entry (null for a bare category) and mode for a destination id or a bare category.
   *
   * A bare category is an ordinary plaintext service. A registry entry with several modes needs `mode`.
   */
  resolve(destination: string, mode?: string | null): ResolvedDestination {
    const wanted = mode ?? null;
    if ((DESTINATIONS as readonly string[]).includes(destination)) {
      if (wanted !== null && wanted !== "plaintext")
        throw new OppError(`mode '${wanted}' needs a destination id, not the category '${destination}'`);
      return { category: destination as Destination, entry: null, mode: PLAINTEXT_MODE };
    }
    const entry = this.items.get(destination);
    if (!entry) throw new OppError(`unknown destination ${destination}`);
    const modes = new Map(entry.modes.map((m) => [m.id, m]));
    if (wanted === null && modes.size > 1) {
      const names = [...modes.keys()].sort().map((m) => `'${m}'`).join(", ");
      throw new OppError(`destination ${destination} has several modes; name one of [${names}]`);
    }
    if (wanted !== null && !modes.has(wanted)) throw new OppError(`destination ${destination} has no mode '${wanted}'`);
    return { category: entry.category, entry, mode: wanted ? modes.get(wanted)! : entry.modes[0] };
  }

  /** The registry entry whose `endpoints` match a host name, or null. `*` matches any run of characters. */
  forEndpoint(host: string): DestinationEntry | null {
    const h = host.toLowerCase();
    for (const d of this.items.values()) if ((d.endpoints ?? []).some((p) => hostMatches(h, p.toLowerCase()))) return d;
    return null;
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

/** Problems in a catalog, model, presets or destination registry document; empty when it conforms. */
export function validate(src: string | OppDocument, catalog?: Catalog): string[] {
  const doc = read(src);
  try {
    const kind = kindOf(doc);
    if (kind === "presets") return presetErrors(doc, catalog);
    if (kind === "destinations") new Destinations(doc);
    else if (kind === "catalog") new Catalog(doc);
    else new Model(doc, catalog);
  } catch (e) {
    if (e instanceof OppError) return e.problems;
    throw e;
  }
  return [];
}
