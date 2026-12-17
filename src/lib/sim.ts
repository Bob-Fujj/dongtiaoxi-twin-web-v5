import type {
  DispatchRule, NodeKey, NodeSeries, SafetyAudit, SafetyItem, SectionDef,
  SimAlert, SimMetrics, SimParams, SimResult, Scenario,
} from "./types";
import { SCENARIOS, hyeto, DEFAULT_PARAMS } from "./scenarios";
import { mulberry } from "./geo";

const AREA = { QS: 320, STZ: 210, SL: 260, PL: 420 };
const CN = { QS: 76, STZ: 76, SL: 76, PL: 84 };
const RSV_AREA_M2: Record<string, number> = { QS: 9.5e6, STZ: 0.9e6, SL: 0.8e6, DHK: 2.8e6 };
const RSV_FL: Record<string, number> = { QS: 25.0, STZ: 141.17, SL: 72.21, DHK: 50.2 };
const RSV_GATE: Record<string, number> = { QS: 300, STZ: 120, SL: 150, DHK: 160 };

export const NODE_NAME: Record<NodeKey, string> = {
  QS: "青山水库", STZ: "水涛庄水库", SL: "四岭水库", DHK: "对河口水库",
  NH: "南湖滞洪区", YH: "余杭站", BH: "北湖滞洪区", PY: "瓶窑站", DQ: "德清大闸", OUT: "杭长桥出口",
  WJB: "汪家埠站", CL: "长乐站", PB: "潘板站", ZC: "庄村站", HJ: "何家陡门站", DQJ: "德清交界口",
};

export const KEY_SECTIONS: SectionDef[] = [
  { key: "PY", name: "瓶窑站", river: "东苕溪干流", warn: 5.66, guar: 6.66, authoritative: true, lon: 119.9661, lat: 30.3980 },
  { key: "YH", name: "余杭站", river: "南苕溪·余杭", warn: 7.16, guar: 8.66, authoritative: true, lon: 119.9257, lat: 30.2759 },
  { key: "DQ", name: "德清大闸", river: "导流港·闸上", warn: 3.60, guar: 4.50, authoritative: true, lon: 120.0781, lat: 30.5451 },
  { key: "CL", name: "长乐站", river: "中苕溪", warn: 7.00, guar: 8.00, authoritative: true, lon: 119.8488, lat: 30.3365 },
  { key: "PB", name: "潘板站", river: "北苕溪", warn: 8.00, guar: 9.00, authoritative: true, lon: 119.8724, lat: 30.3877 },
  { key: "WJB", name: "汪家埠站", river: "南苕溪上游", warn: 7.80, guar: 9.00, authoritative: false, lon: 119.8765, lat: 30.2605 },
  { key: "ZC", name: "庄村站", river: "北苕溪·分洪口", warn: 6.20, guar: 7.20, authoritative: false, lon: 119.9369, lat: 30.3734 },
  { key: "HJ", name: "何家陡门站", river: "三苕汇口", warn: 5.80, guar: 6.80, authoritative: false, lon: 119.9478, lat: 30.3435 },
  { key: "DQJ", name: "德清交界口", river: "干流·余德交界", warn: 4.60, guar: 5.60, authoritative: false, lon: 120.0607, lat: 30.4830 },
  { key: "OUT", name: "杭长桥出口", river: "流域出口·导流港", warn: 3.40, guar: 4.20, authoritative: false, lon: 120.0740, lat: 30.8640 },
];

const zPY = (q: number) => 1.92 + 0.0658 * Math.pow(Math.max(0, q), 0.7);
const zYH = (q: number) => 3.20 + 0.0860 * Math.pow(Math.max(0, q), 0.7);
const zDQ = (q: number) => 1.50 + 0.0550 * Math.pow(Math.max(0, q), 0.7);
const qPYat = (z: number) => Math.pow(Math.max(0, (z - 1.92) / 0.0658), 1 / 0.7);
const qYHat = (z: number) => Math.pow(Math.max(0, (z - 3.20) / 0.0860), 1 / 0.7);

