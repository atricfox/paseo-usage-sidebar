import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import { z } from "zod";
import type { CopilotQuota, CopilotQuotaResult } from "../shared/copilot";
import { copilotQuotaRpc } from "../shared/copilot";

const COPILOT_USER_URL = "https://api.github.com/copilot_internal/user";
const REQUEST_TIMEOUT_MS = 15_000;
const CACHE_TTL_MS = 60_000;
const TOKEN_ENV_KEYS = ["COPILOT_TOKEN", "GITHUB_TOKEN", "GITHUB_PAT"] as const;

const snapshotSchema = z
  .object({
    unlimited: z.boolean().optional(),
    entitlement: z.number().nullable().optional(),
    remaining: z.number().nullable().optional(),
    percent_remaining: z.number().nullable().optional(),
  })
  .passthrough();

const responseSchema = z
  .object({
    copilot_plan: z.string().nullable().optional(),
    access_type_sku: z.string().nullable().optional(),
    quota_reset_date: z.string().nullable().optional(),
    quota_reset_date_utc: z.string().nullable().optional(),
    quota_snapshots: z
      .object({
        chat: snapshotSchema.optional(),
        completions: snapshotSchema.optional(),
        premium_interactions: snapshotSchema.optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

/**
 * Pulls the github.com `oauth_token` out of a GitHub CLI `hosts.yml`.
 *
 * Only the github.com block is considered; nested per-user blocks (gh >= 2.40) and
 * the legacy flat layout are both handled. Returns undefined when the CLI keeps its
 * token in the OS keychain (the default), in which case `hosts.yml` has no token.
 */
export function extractGithubComOAuthToken(raw: string): string | undefined {
  let inGithubCom = false;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      inGithubCom = /^github\.com\s*:/.test(line.trim());
      continue;
    }
    if (!inGithubCom) continue;
    const match = line.trim().match(/^oauth_token\s*:\s*["']?([^"'\s]+)["']?\s*$/);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

async function resolveToken(): Promise<string | undefined> {
  for (const key of TOKEN_ENV_KEYS) {
    const value = process.env[key]?.trim();
    if (value) return value;
  }
  const candidates: string[] = [];
  if (process.env.APPDATA) candidates.push(join(process.env.APPDATA, "GitHub CLI", "hosts.yml"));
  candidates.push(join(homedir(), ".config", "gh", "hosts.yml"));
  for (const path of candidates) {
    try {
      const token = extractGithubComOAuthToken(await readFile(path, "utf8"));
      if (token) return token;
    } catch {
      // Missing or unreadable file: try the next candidate.
    }
  }
  return undefined;
}

function toQuota(
  id: CopilotQuota["id"],
  snapshot: z.infer<typeof snapshotSchema> | undefined,
): CopilotQuota | null {
  if (!snapshot) return null;
  return {
    id,
    unlimited: snapshot.unlimited === true,
    entitlement: snapshot.entitlement ?? null,
    remaining: snapshot.remaining ?? null,
    percentRemaining: snapshot.percent_remaining ?? null,
  };
}

export function parseCopilotResponse(json: unknown, fetchedAt: string): CopilotQuotaResult {
  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) {
    return { status: "error", fetchedAt, code: "unexpected_schema" };
  }
  const data = parsed.data;
  const snapshots = data.quota_snapshots ?? {};
  const quotas = [
    toQuota("chat", snapshots.chat),
    toQuota("completions", snapshots.completions),
    toQuota("premium_interactions", snapshots.premium_interactions),
  ].filter((item): item is CopilotQuota => item !== null);
  return {
    status: "available",
    fetchedAt,
    plan: data.copilot_plan ?? null,
    sku: data.access_type_sku ?? null,
    resetsAt: data.quota_reset_date_utc || data.quota_reset_date || null,
    quotas,
  };
}

async function fetchCopilotQuota(): Promise<CopilotQuotaResult> {
  const fetchedAt = new Date().toISOString();
  const token = await resolveToken();
  if (!token) return { status: "unconfigured", fetchedAt };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    // Same request shape as Paseo's built-in Copilot usage source.
    const response = await fetch(COPILOT_USER_URL, {
      signal: controller.signal,
      headers: {
        Authorization: `token ${token}`,
        Accept: "application/json",
        "Editor-Version": "vscode/1.96.2",
        "Editor-Plugin-Version": "copilot-chat/0.26.7",
        "User-Agent": "GitHubCopilotChat/0.26.7",
        "X-Github-Api-Version": "2025-04-01",
      },
    });
    if (response.status === 401 || response.status === 403) {
      return { status: "error", fetchedAt, code: "auth_failed", httpStatus: response.status };
    }
    if (response.status === 429) {
      return { status: "error", fetchedAt, code: "rate_limited", httpStatus: response.status };
    }
    if (!response.ok) {
      return { status: "error", fetchedAt, code: "http_error", httpStatus: response.status };
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      return { status: "error", fetchedAt, code: "invalid_json" };
    }
    return parseCopilotResponse(json, fetchedAt);
  } catch (error) {
    const aborted = (error as { name?: unknown } | null)?.name === "AbortError";
    return { status: "error", fetchedAt, code: aborted ? "timeout" : "network_error" };
  } finally {
    clearTimeout(timeout);
  }
}

let cached: { result: CopilotQuotaResult; expiresAt: number } | null = null;

export async function getCopilotQuota(
  input: RpcInput<typeof copilotQuotaRpc>,
): Promise<CopilotQuotaResult> {
  if (!input.forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }
  const result = await fetchCopilotQuota();
  // Only successful reads are cached so a fixed token shows up on the next poll.
  cached = result.status === "available" ? { result, expiresAt: Date.now() + CACHE_TTL_MS } : null;
  return result;
}
