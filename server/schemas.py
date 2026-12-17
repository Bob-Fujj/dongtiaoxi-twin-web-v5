# -*- coding: utf-8 -*-
"""V4 五大统一数据域 Schema 定义（兼容 Pydantic v2 与纯标准库环境）。

本文件与前端 `web-v4/src/schemas/v4.ts` 严格一一对应：
1. 静态数字底座（Static Basin）
2. 实时监测流（Realtime Feed）
3. 未来气象预报流（Forecast Feed）
4. 历史典型事件库（Historical Archive）
5. 模型任务与方案包（Model Run & Scheme Package）
"""
from __future__ import annotations

from typing import Any, Literal, TypedDict

# 统一数据溯源标签（实时监测态 + 模型推演态）
RealtimeSourceTag = Literal["observed", "zq-derived", "routine-default"]
SimulationSourceTag = Literal["real-mech", "real-ai", "mesh-derived", "local-derived"]
DataSourceTag = Literal[
    "observed",
    "zq-derived",
    "routine-default",
    "real-mech",
    "real-ai",
    "mesh-derived",
    "local-derived",
    "historical-reconstructed",
]

SubbasinKey = Literal["QS", "STZ", "SL", "PL"]
CoreNodeId = Literal[
    "QS", "STZ", "SL", "DHK",
    "PY", "YH", "CL", "PB", "HJ", "WJB", "DQJ", "OUT",
    "BH", "NH", "ZC", "DQ",
]


class CustomForecastRequestDict(TypedDict, total=False):
    name: str
    issuedAt: str
    horizonHours: int
    totals: dict[str, float]
    peakAtRatio: float
    doublePeak: bool


try:
    from pydantic import BaseModel, Field

    HAS_PYDANTIC = True

    class SubbasinTotalsModel(BaseModel):
        QS: float = Field(50.0, ge=0, le=1000, description="南苕溪·青山分区累计雨量(mm)")
        STZ: float = Field(50.0, ge=0, le=1000, description="中苕溪·水涛庄分区累计雨量(mm)")
        SL: float = Field(50.0, ge=0, le=1000, description="北苕溪·四岭分区累计雨量(mm)")
        PL: float = Field(50.0, ge=0, le=1000, description="中下游平原分区累计雨量(mm)")

    class CustomForecastRequest(BaseModel):
        name: str = Field("自定义分区暴雨预报", description="预报情景名称")
        issuedAt: str | None = Field(None, description="起报时间 YYYY-MM-DD HH:00:00")
        horizonHours: int = Field(24, ge=6, le=120, description="预报总历时(h)")
        totals: SubbasinTotalsModel
        peakAtRatio: float = Field(0.55, ge=0.15, le=0.90, description="雨峰出现位置比例")
        doublePeak: bool = Field(False, description="是否双峰雨型")
        includeGrid: bool = Field(False, description="是否直接返回 H×5508 格点矩阵")

except ImportError:  # pragma: no cover - 无 pydantic 时平滑退化
    HAS_PYDANTIC = False
    CustomForecastRequest = Any  # type: ignore[misc,assignment]
