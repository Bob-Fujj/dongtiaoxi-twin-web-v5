<template>
  <div class="cat">
    <div class="cat-tbl">
      <table class="tb">
        <thead><tr><th>图层/数据集</th><th>要素</th><th>状态</th></tr></thead>
        <tbody>
          <tr v-for="r in catalog" :key="r[0]"><td>{{ r[0] }}</td><td class="n">{{ r[1] }}</td><td><span class="tag" :class="r[3]">{{ r[2] }}</span></td></tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
<script setup lang="ts">
const catalog: [string, string, string, string][] = [
  ["流域范围（杭长桥以上）", "2311 km²", "业务底图", "green"],
  ["流域河道水系", "978 条 · 2367 km", "已纳管", "green"],
  ["东苕溪干流骨架", "29 段", "已纳管", "green"],
  ["德清重点水系", "6 条", "已纳管", "green"],
  ["重点控制水库", "6 座", "实时监测", "cyan"],
  ["蓄滞洪区（南湖/北湖）", "2 处 · 4463 万m³", "实时监测", "cyan"],
  ["涉及行政区县", "8 个区县", "空间关联", "green"],
  ["流域雨量监测站", "372 站", "实时监测", "cyan"],
  ["长序列日雨量站", "21 站 · 近119日", "历史归档", "green"],
  ["洪水低洼风险分级区", "4 级风险面", "动态推演", "blue"],
  ["流域产汇流水文分区", "51 个子区", "模型关联", "blue"],
];
</script>
<style scoped>
.cat { display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: auto; }
.cat-tbl { flex: 1; min-height: 0; overflow: auto; }
</style>