const INUND_LEVELS = [4, 6, 8, 10];
const INUND_AREAS = [190.7, 283.9, 336.4, 367.6];
export function inundArea(z: number): number {
  if (z <= INUND_LEVELS[0]) return 0;
  for (let i = 1; i < INUND_LEVELS.length; i++) {
    if (z <= INUND_LEVELS[i]) {
      const t = (z - INUND_LEVELS[i - 1]) / (INUND_LEVELS[i] - INUND_LEVELS[i - 1]);
      return INUND_AREAS[i - 1] + (INUND_AREAS[i] - INUND_AREAS[i - 1]) * t - INUND_AREAS[0];
    }
  }
  return INUND_AREAS[3] - INUND_AREAS[0];
}
function scsRunoff(p: number[], cn: number): number[] {
  const S = 25400 / cn - 254;
  let cumP = 0, cumQ = 0;
  return p.map((mm) => {
    cumP += mm;
    const q = cumP > 0.2 * S ? ((cumP - 0.2 * S) ** 2) / (cumP + 0.8 * S) : 0;
    const inc = Math.max(0, q - cumQ);
    cumQ = q;
    return inc;
  });
}
function uh(n: number, k: number, len: number): number[] {
  const w: number[] = [];
  let s = 0;
  for (let i = 0; i < len; i++) {
    const t = i + 0.5;
    const v = Math.pow(t / k, n - 1) * Math.exp(-t / k);
    w.push(v); s += v;
  }
  return w.map((v) => v / s);
}
function conv(q: number[], u: number[]): number[] {
  const out = new Array(q.length).fill(0);
  for (let i = 0; i < q.length; i++)
    for (let j = 0; j < u.length && i + j < q.length; j++) out[i + j] += q[i] * u[j];
  return out;
}
function muskingum(q: number[], K: number, x: number): number[] {
  const dt = 1;
  const c0 = (-K * x + 0.5 * dt) / (K * (1 - x) + 0.5 * dt);
  const c1 = (K * x + 0.5 * dt) / (K * (1 - x) + 0.5 * dt);
  const c2 = (K * (1 - x) - 0.5 * dt) / (K * (1 - x) + 0.5 * dt);
  const out = [q[0]];
  for (let i = 1; i < q.length; i++) out.push(c0 * q[i] + c1 * q[i - 1] + c2 * out[i - 1]);
  return out;
}
const mmh2q = (mm: number, area: number) => (mm * area * 1000) / 3600;

