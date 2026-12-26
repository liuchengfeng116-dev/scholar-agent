/**
 * 零截断、段落保真、LaTeX 原子保护的学术文本行内修订对比引擎（替代旧版 260-token 硬截断 DP）。
 */

export interface DiffSegment {
  kind: 'eq' | 'del' | 'add'
  text: string
}

export interface ManuscriptTelemetry {
  words: number
  chars: number
  sentences: number
  formulas: number
  citations: number
  macros: number
}

// 按 LaTeX 原子（公式/引用/宏）、换行、空白、英文词、单个汉字/标点进行精准分词，避免拆碎公式
const ATOM_RE =
  /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\\)\$(?!\$|\s)(?:\\.|[^$\\\n])+?(?<!\s|\\)\$|\\(?:cite[a-zA-Z]*\*?|ref|eqref|autoref|cref|Cref|label|textbf|textit|emph|texttt|url)\*?(?:\[[^\]]*\])?\{[^{}]*\}|\\[$%&#_]|\[\d+(?:\s*[-–,，]\s*\d+)*\]|\r?\n|[ \t]+|[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*|[\u4e00-\u9fff]|[^\s])/g

export function tokenizeAcademic(text: string): string[] {
  if (!text) return []
  return text.match(ATOM_RE) || []
}

function lcsDiffBlock(a: string[], b: string[]): DiffSegment[] {
  const m = a.length
  const n = b.length
  if (m === 0 && n === 0) return []
  if (m === 0) return [{ kind: 'add', text: b.join('') }]
  if (n === 0) return [{ kind: 'del', text: a.join('') }]

  // 前后缀快速裁剪，大幅降低 DP 矩阵规模
  let start = 0
  while (start < m && start < n && a[start] === b[start]) start += 1
  let endA = m - 1
  let endB = n - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1
    endB -= 1
  }

  const out: DiffSegment[] = []
  if (start > 0) out.push({ kind: 'eq', text: a.slice(0, start).join('') })

  const midA = a.slice(start, endA + 1)
  const midB = b.slice(start, endB + 1)
  const ma = midA.length
  const mb = midB.length

  if (ma === 0 && mb > 0) {
    out.push({ kind: 'add', text: midB.join('') })
  } else if (mb === 0 && ma > 0) {
    out.push({ kind: 'del', text: midA.join('') })
  } else if (ma * mb <= 180000) {
    // 一维扁平 Int32Array DP，速度快且零 GC 压力
    const stride = mb + 1
    const dp = new Int32Array((ma + 1) * stride)
    for (let i = ma - 1; i >= 0; i -= 1) {
      const row = i * stride
      const nextRow = (i + 1) * stride
      for (let j = mb - 1; j >= 0; j -= 1) {
        if (midA[i] === midB[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1
        } else {
          const down = dp[nextRow + j]
          const right = dp[row + j + 1]
          dp[row + j] = down >= right ? down : right
        }
      }
    }
    let i = 0
    let j = 0
    while (i < ma && j < mb) {
      if (midA[i] === midB[j]) {
        out.push({ kind: 'eq', text: midA[i] })
        i += 1
        j += 1
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        out.push({ kind: 'del', text: midA[i] })
        i += 1
      } else {
        out.push({ kind: 'add', text: midB[j] })
        j += 1
      }
    }
    while (i < ma) out.push({ kind: 'del', text: midA[i++] })
    while (j < mb) out.push({ kind: 'add', text: midB[j++] })
  } else {
    // 极端超长单段回退为整块替换（永不静默丢字，也绝不卡死主线程）
    out.push({ kind: 'del', text: midA.join('') })
    out.push({ kind: 'add', text: midB.join('') })
  }

  if (endA < m - 1) out.push({ kind: 'eq', text: a.slice(endA + 1).join('') })
  return out
}

function coalesceSegments(segs: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = []
  for (const seg of segs) {
    if (!seg.text) continue
    const last = merged[merged.length - 1]
    if (last && last.kind === seg.kind) {
      last.text += seg.text
    } else {
      merged.push({ kind: seg.kind, text: seg.text })
    }
  }
  return merged
}

/**
 * 按段落边界分区执行学术级行内 Diff，完整保留所有内容与自然段换行，合并相邻增删片段。
 */
export function computeAcademicDiff(before: string, after: string): DiffSegment[] {
  const src = (before || '').replace(/\r\n/g, '\n')
  const dst = (after || '').replace(/\r\n/g, '\n')
  if (src === dst) return src ? [{ kind: 'eq', text: src }] : []

  const srcParas = src.split(/\n{2,}/)
  const dstParas = dst.split(/\n{2,}/)
  const all: DiffSegment[] = []

  if (srcParas.length === dstParas.length && srcParas.length > 1) {
    for (let p = 0; p < srcParas.length; p += 1) {
      if (p > 0) all.push({ kind: 'eq', text: '\n\n' })
      all.push(...lcsDiffBlock(tokenizeAcademic(srcParas[p]), tokenizeAcademic(dstParas[p])))
    }
    return coalesceSegments(all)
  }

  return coalesceSegments(lcsDiffBlock(tokenizeAcademic(src), tokenizeAcademic(dst)))
}

export function analyzeManuscriptPreview(text: string): ManuscriptTelemetry {
  const s = (text || '').trim()
  if (!s) {
    return { words: 0, chars: 0, sentences: 0, formulas: 0, citations: 0, macros: 0 }
  }
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
  const latin = (s.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length
  const formulas =
    (s.match(/\\begin\{(equation|align|gather|multline|cases)\*?\}[\s\S]*?\\end\{\1\*?\}/g) || []).length +
    (s.match(/\$\$[\s\S]*?\$\$/g) || []).length +
    (s.match(/\\\[[\s\S]*?\\\]/g) || []).length +
    (s.match(/\\\([\s\S]*?\\\)/g) || []).length +
    (s.replace(/\$\$[\s\S]*?\$\$/g, '').match(/(?<!\\)\$(?!\$|\s)(?:\\.|[^$\\\n])+?(?<!\s|\\)\$/g) || []).length
  const citations =
    (s.match(/\\(?:cite[a-zA-Z]*\*?|ref|eqref|autoref|cref|Cref|label)\*?(?:\[[^\]]*\])?\{[^{}]*\}/g) || []).length +
    (s.match(/\[(?:\d+(?:\s*[-–,，]\s*\d+)*|R\d+)\]/g) || []).length
  const macros =
    (s.match(/\\(?:textbf|textit|emph|texttt|textsc|url|href)\*?(?:\[[^\]]*\])?\{[^{}]*\}/g) || []).length +
    (s.match(/\\[$%&#_]/g) || []).length
  const sentences = s
    .split(/(?<=[。！？!?])\s*|(?<=\.)\s+(?=[A-Z\u4e00-\u9fff\\$])|\n+/)
    .filter((x) => x.trim().length > 0).length

  return {
    words: cjk + latin,
    chars: s.length,
    sentences,
    formulas,
    citations,
    macros,
  }
}
