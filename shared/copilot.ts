import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * GitHub Copilot quota snapshots as reported by `api.github.com/copilot_internal/user`.
 *
 * Paseo's built-in Copilot usage source only reads `premium_interactions`, which is
 * always 0/0 on Copilot Free and therefore renders as "100% used". This contract
 * carries every snapshot (chat, completions, premium) so Free plans can be shown.
 */
export const copilotQuotaIdSchema = z.enum(["chat", "completions", "premium_interactions"]);
export type CopilotQuotaId = z.infer<typeof copilotQuotaIdSchema>;

export const copilotQuotaSchema = z.object({
  id: copilotQuotaIdSchema,
  unlimited: z.boolean(),
  entitlement: z.number().nullable(),
  remaining: z.number().nullable(),
  percentRemaining: z.number().nullable(),
});
export type CopilotQuota = z.infer<typeof copilotQuotaSchema>;

export const copilotErrorCodeSchema = z.enum([
  "auth_failed",
  "rate_limited",
  "http_error",
  "invalid_json",
  "unexpected_schema",
  "timeout",
  "network_error",
]);
export type CopilotErrorCode = z.infer<typeof copilotErrorCodeSchema>;

export const copilotQuotaOutputSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("available"),
    fetchedAt: z.string(),
    plan: z.string().nullable(),
    sku: z.string().nullable(),
    resetsAt: z.string().nullable(),
    quotas: z.array(copilotQuotaSchema),
  }),
  z.object({
    status: z.literal("unconfigured"),
    fetchedAt: z.string(),
  }),
  z.object({
    status: z.literal("error"),
    fetchedAt: z.string(),
    code: copilotErrorCodeSchema,
    httpStatus: z.number().int().optional(),
  }),
]);
export type CopilotQuotaResult = z.infer<typeof copilotQuotaOutputSchema>;

export const copilotQuotaRpc = defineRpc({
  name: "copilot.quota",
  input: z.object({
    forceRefresh: z.boolean().optional(),
  }),
  output: copilotQuotaOutputSchema,
});

/** `free_limited_copilot` is the SKU GitHub reports for Copilot Free. */
export function isCopilotFreeSku(sku: string | null | undefined): boolean {
  return typeof sku === "string" && sku.toLowerCase().includes("free");
}