function core(sc: Scenario, p: SimParams, scale: number, rawRules: DispatchRule[] = []) {
  const rules = rawRules.filter((r) => r.enabled !== false);
  const H = sc.hours;
  const rain: Record<string, number[]> = {
    QS: hyeto(sc, "QS").map((v) => v * scale), STZ: hyeto(sc, "STZ").map((v) => v * scale),
    SL: hyeto(sc, "SL").map((v) => v * scale), PL: hyeto(sc, "PL").map((v) => v * scale),
  };
  const ro: Record<string, number[]> = {};
  const qTrib: Record<string, number[]> = {};
  (["QS", "STZ", "SL", "PL"] as const).forEach((sb) => {
    ro[sb] = scsRunoff(rain[sb], CN[sb]);
    const u = sb === "PL" ? uh(2.6, 4.5, 18) : uh(2.5, 2.2, 14);
    qTrib[sb] = conv(ro[sb].map((mm) => mmh2q(mm, AREA[sb] * 0.45)), u);
  });
  const series: Record<NodeKey, NodeSeries> = {} as any;
  (Object.keys(NODE_NAME) as NodeKey[]).forEach((k) => (series[k] = { name: NODE_NAME[k], level: [], flow: [] }));
  series.NH.vol = []; series.BH.vol = [];
  const rsv: Record<string, { z: number; v: number; initZ: number }> = {};
  (["QS", "STZ", "SL", "DHK"] as const).forEach((k) => {
    const dropRule = [...rules].reverse().find((r) => r.asset === k && r.action === "pre_drop");
    const drop = dropRule ? Math.max(0, Math.min(6, dropRule.value)) : (k === "QS" ? p.initDrop : p.initDrop * 0.4);
    const baseZ = sc.initialLevels?.[k] ?? RSV_FL[k];
    const initZ = baseZ - drop;
    rsv[k] = { z: initZ, v: 0, initZ };
  });
  const secBase0: Partial<Record<NodeKey, { q0: number; z0: number }>> = {};
  const alignLevel = (node: NodeKey, zRaw: number, qNow: number): number => {
    const obs0 = sc.initialLevels?.[node];
    if (obs0 == null || sc.target) return zRaw;
    if (!secBase0[node]) {
      secBase0[node] = { q0: qNow, z0: zRaw };
    }
    const { q0, z0 } = secBase0[node]!;
    const decay = Math.exp(-Math.max(0, qNow - q0) / 55);
    return zRaw + (obs0 - z0) * decay;
  };
  let volNH = 0, volBH = 0;
  let nhOn = false, bhOn = false;
  const capNH = 2413e4, capBH = 2050e4;
  const alerts: SimAlert[] = [];
  const crossed: Record<string, number> = {};
  const pushAlert = (h: number, node: NodeKey, level: SimAlert["level"], text: string) => {
    const key = node + level;
    if ((crossed[key] ?? -99) > h - 6) return;
    crossed[key] = h;
    alerts.push({ h, node, level, text });
  };
  const southReach: number[] = [], mainReach: number[] = [];
  for (let h = 0; h <= H; h++) {
    const i = Math.min(h, H - 1);
    const rsvOut: Record<string, number> = {};
    (["QS", "STZ", "SL", "DHK"] as const).forEach((k) => {
      const inflow = k === "DHK"
        ? qTrib.SL[i] * 0.45 + mmh2q(rain.PL[i], 90)
        : qTrib[k][i] + mmh2q(rain[k][i], AREA[k] * 0.12);
      const st = rsv[k];
      const factor = k === "QS" ? 1 : k === "DHK" ? 0.35 : 0.4;
      const preEnd = sc.peakAt * H * 0.65;
      const preFade = h < preEnd - 6 ? 1 : h < preEnd ? Math.max(0, (preEnd - h) / 6) : 0;
      const pre = p.preRelease * factor * preFade;
      const eco = k === "QS" ? 6 : k === "STZ" ? 2.5 : k === "SL" ? 2.5 : 3;
      const spill = st.z > RSV_FL[k] ? 14 * Math.pow(st.z - RSV_FL[k], 1.5) * (k === "QS" ? 1 : 0.35) : 0;
      const flowRule = [...rules].reverse().find(
        (r) => r.asset === k && r.action === "release_flow" && h >= r.startHour && h < r.endHour,
      );
      const out = flowRule
        ? Math.min(RSV_GATE[k], Math.max(Math.max(0, flowRule.value), spill))
        : Math.min(RSV_GATE[k], pre + spill + eco);
      rsvOut[k] = out;
      series[k].level.push(+st.z.toFixed(3));
      series[k].flow.push(+out.toFixed(1));
      if (st.z > RSV_FL[k] + 0.05) pushAlert(h, k, "warn", `${NODE_NAME[k]}超汛限 ${(st.z - RSV_FL[k]).toFixed(2)} m`);
      st.v += (inflow - out) * 3600;
      st.z = st.initZ + st.v / RSV_AREA_M2[k];
    });

    const south = rsvOut.QS + qTrib.QS[i] * 0.55 + mmh2q(rain.QS[i], AREA.QS * 0.2) + 10;
    const middle = rsvOut.STZ + qTrib.STZ[i] * 0.55 + mmh2q(rain.STZ[i], AREA.STZ * 0.2) + 6;
    const north = rsvOut.SL + qTrib.SL[i] * 0.55 + mmh2q(rain.SL[i], AREA.SL * 0.2) + 7;

    const qWJB = rsvOut.QS + qTrib.QS[i] * 0.32 + mmh2q(rain.QS[i], AREA.QS * 0.12) + 8;
    const zWJB = alignLevel("WJB", 3.9 + 0.095 * Math.pow(Math.max(0, qWJB), 0.68), qWJB);
    series.WJB.level.push(+zWJB.toFixed(3));
    series.WJB.flow.push(+qWJB.toFixed(1));

    const qCL = middle + qTrib.STZ[i] * 0.25 + 6;
    const zCL = alignLevel("CL", 3.8 + 0.092 * Math.pow(Math.max(0, qCL), 0.68), qCL);
    series.CL.level.push(+zCL.toFixed(3));
    series.CL.flow.push(+qCL.toFixed(1));

    const qPB = north + qTrib.SL[i] * 0.28 + 6;
    const zPB = alignLevel("PB", 4.0 + 0.096 * Math.pow(Math.max(0, qPB), 0.7), qPB);
    series.PB.level.push(+zPB.toFixed(3));
    series.PB.flow.push(+qPB.toFixed(1));

    const nhTrigRule = [...rules].reverse().find(
      (r) => r.asset === "NH" && r.action === "divert_trigger" && h >= r.startHour && h < r.endHour,
    );
    const nhTrig = nhTrigRule ? nhTrigRule.value : p.nhTrigger;

    southReach.push(south);
    const sRouted = muskingum(southReach, 2.0, 0.25)[h];
    let qYH = sRouted;
    const zYHnow = alignLevel("YH", zYH(qYH), qYH);
    if (!nhOn && zYHnow > nhTrig) nhOn = true;
    if (nhOn && (volNH >= capNH || zYHnow < nhTrig - 0.6)) nhOn = false;
    if (nhOn) {
      const div = Math.max(0, Math.min(p.nhRate, qYH - qYHat(nhTrig), (capNH - volNH) / 3600));
      qYH -= div; volNH += div * 3600;
      if (div > 5) pushAlert(h, "NH", "info", `南湖分洪闸启用 · ${div.toFixed(0)} m³/s`);
    }
    const zYHfinal = alignLevel("YH", zYH(qYH), qYH);
    series.YH.level.push(+zYHfinal.toFixed(3));
    series.YH.flow.push(+qYH.toFixed(1));
    series.NH.level.push(+(3.0 + 4.5 * (volNH / capNH)).toFixed(2));
    series.NH.flow.push(0); series.NH.vol!.push(+(volNH / 1e4).toFixed(1));

    const bhTrigRule = [...rules].reverse().find(
      (r) => r.asset === "BH" && r.action === "divert_trigger" && h >= r.startHour && h < r.endHour,
    );
    const bhTrig = bhTrigRule ? bhTrigRule.value : p.bhTrigger;

    let qPY = qYH + middle + north + mmh2q(rain.PL[i], AREA.PL * 0.35) + 8;
    const zPYnow = alignLevel("PY", zPY(qPY), qPY);
    let bhDiv = 0;
    if (!bhOn && zPYnow > bhTrig) bhOn = true;
    if (bhOn && (volBH >= capBH || zPYnow < bhTrig - 0.6)) bhOn = false;
    if (bhOn) {
      bhDiv = Math.max(0, Math.min(p.bhRate, qPY - qPYat(bhTrig), (capBH - volBH) / 3600));
      qPY -= bhDiv; volBH += bhDiv * 3600;
      if (bhDiv > 5) pushAlert(h, "BH", "info", `北湖分洪闸开启 · ${bhDiv.toFixed(0)} m³/s（6孔）`);
    }

    const qZC = Math.max(8, qPB + 12 - bhDiv * 0.35);
    const zZC = alignLevel("ZC", 3.3 + 0.072 * Math.pow(qZC, 0.7), qZC);
    series.ZC.level.push(+zZC.toFixed(3));
    series.ZC.flow.push(+qZC.toFixed(1));

    const qHJ = Math.max(12, qYH + middle * 0.8 + north * 0.7 + mmh2q(rain.PL[i], AREA.PL * 0.15) - bhDiv * 0.45);
    const zHJ = alignLevel("HJ", 2.05 + 0.068 * Math.pow(qHJ, 0.7), qHJ);
    series.HJ.level.push(+zHJ.toFixed(3));
    series.HJ.flow.push(+qHJ.toFixed(1));

    mainReach.push(qPY);
    const zPYfinal = alignLevel("PY", zPY(qPY), qPY);
    series.PY.level.push(+zPYfinal.toFixed(3));
    series.PY.flow.push(+qPY.toFixed(1));
    series.BH.level.push(+(3.2 + 4.8 * (volBH / capBH)).toFixed(2));
    series.BH.flow.push(0); series.BH.vol!.push(+(volBH / 1e4).toFixed(1));

    const qDQJ = muskingum(mainReach, 2.8, 0.22)[h] + mmh2q(rain.PL[i], AREA.PL * 0.16) + 5;
    const zDQJ = alignLevel("DQJ", 1.65 + 0.062 * Math.pow(Math.max(0, qDQJ), 0.7), qDQJ);
    series.DQJ.level.push(+zDQJ.toFixed(3));
    series.DQJ.flow.push(+qDQJ.toFixed(1));

    const dqRule = [...rules].reverse().find(
      (r) => r.asset === "DQ" && r.action === "gate_open" && h >= r.startHour && h < r.endHour,
    );
    const dqGateNow = dqRule ? Math.max(0, Math.min(1, dqRule.value > 1 ? dqRule.value / 100 : dqRule.value)) : p.dqGate;
    const qDQin = muskingum(mainReach, 5, 0.2)[h] + mmh2q(rain.PL[i], AREA.PL * 0.3) + 6 + (rsvOut.DHK - 3) * 0.35;
    const qDQout = Math.min(dqGateNow * 420, qDQin * 1.05);
    const zDQfinal = alignLevel("DQ", zDQ(qDQin), qDQin);
    series.DQ.level.push(+zDQfinal.toFixed(3));
    series.DQ.flow.push(+qDQout.toFixed(1));
    const zOUTfinal = alignLevel("OUT", 2.4 + 0.1 * Math.sqrt(Math.max(0, qDQout)), qDQout);
    series.OUT.level.push(+zOUTfinal.toFixed(2));
    series.OUT.flow.push(+qDQout.toFixed(1));

    if (zPYfinal > 5.66) pushAlert(h, "PY", "warn", `瓶窑站超警戒 ${(zPYfinal - 5.66).toFixed(2)} m`);
    if (zPYfinal > 6.66) pushAlert(h, "PY", "guar", `瓶窑站超保证 ${(zPYfinal - 6.66).toFixed(2)} m · 西险大塘加强巡查`);
    if (zYHfinal > 7.16) pushAlert(h, "YH", "warn", `余杭站超警戒 ${(zYHfinal - 7.16).toFixed(2)} m`);
    if (zDQfinal > 3.60) pushAlert(h, "DQ", "warn", `德清大闸闸上超警戒 ${(zDQfinal - 3.60).toFixed(2)} m`);
    if (zCL > 7.00) pushAlert(h, "CL", "warn", `长乐站超警戒 ${(zCL - 7.00).toFixed(2)} m`);
    if (zPB > 8.00) pushAlert(h, "PB", "warn", `潘板站超警戒 ${(zPB - 8.00).toFixed(2)} m`);
  }
  const peak = (a: number[]) => Math.max(...a);
  const pyPeak = peak(series.PY.level);
  const metrics: SimMetrics = {
    pyPeak, pyPeakH: series.PY.level.indexOf(pyPeak),
    yhPeak: peak(series.YH.level), dqPeak: peak(series.DQ.level),
    basePyPeak: 0, peakCutPct: 0,
    inundKm2: inundArea(pyPeak), baseInundKm2: 0,
    depthM: Math.max(0, pyPeak - 5.66) * 0.42 + (pyPeak > 5.66 ? 0.3 : 0),
    baseDepthM: 0, depthReduceM: 0, levelDropM: 0,
    bhVolWm3: volBH / 1e4, nhVolWm3: volNH / 1e4,
    rsvMax: {
      QS: peak(series.QS.level), STZ: peak(series.STZ.level),
      SL: peak(series.SL.level), DHK: peak(series.DHK.level),
    },
    earlyDQ: Math.max(...series.DQ.level.slice(0, Math.max(1, series.PY.level.indexOf(pyPeak) - 10))),
  };
  return { series, alerts, metrics, pyPeak };
}

