"""Station 3 专项回归：语义去重结构化版本 Diff（含真实 v1 vs v7）与 GitHub 代码复现性量化评分。"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace


def test_parse_github_owner_repo():
    from app.dedup.reproducibility import parse_github_owner_repo

    assert parse_github_owner_repo("https://github.com/microsoft/LoRA") == ("microsoft", "LoRA")
    assert parse_github_owner_repo("https://github.com/tensorflow/tensor2tensor.git/") == (
        "tensorflow",
        "tensor2tensor",
    )
    assert parse_github_owner_repo("Code at https://github.com/ysymyth/ReAct/tree/main.") == (
        "ysymyth",
        "ReAct",
    )
    assert parse_github_owner_repo("https://github.com/issues/123") is None
    assert parse_github_owner_repo("https://github.com/topics/llm") is None
    assert parse_github_owner_repo("") is None


def test_evaluate_reproducibility_scoring_math():
    from app.dedup.reproducibility import evaluate_paper_reproducibility

    class _FakeQuery:
        def filter(self, *args, **kwargs):
            return self

        def order_by(self, *args, **kwargs):
            return self

        def limit(self, *args, **kwargs):
            return self

        def all(self):
            return [
                ("We train using Adam optimizer (beta1=0.9, beta2=0.98) on 8 NVIDIA P100 GPUs on WMT 2014 dataset.",)
            ]

    class _FakeDB:
        def query(self, *args, **kwargs):
            return _FakeQuery()

        def commit(self):
            pass

    paper = SimpleNamespace(
        id=1,
        github_url="https://github.com/tensorflow/tensor2tensor",
        abstract="Transformer model evaluated on WMT 2014 benchmark.",
        stats={},
    )
    report = evaluate_paper_reproducibility(
        _FakeDB(),  # type: ignore[arg-type]
        paper,  # type: ignore[arg-type]
        force=True,
        repo_info_override={
            "reachable": True,
            "source": "mock",
            "stars": 15200,
            "forks": 3300,
            "language": "Python",
            "license": "Apache-2.0",
            "archived": False,
            "pushed_at": "2026-06-01",
            "artifacts": {
                "has_readme": True,
                "has_deps": True,
                "has_scripts": True,
                "has_docker": False,
                "has_weights": True,
            },
        },
    )
    assert report["score"] >= 85
    assert report["grade"] == "A+"
    assert report["breakdown"]["code_artifacts"] == 35
    assert report["breakdown"]["paper_disclosure"] == 20
    assert len(report["checklist"]) == 6
    assert all(c["passed"] for c in report["checklist"])
    assert paper.stats["repro_score"] == report["score"]


def test_build_structured_diff_on_real_v1_vs_v7():
    import pymupdf

    from app.dedup.service import build_structured_diff

    root = Path(__file__).resolve().parents[2]
    v1_path = root / "data" / "official_pdf" / "1706.03762v1.pdf"
    v7_path = root / "data" / "official_pdf" / "1706.03762v7.pdf"
    assert v1_path.exists() and v7_path.exists()

    def _txt(p: Path) -> str:
        d = pymupdf.open(p)
        try:
            return "\n".join(d[i].get_text("text") for i in range(min(15, len(d))))
        finally:
            d.close()

    old_p = SimpleNamespace(version="v7", pub_date="2 Aug 2023", page_count=15, github_url="https://github.com/tensorflow/tensor2tensor")
    new_p = SimpleNamespace(version="v1", pub_date="12 Jun 2017", page_count=11, github_url="")
    diff = build_structured_diff(_txt(v7_path), _txt(v1_path), old_p, new_p)  # type: ignore[arg-type]

    assert diff["exact_match"] is False
    assert diff["added_count"] > 0
    assert diff["removed_count"] > 0
    assert len(diff["metric_changes"]) > 0
    assert diff["meta_compare"]["old_version"] == "v7"
    assert diff["meta_compare"]["new_version"] == "v1"
