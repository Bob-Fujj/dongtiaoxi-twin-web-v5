import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import type { DispatchRule, SavedCustomScheme, SimParams, SimResult } from "./types";
import { getSchemeProfile } from "./dispatchSchemes";
import { DEFAULT_PARAMS } from "./scenarios";
import { fmt } from "./geo";

export interface OrderDocOptions {
  scenarioName: string;
  scenarioDesc: string;
  schemes: Record<string, SimResult>;
  chosen: string;
  orderNo: number;
  model: string;
  activeResult?: SimResult;
  params?: SimParams;
  dispatchRules?: DispatchRule[];
  schemeName?: string;
  savedCustomSchemes?: SavedCustomScheme[];
  meta?: { operator?: string; reviewer?: string; issuer?: string; remark?: string };
}

export interface OrderDocModel {
  fileName: string;
  orderNoText: string;
  title: string;
  issuerOrg: string;
  dateStr: string;
  schemeTitle: string;
  overviewParagraphs: string[];
  compareTableHead: string[];
  compareTableRows: { cells: string[]; chosen: boolean }[];
  compareConclusion: string;
  effectItems: string[];
  instructionHead: string[];
  instructionRows: { cells: string[]; highlight?: boolean }[];
  executionItems: string[];
  operator: string;
  reviewer: string;
  issuer: string;
}

