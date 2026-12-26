"""研究专题 / 文献分组 (Collections) 核心能力回归测试。

严格在测试函数内导入 app 模块，避免提前污染其它测试的 settings/DATABASE_URL 缓存。
"""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path


def _make_client_and_db():
    tmp = tempfile.mkdtemp(prefix="sa_col_test_")
    os.environ["CHROMA_DIR"] = str(Path(tmp) / "chroma")
    os.environ["DATA_DIR"] = str(Path(tmp) / "data")
    if "app.db.session" not in sys.modules:
        os.environ["DATABASE_URL"] = f"sqlite:///{(Path(tmp) / 'bootstrap.db').as_posix()}"
        os.environ["APP_ENV"] = "test"
        os.environ["JWT_SECRET"] = "test-secret-for-pytest-only"
        os.environ["REVIEWER_USERNAME"] = "reviewer"
        os.environ["REVIEWER_PASSWORD"] = "Test-Pass-2026"
        from app.core.config import get_settings

        get_settings.cache_clear()

    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app.core.security import hash_password
    from app.db.models import Collection, CollectionPaper, Paper, User
    from app.db.session import Base, get_db
    from app.main import app

    db_path = Path(tmp) / "isolated.db"
    engine = create_engine(
        f"sqlite:///{db_path}",
        connect_args={"check_same_thread": False},
    )
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        s = TestingSessionLocal()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = override_get_db
    # 不使用 context manager 触发 lifespan，避免修改全局 sqlite/settings
    client = TestClient(app)

    # 创建两个隔离用户和几篇论文
    with TestingSessionLocal() as s:
        u1 = User(username="alice_col", password_hash=hash_password("pass1234"), role="user", interests={})
        u2 = User(username="bob_col", password_hash=hash_password("pass1234"), role="user", interests={})
        s.add_all([u1, u2])
        s.flush()
        p1 = Paper(owner_id=u1.id, title="Attention Is All You Need", filename="att.pdf", status="ready")
        p2 = Paper(owner_id=u1.id, title="ReAct: Reasoning and Acting", filename="react.pdf", status="ready")
        p3 = Paper(owner_id=u1.id, title="U-Net Segmentation", filename="unet.pdf", status="ready")
        p_bob = Paper(owner_id=u2.id, title="Bob Secret Paper", filename="bob.pdf", status="ready")
        s.add_all([p1, p2, p3, p_bob])
        s.commit()
        ids = {
            "u1": u1.id,
            "u2": u2.id,
            "p1": p1.id,
            "p2": p2.id,
            "p3": p3.id,
            "p_bob": p_bob.id,
        }

    def login(uname: str, pwd: str) -> dict[str, str]:
        r = client.post("/api/auth/login", json={"username": uname, "password": pwd})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    return app, client, TestingSessionLocal, ids, login, (Collection, CollectionPaper, Paper)


