# 东苕溪流域数字孪生平台 · web-v3（端口 5181）

东苕溪流域防洪调度的数字孪生前端，界面标题 **V5.0 · 多智能体空间协同工作台**。
本目录是**流程导向**版本：把防洪业务组织成「气象预报 → 洪水预警 → 调度推演 → 调令发布」四步工作台，配常驻调度控制台。

与主线 `web-v2`（端口 5180）的区别：**本版不接入外部真实水文模型服务**，全部数值来自浏览器内的本地水文引擎；`vite.config.ts` 里只有大模型代理，没有模型代理。

- 技术栈：Vue 3.5 + TypeScript 5.6 + Vite 5 + Pinia + Vue Router（hash 模式）
- 可视化：MapLibre GL（流域孪生地图）+ ECharts 5（过程线/雨型）+ Three.js 0.169（南湖北湖三维枢纽）
- 智能体：默认本地规则引擎（完全离线可用），可选 OpenAI 兼容大模型工具调用
- 形态：**1920×1080 固定画幅大屏**，`App.vue` 用 ResizeObserver 做整体等比缩放，不是响应式网页

---

## 快速开始

```bash
npm install
npm run dev            # http://localhost:5181
```

如遇 npm 缓存目录权限报错，改用 `npm install --cache /tmp/npm-cache`。

```bash
npm run build          # vue-tsc 类型检查 + vite 构建
npm run preview        # 本地预览（5181，保留 /api/llm 代理）
```

### 路由

| 路径 | 页面 | 说明 |
| --- | --- | --- |
| `/#/` | `views/Cockpit.vue` | 驾驶舱：左气象+重点工程、中孪生地图、右洪水预报+洪涝预警 |
| `/#/workspace` | `views/DispatchWorkspace.vue` | 四步调度工作台（本版主界面） |
| `/#/agent` | — | 重定向到 `/workspace` |
| `/#/cockpit` | — | 重定向到 `/` |

### 配置

| 文件 | 用途 | 是否入库 |
| --- | --- | --- |
| `public/llm-config.json` | 大模型 provider / baseUrl / key / model；key 非空时**优先于**界面 ⚙ 设置 | ❌ 已 gitignore |
| `public/llm-config.example.json` | 上述文件的模板 | ✅ |

接入大模型：`cp public/llm-config.example.json public/llm-config.json` 后填入你自己的 key。
不配 key 也能完整使用——默认 provider 是 `local`（本地规则引擎）。

---

## 四步工作流

`views/DispatchWorkspace.vue` 左侧步骤栏 + 中间舞台 + 右侧 410 px 常驻控制台：

| 步骤 | 组件 | 内容 |
| --- | --- | --- |
| ① 气象预报 | `workspace/StepMeteo.vue` | 气象地图（雨场动画、风暴中心、台风路径）+ 情景列表 + **自定义暴雨构建表单**（历时 6–120 h、山区/平原雨量、单/双峰） |
| ② 洪水预警 | `workspace/StepWarning.vue` | 孪生地图 + 机理/AI 切换 + 时间轴回放 + "全流域现状风险体检单"（超保证断面 / 超警戒断面 / 超汛限水库 / 基线预估淹没） |
| ③ 调度推演 | `workspace/StepDispatch.vue` | 三个子页：方案比选（BASE/A/B/C）、**自定义调度规则**（资产+动作+幅度+时间窗）、孪生三维（地图 / 三维枢纽 / 闸门动画） |
| ④ 调令发布 | `workspace/StepOrder.vue` | 《东苕溪流域防洪调度令》预览（效果对比表 + 分资产指令表）+ 值班/审核/签发签署 + 导出 Word |

步骤状态在 `stores/workflow.ts`（`WORKFLOW_STEPS`、`step`、`dispatchSubTab`、`spatialAnchor`），四个步骤组件用 `<KeepAlive :max="4">` 缓存。

## 核心引擎

`lib/sim.ts`（约 450 行）为纯前端水文引擎，无外部依赖、无服务端：

- SCS 曲线数产流：`S = 25400/CN − 254`，初损 `Ia = 0.2S`；四分区 CN 76/76/76/84、面积 320/210/260/420 km²
- Nash 型单位线（山区 `n=2.5,k=2.2`；平原 `n=2.6,k=4.5`）+ 离散卷积汇流
- 马斯京根演进三处：南苕溪→余杭 `K=2.0,x=0.25`；干流→德清交界 `K=2.8,x=0.22`；→德清大闸 `K=5,x=0.2`
- 水库调洪：水量平衡 + 溢洪道 `14·Δz^1.5` + 闸门能力上限（青山 300 / 水涛庄 120 / 四岭 150 / 对河口 160 m³/s）+ 生态流量
- 滞洪区运用：南湖 2413 万 m³、北湖 2050 万 m³，0.6 m 迟滞防止反复启停
- Z–Q 幂函数换算水位（瓶窑 `z = 1.92 + 0.0658·q^0.7` 等 11 处站点曲线）
- 水位-面积曲线推淹没范围（4/6/8/10 m → 190.7/283.9/336.4/367.6 km²）
- 历史情景做 9 次二分标定雨量缩放以复现历史洪峰
- `buildSafetyAudit()` 生成"四道防线"体检单（10 断面 + 4 水库，severity 分 `guar/warn/safe`）

