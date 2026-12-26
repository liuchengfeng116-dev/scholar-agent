"""Station 4 专项回归：三模态 PDF 探测（矢量双栏 / 扫描件 OCR / 541 页长书）与 OCR 数学公式块切分。"""

from __future__ import annotations

from pathlib import Path


def test_detector_all_three_modalities():
    from app.parsing.detector import inspect_pdf

    root = Path(__file__).resolve().parents[2]
    img_pdf = root / "data" / "official_pdf" / "1706.03762v1_img.pdf"
    vec_pdf = root / "data" / "official_pdf" / "1706.03762v7.pdf"
    bert_pdf = root / "data" / "official_pdf" / "real_corpus" / "BERT_1810.04805.pdf"
    book_pdf = root / "data" / "official_pdf" / "UnderstandingDeepLearning_02_09_26_C.pdf"

    p_img = inspect_pdf(img_pdf)
    assert p_img.page_count == 15
    assert p_img.has_text_layer is False
    assert p_img.doc_type == "paper"

    p_vec = inspect_pdf(vec_pdf)
    assert p_vec.page_count == 15
    assert p_vec.has_text_layer is True
    assert p_vec.is_long_doc is False

    p_bert = inspect_pdf(bert_pdf)
    assert p_bert.has_text_layer is True
    assert p_bert.layout_columns == 2

    p_book = inspect_pdf(book_pdf)
    assert p_book.page_count == 541
    assert p_book.has_text_layer is True
    assert p_book.is_long_doc is True
    assert p_book.doc_type == "book"


def test_ocr_markdown_to_blocks_formulas_tables_refs():
    from app.parsing.ocr import _markdown_to_blocks

    sample = """
# 3 Model Architecture

Intro paragraph explaining attention mechanism.

$$
\\text{Attention}(Q,K,V) = \\text{softmax}(QK^T/\\sqrt{d_k})V
$$

\\[
PE_{(pos,2i)} = \\sin(pos / 10000^{2i/d})
\\]

\\begin{equation}
L = -\\sum y \\log p
\\end{equation}

| Model | BLEU |
| --- | --- |
| Transformer | 28.4 |

[Figure 1: The Transformer model architecture.]

# References

[1] Bahdanau et al. Neural machine translation. 2015.
[2] Hochreiter and Schmidhuber. LSTM. 1997.
"""
    blks = _markdown_to_blocks(sample, page_no=3, page_w=612.0, page_h=792.0, page_img_name="scan_p3.png")
    formulas = [b for b in blks if b.type == "formula"]
    tables = [b for b in blks if b.type == "table"]
    figs = [b for b in blks if b.type == "figure"]
    headings = [b for b in blks if b.extra.get("md_heading_level")]

    assert len(formulas) == 3
    assert all(f.latex.startswith("$$") and f.latex.endswith("$$") for f in formulas)
    assert len(tables) == 1
    assert len(figs) == 1 and figs[0].image_path == "scan_p3.png"
    assert len(headings) == 2
