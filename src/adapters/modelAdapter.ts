/**
 * 域 5 适配器：模型服务契约、单次探活与本地概化引擎结果标准化转换器
 *
 * 为待办 #4（接入真实模型 API 与异步任务流）及待办 #6（多方案调度比选）提供统一出口：
 * - 在线查询后端模型契约与单次探活（无后台定时轮询）
 * - 将本地概化引擎 `SimResult` 零损包装为标准域 5 `DispatchSchemePackage`（显式打标 `local-derived`）
 */
import type { SimResult } from "../lib/types";
import type {
  CoreStationId,
  DispatchSchemePackage,
  ProvenancedNodeSeries,
  SchemeNarrative,
} from "../schemas/v4";
import { fetchV4WithFallback } from "./client";

export interface ModelContractSummary {
  schemaVersion: "4.0.0";
  gridId: "dongtiaoxi_001deg_v1";
  gridShape: [number, number];
  gridCells: number;
  anugaMeshTriangles: number;
  anugaMeshVertices: number;
  anugaCrs: string;
  provenanceTags: string[];
  services: {
    mechanistic: {
      baseUrl: string;
      modes: number[];
      controllableGates: string[];
      lightweightDepthSource: string;
    };
    ai: {
      baseUrl: string;
      modes: number[];
      supportedForecastHours: number[];
      depthSource: string;
    };
  };
}

export interface UpstreamProbeResult {
  mechanistic: { reachable: boolean; httpStatus: number | null; baseUrl: string; error?: string };
  ai: { reachable: boolean; httpStatus: number | null; baseUrl: string; error?: string };
}

const DEFAULT_CONTRACT_SUMMARY: ModelContractSummary = {
  schemaVersion: "4.0.0",
  gridId: "dongtiaoxi_001deg_v1",
  gridShape: [81, 68],
  gridCells: 5508,
  anugaMeshTriangles: 322176,
  anugaMeshVertices: 163688,
  anugaCrs: "EPSG:4549",
  provenanceTags: [
    "observed",
    "zq-derived",
    "routine-default",
    "real-mech",
    "real-ai",
    "mesh-derived",
    "local-derived",
  ],
  services: {
    mechanistic: {
      baseUrl: "http://urbanhydro952.7766.org:10005",
      modes: [1, 2, 3, 4],
      controllableGates: ["BH", "NH", "ZC", "30400169", "30400170"],
      lightweightDepthSource: "files.inundation (ZIP JSON frames)",
    },
    ai: {
      baseUrl: "http://urbanhydro952.7766.org:10004",
      modes: [1, 2, 3],
      supportedForecastHours: [24, 48, 72],
      depthSource: "files.surface_depth (NetCDF-4/HDF5 UGRID)",
    },
  },
};

export async function loadModelContractSummary(): Promise<ModelContractSummary> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL || "/"}api/v4/model/contracts`);
    const ctype = res.headers.get("content-type") || "";
    if (res.ok && ctype.includes("application/json")) {
      const json = await res.json();
      if (json?.schemaVersion === "4.0.0") return json as ModelContractSummary;
    }
  } catch {
    /* 离线时使用内置同构契约 */
  }
  return DEFAULT_CONTRACT_SUMMARY;
}

/** 单次按需探测外部 :10005 机理与 :10004 AI 模型服务连通性 */
export async function probeUpstreamModelServices(): Promise<UpstreamProbeResult | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL || "/"}api/v4/model/probe`);
    if (res.ok) return (await res.json()) as UpstreamProbeResult;
  } catch {
    /* 后端未启动时返回 null */
  }
  return null;
}

/**
 * 将本地快速水文引擎 `SimResult` 归一化为标准域 5 `DispatchSchemePackage`（全序列显式标记 `local-derived`）
 */
export function adaptLocalSimToSchemePackage(
  sim: SimResult,
  meta: {
    schemeId: string;
    name: string;
    origin?: DispatchSchemePackage["origin"];
    narrative?: Partial<SchemeNarrative>;
  },
): DispatchSchemePackage {
  const coreKeys = Object.keys(sim.series) as CoreStationId[];
  const nodeSeries = {} as Record<CoreStationId, ProvenancedNodeSeries>;
  for (const key of coreKeys) {
    const s = sim.series[key];
    nodeSeries[key] = {
      stationId: key,
      name: s.name,
      waterLevelM: s.level,
      levelSource: "local-derived",
      flowM3s: s.flow,
      flowSource: "local-derived",
      ...(s.vol ? { volumeWm3: s.vol, volumeSource: "local-derived" as const } : {}),
    };
  }

  const pyFlows = sim.series.PY?.flow ?? [0];
  const pyPeakFlowM3s = Math.round(Math.max(...pyFlows) * 10) / 10;

  return {
    schemeId: meta.schemeId,
    name: meta.name,
    origin: meta.origin ?? "preset-strategy",
    engine: "local-fast",
    horizonHours: sim.hours,
    narrative: {
      strategyHeadline: meta.narrative?.strategyHeadline ?? `${meta.name}（本地概化引擎快速预演）`,
      engineeringActionsText:
        meta.narrative?.engineeringActionsText ??
        (sim.appliedRules.length
          ? sim.appliedRules.map((r) => `${r.assetName} T+${r.startHour}~${r.endHour}h ${r.value}${r.unit}`).join("；")
          : "按常规闸库规则运行，无额外人工干预指令"),
      benefitsText:
        meta.narrative?.benefitsText ??
        `瓶窑峰值水位 ${sim.metrics.pyPeak.toFixed(2)}m（较基线降低 ${sim.metrics.levelDropM.toFixed(2)}m，削峰 ${sim.metrics.peakCutPct.toFixed(1)}%）`,
      riskAndCostText:
        meta.narrative?.riskAndCostText ??
        `北湖启用蓄洪 ${sim.metrics.bhVolWm3.toFixed(0)} 万m³，南湖蓄洪 ${sim.metrics.nhVolWm3.toFixed(0)} 万m³`,
      applicableConditionText:
        meta.narrative?.applicableConditionText ?? "适用于秒级交互预演或外部模型离线时的兜底评估",
      generatedBy: meta.narrative?.generatedBy ?? "template",
    },
    nodeSeries,
    gateOperations: {},
    summaryMetrics: {
      pyPeakLevelM: sim.metrics.pyPeak,
      pyPeakFlowM3s,
      pyPeakHour: sim.metrics.pyPeakH,
      levelDropVsBaseM: sim.metrics.levelDropM,
      peakFlowCutPct: sim.metrics.peakCutPct,
      maxInundatedAreaKm2: sim.metrics.inundKm2,
      bhMaxVolumeWm3: sim.metrics.bhVolWm3,
      nhMaxVolumeWm3: sim.metrics.nhVolWm3,
    },
  };
}

// 保持未使用的公共客户端辅助引用可用
void fetchV4WithFallback;