/** Audit basin-wide safety status across 10 key sections and 4 upstream reservoirs. */
export function buildSafetyAudit(
  series: Record<NodeKey, NodeSeries>,
  baseSeries: Record<NodeKey, NodeSeries>,
  metrics: SimMetrics,
): SafetyAudit {
  const items: SafetyItem[] = [];
  for (const s of KEY_SECTIONS) {
    const lv = series[s.key].level;
    const baseLv = baseSeries[s.key].level;
    const peak = Math.max(...lv);
    const basePeak = Math.max(...baseLv);
    const peakHour = lv.indexOf(peak);
    const severity = peak > s.guar ? "guar" : peak > s.warn ? "warn" : "safe";
    const threshold = severity === "guar" ? s.guar : s.warn;
    const thresholdLabel = severity === "guar" ? "保证" : "警戒";
    const exceed = peak - threshold;
    items.push({
      node: s.key, name: s.name, kind: "section", severity, peak, peakHour,
      threshold, thresholdLabel, exceed, basePeak, deltaVsBase: peak - basePeak,
      advice: severity === "guar"
        ? `超保证 +${(peak - s.guar).toFixed(2)}m，需通过上游预泄与提前分洪削峰`
        : severity === "warn"
          ? `超警戒 +${(peak - s.warn).toFixed(2)}m，注意控泄错峰与巡堤查险`
          : "处于警戒水位以下，防洪可控",
    });
  }
  (["QS", "SL", "STZ", "DHK"] as const).forEach((rk) => {
    const lv = series[rk].level;
    const baseLv = baseSeries[rk].level;
    const peak = Math.max(...lv);
    const basePeak = Math.max(...baseLv);
    const peakHour = lv.indexOf(peak);
    const fl = RSV_FL[rk];
    const over = peak - fl;
    const severity = over > 3.0 ? "guar" : over > 0.05 ? "warn" : "safe";
    items.push({
      node: rk, name: NODE_NAME[rk], kind: "reservoir", severity, peak, peakHour,
      threshold: fl, thresholdLabel: "汛限", exceed: over, basePeak, deltaVsBase: peak - basePeak,
      advice: over > 0.05 ? `超汛限 +${over.toFixed(2)}m，宜在峰前预泄腾出防洪库容` : "库水位保持在汛限安全范围",
    });
  });

  const rank: Record<SafetyItem["severity"], number> = { guar: 0, warn: 1, safe: 2 };
  items.sort((a, b) => (rank[a.severity] !== rank[b.severity] ? rank[a.severity] - rank[b.severity] : b.exceed - a.exceed));

  const secItems = items.filter((i) => i.kind === "section");
  const rsvItems = items.filter((i) => i.kind === "reservoir");
  const guarCount = secItems.filter((i) => i.severity === "guar").length;
  const warnCount = secItems.filter((i) => i.severity === "warn").length;
  const rsvOverCount = rsvItems.filter((i) => i.severity !== "safe").length;
  const maxRsvOver = Math.max(...rsvItems.map((i) => i.exceed));
  const outPeak = Math.max(...series.OUT.level);
  const totalDet = metrics.bhVolWm3 + metrics.nhVolWm3;

  const py = secItems.find((i) => i.node === "PY")!;
  const checks = {
    reservoir: {
      ok: rsvOverCount === 0,
      status: (maxRsvOver > 3.0 ? "danger" : rsvOverCount > 0 ? "warn" : "safe") as "safe" | "warn" | "danger",
      label: "上游水库安全",
      valueText: rsvOverCount === 0 ? "全库不超汛限" : `${rsvOverCount} 库超汛限（最高 +${maxRsvOver.toFixed(2)}m）`,
      detail: `青山最高 ${metrics.rsvMax.QS.toFixed(2)}m · 四岭 ${metrics.rsvMax.SL.toFixed(2)}m`,
    },
    mainstem: {
      ok: py.peak <= 6.66,
      status: (py.peak > 6.66 ? "danger" : py.peak > 5.66 ? "warn" : "safe") as "safe" | "warn" | "danger",
      label: "中游干流与西险大塘",
      valueText: `瓶窑 ${py.peak.toFixed(2)}m（${py.peak > 6.66 ? `超保证 +${(py.peak - 6.66).toFixed(2)}m` : py.peak > 5.66 ? `超警戒 +${(py.peak - 5.66).toFixed(2)}m` : "警戒以下"}）`,
      detail: `余杭峰值 ${metrics.yhPeak.toFixed(2)}m · 保证线 6.66m`,
    },
    detention: {
      ok: totalDet < 3200,
      status: (totalDet >= 3200 ? "warn" : totalDet > 10 ? "safe" : "safe") as "safe" | "warn" | "danger",
      label: "南北湖蓄滞洪代价",
      valueText: totalDet > 10 ? `启用蓄洪 ${totalDet.toFixed(0)} 万m³` : "暂未启用蓄滞洪区",
      detail: `北湖 ${metrics.bhVolWm3.toFixed(0)} / 2050 万m³ · 南湖 ${metrics.nhVolWm3.toFixed(0)} / 2413 万m³`,
    },
    plain: {
      ok: outPeak <= 4.2 && metrics.earlyDQ <= 3.6,
      status: (outPeak > 4.2 ? "danger" : metrics.earlyDQ > 3.2 || metrics.dqPeak > 3.6 ? "warn" : "safe") as "safe" | "warn" | "danger",
      label: "下游平原与出口承泄",
      valueText: `杭长桥 ${outPeak.toFixed(2)}m · 平原早期 ${metrics.earlyDQ.toFixed(2)}m`,
      detail: `德清大闸峰值 ${metrics.dqPeak.toFixed(2)}m（警戒 3.60m / 出口保证 4.20m）`,
    },
  };

  const overall: SafetyAudit["overall"] = guarCount > 0 || outPeak > 4.2 ? "danger" : warnCount > 0 || rsvOverCount > 0 ? "warn" : "safe";
  const headline = overall === "danger"
    ? `存在 ${guarCount} 处断面超保证${rsvOverCount ? `、${rsvOverCount} 座水库超汛限` : ""}风险（瓶窑峰值 ${py.peak.toFixed(2)}m），需立即调度干预`
    : overall === "warn"
      ? `保证水位可控，仍有 ${warnCount} 处断面超警戒${rsvOverCount ? `、${rsvOverCount} 座水库超汛限` : ""}，建议优化削峰`
      : `全流域控制断面与水库均在安全阈值内（瓶窑峰值 ${py.peak.toFixed(2)}m）`;

  return { overall, headline, guarCount, warnCount, rsvOverCount, items, checks };
}