情景 9 个（`lib/scenarios.ts`）：5 场历史洪水（2026 白海豚 / 1999 梅雨 / 2013 菲特 / 2019 利奇马 / 2021 烟花）+ 实时 + 3 场设计暴雨；`createCustomScenario()` 支持用户自建（最多并存 8 个）。

## 智能体

默认走 `lib/agentEngine.ts` 的离线规则路由（约 12 类中文意图分支，含站点模糊纠正 `fuzzyStation()`、自定义雨量解析 `tryParseCustomRain()`、调度规则解析 `tryParseDispatchRule()`、时间窗解析 `parseTimeWindow()`），**不联网即可完整演示**。

选择 provider 后走 `lib/llm.ts`：11 个工具 schema（9 个基础 + 工作台区独有的 `set_workflow_step`、`propose_scheme`），最多 4 轮工具往返，温度 0.25，工具执行直接调 `runSim()` 真算，系统提示里注入实时状态并明确禁止编造数字。请求经 `vite.config.ts` 的 `/api/llm/chat/completions` 同源代理（含 SSRF 防护：仅允许 https 或本机 http；请求体上限 2 MiB）。LLM 不可达时平滑回退本地引擎并提示。

对话支持 HITL（人工确认）提案、空间锚点（地图选中站点作为上下文）与思考链/轨迹折叠展示。

## 领域参数

- 控制断面 10 个（`lib/sim.ts:20-31`，5 个权威）：瓶窑 **5.66 / 6.66**、余杭 7.16/8.66、德清大闸 3.60/4.50、长乐 7.00/8.00、潘板 8.00/9.00（预警/保证水位，m）
- 水库 4 座起调：青山（汛限 25.0）、水涛庄（141.17）、四岭（72.21）、对河口（50.2）
- 分洪：南湖 4.96 km²/2413 万 m³、北湖 5.3 km²/2050 万 m³；北湖 6 孔 525 m³/s、南湖石门涵 180 m³/s
- 方案：BASE 基准 / A 预泄腾库 / B 提前分洪 / C 联合优化
- 流域：面积 2311.3 km²（杭长桥以上 2267 km²）、干流 165 km、978 片水面 / 2367 km 水系 / 317 条中心线、372 个雨量站、8 个区县、CGCS2000 EPSG:4549 ↔ WGS84

## 数据

`public/data/` 共 21 个静态文件、6.2 MB，全部经 `lib/data.ts` 的记忆化加载器读取，**没有后端服务**：
底图矢量（流域/区县/水库/水系/滞洪区/淹没分级）、站点（399 个要素：372 雨量 + 14 闸 + 9 水文 + 4 水库）、DEM 栅格与网格、3 张快照（`realtime.json` 2026-11-20、`water_now.json` 2026-11-14、`rain_now.json`）。

## 必须知道的模拟边界

演示或答辩前请如实说明：

1. **"AI 深度学习代理模型"是确定性伪随机**：`applyAiSurrogate()` 只做 `[1,2,1]/4` 平滑 + 系数缩放 + `mulberry(seed)` 噪声，没有训练模型、没有推理服务。
2. **2026 年"白海豚"台风是虚构情景**，QPF 场与风暴中心路径均为参数化曲线；`MetMapModule` 的雨强栅格由 `mulberry()` 噪声生成，不是数值预报或雷达反演。
3. **水文模型是集总式的**：4 个子汇水区、3 段演进、经验 Z–Q 曲线，并对历史情景反标定雨量，不是分布式水文模拟。
4. **"实时"数据是静态快照**，顶部时钟只是本地时间。
5. `CatalogModule.vue` 写的"51 个子区"是数据目录描述，与引擎实际 4 分区不一致。
6. 本项目为教学/科研原型，**不作为实际防洪调度决策依据**。

## 已知问题

1. 大量遗留未挂载：`views/AgentWorkspace.vue`（旧六步工作台）**没有进路由**，连带 `pages/` 全部 6 个页面与 `stores/workspace.ts` 均不可达；`views/AgentStudio.vue`、`components/ModuleShell.vue` 亦为孤儿，进而 `modules/registry.ts` 的 24 条面板元数据、`GenUiDock`/`AgentSwarmBar`/`BasinBriefWidget` 整套生成式 UI、`AnimatedNumber`/`Sparkline` 都不执行。79 个源文件中约 31 个当前不在可达图上。
2. `modules/` 有 25 个面板但 `registry.ts` 只登记 24 个（缺 `FloodCompareModule`）。
3. `components/AgentConfig.vue:23` 的帮助文案仍写着 `web-v2/public/llm-config.json` 的旧路径。
4. 瓶窑阈值 5.66/6.66 以字面量散落在至少 5 处，改动需全局同步。
5. 模块级单例（播放 `timer`、`schemeCache`、`warmed` 等）不随 store 重置，125 ms 定时器贯穿页面生命周期。
6. 大屏固定画幅，非窄屏适配。

## 数据与许可

底图与站点数据来自甲方交付的《东苕溪流域数字底座底图数据包（2026-11-18）》、浙江省 30 m DEM、OSM 概化水系及浙江水利厅水雨情公开数据（快照），`meta.json.sources` 记录了出处。**对外公开前请确认再分发许可**，或改为仅传源码。
地图"影像/矢量"底图会在运行时访问高德与 CARTO 瓦片，公开演示需注意服务条款与归属标注；晕渲/地形模式使用本地栅格，可离线。
