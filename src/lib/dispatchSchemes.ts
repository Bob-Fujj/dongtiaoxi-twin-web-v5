import { SCHEME_PRESETS } from "./scenarios";
import type { DispatchAssetKey, DispatchRule, DispatchRuleAction, SavedCustomScheme } from "./types";

export type CoreDispatchSchemeKey = "OPT" | "RULE";
export type DispatchSchemeKey = CoreDispatchSchemeKey | string;

export interface DispatchSchemeProfile {
  key: DispatchSchemeKey;
  title: string;
  shortTag: string;
  tagTone: "mut" | "cyan" | "green" | "amber" | "magenta" | "blue";
  originType: "opt" | "rule" | "custom";
  summary: string;
  goalText: string;
}

export const ASSET_OPTIONS: {
  key: DispatchAssetKey;
  name: string;
  group: "reservoir" | "gate";
  allowedActions: DispatchRuleAction[];
}[] = [
  { key: "QS", name: "青山水库", group: "reservoir", allowedActions: ["release_flow", "pre_drop"] },
  { key: "SL", name: "四岭水库", group: "reservoir", allowedActions: ["release_flow", "pre_drop"] },
  { key: "STZ", name: "水涛庄水库", group: "reservoir", allowedActions: ["release_flow", "pre_drop"] },
  { key: "DHK", name: "对河口水库", group: "reservoir", allowedActions: ["release_flow", "pre_drop"] },
  { key: "BH", name: "北湖分洪闸", group: "gate", allowedActions: ["gate_open", "divert_trigger"] },
  { key: "NH", name: "南湖分洪闸", group: "gate", allowedActions: ["gate_open", "divert_trigger"] },
  { key: "ZC", name: "庄村分洪闸", group: "gate", allowedActions: ["gate_open"] },
  { key: "DQ", name: "德清大闸", group: "gate", allowedActions: ["gate_open"] },
  { key: "LS", name: "洛舍大闸", group: "gate", allowedActions: ["gate_open"] },
];

export const ASSET_DISPLAY: Record<DispatchAssetKey, string> = Object.fromEntries(
  ASSET_OPTIONS.map((a) => [a.key, a.name]),
) as Record<DispatchAssetKey, string>;

export const ACTION_META: Record<
  DispatchRuleAction,
  { label: string; unit: string; min: number; max: number; step: number; defaultVal: number }
> = {
  release_flow: { label: "控泄流量", unit: "m³/s", min: 0, max: 300, step: 5, defaultVal: 80 },
  pre_drop: { label: "起调预降", unit: "m", min: 0, max: 5, step: 0.2, defaultVal: 1.5 },
  gate_open: { label: "闸门开度", unit: "%", min: 0, max: 100, step: 5, defaultVal: 85 },
  divert_trigger: { label: "触发水位", unit: "m", min: 5.5, max: 8.5, step: 0.05, defaultVal: 6.45 },
};

/**
 * V5 精简三类调度体系中的两类固定方案（第三类「自定义调度」通过弹窗新建并动态入池）
 */
export const CORE_DISPATCH_SCHEMES: DispatchSchemeProfile[] = [
  {
    key: "OPT",
    title: "优化调度",
    shortTag: "目标寻优",
    tagTone: "magenta",
    originType: "opt",
    summary: "以最小化下游出口流量与干流瓶窑洪峰为目标，自动优化求取青山、四岭、水涛庄三库逐时下泄曲线并全流域演进验算。",
    goalText: "出口流量最小 · 三库协同错峰",
  },
  {
    key: "RULE",
    title: "调令调度",
    shortTag: "规程调令",
    tagTone: "green",
    originType: "rule",
    summary: "严格按东苕溪防洪调度规程及现行防洪调令执行：水库汛限控泄、余杭 7.40m 启南湖、瓶窑 6.66m 启北湖分洪、德清大闸常规东泄。",
    goalText: "按现行防洪调令与规程运行",
  },
];

/** 兼容旧版引用 */
export const DISPATCH_SCHEME_POOL = CORE_DISPATCH_SCHEMES;

export function normalizeSchemeKey(raw?: string | null): string {
  if (!raw) return "RULE";
  if (raw === "BASE") return "RULE";
  if (raw === "M3_OPT") return "OPT";
  if (raw === "A" || raw === "B" || raw === "C" || raw === "D") return "OPT";
  return raw;
}

export function isRuleBaselineKey(key: string): boolean {
  return key === "RULE" || key === "BASE";
}

export function isOptSchemeKey(key: string): boolean {
  return key === "OPT" || key === "M3_OPT";
}

export function getSchemeProfile(
  key: string,
  savedCustoms: SavedCustomScheme[] = [],
): DispatchSchemeProfile {
  const norm = normalizeSchemeKey(key);
  const core = CORE_DISPATCH_SCHEMES.find((p) => p.key === norm);
  if (core) return core;
  const saved = savedCustoms.find((c) => c.id === key || c.id === norm);
  if (saved) {
    const enabledCnt = saved.rules.filter((r) => r.enabled !== false).length;
    return {
      key: saved.id,
      title: saved.name,
      shortTag: "自定义调度",
      tagTone: "cyan",
      originType: "custom",
      summary: saved.desc || `包含 ${enabledCnt} 条分时段工程控制规则。`,
      goalText: enabledCnt ? `${enabledCnt} 条分时段规则` : "自定义工程控制方案",
    };
  }
  return {
    key: norm,
    title: SCHEME_PRESETS[norm]?.name ?? (norm === "CUSTOM" ? "自定义调度" : norm),
    shortTag: "自定义调度",
    tagTone: "cyan",
    originType: "custom",
    summary: SCHEME_PRESETS[norm]?.desc ?? "按用户自定义工程规则开展联合调度推演。",
    goalText: "自定义规则组合推演",
  };
}

