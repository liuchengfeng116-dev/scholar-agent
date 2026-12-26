"""自动截取系统各模块真实运行截图（用于国赛技术文档与 README，适配新版 4·4·4 科研工作台 UI）。

用法（默认连接本地单端口服务 http://127.0.0.1:8008）：
    .venv\\Scripts\\python.exe scripts\\capture_screenshots.py [--only library,reader]

依赖：playwright（复用本机 Microsoft Edge，无需下载浏览器内核）。
评审账号从 .env 中的 REVIEWER_USERNAME / REVIEWER_PASSWORD 读取，不在代码中硬编码。
"""

from __future__ import annotations

import argparse
import os
import re
from pathlib import Path

from playwright.sync_api import Page, sync_playwright
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "docs" / "screenshots"
BASE_URL = os.environ.get("SCHOLAR_BASE_URL", "http://127.0.0.1:8008")

NAV_LABELS = {
    "library": "文献库",
    "reader": "论文精读",
    "chat": "溯源问答",
    "scout": "前沿追踪",
    "graph": "引用图谱",
    "copilot": "数据图表",
}


def _load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    env_file = ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def login(page: Page, username: str, password: str) -> None:
    page.goto(BASE_URL, wait_until="networkidle")
    page.get_by_placeholder("请输入用户名").fill(username)
    page.get_by_placeholder("请输入密码").fill(password)
    page.get_by_role("button", name="登录进入工作台").click()
    page.get_by_text("智研全流程科研助手").wait_for(timeout=20000)
    page.wait_for_timeout(1200)


def close_open_drawers(page: Page) -> None:
    """关闭所有残留 Drawer/Modal 遮罩（注意：右侧证据面板 Drawer 关闭按钮可能不在 .ant-drawer-close）。"""
    for _ in range(4):
        if page.locator(".ant-drawer-open, .ant-modal-wrap:visible").count() == 0:
            break
        cb = page.locator(".ant-drawer-open .ant-drawer-close, .ant-modal-close").first
        if cb.count() > 0:
            cb.click()
            page.wait_for_timeout(350)
        else:
            page.keyboard.press("Escape")
            page.wait_for_timeout(350)


def open_nav(page: Page, key: str, wait_ms: int = 1800) -> None:
    close_open_drawers(page)
    page.locator("button.sa-nav-item", has_text=NAV_LABELS[key]).first.click()
    page.wait_for_timeout(wait_ms)


def prepare_view(page: Page, key: str) -> None:
    if key == "library":
        # 展示全部文献视图（含专题切换器、复现评分徽标、专题微胶囊与查重待审提示）
        page.wait_for_timeout(1500)
    elif key == "reader":
        # 打开 Attention Is All You Need（Paper #1）精读，展示目录 + PDF 原文 + 拖拽分栏 + 双语对照
        open_nav(page, "library", wait_ms=900)
        sb = page.get_by_placeholder(re.compile("搜索标题"))
        if sb.count() > 0:
            sb.first.fill("Attention Is All You Need")
            page.wait_for_timeout(500)
        row = page.locator("[data-paper-id='1']").first
        if row.count() > 0:
            row.get_by_role("button", name=re.compile("精读")).first.click()
        else:
            open_nav(page, "reader", wait_ms=1500)
        try:
            page.get_by_text("/ 15").first.wait_for(timeout=15000)
        except PlaywrightTimeoutError:
            pass
        page.wait_for_timeout(2800)
    elif key == "chat":
        # 点击左侧已预置的历史对话（Transformer纯注意力 / 对比 BERT），展示真实问答、引用锚点与右侧证据面板
        conv_item = page.locator("button, div", has_text="Transformer纯注意力").last
        if page.locator("text=对比 BERT、GPT-1/2/3").count() > 0:
            page.get_by_text("对比 BERT、GPT-1/2/3").first.click()
            page.wait_for_timeout(1500)
        elif page.locator("text=Transformer纯注意力").count() > 0:
            conv_item.click()
            page.wait_for_timeout(1500)
        # 确保右侧「证据与推理」面板在 1600px 宽屏下直接内联可见（不误开 Drawer）
        page.wait_for_timeout(1200)
    elif key == "scout":
        # 确保没有任何残留抽屉遮罩
        close_open_drawers(page)
        try:
            page.get_by_text(re.compile("候选库|匹配")).first.wait_for(timeout=15000)
        except PlaywrightTimeoutError:
            pass
        page.wait_for_timeout(1800)
    elif key == "graph":
        # 切换为「核心同心」+「年份色」（GraphView 底部使用 .sa-dock-btn 按钮/Segmented），确保 26 篇均匀居中
        close_open_drawers(page)
        page.wait_for_timeout(1800)
        conc = page.get_by_text("核心同心", exact=True)
        if conc.count() > 0:
            conc.first.click()
            page.wait_for_timeout(1200)
        yr_btn = page.get_by_text("年份色", exact=True)
        if yr_btn.count() > 0:
            yr_btn.first.click()
            page.wait_for_timeout(800)
        page.mouse.move(10, 10)
        page.wait_for_timeout(800)
    elif key == "copilot":
        # 切换到「3D 雷达」并点击生成图表（同步输出 Booktabs / TikZ / Mermaid）
        r3d = page.locator(".ant-segmented-item", has_text="3D 雷达")
        if r3d.count() > 0:
            r3d.first.click()
            page.wait_for_timeout(400)
        gen_btn = page.get_by_role("button", name=re.compile("生成.*图表|开始生成|运行重绘"))
        if gen_btn.count() > 0:
            gen_btn.first.click()
            try:
                page.get_by_text(re.compile("TikZ / PGFPlots|Mermaid 图表")).first.wait_for(timeout=35000)
            except PlaywrightTimeoutError:
                pass
            page.wait_for_timeout(1800)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default=",".join(NAV_LABELS))
    args = parser.parse_args()
    targets = [t for t in args.only.split(",") if t in NAV_LABELS]

    env = _load_env()
    user = env.get("REVIEWER_USERNAME", "reviewer")
    pwd = env.get("REVIEWER_PASSWORD", "")
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        ctx = browser.new_context(viewport={"width": 1600, "height": 900}, device_scale_factor=1.5)
        page = ctx.new_page()
        login(page, user, pwd)
        for key in targets:
            open_nav(page, key, wait_ms=1600)
            prepare_view(page, key)
            out = OUT_DIR / f"{key}.png"
            page.screenshot(path=str(out))
            print(f"saved {out.relative_to(ROOT)} ({out.stat().st_size} bytes)")

        # 额外截取 3 页签「Prompt 审计台账」抽屉（仅在全量截图时截取，避免覆盖已验好的 audit.png）
        if len(targets) >= len(NAV_LABELS):
            audit_btn = page.locator("button[aria-label='调用审计']").first
            if audit_btn.count() > 0:
                audit_btn.click()
                page.wait_for_timeout(1400)
                exp_icon = page.locator(".ant-table-row-expand-icon").first
                if exp_icon.count() > 0:
                    exp_icon.click()
                    page.wait_for_timeout(500)
                audit_out = OUT_DIR / "audit.png"
                page.screenshot(path=str(audit_out))
                print(f"saved {audit_out.relative_to(ROOT)} ({audit_out.stat().st_size} bytes)")
        browser.close()


if __name__ == "__main__":
    main()
