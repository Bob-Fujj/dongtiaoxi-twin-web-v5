<template>
  <div class="grf">
    <div class="graph" ref="graphEl"></div>
    <div class="detail">
      <template v-if="sel">
        <div class="nd-h"><b>{{ sel.name }}</b><span class="tag cyan">{{ CATS[sel.category].name }}</span></div>
        <div class="or" v-for="(r, i) in sel.info" :key="i"><span>{{ r[0] }}</span><b>{{ r[1] }}</b></div>
        <div class="lab" style="margin:8px 0 4px">关联关系</div>
        <div class="lk-list">
          <div v-for="(l, i) in selLinks" :key="i" class="lk">{{ l }}</div>
        </div>
      </template>
      <div v-else class="empty">点击图谱节点查看属性与关联。<br>拖拽节点 / 滚轮缩放 / 漫游。</div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, onUnmounted, ref } from "vue";
import { echarts, HUES } from "../lib/chartTheme";
import { D } from "../lib/data";

const graphEl = ref<HTMLElement>();
const CATS = [
  { name: "流域" }, { name: "河流" }, { name: "水库" }, { name: "滞洪区" },
  { name: "断面" }, { name: "区县" }, { name: "事件" }, { name: "工程" },
];
interface GNode { name: string; category: number; symbolSize: number; info: [string, string][] }
const nodes: GNode[] = [
  { name: "东苕溪流域", category: 0, symbolSize: 46, info: [["面积", "2311.3 km²"], ["高程", "-1.5~1470.6 m"], ["干流", "165 km · 落差524 m"], ["出口", "导流港→杭长桥→太湖"]] },
  { name: "太湖", category: 0, symbolSize: 22, info: [["角色", "承泄区"], ["关系", "枯水期可倒灌瓶窑以上"]] },
  { name: "南苕溪", category: 1, symbolSize: 28, info: [["上游水库", "青山水库"], ["流经", "临安→余杭→瓶窑"]] },
  { name: "中苕溪", category: 1, symbolSize: 26, info: [["上游水库", "水涛庄水库"], ["站", "长乐站"]] },
  { name: "北苕溪", category: 1, symbolSize: 26, info: [["上游水库", "四岭水库"], ["站", "潘板站"], ["源自", "径山"]] },
  { name: "东苕溪干流", category: 1, symbolSize: 32, info: [["汇流", "三苕溪于瓶窑"], ["右岸", "西险大塘"]] },
  { name: "余英溪", category: 1, symbolSize: 18, info: [["所在", "德清命名水系"]] },
  { name: "湘溪", category: 1, symbolSize: 18, info: [["工程", "湘溪闸"]] },
  { name: "阜溪", category: 1, symbolSize: 18, info: [["所在", "德清"]] },
  { name: "余杭塘河", category: 1, symbolSize: 20, info: [["连通", "南湖→杭州运河"], ["历史", "1963年南湖缺口入杭"]] },
  { name: "青山水库", category: 2, symbolSize: 28, info: [["水面", "13.75 km²"], ["汛限", "26.5 m（近似）"], ["库容", "21300 万m³"], ["2026", "超汛限+7.12m"]] },
  { name: "水涛庄水库", category: 2, symbolSize: 22, info: [["水面", "1.18 km²"], ["2026", "超汛限+6.64m"]] },
  { name: "四岭水库", category: 2, symbolSize: 22, info: [["水面", "1.03 km²"], ["汛限", "57.0 m（近似）"], ["2026", "超汛限+9.75m"]] },
  { name: "里畈水库", category: 2, symbolSize: 18, info: [["水面", "0.77 km²"]] },
  { name: "对河口水库", category: 2, symbolSize: 22, info: [["水面", "6.99 km²"]] },
  { name: "老虎滩水库", category: 2, symbolSize: 22, info: [["水面", "6.49 km²"], ["别名", "老虎潭"]] },
  { name: "南湖滞洪区", category: 3, symbolSize: 28, info: [["面积", "4.96 km²"], ["库容", "2413 万m³"], ["位置", "余杭街道西南·中泰以北"], ["创置", "东汉173年"], ["角色", "上滞"]] },
  { name: "北湖滞洪区", category: 3, symbolSize: 28, info: [["面积", "5.3 km²"], ["库容", "2050 万m³"], ["位置", "瓶窑张堰村·三苕溪三角"], ["闸", "6孔·525 m³/s"], ["角色", "中滞·北湖草荡"]] },
  { name: "非常滞洪区群", category: 3, symbolSize: 22, info: [["成员", "七里·永建·潘板·张堰·澄清"], ["库容", "2.455 亿m³"], ["运用", "破堤·省级批准"]] },
  { name: "瓶窑", category: 4, symbolSize: 28, info: [["警戒", "5.66 m"], ["保证", "6.66 m"], ["1999", "7.34 m"], ["2026", "7.69 m 破纪录"]] },
  { name: "余杭", category: 4, symbolSize: 24, info: [["警戒", "5.8 m（近似）"], ["位置", "南苕溪·余杭街道"]] },
  { name: "德清大闸", category: 4, symbolSize: 26, info: [["警戒", "3.6 m（近似）"], ["作用", "东泄入太湖/平原"]] },
  { name: "长乐站", category: 4, symbolSize: 16, info: [["河流", "中苕溪"]] },
  { name: "潘板站", category: 4, symbolSize: 16, info: [["河流", "北苕溪"]] },
  { name: "杭长桥", category: 4, symbolSize: 24, info: [["角色", "范围出口断面 · 导流港与老龙溪港汇合（1958-1993汇口）"], ["状态", "概化定位 · 待权威坐标/特征水位"], ["口径", "杭长桥以上公开集水 2267 km²"]] },
  ...["临安区", "余杭区", "德清县", "富阳区", "吴兴区", "南浔区", "长兴县", "安吉县"].map((n) => ({ name: n, category: 5, symbolSize: 17, info: [["关系", "流域边界相交"]] as [string, string][] })),
  { name: "1999·6·30", category: 6, symbolSize: 24, info: [["洪峰", "瓶窑7.34m"], ["调度", "南湖+北湖全启用·德清东泄"], ["受灾", "余杭43.7万人"]] },
  { name: "2013·菲特", category: 6, symbolSize: 22, info: [["调度", "北湖两路分洪"]] },
  { name: "2019·利奇马", category: 6, symbolSize: 22, info: [["调度", "三库预泄+北湖适时"]] },
  { name: "2021·烟花", category: 6, symbolSize: 22, info: [["特点", "慢速双峰"]] },
  { name: "2026·8 白海豚", category: 6, symbolSize: 26, info: [["编号", "苕溪2026年第1号洪水"], ["雨量", "206.7mm"], ["洪峰", "7.69m"], ["调度", "北湖6孔525m³/s"]] },
  { name: "西险大塘", category: 7, symbolSize: 26, info: [["位置", "东苕溪右岸"], ["角色", "杭嘉湖平原最后屏障"], ["巡查", "百米一人"]] },
  { name: "北湖分洪闸", category: 7, symbolSize: 22, info: [["孔数", "6"], ["能力", "525 m³/s（改造后）"], ["原", "315 m³/s"]] },
  { name: "南湖分洪闸", category: 7, symbolSize: 20, info: [["附属", "石门涵·燕子窝涵·老滚坝"]] },
  { name: "庄村分洪闸", category: 7, symbolSize: 18, info: [["新建", "2011年莫拉克后台风"]] },
  { name: "导流港", category: 7, symbolSize: 20, info: [["工程", "1959年东苕溪导流"], ["路径", "虎墩山→横山→鲍山→杭长桥"]] },
];
const links: [string, string, string][] = [
  ["东苕溪流域", "南苕溪", "包含"], ["东苕溪流域", "中苕溪", "包含"], ["东苕溪流域", "北苕溪", "包含"], ["东苕溪流域", "东苕溪干流", "包含"],
  ["青山水库", "南苕溪", "调节"], ["水涛庄水库", "中苕溪", "调节"], ["四岭水库", "北苕溪", "调节"],
  ["南苕溪", "东苕溪干流", "汇流·瓶窑"], ["中苕溪", "东苕溪干流", "汇流·瓶窑"], ["北苕溪", "东苕溪干流", "汇流·瓶窑"],
  ["南苕溪", "余杭", "流经"], ["东苕溪干流", "瓶窑", "流经"], ["东苕溪干流", "德清大闸", "流经"],
  ["德清大闸", "导流港", "下泄"], ["导流港", "太湖", "入湖"], ["东苕溪干流", "杭长桥", "流经"], ["杭长桥", "太湖", "入湖"],
  ["余英溪", "东苕溪干流", "汇入"], ["湘溪", "东苕溪干流", "汇入"], ["阜溪", "东苕溪干流", "汇入"],
  ["余杭塘河", "南湖滞洪区", "连通"], ["南湖分洪闸", "南湖滞洪区", "控制"], ["北湖分洪闸", "北湖滞洪区", "控制"], ["庄村分洪闸", "北湖滞洪区", "控制"],
  ["西险大塘", "东苕溪干流", "右岸堤防"], ["南湖滞洪区", "余杭", "保护"], ["北湖滞洪区", "瓶窑", "保护"], ["非常滞洪区群", "东苕溪干流", "破堤分洪"],
  ["中苕溪", "长乐站", "测站"], ["北苕溪", "潘板站", "测站"],
  ["1999·6·30", "南湖滞洪区", "启用"], ["1999·6·30", "北湖滞洪区", "启用"], ["1999·6·30", "德清大闸", "东泄"], ["1999·6·30", "瓶窑", "洪峰7.34"],
  ["2013·菲特", "北湖滞洪区", "两路分洪"], ["2019·利奇马", "青山水库", "预泄"], ["2021·烟花", "北湖滞洪区", "分洪"],
  ["2026·8 白海豚", "北湖分洪闸", "6孔全开"], ["2026·8 白海豚", "瓶窑", "洪峰7.69"], ["2026·8 白海豚", "青山水库", "拦蓄"], ["2026·8 白海豚", "水涛庄水库", "拦蓄"], ["2026·8 白海豚", "四岭水库", "拦蓄"],
  ...["临安区", "余杭区", "德清县", "富阳区", "吴兴区", "南浔区", "长兴县", "安吉县"].map((n) => [n, "东苕溪流域", "相交"] as [string, string, string]),
];
const sel = ref<GNode | null>(null);
const selLinks = computed(() => {
  if (!sel.value) return [];
  return links.filter((l) => l[0] === sel.value!.name || l[1] === sel.value!.name)
    .map((l) => (l[0] === sel.value!.name ? `→ ${l[1]} · ${l[2]}` : `← ${l[0]} · ${l[2]}`));
});
let chart: echarts.ECharts | null = null;
let ro: ResizeObserver | null = null;
onMounted(async () => {
  const rsv = await D.reservoirs();
  rsv.features.forEach((f: any) => {
    const n = nodes.find((x) => x.name === f.properties.name);
    if (n) n.info.push(["实测水面", `${f.properties.area_km2} km²`]);
  });
  chart = echarts.init(graphEl.value!, "twin");
  chart.setOption({
    tooltip: { formatter: (p: any) => (p.dataType === "node" ? `${p.name}<br>${CATS[p.data.category].name}` : p.data.rel ?? "") },
    legend: { data: CATS.map((c) => c.name), top: 0, right: 0, textStyle: { fontSize: 10, color: "#8fb0bd" } },
    series: [{
      type: "graph", layout: "force", roam: true, draggable: true,
      categories: CATS.map((c, i) => ({ name: c.name, itemStyle: { color: HUES[i] } })),
      data: nodes.map((n) => ({ ...n, label: { show: n.symbolSize >= 20, fontSize: 10, color: "#eaf6f9" }, itemStyle: { borderColor: "#04121d", borderWidth: 1, shadowBlur: 12, shadowColor: HUES[n.category] + "88" } })),
      links: links.map((l) => ({ source: l[0], target: l[1], rel: l[2], lineStyle: { color: "#1d6b80", opacity: 0.5, curveness: 0.12, width: 1 } })),
      force: { repulsion: 260, edgeLength: [50, 110], gravity: 0.12, friction: 0.2 },
      emphasis: { focus: "adjacency", lineStyle: { width: 2.4, opacity: 0.9 } },
      lineStyle: { color: "#1d6b80" },
    }],
  });
  chart.on("click", (p: any) => { if (p.dataType === "node") sel.value = nodes.find((n) => n.name === p.name) ?? null; });
  ro = new ResizeObserver(() => chart?.resize());
  ro.observe(graphEl.value!);
});
onActivated(() => nextTick(() => chart?.resize()));
onUnmounted(() => { ro?.disconnect(); chart?.dispose(); });
</script>
<style scoped>
.grf { display: grid; grid-template-columns: 1fr 218px; gap: 10px; height: 100%; min-height: 0; }
.graph { min-height: 0; min-width: 0; }
.detail { border-left: 1px dashed rgba(18, 69, 90, 0.6); padding-left: 10px; overflow: auto; }
.nd-h { display: flex; gap: 8px; align-items: center; font-size: 14px; margin-bottom: 6px; }
.or { display: flex; justify-content: space-between; gap: 10px; font-size: 12px; color: var(--mut2); padding: 3px 0; border-bottom: 1px dashed rgba(18, 69, 90, 0.5); }
.or b { color: var(--ink); text-align: right; }
.lk { font-size: 11.5px; color: var(--mut); padding: 2px 0; }
.empty { color: var(--mut2); font-size: 12px; line-height: 1.8; }
</style>