// A client for an OPP Engine query server (`opp-engine serve --http`). Uses the global fetch
// (Node.js 18+, Deno, Bun, browsers). Run the engine next to the agent: the content you send is the data.
import { OppError, type Assurance, type Destination, type Mechanism, type Obligation } from "./core.js";

export interface Finding {
  class: string;
  label?: string;
  sensitivity: string;
  action: string;
  /** The rule that produced the action: an override id, `overrides[N]` or `default.<sensitivity>.<destination>`. */
  rule?: string;
  /** True when the rule's requirement was not met by the mode used. */
  unmet?: boolean;
  source?: string;
  reason?: string;
  start?: number | null;
  end?: number | null;
  row?: number | null;
  field?: string | null;
  dataset?: string | null;
}

export type CheckStage = "input" | "output" | "tool_call";

export interface Detector {
  id: string;
  version?: string;
  digest?: string;
  covers?: string[];
  languages?: string[];
  human_reviewed?: boolean;
}

/** The destination a decision was made for: the category, and the registry id and mode when one was used. */
export interface DecisionDestination {
  category: Destination;
  id?: string;
  mode?: string;
  mechanism: Mechanism;
  assurance: Assurance;
}

/** The Decision of a check (spec section 5.3). It holds no data value. */
export interface Decision {
  id: string;
  opp: string;
  at: string;
  expires: string;
  stage?: CheckStage;
  destination: DecisionDestination;
  purpose?: { id: string; status: "authorised" | "asserted" };
  model: { name: string; digest: string };
  registry?: { name: string; digest: string };
  content_digest: string;
  rules: string[];
  obligations: Obligation[];
  evidence?: string[];
  detectors?: Detector[];
}

export interface CheckResult {
  verdict: string;
  destination: Destination;
  summary: string;
  findings: Finding[];
  safe_content: unknown;
  model: string;
  /** Present when the engine implements OPP 0.2. */
  decision?: Decision;
}

export interface CheckOptions {
  /** The dataset the content comes from. */
  dataset?: string;
  /** The mode of a registry destination; required when the destination has several. */
  mode?: string;
  /** The purpose of the request. The engine decides whether the caller is authorised for it. */
  purpose?: string;
  stage?: CheckStage;
}

/** The obligations the sender must fulfil before acting on a check result; empty when there are none. */
export function mustEnforce(result: Pick<CheckResult, "decision">): Obligation[] {
  return [...(result.decision?.obligations ?? [])];
}

export class EngineError extends OppError {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "EngineError";
  }
}

export interface EngineClientOptions {
  token?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class EngineClient {
  readonly baseUrl: string;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl = "http://127.0.0.1:8765", opts: EngineClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = opts.token;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
  }

  private async request<T>(method: string, path: string, body?: unknown, query?: Record<string, string | undefined>): Promise<T> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new EngineError(`${method} ${path}: ${(e as Error).message}`);
    }
    if (!res.ok) throw new EngineError(`${method} ${path}: HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
    return (await res.json()) as T;
  }

  /**
   * Verdict, findings, safe content and the decision for text, a record or a list of records.
   *
   * `destination` is a category or the id of an entry in the engine's destination registry; the engine
   * validates it. The third argument is the options, or the dataset name as a string.
   */
  check(content: unknown, destination: Destination | (string & {}) = "external_ai", options?: CheckOptions | string): Promise<CheckResult> {
    const { dataset, mode, purpose, stage } = typeof options === "string" ? ({ dataset: options } as CheckOptions) : (options ?? {});
    const body: Record<string, unknown> = { content, destination, dataset: dataset ?? null, obligations_supported: true };
    if (mode !== undefined) body.mode = mode;
    if (purpose !== undefined) body.purpose = purpose;
    if (stage !== undefined) body.stage = stage;
    return this.request("POST", "/v1/check", body);
  }

  /** What the privacy model records about a field, value, class or concept. */
  explain(query: string): Promise<unknown> {
    return this.request("GET", "/v1/explain", undefined, { q: query });
  }

  /** Classes and concepts the organization tracks. */
  classes(group?: string): Promise<unknown> {
    return this.request("GET", "/v1/classes", undefined, { group });
  }

  /** The loaded privacy model (it never contains data values). */
  model(): Promise<Record<string, unknown>> {
    return this.request("GET", "/v1/model");
  }

  health(): Promise<{ ok: boolean; model: string }> {
    return this.request("GET", "/healthz");
  }
}
