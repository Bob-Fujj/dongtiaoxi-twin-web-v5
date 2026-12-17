#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单次抓取浙江省水利厅水雨情公开平台（sqfb.slt.zj.gov.cn）杭州/湖州实时快照。
注意：仅按需手动单次执行，严禁后台定时轮询。
兼容 Ubuntu 22.04 OpenSSL 3.0 (OP_LEGACY_SERVER_CONNECT) 并直连绕过本地代理环境变量。
"""
from __future__ import annotations

import json
import os
import ssl
import time
from datetime import datetime, timezone, timedelta

import requests
from requests.adapters import HTTPAdapter
from urllib3.poolmanager import PoolManager

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER_DIR = os.path.dirname(HERE)
WEB_V4_DIR = os.path.dirname(SERVER_DIR)
CACHE_DIR = os.path.join(SERVER_DIR, "cache")
OUT_PATH = os.path.join(CACHE_DIR, "zj_slt_raw_latest.json")
STATIONS_PATH = os.path.join(WEB_V4_DIR, "public", "data", "stations.json")

BASE_URL = "https://sqfb.slt.zj.gov.cn"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0",
    "Referer": f"{BASE_URL}/weIndex.html",
    "Accept": "application/json",
}
CITIES = ["杭州市", "湖州市"]
CST = timezone(timedelta(hours=8))


class LegacyTLSAdapter(HTTPAdapter):
    """兼容政务站点在 OpenSSL 3.0 下的 TLS 握手与传统重协商。"""

    def init_poolmanager(self, connections, maxsize, block=False, **pool_kwargs):
        ctx = ssl.create_default_context()
        ctx.options |= getattr(ssl, "OP_LEGACY_SERVER_CONNECT", 0x4)
        try:
            ctx.set_ciphers("DEFAULT:@SECLEVEL=1")
        except ssl.SSLError:
            pass
        pool_kwargs["ssl_context"] = ctx
        self.poolmanager = PoolManager(num_pools=connections, maxsize=maxsize, block=block, **pool_kwargs)


def make_session() -> requests.Session:
    sess = requests.Session()
    sess.trust_env = False  # 国内政务网直连，避免被系统 HTTP(S)_PROXY 截断导致 SSL EOF
    sess.headers.update(HEADERS)
    sess.mount("https://", LegacyTLSAdapter())
    return sess


def fetch_json(sess: requests.Session, path: str, params: dict | None = None, timeout: int = 35):
    for attempt in range(2):
        try:
            resp = sess.get(f"{BASE_URL}{path}", params=params, timeout=timeout)
            if resp.status_code == 200:
                return resp.json()
            print(f"  [HTTP {resp.status_code}] {path}")
        except Exception as exc:
            print(f"  [retry {attempt + 1}/2] {path}: {exc}")
        time.sleep(1.0 + attempt)
    return None


def main() -> int:
    os.makedirs(CACHE_DIR, exist_ok=True)
    sess = make_session()
    fetched_at = datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{fetched_at}] 开始单次直连抓取浙江省水利厅水雨情数据 (杭州/湖州)...")

    water_rows: list[dict] = []
    for zl in ("RR", "ZQ", "ZZ"):
        for city in CITIES:
            params = {
                "areaFlag": "1",
                "sss": city,
                "ssx": "",
                "ly": "",
                "zl": zl,
                "sfcj": "0",
                "bxdj": "1,2,3,4,5",
                "pageNo": "1",
                "pageSize": "100000",
            }
            rows = fetch_json(sess, "/rest/monitor/getAllWaterData", params)
            if isinstance(rows, list):
                water_rows.extend(rows)
                print(f"  水情 {zl} · {city}: {len(rows)} 条")

    if not water_rows:
        print("未能连接省水利厅接口获取水情列表，保持已有快照。")
        return 1

    rain_rows = fetch_json(sess, "/rest/WaterAndRainBriefInfo/getEightToNowRain", timeout=45) or []
    if not isinstance(rain_rows, list):
        rain_rows = []
    print(f"  全省近8h雨量快照: {len(rain_rows)} 站")

    site_details: dict[str, dict] = {}
    if os.path.exists(STATIONS_PATH):
        with open(STATIONS_PATH, encoding="utf-8") as f:
            st_fc = json.load(f)
        for feat in st_fc.get("features", []):
            props = feat.get("properties", {})
            if props.get("type") != "hydro":
                continue
            zm = props.get("platform_code") or props.get("code")
            if not zm:
                continue
            detail = fetch_json(sess, "/rest/basic/getDetailSiteList", {"zm": zm}, timeout=20)
            if isinstance(detail, list) and detail and isinstance(detail[0], dict):
                site_details[str(zm)] = detail[0]

    payload = {
        "fetchedAt": fetched_at,
        "provider": "sqfb.slt.zj.gov.cn",
        "waterRows": water_rows,
        "rainRows": rain_rows,
        "siteDetails": site_details,
    }
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
    print(f"单次抓取完成 -> {OUT_PATH} (水情 {len(water_rows)} 条, 雨量 {len(rain_rows)} 条)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
