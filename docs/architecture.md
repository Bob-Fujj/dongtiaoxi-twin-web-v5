# 架构说明（web-v3 / 端口 5181）

## 分层

```
App.vue              1920×1080 固定画幅 + ResizeObserver 等比缩放；顶部状态栏；两个视图 keep-alive
├── views/
│   ├── Cockpit.vue            路线 /        三栏驾驶舱（396px | 1fr | 440px）
│   └── DispatchWorkspace.vue  路线 /workspace   四步工作台（步骤栏 | 舞台 | 410px 控制台）
│       └── workspace/         StepMeteo / StepWarning / StepDispatch / StepOrder（KeepAlive max=4）
├── modules/         25 个业务面板（自包含卡片）
├── components/      MapCanvas / MsgView / AgentChat / AgentConfig / DataDrawer / GateSchematic / PlaybackBar / HydroChart / PanelBox / AgentDock
├── stores/          Pinia 7 个：sim（引擎）/ workflow（步骤）/ agent（对话+动作总线）/ app / met / studio（惰性）/ workspace（不可达）
└── lib/             领域逻辑（无 UI）12 个
public/data/         21 个静态数据文件（6.2 MB），无后端
vite.config.ts       llmProxyPlugin：仅 /api/llm/chat/completions 一条代理（dev + preview）
```

## 引擎与状态流

`lib/sim.ts::runSim(scenarioOrId, model, params, rules)` 是唯一计算入口，返回 `SimResult`（16 节点序列 + `SimMetrics` 16 项 + 预警数组 + `calib` 标定信息）。产流-汇流-演进-调洪-换算的算法细节见 README。

`stores/sim.ts` 持有 `result` 并对外暴露 getter：`stage`（归一化淹没进度）、`activeAlerts`（截至当前时刻）、`safetyAudit` / `baseSafetyAudit`（现状 vs 基线体检单）、`isBaselineOnly`、`schemes()`（按 `情景|模型|历时` 记忆化，一次算完 BASE/A/B/C）。播放为 125 ms 定时推进 `hour += speed×0.125`，`document.hidden` 时跳过。

自定义调度规则 `DispatchRule`（资产 + 动作 + 幅度 + 时间窗）由 `addDispatchRule()` 加入并按资产+动作+时间窗去重（重复添加即替换），随后作为 `runSim` 的第 4 个参数参与计算——这是本版相对其它版本最重要的可交互性。

## 智能体：三态回退

```
用户输入 → agent.send()
  ① lib/agentEngine.interpret()   本地规则命中 → 直接产出 Block[] + actions[]
  ② lib/llm.llmRun()              provider≠local 且有 key → OpenAI 兼容工具调用（≤4 轮）
  ③ 异常                           toast 提示并平滑切回本地引擎
```

工具执行与规则引擎共用 `agent.exec(action, surface)` 这条字符串总线（前缀 `sim: | met: | nav: | ws: | order: | ask:`），所以两条通道产生的效果完全一致、可单测。`surface` 区分驾驶舱与工作台，决定可用工具集与页面跳转行为。

配置读取顺序：localStorage（`dtx-agent-cfg`、`dtx-agent-provider`）→ 若 `public/llm-config.json` 的 `key` 非空则覆盖，界面排障时先查这个文件。

HITL：`lib/types.ts` 的 `HitlProposal` + `MsgView.vue` 的 `hitl` block + `agent.resolveHitl(proposal, apply|dismiss|revert)`，用于调度提案的确认/驳回/回滚。

## 地图

`components/MapCanvas.vue`（约 744 行，最大单文件）构建 MapLibre 样式：17 个 source、4 套底图（本地晕渲/地形栅格 + 高德影像 + CARTO 暗色矢量）、站点聚类图层、淹没分级（由 `sim.stage` 驱动）、洪峰推进动画（`lib/geo.pointAt()` 沿干流折线按弧长插值）、台风路径锥、图例与图层开关（偏好存 localStorage `dtx-map-prefs`）、站点弹窗含过程线。
图层符号定义集中在 `lib/mapRegistry.ts`（11 个 `SYMBOLS` + 7 档雨强色阶）——加站点或改符号请改这里和 `stations.json`，不要动 `MapCanvas.vue`。

