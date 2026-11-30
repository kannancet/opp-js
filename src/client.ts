// A client for an OPP Engine query server (`opp-engine serve --http`). Uses the global fetch
// (Node.js 18+, Deno, Bun, browsers). Run the engine next to the agent: the content you send is the data.
import { DESTINATIONS, OppError, type Destination } from "./core.js";

export interface Finding {
  class: string;
  sensitivity: string;
  action: string;
  reason: string;
  start?: number | null;
  end?: number | null;
  field?: string | null;
}

export interface CheckResult {
  verdict: string;
  destination: Destination;
  summary: string;
  findings: Finding[];
  safe_content: unknown;
  model: string;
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

  /** Verdict, findings and safe content for text, a record or a list of records. */
  check(content: unknown, destination: Destination = "external_ai", dataset?: string): Promise<CheckResult> {
    if (!DESTINATIONS.includes(destination)) throw new OppError(`unknown destination ${destination}`);
    return this.request("POST", "/v1/check", { content, destination, dataset: dataset ?? null });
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
