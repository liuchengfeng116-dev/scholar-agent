/**
 * 前端展示辅助函数：统一标题规范化、短标题截取与剪贴板提示。
 */

/** 将全大写的英文论文标题柔和化展示（保留常见缩写），避免表格视觉喧闹。 */
export function formatPaperTitle(raw: string): string {
  const s = (raw || '').trim()
  if (!s) return '未命名文献'
  const letters = s.replace(/[^a-zA-Z]/g, '')
  if (letters.length >= 12 && letters === letters.toUpperCase()) {
    const canonical: Record<string, string> = {
      bert: 'BERT', gpt: 'GPT', rag: 'RAG', dpr: 'DPR', bart: 'BART',
      lora: 'LoRA', react: 'ReAct', vit: 'ViT', adam: 'Adam',
      roformer: 'RoFormer', roberta: 'RoBERTa', distilbert: 'DistilBERT',
      xl: 'XL', lstm: 'LSTM', rnn: 'RNN', cnn: 'CNN', llm: 'LLM', llms: 'LLMs',
      nlp: 'NLP', nmt: 'NMT', ieee: 'IEEE', acm: 'ACM', pdf: 'PDF', ocr: 'OCR',
      gpu: 'GPU', cpu: 'CPU', ai: 'AI', ml: 'ML', dl: 'DL', '3d': '3D', '2d': '2D',
      '16x16': '16×16',
    }
    const minor = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'for', 'to', 'and', 'by', 'with', 'at', 'from', 'as'])
    return s
      .toLowerCase()
      .split(/(\s+|:|-)/)
      .map((part, idx) => {
        if (/^(\s+|:|-)$/.test(part)) return part
        if (canonical[part]) return canonical[part]
        if (idx > 0 && minor.has(part)) return part
        return part.charAt(0).toUpperCase() + part.slice(1)
      })
      .join('')
  }
  return s
}

/** 为引用图谱节点生成简洁无重叠的短标签，如 "'17 Attention Is All..." */
export function shortNodeLabel(title: string, year?: number | null): string {
  const clean = formatPaperTitle(title)
  const yr = year ? `'${String(year).slice(-2)} ` : ''
  const head = clean.split(':')[0].trim()
  const base = head.length >= 5 && head.length <= 20 ? head : clean
  return `${yr}${base.length > 18 ? `${base.slice(0, 17)}…` : base}`
}
