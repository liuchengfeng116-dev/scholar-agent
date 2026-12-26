"""国赛专项升级测试：Cross-Encoder 语义重排、Token 级 SSE 流式输出、Prompt 审计台账与 CSV 转 TikZ/Mermaid。"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def nat_client(tmp_path_factory):
    tmp_dir: Path = tmp_path_factory.mktemp("scholar_nat_data")
    os.environ["DATA_DIR"] = str(tmp_dir)
    if "app.db.session" not in sys.modules:
        os.environ["DATABASE_URL"] = f"sqlite:///{(tmp_dir / 'nat.db').as_posix()}"
        os.environ["JWT_SECRET"] = "test-secret-for-national-pytest"
        os.environ["REVIEWER_USERNAME"] = "reviewer"
        os.environ["REVIEWER_PASSWORD"] = "Test-Pass-2026"

        from app.core.config import get_settings

        get_settings.cache_clear()
    from app.main import app

    with TestClient(app) as c:
        r = c.post("/api/auth/login", json={"username": "reviewer", "password": "Test-Pass-2026"})
        assert r.status_code == 200
        tok = r.json()["access_token"]
        c.headers.update({"Authorization": f"Bearer {tok}"})
        yield c


def test_neural_rerank_and_prompt_audit_log(nat_client: TestClient):
    from app.llm import client as llm

    ranked = llm.rerank(
        "What optimizer and beta1 beta2 values are used in Transformer?",
        [
            "We trained our models on one machine with 8 NVIDIA P100 GPUs.",
            "We used the Adam optimizer with beta_1 = 0.9, beta_2 = 0.98 and epsilon = 10^-9.",
        ],
    )
    assert len(ranked) == 2
    assert ranked[0][0] == 1
    assert ranked[0][1] > ranked[1][1]

    with llm.caller_scope("DefenseAuditProbe"):
        ans = llm.complete("请只回复 OK 两个字母", max_tokens=16, temperature=0.0)
    assert "OK" in ans.upper()

    r_audit = nat_client.get("/api/audit/prompts?limit=20")
    assert r_audit.status_code == 200
    body = r_audit.json()
    assert body["summary"]["total_calls"] >= 2
    assert any(it["caller"] in ("DefenseAuditProbe", "NeuralReranker") for it in body["items"])
    assert "rerank" in body["models_configured"]

    r_exp = nat_client.get("/api/audit/export")
    assert r_exp.status_code == 200
    exported = json.loads(r_exp.text)
    assert "summary" in exported and "items" in exported


def test_sse_token_level_streaming(nat_client: TestClient):
    with nat_client.stream(
        "POST",
        "/api/chat",
        json={"query": "请简述 ScholarAgent 系统的核心职责（两句话以内）。", "stream": True},
    ) as resp:
        assert resp.status_code == 200
        events = []
        for line in resp.iter_lines():
            if line.startswith("data: "):
                events.append(json.loads(line[6:]))

    event_types = [e.get("type") for e in events]
    assert "plan" in event_types
    assert "done" in event_types
    # 验证至少产生了实时 Token 级增量事件或最终完整回答
    token_events = [e for e in events if e.get("type") == "token" and e.get("delta")]
    done_ev = next(e for e in events if e.get("type") == "done")
    assert len(done_ev.get("answer", "")) > 5
    if done_ev.get("citations") == []:
        assert len(token_events) >= 1


def test_csv_to_tikz_pgfplots_and_mermaid():
    from app.copilot.charts import (
        build_latex_table,
        build_mermaid_chart,
        build_tikz_pgfplots,
        parse_scientific_csv,
    )

    csv_bytes = (
        "Model,BLEU,Speed\n"
        "Transformer,28.4 ± 0.3,1.0\n"
        "BERT,31.2 ± 0.2,1.2\n"
        "ScholarAgent,34.6 ± 0.1,1.5\n"
    ).encode()
    parsed = parse_scientific_csv(csv_bytes)
    assert "BLEU" in parsed["numeric_cols"]
    assert "BLEU" in parsed["has_std_cols"]

    tikz = build_tikz_pgfplots(
        parsed,
        chart_type="bar",
        title="Benchmark Comparison",
        selected_metrics=["BLEU", "Speed"],
        normalize=False,
    )
    assert "\\begin{tikzpicture}" in tikz
    assert "\\begin{axis}" in tikz
    assert "\\addplot" in tikz

    mmd = build_mermaid_chart(
        parsed,
        chart_type="bar",
        title="Benchmark Comparison",
        selected_metrics=["BLEU", "Speed"],
        normalize=False,
    )
    assert mmd.startswith("xychart-beta")
    assert '"Transformer"' in mmd
    assert "bar [" in mmd

    latex_tbl = build_latex_table(
        parsed,
        title="Benchmark Results",
        selected_metrics=["BLEU", "Speed"],
        lower_better_cols=[],
    )
    assert "\\toprule" in latex_tbl
    assert "\\midrule" in latex_tbl
    # 仅测试纯函数时不导入 app.main，但若同进程后续有 test_stage1.py，fixture 里会正常初始化
    assert "\\bottomrule" in latex_tbl