def test_collections_crud_many_to_many_and_non_destructive_delete():
    app, client, SessionMaker, ids, login, (Collection, CollectionPaper, Paper) = _make_client_and_db()
    try:
        h_alice = login("alice_col", "pass1234")

        # 创建两个专题，p1 同时归入两个专题（一文多组）
        r1 = client.post(
            "/api/collections",
            headers=h_alice,
            json={
                "name": "LLM 与 Agent",
                "description": "推理与智能体",
                "color": "#7c3aed",
                "paper_ids": [ids["p1"], ids["p2"]],
            },
        )
        assert r1.status_code == 201, r1.text
        c1 = r1.json()
        assert c1["paper_count"] == 2
        assert c1["ready_count"] == 2

        r2 = client.post(
            "/api/collections",
            headers=h_alice,
            json={"name": "视觉分割", "color": "#0d9488", "paper_ids": [ids["p1"], ids["p3"]]},
        )
        assert r2.status_code == 201, r2.text
        c2 = r2.json()
        assert c2["paper_count"] == 2

        # 同名冲突校验
        r_dup = client.post("/api/collections", headers=h_alice, json={"name": "视觉分割"})
        assert r_dup.status_code == 409

        # GET /api/papers?collection_id 精确隔离 + 返回 collection_ids
        rp_c1 = client.get(f"/api/papers?collection_id={c1['id']}", headers=h_alice)
        assert rp_c1.status_code == 200, rp_c1.text
        p_rows = rp_c1.json()
        assert {p["id"] for p in p_rows} == {ids["p1"], ids["p2"]}
        p1_row = next(p for p in p_rows if p["id"] == ids["p1"])
        assert set(p1_row["collection_ids"]) == {c1["id"], c2["id"]}

        # 幂等 add & remove
        rm_add = client.post(
            f"/api/collections/{c1['id']}/papers",
            headers=h_alice,
            json={"paper_ids": [ids["p1"], ids["p1"]], "mode": "add"},
        )
        assert rm_add.status_code == 200
        assert rm_add.json()["paper_count"] == 2

        # 批量 add_to_collection / remove_from_collection
        rb_add = client.post(
            "/api/papers/batch",
            headers=h_alice,
            json={"action": "add_to_collection", "paper_ids": [ids["p3"]], "collection_id": c1["id"]},
        )
        assert rb_add.status_code == 200, rb_add.text
        assert rb_add.json()["affected"] == 1

        rb_rm = client.post(
            "/api/papers/batch",
            headers=h_alice,
            json={"action": "remove_from_collection", "paper_ids": [ids["p3"]], "collection_id": c1["id"]},
        )
        assert rb_rm.status_code == 200
        assert rb_rm.json()["affected"] == 1

        # 重命名与归档/恢复
        rp_upd = client.patch(
            f"/api/collections/{c2['id']}",
            headers=h_alice,
            json={"name": "计算机视觉", "archived": True},
        )
        assert rp_upd.status_code == 200
        assert rp_upd.json()["name"] == "计算机视觉"
        assert rp_upd.json()["archived"] is True

        # 删除专题：只解绑，原论文 100% 保留
        rd = client.delete(f"/api/collections/{c1['id']}", headers=h_alice)
        assert rd.status_code == 200
        assert rd.json()["unlinked_papers"] == 2

        with SessionMaker() as s:
            assert s.query(Collection).filter(Collection.id == c1["id"]).first() is None
            assert s.query(CollectionPaper).filter(CollectionPaper.collection_id == c1["id"]).count() == 0
            assert s.get(Paper, ids["p1"]) is not None
            assert s.get(Paper, ids["p2"]) is not None
    finally:
        app.dependency_overrides.clear()


def test_collections_idor_and_frontier_scope():
    app, client, SessionMaker, ids, login, _ = _make_client_and_db()
    try:
        from app.scout import frontier_engine

        h_alice = login("alice_col", "pass1234")
        h_bob = login("bob_col", "pass1234")

        # Alice 建专题时尝试混入 Bob 的论文 -> 必须被过滤掉
        r = client.post(
            "/api/collections",
            headers=h_alice,
            json={"name": "Alice Only", "paper_ids": [ids["p1"], ids["p_bob"]]},
        )
        assert r.status_code == 201
        col = r.json()
        assert col["paper_ids"] == [ids["p1"]]

        # Bob 无法读取/修改/删除 Alice 的专题或按 Alice 的专题过滤论文
        assert client.patch(f"/api/collections/{col['id']}", headers=h_bob, json={"name": "Hacked"}).status_code == 404
        assert client.delete(f"/api/collections/{col['id']}", headers=h_bob).status_code == 404
        assert client.get(f"/api/papers?collection_id={col['id']}", headers=h_bob).status_code == 404

        # frontier_engine 作用域校验：Alice 可解析，Bob 越权抛 ValueError
        with SessionMaker() as s:
            cid, cname, pids = frontier_engine._resolve_collection_scope(s, ids["u1"], col["id"])
            assert cid == col["id"]
            assert cname == "Alice Only"
            assert pids == {ids["p1"]}

            try:
                frontier_engine._resolve_collection_scope(s, ids["u2"], col["id"])
                raise AssertionError("越权访问应抛出 ValueError")
            except ValueError:
                pass
    finally:
        app.dependency_overrides.clear()