export function buildOrderDocModel(opts: OrderDocOptions): OrderDocModel {
  const { schemes, chosen } = opts;
  const cur = opts.activeResult ?? schemes[chosen] ?? schemes.OPT ?? schemes.RULE ?? Object.values(schemes)[0];
  const m = cur?.metrics ?? {
    pyPeak: 0,
    pyPeakH: 0,
    yhPeak: 0,
    dqPeak: 0,
    basePyPeak: 0,
    peakCutPct: 0,
    inundKm2: 0,
    baseInundKm2: 0,
    depthM: 0,
    baseDepthM: 0,
    depthReduceM: 0,
    levelDropM: 0,
    bhVolWm3: 0,
    nhVolWm3: 0,
    rsvMax: { QS: 0, STZ: 0, SL: 0, DHK: 0 },
    earlyDQ: 0,
  };
  const orderNoText = `东苕溪调〔2026〕${String(opts.orderNo).padStart(3, "0")}号`;
  const fileName = `${orderNoText.replace(/〔|〕/g, "-")}_防洪调度令.docx`;
  const today = new Date();
  const dateStr = `${today.getFullYear()}年${today.getMonth() + 1}月${today.getDate()}日`;
  const savedList = opts.savedCustomSchemes ?? [];
  const schemeTitle = opts.schemeName || getSchemeProfile(chosen, savedList).title;

  const compareTableRows = Object.keys(schemes).map((k) => {
    const s = schemes[k].metrics;
    const outFlow = Math.max(...(schemes[k].series.OUT?.flow ?? [0]));
    const prof = getSchemeProfile(k, savedList);
    const isChosen = k === chosen || (k === "RULE" && chosen === "BASE");
    return {
      chosen: isChosen,
      cells: [
        prof.title,
        fmt(s.pyPeak),
        `${fmt(s.peakCutPct, 1)}%`,
        fmt(outFlow, 0),
        fmt(s.inundKm2, 1),
        fmt(s.rsvMax.QS),
        isChosen ? "★ 采纳" : "比选",
      ],
    };
  });

  const params = opts.params ?? { ...DEFAULT_PARAMS };
  const rules = (opts.dispatchRules ?? cur?.appliedRules ?? []).filter((r) => r.enabled !== false);

  const customInstructionRows = rules.map((r) => ({
    highlight: true,
    cells: [
      r.assetName,
      r.note.replace(new RegExp(`^${r.assetName}\\s*`), ""),
      `T+${r.startHour}h ~ T+${r.endHour}h`,
      "自定义指令",
    ],
  }));

  const defaultInstructionRows = [
    {
      cells: [
        "青山水库",
        params.preRelease > 0
          ? `预泄 ${fmt(params.preRelease, 0)} m³/s，起调预降 ${fmt(params.initDrop, 1)} m`
          : "按汛限水位常规控泄",
        `最高库水位 ${fmt(m.rsvMax.QS)} m`,
        "南苕溪",
      ],
    },
    {
      cells: ["水涛庄水库", "按规程控泄错峰", `最高库水位 ${fmt(m.rsvMax.STZ)} m`, "中苕溪"],
    },
    {
      cells: ["四岭水库", "按规程控泄错峰", `最高库水位 ${fmt(m.rsvMax.SL)} m`, "北苕溪"],
    },
    {
      cells: [
        "南湖分洪闸",
        `余杭站超 ${fmt(params.nhTrigger)} m 启闸分洪`,
        `蓄洪 ${fmt(m.nhVolWm3, 0)} / 2413 万m³`,
        "上滞洪区",
      ],
    },
    {
      cells: [
        "北湖分洪闸",
        `瓶窑站超 ${fmt(params.bhTrigger)} m 启 6 孔分洪`,
        `蓄洪 ${fmt(m.bhVolWm3, 0)} / 2050 万m³`,
        "中滞洪区",
      ],
    },
    {
      cells: [
        "德清大闸",
        `按 ${(params.dqGate * 100).toFixed(0)}% 开度下泄`,
        `闸上峰值 ${fmt(m.dqPeak)} m（保证 4.50 m）`,
        "洪峰期全程",
      ],
    },
    {
      cells: [
        "西险大塘",
        m.pyPeak > 5.66 ? "“百米一人”巡塘查险" : "正常巡护监测",
        "背水坡渗漏点即时处置",
        m.pyPeak > 5.66 ? "超警戒全程" : "常规巡护",
      ],
    },
  ];

  return {
    fileName,
    orderNoText,
    title: "东苕溪流域防洪调度令",
    issuerOrg: `东苕溪流域大模型（${opts.model === "ai" ? "AI" : "机理耦合"}模型校核）`,
    dateStr,
    schemeTitle,
    overviewParagraphs: [
      `降雨情景：${opts.scenarioName}。${opts.scenarioDesc}`,
      `演进校核：调令基准下瓶窑洪峰水位 ${fmt(m.basePyPeak)} m；执行「${schemeTitle}」后，瓶窑站洪峰水位 ${fmt(m.pyPeak)} m（预计峰现时刻 T+${m.pyPeakH}h），余杭站峰值 ${fmt(m.yhPeak)} m，德清大闸闸上峰值 ${fmt(m.dqPeak)} m。`,
    ],
    compareTableHead: ["调度方案", "瓶窑峰(m)", "削峰率", "出口峰(m³/s)", "漫滩(km²)", "青山峰(m)", "状态"],
    compareTableRows,
    compareConclusion: `比选结论：综合干流削峰、淹没减损、水库安全与滞洪代价评估，本轮决定采纳「${schemeTitle}」。`,
    effectItems: [
      `1. 干流削峰效果：瓶窑断面洪峰水位由 ${fmt(m.basePyPeak)} m 降至 ${fmt(m.pyPeak)} m，降幅 ${fmt(m.levelDropM)} m，削峰率 ${fmt(m.peakCutPct, 1)}%。`,
      `2. 淹没面积控制：流域漫滩淹没面积由 ${fmt(m.baseInundKm2, 1)} km² 控制至 ${fmt(m.inundKm2, 1)} km²，减少 ${fmt(Math.max(0, m.baseInundKm2 - m.inundKm2), 1)} km²。`,
      `3. 淹没水深减缓：平原淹没水深由 ${fmt(m.baseDepthM)} m 降至 ${fmt(m.depthM)} m，减少 ${fmt(m.depthReduceM)} m。`,
      `4. 蓄滞洪区运用：北湖滞洪区累计蓄洪 ${fmt(m.bhVolWm3, 0)} 万m³（设计容积 2050 万m³），南湖滞洪区累计蓄洪 ${fmt(m.nhVolWm3, 0)} 万m³（设计容积 2413 万m³）。`,
    ],
    instructionHead: ["工程节点", "调度指令", "执行时段 / 控制指标", "备注"],
    instructionRows: [...customInstructionRows, ...defaultInstructionRows],
    executionItems: [
      "1. 各工程管理单位严格按照本调度令时段与控制指标执行，逐小时报送实测水位、下泄流量及闸门开度；",
      "2. 启用南北湖滞洪区前须完成沿线预警发布与人员安全清场确认；",
      `3. 值班补充说明：${opts.meta?.remark?.trim() || "遇强降雨中心偏移或实测水位异常抬升，立即报告并滚动重算。"}`,
    ],
    operator: opts.meta?.operator?.trim() || "____________",
    reviewer: opts.meta?.reviewer?.trim() || "____________",
    issuer: opts.meta?.issuer?.trim() || "____________",
  };
}