export function formatRuleNote(rule: {
  asset: DispatchAssetKey;
  assetName?: string;
  action: DispatchRuleAction;
  value: number;
  startHour: number;
  endHour: number;
}): string {
  const assetName = rule.assetName || ASSET_DISPLAY[rule.asset] || rule.asset;
  const displayVal =
    rule.action === "gate_open"
      ? rule.value <= 1
        ? Math.round(rule.value * 100)
        : Math.round(rule.value)
      : rule.value;
  const actText =
    rule.action === "release_flow"
      ? `控泄 ${displayVal} m³/s`
      : rule.action === "pre_drop"
        ? `预降 ${Number(displayVal).toFixed(1)} m`
        : rule.action === "gate_open"
          ? `开度 ${displayVal}%`
          : `触发水位 ${Number(displayVal).toFixed(2)} m`;
  return `${assetName} T+${rule.startHour}~${rule.endHour}h ${actText}`;
}

export function ruleDisplayValue(rule: Pick<DispatchRule, "action" | "value">): number {
  if (rule.action === "gate_open") {
    return rule.value <= 1 ? Math.round(rule.value * 100) : Math.round(rule.value);
  }
  return rule.value;
}

export function normalizeRuleValue(action: DispatchRuleAction, inputValue: number): number {
  if (action === "gate_open") {
    const pct = Math.max(0, Math.min(100, Number(inputValue) || 0));
    return +(pct / 100).toFixed(2);
  }
  const meta = ACTION_META[action];
  const clamped = Math.max(meta.min, Math.min(meta.max, Number(inputValue) || 0));
  return action === "release_flow" ? Math.round(clamped) : +clamped.toFixed(2);
}

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

export function toChineseNumeral(n: number): string {
  if (n <= 0) return String(n);
  if (n < 10) return CN_DIGITS[n];
  if (n === 10) return "十";
  if (n < 20) return `十${CN_DIGITS[n - 10]}`;
  if (n < 100) {
    const t = Math.floor(n / 10);
    const o = n % 10;
    return `${CN_DIGITS[t]}十${o ? CN_DIGITS[o] : ""}`;
  }
  return String(n);
}

export function generateNextCustomSchemeName(existing: SavedCustomScheme[]): string {
  const names = new Set(existing.map((s) => s.name));
  for (let i = 1; i <= 99; i++) {
    const candidate = `自定义方案${toChineseNumeral(i)}`;
    if (!names.has(candidate)) return candidate;
  }
  return `自定义方案${existing.length + 1}`;
}

export const COMPARE_COLORS = ["#3ae0ff", "#ffb454", "#46e08c", "#d97bff"] as const;

export interface SchemeEngineeringItem {
  assetKey: string;
  assetName: string;
  category: "水库控泄" | "滞洪分洪" | "平原排涝";
  baselineText: string;
  settingText: string;
  deltaBadge?: string;
  changed: boolean;
}

/** 供智能体对话侧查询某方案的简要工程设定摘要 */
export function buildSchemeEngineeringSettings(opts: {
  schemeKey: string;
  scenario: { hours: number };
  customParams?: { preRelease?: number; initDrop?: number; dqGate?: number };
  customRules?: DispatchRule[];
  computedResult?: unknown;
}): { items: SchemeEngineeringItem[]; hasGateChanges: boolean; changedCount: number } {
  const key = normalizeSchemeKey(opts.schemeKey);
  if (key === "OPT") {
    return {
      items: [
        {
          assetKey: "QS",
          assetName: "三库联合控泄",
          category: "水库控泄",
          baselineText: "按汛限常规控泄",
          settingText: "以出口流量与瓶窑洪峰最小为目标自动优化三库逐时出流",
          deltaBadge: "优化调度",
          changed: true,
        },
      ],
      hasGateChanges: false,
      changedCount: 1,
    };
  }
  const activeRules = (opts.customRules ?? []).filter((r) => r.enabled !== false);
  if (activeRules.length > 0) {
    const items: SchemeEngineeringItem[] = activeRules.map((r) => ({
      assetKey: r.asset,
      assetName: r.assetName,
      category: ["QS", "SL", "STZ", "DHK"].includes(r.asset)
        ? "水库控泄"
        : ["BH", "NH", "ZC"].includes(r.asset)
          ? "滞洪分洪"
          : "平原排涝",
      baselineText: "按规程运行",
      settingText: r.note,
      deltaBadge: `T+${r.startHour}~${r.endHour}h`,
      changed: true,
    }));
    const hasGateChanges = activeRules.some((r) => ["BH", "NH", "ZC", "DQ", "LS"].includes(r.asset));
    return { items, hasGateChanges, changedCount: items.length };
  }
  return {
    items: [
      {
        assetKey: "RULE",
        assetName: "全流域工程",
        category: "水库控泄",
        baselineText: "按防洪调度规程与现行调令运行",
        settingText: "水库汛限控泄 · 余杭 7.40m 启南湖 · 瓶窑 6.66m 启北湖 · 德清大闸常规开度",
        changed: false,
      },
    ],
    hasGateChanges: false,
    changedCount: 0,
  };
}