## 数据加载

`lib/data.ts`：模块级 `Map<string, Promise>` 记忆化，`D.*` 共 19 个加载器。`bootData()` 并行阻塞加载 14 个（开屏进度条对应），`prewarmData()` 用 `requestIdleCallback`（超时 1500 ms）预热其余 4 个，`warmed` 标志防重复。全部是 `public/data/` 静态文件。

## 类型契约

`lib/types.ts`（约 147 行，20+ 类型）定义了跨层边界：`Scenario`、`SimParams`（7 字段）、`NodeSeries`、`SimMetrics`、`SimAlert`、`SimResult`、`SafetyAudit`/`SafetyItem`/`SafetyCheckCard`、`DispatchRule`/`DispatchAssetKey`/`DispatchRuleAction`、`WorkflowStage`/`DispatchSubTab`、`Block`（7 变体判别联合：text/card/chart/table/actions/timeline/hitl）、`AgentMsg`、`AgentTraceStep`、`AgentRole`。改数据结构从这里开始。

## 未挂载的历史分支

以下代码存在但**当前不可达**（自 `main.ts` 做静态+动态 import 图遍历核实，79 个源文件中约 31 个不在可达集上）：

| 入口 | 连带不可达 |
| --- | --- |
| `views/AgentWorkspace.vue`（旧六步工作台，未进路由） | `stores/workspace.ts`、`pages/` 全部 6 页、`modules/TopoModule` |
| `views/AgentStudio.vue`（多智能体编排设想稿） | `AgentSwarmBar`、`GenUiDock`、`BasinBriefWidget`、`DetentionModule`、`HistoryModule`、`ModelCmpModule`、`OrderModule`、`RainModule`、`ScenarioModule`、`SchemesModule`、`StormModule`、`TyphoonModule` |
| `components/ModuleShell.vue`（栅格挂载外壳） | `modules/registry.ts` 及其动态 import 的 `HydroModule`、`SchemeModule`、`SectionsModule`、`BasinModule`、`AnimatedNumber`、`Sparkline` |

`stores/studio.ts` 半存活：`MsgView.vue` 引它的 `AGENT_DEFS` 渲染角色徽标，但 widget/画幅/编排动作从未调用，`lib/types.ts` 里对应的 `GenUiWidgetKey`、`CanvasMode` 分支也是惰性的。

这些是先前迭代留下的方案分支。若要复用，需要先补路由与引用；若确认弃用，删除可同时减掉约 30 个文件的维护面。

## 扩展建议

- 新增工作流步骤：`stores/workflow.ts` 的 `WORKFLOW_STEPS` + `DispatchWorkspace.vue` 的 `STEP_COMPONENTS`。
- 新增智能体能力：`lib/agentEngine.ts`（正则分支）与 `lib/llm.ts` 的 `buildTools()`（工具 schema）成对修改，动作走 `agent.exec()`。
- 新增可调度资产：`lib/types.ts` 的 `DispatchAssetKey` + `StepDispatch.vue` 规则表单 + `lib/sim.ts` 相应处理。
- 若需接入真实模型，参考同项目 `web-v2` 的 `lib/realModel.ts` 与 `vite.config.ts` 中的 `dtx-model-proxy` 实现（本目录尚未包含）。

## 与 web-v2 / web-jarvis 的关系

| | 端口 | 真实模型 | 主界面形态 |
| --- | --- | --- | --- |
| web-v2 | 5180 | ✅ 机理 M1–M4 + AI | 地图为唯一舞台 + 四段任务流 |
| **web-v3** | **5181** | ❌ 仅本地引擎 | **四步线性工作台 + 常驻控制台** |
| web-jarvis | 5182 | ❌ | 单屏 HUD，五舞台状态机 |

三者共享同一份领域参数与底图数据资产，但代码各自独立、互不 import。