const B = { style: BorderStyle.SINGLE, size: 4, color: "666666" };
const borders = { top: B, bottom: B, left: B, right: B };

function cell(text: string, bold = false, shaded = false): TableCell {
  return new TableCell({
    borders,
    shading: shaded ? { type: ShadingType.CLEAR, fill: "F0F4F8", color: "auto" } : undefined,
    margins: { top: 70, bottom: 70, left: 95, right: 95 },
    children: [
      new Paragraph({
        children: [new TextRun({ text, bold, size: 20, font: "宋体", color: "1A1A1A" })],
      }),
    ],
  });
}

function row(cells: string[], bold = false, shaded = false): TableRow {
  return new TableRow({ children: cells.map((c) => cell(c, bold, shaded)) });
}

function h(text: string): Paragraph {
  return new Paragraph({
    spacing: { before: 240, after: 110 },
    children: [new TextRun({ text, bold: true, size: 25, font: "黑体", color: "111111" })],
  });
}

function p(text: string, bold = false): Paragraph {
  return new Paragraph({
    spacing: { after: 90, line: 340 },
    children: [new TextRun({ text, size: 22, font: "仿宋", bold, color: "1A1A1A" })],
  });
}

export async function generateOrderDocx(opts: OrderDocOptions): Promise<string> {
  const model = buildOrderDocModel(opts);
  const signLine = `值班调度员：${model.operator}      技术审核：${model.reviewer}      防汛签发：${model.issuer}`;

  const doc = new Document({
    sections: [
      {
        properties: {},
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 100 },
            children: [
              new TextRun({
                text: model.title,
                bold: true,
                size: 44,
                font: "黑体",
                color: "C41E1E",
              }),
            ],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 200 },
            border: {
              bottom: { style: BorderStyle.DOUBLE, size: 12, color: "C41E1E", space: 8 },
            },
            children: [
              new TextRun({
                text: model.orderNoText,
                size: 24,
                font: "仿宋",
                color: "333333",
              }),
            ],
          }),
          p(`签发单位：${model.issuerOrg}`),
          p(`签发日期：${model.dateStr}`),

          h("一、汛情与情景概述"),
          ...model.overviewParagraphs.map((line) => p(line)),

          h("二、调度方案比选总结"),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              row(model.compareTableHead, true, true),
              ...model.compareTableRows.map((r) => row(r.cells, r.chosen, r.chosen)),
            ],
          }),
          p(model.compareConclusion, true),

          h("三、量化调度成效"),
          ...model.effectItems.map((line) => p(line)),

          h("四、分工程调度指令表"),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              row(model.instructionHead, true, true),
              ...model.instructionRows.map((r) => row(r.cells, Boolean(r.highlight), Boolean(r.highlight))),
            ],
          }),

          h("五、执行要求"),
          ...model.executionItems.map((line) => p(line)),

          new Paragraph({
            spacing: { before: 360 },
            children: [new TextRun({ text: signLine, size: 22, font: "仿宋", color: "1A1A1A" })],
          }),
          new Paragraph({
            spacing: { before: 140 },
            alignment: AlignmentType.RIGHT,
            children: [new TextRun({ text: `东苕溪流域防汛指挥中心  ${model.dateStr}`, size: 22, font: "仿宋", color: "1A1A1A" })],
          }),
        ],
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = model.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return model.fileName;
}