function applyAiSurrogate(series: Record<NodeKey, NodeSeries>, seed = 42) {
  const rnd = mulberry(seed);
  (Object.keys(series) as NodeKey[]).forEach((k) => {
    const lv = series[k].level, fl = series[k].flow;
    const sm = lv.map((_, i) => {
      const a = lv[Math.max(0, i - 1)], b = lv[i], c = lv[Math.min(lv.length - 1, i + 1)];
      return (a + 2 * b + c) / 4;
    });
    const pk = Math.max(...sm);
    series[k].level = sm.map((v, i) => +(v * 0.965 + (pk > 4 ? 0.05 : 0) + (rnd() - 0.5) * 0.025 + (i > 0 && sm[i - 1] < v ? 0.015 : 0)).toFixed(3));
    series[k].flow = fl.map((v) => +(v * 0.94).toFixed(1));
  });
}

export function runSim(
  scenarioOrId: string | Scenario,
  model: "physical" | "ai",
  params: SimParams,
  rules: DispatchRule[] = [],
): SimResult {
  const sc = typeof scenarioOrId === "string"
    ? (SCENARIOS.find((s) => s.id === scenarioOrId) ?? SCENARIOS[0])
    : scenarioOrId;
  const p = { ...DEFAULT_PARAMS, ...params };
  let scale = 1;
  if (sc.target) {
    // 雨型尺度以“现状常规运行”为参考锁定，保证各方案在同一雨型下可比
    let lo = 0.4, hi = 2.2;
    for (let it = 0; it < 9; it++) {
      const mid = (lo + hi) / 2;
      const r = core(sc, DEFAULT_PARAMS, mid, []);
      if (r.pyPeak < sc.target) lo = mid; else hi = mid;
    }
    scale = (lo + hi) / 2;
  }
  const { series, alerts, metrics } = core(sc, p, scale, rules);
  const baseDefault = core(sc, DEFAULT_PARAMS, scale, []);

  if (model === "ai") {
    applyAiSurrogate(series, 42);
    applyAiSurrogate(baseDefault.series, 43);
    const pk = Math.max(...series.PY.level);
    const bpk = Math.max(...baseDefault.series.PY.level);
    metrics.pyPeak = pk;
    metrics.pyPeakH = series.PY.level.indexOf(pk);
    metrics.yhPeak = Math.max(...series.YH.level);
    metrics.dqPeak = Math.max(...series.DQ.level);
    metrics.inundKm2 = inundArea(pk);
    metrics.depthM = Math.max(0, pk - 5.66) * 0.42 + (pk > 5.66 ? 0.3 : 0);
    baseDefault.metrics.pyPeak = bpk;
    baseDefault.metrics.inundKm2 = inundArea(bpk);
    baseDefault.metrics.depthM = Math.max(0, bpk - 5.66) * 0.42 + (bpk > 5.66 ? 0.3 : 0);
  }

  const basePy = baseDefault.metrics.pyPeak;
  const baseInund = baseDefault.metrics.inundKm2;
  const baseDepth = baseDefault.metrics.depthM;
  metrics.basePyPeak = basePy;
  metrics.baseInundKm2 = baseInund;
  metrics.baseDepthM = baseDepth;
  metrics.peakCutPct = basePy > 0 ? ((basePy - metrics.pyPeak) / basePy) * 100 : 0;
  metrics.depthReduceM = Math.max(0, baseDepth - metrics.depthM);
  metrics.levelDropM = Math.max(0, basePy - metrics.pyPeak);

  baseDefault.metrics.basePyPeak = basePy;
  baseDefault.metrics.baseInundKm2 = baseInund;
  baseDefault.metrics.baseDepthM = baseDepth;
  baseDefault.metrics.peakCutPct = 0;
  baseDefault.metrics.depthReduceM = 0;
  baseDefault.metrics.levelDropM = 0;

  const audit = buildSafetyAudit(series, baseDefault.series, metrics);
  const baseAudit = buildSafetyAudit(baseDefault.series, baseDefault.series, baseDefault.metrics);

  return {
    hours: sc.hours, scenarioId: sc.id, model,
    series, baseSeries: baseDefault.series, alerts,
    metrics, baseMetrics: baseDefault.metrics,
    audit, baseAudit,
    appliedRules: rules.map((r) => ({ ...r })),
    calib: scale,
  };
}

export { RSV_FL };
