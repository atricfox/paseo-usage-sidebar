import type { CopilotQuota, CopilotQuotaResult } from "../shared/copilot";
import { isCopilotFreeSku } from "../shared/copilot";
import type { ProviderUsageItem, ProviderUsageListData } from "./format";

export interface CopilotMergeLabels {
  chat: string;
  completions: string;
  premium: string;
  chatShort: string;
  completionsShort: string;
  premiumShort: string;
  remainingDetail: (label: string) => string;
  premiumNotIncluded: string;
  premiumNotIncludedValue: string;
  planFree: string;
  planDetail: string;
  resetDetail: string;
}

type ProviderWindow = ProviderUsageItem["windows"][number];
type ProviderDetail = NonNullable<ProviderUsageItem["details"]>[number];

function isCopilotProvider(provider: ProviderUsageItem): boolean {
  return provider.providerId.toLowerCase() === "copilot";
}

function labelFor(id: CopilotQuota["id"], labels: CopilotMergeLabels) {
  switch (id) {
    case "chat":
      return { label: labels.chat, shortLabel: labels.chatShort };
    case "completions":
      return { label: labels.completions, shortLabel: labels.completionsShort };
    default:
      return { label: labels.premium, shortLabel: labels.premiumShort };
  }
}

function percentRemaining(quota: CopilotQuota): number | null {
  if (typeof quota.percentRemaining === "number" && Number.isFinite(quota.percentRemaining)) {
    return Math.max(0, Math.min(100, quota.percentRemaining));
  }
  if (
    typeof quota.remaining === "number" &&
    typeof quota.entitlement === "number" &&
    quota.entitlement > 0
  ) {
    return Math.max(0, Math.min(100, (quota.remaining / quota.entitlement) * 100));
  }
  return null;
}

function toneFor(remainingPct: number): ProviderWindow["tone"] {
  if (remainingPct <= 10) return "danger";
  if (remainingPct <= 25) return "warning";
  return "ok";
}

/**
 * Replaces the windows of Paseo's built-in Copilot report with every quota GitHub
 * returns. Quotas with no entitlement (premium on Copilot Free is 0/0) become a
 * detail line instead of a misleading "100% used" bar; unlimited quotas are skipped.
 * Returns the input unchanged when there is nothing better to show.
 */
export function mergeCopilotQuota(
  data: ProviderUsageListData,
  quota: CopilotQuotaResult | null,
  labels: CopilotMergeLabels,
): ProviderUsageListData {
  if (!quota || quota.status !== "available") return data;
  if (!data.providers.some(isCopilotProvider)) return data;

  const windows: ProviderWindow[] = [];
  const details: ProviderDetail[] = [];

  for (const item of quota.quotas) {
    if (item.unlimited) continue;
    const { label, shortLabel } = labelFor(item.id, labels);
    if (item.entitlement === 0) {
      if (item.id === "premium_interactions") {
        details.push({
          id: "premium_not_included",
          label: labels.premiumNotIncluded,
          value: labels.premiumNotIncludedValue,
        });
      }
      continue;
    }
    const remainingPct = percentRemaining(item);
    if (remainingPct === null) continue;
    windows.push({
      id: `copilot_${item.id}`,
      label,
      shortLabel,
      // Chat is what runs out on Free; completions are a 10x larger pool.
      summary: true,
      usedPct: 100 - remainingPct,
      remainingPct,
      resetsAt: quota.resetsAt,
      tone: toneFor(remainingPct),
    });
    if (typeof item.remaining === "number" && typeof item.entitlement === "number") {
      details.push({
        id: `copilot_${item.id}_remaining`,
        label: labels.remainingDetail(label),
        value: `${Math.max(0, Math.floor(item.remaining))} / ${item.entitlement}`,
      });
    }
  }

  if (windows.length === 0) return data;

  const planLabel = isCopilotFreeSku(quota.sku) ? labels.planFree : quota.plan ?? undefined;
  if (quota.resetsAt) {
    details.push({ id: "reset", label: labels.resetDetail, value: quota.resetsAt.slice(0, 10) });
  }
  if (quota.sku) {
    details.push({ id: "copilot_sku", label: labels.planDetail, value: quota.sku });
  }

  return {
    ...data,
    providers: data.providers.map((provider) =>
      isCopilotProvider(provider)
        ? {
            ...provider,
            status: "available",
            planLabel: planLabel ?? provider.planLabel,
            windows,
            details,
          }
        : provider,
    ),
  };
}
