// Agama REST API client (SPECIFICATION.md §2.2, §2.3). Same origin; the agamaToken cookie
// authenticates every request.

export const API_VERSION = "2";

export interface AgamaStatus {
  stage: "configuring" | "installing" | "finished" | "failed" | string;
  tasks: { id: number; name: string; description?: string; scope?: string }[];
  progresses: { scope: string; size: number; steps: string[]; step: string; index: number }[];
}

export interface AgamaConfig {
  product?: { id?: string; mode?: string };
  software?: {
    packages?: string[];
    patterns?: string[] | { add?: string[]; remove?: string[] };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface AgamaProposal {
  software?: {
    usedSpace?: number;
    patterns?: Record<string, "user" | "auto" | "none" | "removed" | string>;
  };
}

export interface AgamaPattern {
  name: string;
  category: string;
  summary: string;
  description: string;
  order: string;
  preselected?: boolean;
  desktop?: boolean;
}

export interface AgamaSystem {
  software?: { patterns?: AgamaPattern[] };
  /** The installer's own locale, which is Agama's UI language ("de_DE.UTF-8", §12a). */
  l10n?: { locale?: string };
  /** `icon` is a file name in Agama's assets/logos/ ("Tumbleweed.svg"). */
  products?: { id: string; name: string; icon?: string; [key: string]: unknown }[];
}

export interface AgamaIssue {
  scope: string;
  class: string;
  description: string;
  details?: string;
}

/** Any API error. `status` 0 means a network error. */
export class ApiError extends Error {
  readonly status: number;
  readonly title?: string | undefined;
  readonly detail?: string | undefined;

  constructor(message: string, status: number, title?: string, detail?: string) {
    super(message);
    this.status = status;
    this.title = title;
    this.detail = detail;
  }
}

/** 401: the user has to log in (again). */
export class UnauthorizedError extends ApiError {}

/** The server is not Agama API version 2 (§8.2). */
export class UnsupportedApiError extends Error {}

async function problem(res: Response): Promise<{ title?: string; detail?: string }> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object") {
      const b = body as Record<string, unknown>;
      return {
        title: typeof b.title === "string" ? b.title : undefined,
        detail: typeof b.detail === "string" ? b.detail : undefined,
      } as { title?: string; detail?: string };
    }
  } catch {
    // not JSON
  }
  return {};
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, {
      ...init,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch (e) {
    throw new ApiError(`Network error: ${String(e)}`, 0);
  }
  const version = res.headers.get("x-api-version");
  if (version !== null && version !== API_VERSION) {
    throw new UnsupportedApiError(`Unsupported Agama API version ${version}`);
  }
  if (res.status === 401) {
    const p = await problem(res);
    throw new UnauthorizedError("Unauthorized", 401, p.title, p.detail);
  }
  if (!res.ok) {
    const p = await problem(res);
    throw new ApiError(p.detail ?? p.title ?? `${res.status} ${res.statusText}`, res.status, p.title, p.detail);
  }
  if (version === null) throw new UnsupportedApiError("The server did not report an Agama API version");
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** True when the session is authenticated (§2.2). */
export async function checkAuth(): Promise<boolean> {
  try {
    await apiFetch<unknown>("auth");
    return true;
  } catch (e) {
    if (e instanceof UnauthorizedError) return false;
    throw e;
  }
}

export function login(password: string): Promise<unknown> {
  return apiFetch("auth", { method: "POST", body: JSON.stringify({ password }) });
}

export const getStatus = () => apiFetch<AgamaStatus>("status");
export const getConfig = () => apiFetch<AgamaConfig>("config");
export const getProposal = () => apiFetch<AgamaProposal>("proposal");
export const getSystem = () => apiFetch<AgamaSystem>("system");
export const getIssues = () => apiFetch<AgamaIssue[]>("issues");

/** PATCH /api/config: objects are deep-merged, arrays replaced whole (§2.3). */
export const patchConfig = (update: AgamaConfig) =>
  apiFetch<unknown>("config", { method: "PATCH", body: JSON.stringify({ update }) });

/** Patterns in state "user" or "auto" in the proposal (§8.3). */
export function selectedPatterns(proposal: AgamaProposal | undefined): string[] {
  const patterns = proposal?.software?.patterns ?? {};
  return Object.keys(patterns).filter((p) => patterns[p] === "user" || patterns[p] === "auto");
}
