import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Dropdown,
  Empty,
  Input,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FilePenLine,
  History,
  Languages,
  Plus,
  Redo2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Trash2,
  Undo2,
  Wand2,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import type { Paper } from '../types'
import { analyzeManuscriptPreview, computeAcademicDiff } from '../utils/academicDiff'
import { formatPaperTitle } from '../utils/format'
import { MarkdownView } from './MarkdownView'

const { Text } = Typography

export type PolishMode = 'zh2en' | 'en2en' | 'zh2zh' | 'en2zh'
export type PolishVenue =
  | 'IEEE / NeurIPS'
  | 'ACL / EMNLP'
  | 'Nature / Science'
  | 'CVPR / ICCV'
  | '中文顶刊 / 国自然'
  | '博硕士学位论文'
export type PolishIntensity = 'light' | 'standard' | 'deep' | 'concise'
export type PolishSection =
  | 'general'
  | 'abstract'
  | 'introduction'
  | 'related_work'
  | 'method'
  | 'experiment'
  | 'caption'
  | 'rebuttal'

export interface PolishJumpPayload {
  text: string
  mode?: PolishMode
  sectionType?: PolishSection
  paperIds?: number[]
  seq: number
}

interface GlossaryEntry {
  source: string
  target: string
  note?: string
}

interface AlignedSentence {
  src: string
  dst: string
  tag: string
  note: string
}

interface IntegrityReport {
  status: 'verified' | 'warning'
  formulas_src: number
  formulas_dst: number
  citations_src: number
  citations_dst: number
  macros_src: number
  macros_dst: number
  missing_tokens: string[]
  extra_tokens: string[]
  numeric_warnings: string[]
  balance_warnings: string[]
  glossary_matched: number
  glossary_missed: string[]
  metrics: {
    src_words: number
    dst_words: number
    src_chars: number
    dst_chars: number
    delta_pct: number
    chunks_used: number
  }
}

interface CritiqueResult {
  venue: string
  section_type: string
  overall_score: number
  scores: {
    clarity: number
    conciseness: number
    academic_tone: number
    logic_flow: number
    claim_rigor: number
  }
  summary: string
  issues: Array<{
    severity: 'high' | 'medium' | 'low'
    category: string
    quote: string
    issue: string
    suggestion: string
  }>
}

interface PolishApiRes {
  source: string
  mode: PolishMode
  venue: PolishVenue
  intensity?: PolishIntensity
  section_type?: PolishSection
  polished: string
  english?: string
  sentences: AlignedSentence[]
  notes: string[]
  integrity: IntegrityReport
}

interface PolishSnapshot {
  id: string
  createdAt: string
  label: string
  source: string
  polished: string
  mode: PolishMode
  venue: PolishVenue
  intensity: PolishIntensity
  sectionType: PolishSection
  sentences: AlignedSentence[]
  notes: string[]
  integrity: IntegrityReport
}

interface Props {
  userId?: number
  papers: Paper[]
  incomingJump?: PolishJumpPayload
  onSendToOutline?: (text: string) => void
}

const MAX_CHARS = 12000

const MODE_META: Record<
  PolishMode,
  { label: string; inTitle: string; outTitle: string; btn: string; placeholder: string }
> = {
  zh2en: {
    label: '中译英',
    inTitle: '中文学术原稿',
    outTitle: '顶会英文译稿',
    btn: '一键学术英译',
    placeholder: '粘贴中文摘要或论文章节（自动锁定 $...$ / $$...$$ / \\cite{} / \\ref{} / \\textbf{} 零破坏）…',
  },
  en2en: {
    label: '英文润色',
    inTitle: '英文草稿输入',
    outTitle: '母语级英文润色稿',
    btn: '一键英文润色',
    placeholder: '粘贴待润色的英文段落（自动去中式表达并锁定全部 LaTeX 公式与实验数值）…',
  },
  zh2zh: {
    label: '中文润色',
    inTitle: '中文草稿输入',
    outTitle: '顶刊/学位中文润色稿',
    btn: '一键中文润色',
    placeholder: '粘贴口语化或待提炼的中文论文段落（自动规范为严谨学术书面语）…',
  },
  en2zh: {
    label: '英译中',
    inTitle: '英文原文输入',
    outTitle: '学术中文译稿',
    btn: '一键学术中译',
    placeholder: '粘贴英文顶会段落，精准译为符合国内顶刊/国自然/学位论文规范的流畅中文…',
  },
}

const SAMPLES: Record<PolishMode, string> = {
  zh2en:
    '针对大语言模型在长文档科学问答中的事实幻觉问题，结合已有检索增强研究~\\cite{lewis2020rag}，本文提出结合版面感知解析、混合检索与逐句核查的多智能体框架 \\textbf{ScholarAgent}。在 Table~\\ref{tab:main} 的基准评测中，本方法在复杂度 $O(n \\log n)$ 下取得 94.6\\% 准确率（$p < 0.001$），并将推理延迟降至 $12.8 \\pm 0.3\\text{ ms}$。',
  en2en:
    'Large language models often make up wrong facts when answering questions about long scientific papers~\\cite{lewis2020rag}. In this work, we build \\textbf{ScholarAgent}, a multi-agent system with layout-aware parsing and sentence-level verification to reduce hallucination and achieve 94.6\\% accuracy at $O(n \\log n)$ complexity, which is way better than baseline models.',
  zh2zh:
    '现在很多大模型在读特别长的学术论文做问答的时候经常会胡编乱造，引用页码也对不上。我们做了一个叫 \\textbf{ScholarAgent} 的多智能体方法，先把论文按版面拆开再做混合检索，并且每句话都会回去核对原文，在 Table~\\ref{tab:main} 上准确率达到了 94.6\\%，比以前的方法好了非常多。',
  en2zh:
    'To mitigate factual hallucinations in long-document scientific QA~\\cite{lewis2020rag}, we present \\textbf{ScholarAgent}, a multi-agent framework unifying layout-aware parsing, hybrid retrieval, and sentence-level source verification. As reported in Table~\\ref{tab:main}, our method achieves 94.6\\% accuracy ($p < 0.001$) at $O(n \\log n)$ complexity.',
}

const QUICK_REFINES = [
  '再精简 20%，删去冗余修饰但保留全部技术细节与数值',
  '强化本文核心创新点与贡献表达，学术动词更有力',
  '改为更克制客观的顶会语气，避免任何 Overclaim',
  '优化句间逻辑衔接与主语连贯性',
  '压缩至 220 词以内，符合顶会 Abstract 篇幅限制',
]

const TAG_STYLE: Record<string, { label: string; bg: string; color: string }> = {
  academic: { label: '学术提升', bg: '#eff6ff', color: '#1d4ed8' },
  grammar: { label: '语法纠错', bg: '#f0fdf4', color: '#15803d' },
  concise: { label: '精简凝练', bg: '#f5f3ff', color: '#6d28d9' },
  chinglish: { label: '去中式表达', bg: '#fff7ed', color: '#c2410c' },
  logic: { label: '逻辑衔接', bg: '#ecfeff', color: '#0e7490' },
  keep: { label: '保持原意', bg: '#f1f5f9', color: '#475569' },
}

async function copySafe(text: string, label = '成品内容') {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    message.success(`已复制${label}`)
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
      message.success(`已复制${label}`)
    } catch {
      message.error('剪贴板写入失败，请手动选中复制')
    }
  }
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export const PolishStudio: React.FC<Props> = ({
  userId = 0,
  papers,
  incomingJump,
  onSendToOutline,
}) => {
  const readyPapers = useMemo(() => papers.filter((p) => p.status === 'ready'), [papers])
  const histKey = `scholar_polish_studio_v1_${userId}`
  const glossKey = `scholar_polish_glossary_v1_${userId}`

  const [sourceText, setSourceText] = useState('')
  const [mode, setMode] = useState<PolishMode>('zh2en')
  const [venue, setVenue] = useState<PolishVenue>('IEEE / NeurIPS')
  const [intensity, setIntensity] = useState<PolishIntensity>('standard')
  const [sectionType, setSectionType] = useState<PolishSection>('general')
  const [customInstr, setCustomInstr] = useState('')

  const [boundPids, setBoundPids] = useState<number[]>([])
  const [glossary, setGlossary] = useState<GlossaryEntry[]>(() => {
    try {
      const raw = localStorage.getItem(`scholar_polish_glossary_v1_${userId}`)
      const parsed = raw ? (JSON.parse(raw) as unknown) : []
      return Array.isArray(parsed) ? (parsed as GlossaryEntry[]).slice(0, 25) : []
    } catch {
      return []
    }
  })
  const [glossSrc, setGlossSrc] = useState('')
  const [glossTgt, setGlossTgt] = useState('')
  const [termPanelOpen, setTermPanelOpen] = useState(false)
  const [extractingTerms, setExtractingTerms] = useState(false)

  const [history, setHistory] = useState<PolishSnapshot[]>(() => {
    try {
      const raw = localStorage.getItem(`scholar_polish_studio_v1_${userId}`)
      const parsed = raw ? (JSON.parse(raw) as unknown) : []
      return Array.isArray(parsed) ? (parsed as PolishSnapshot[]).slice(0, 15) : []
    } catch {
      return []
    }
  })
  const [histIdx, setHistIdx] = useState<number>(() => (history.length > 0 ? 0 : -1))
  const currentSnap = histIdx >= 0 ? history[histIdx] || null : null

  const [viewMode, setViewMode] = useState<'clean' | 'diff' | 'sentences' | 'latex'>('clean')
  const [showDeletions, setShowDeletions] = useState(true)
  const [revertedMap, setRevertedMap] = useState<Record<number, boolean>>({})

  const [refineText, setRefineText] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingStage, setLoadingStage] = useState('')
  const [refining, setRefining] = useState(false)
  const [critiquing, setCritiquing] = useState(false)
  const [critique, setCritique] = useState<CritiqueResult | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const lastJumpSeqRef = useRef(0)

  const telemetry = useMemo(() => analyzeManuscriptPreview(sourceText), [sourceText])

  // 缓存行内 Diff 计算：始终对比不可变快照 currentSnap.source，绝不因左侧打字错乱或卡顿
  const diffSegments = useMemo(() => {
    if (!currentSnap || viewMode !== 'diff') return []
    return computeAcademicDiff(currentSnap.source, currentSnap.polished)
  }, [currentSnap, viewMode])

  // 根据逐句「采纳 / 保留原句」动态合成最终成品文本
  const revertedCount = useMemo(
    () => Object.values(revertedMap).filter(Boolean).length,
    [revertedMap],
  )
  const effectiveOutput = useMemo(() => {
    if (!currentSnap) return ''
    if (!revertedCount || !currentSnap.sentences.length) return currentSnap.polished
    const joiner = currentSnap.mode === 'zh2zh' || currentSnap.mode === 'en2zh' ? '' : ' '
    return currentSnap.sentences
      .map((s, idx) => (revertedMap[idx] ? s.src : s.dst))
      .filter(Boolean)
      .join(joiner)
  }, [currentSnap, revertedCount, revertedMap])

  useEffect(() => {
    try {
      localStorage.setItem(histKey, JSON.stringify(history.slice(0, 15)))
    } catch {
      /* ignore */
    }
  }, [history, histKey])

  useEffect(() => {
    try {
      localStorage.setItem(glossKey, JSON.stringify(glossary.slice(0, 25)))
    } catch {
      /* ignore */
    }
  }, [glossary, glossKey])

  useEffect(() => {
    setRevertedMap({})
  }, [currentSnap?.id])

  // 接收来自「论文大纲 / 数据图表 / 架构绘图」的一键润色跳转（无损切换，不覆盖历史快照）
  useEffect(() => {
    if (!incomingJump || !incomingJump.seq || incomingJump.seq === lastJumpSeqRef.current) return
    lastJumpSeqRef.current = incomingJump.seq
    if (incomingJump.text?.trim()) {
      setSourceText(incomingJump.text.trim())
    }
    if (incomingJump.mode) {
      setMode(incomingJump.mode)
      if (incomingJump.mode === 'zh2zh' || incomingJump.mode === 'en2zh') {
        setVenue('中文顶刊 / 国自然')
      } else {
        setVenue('IEEE / NeurIPS')
      }
    }
    if (incomingJump.sectionType) setSectionType(incomingJump.sectionType)
    if (incomingJump.paperIds?.length) setBoundPids(incomingJump.paperIds.slice(0, 3))
    setCritique(null)
  }, [incomingJump])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const pushSnapshot = (snap: PolishSnapshot) => {
    setHistory((prev) => {
      const trimmed = histIdx > 0 ? prev.slice(histIdx) : prev
      return [snap, ...trimmed].slice(0, 15)
    })
    setHistIdx(0)
  }

  const handleModeChange = (nextMode: PolishMode) => {
    setMode(nextMode)
    if ((nextMode === 'zh2zh' || nextMode === 'en2zh') && !venue.includes('中文') && !venue.includes('学位')) {
      setVenue('中文顶刊 / 国自然')
    } else if ((nextMode === 'zh2en' || nextMode === 'en2en') && (venue.includes('中文') || venue.includes('学位'))) {
      setVenue('IEEE / NeurIPS')
    }
    // 若跨语种翻译且当前停留在 diff 视图，自动切到「逐句对照」以便精准核验
    if ((nextMode === 'zh2en' || nextMode === 'en2zh') && viewMode === 'diff') {
      setViewMode('sentences')
    }
  }

  const addGlossaryItem = () => {
    const tgt = glossTgt.trim()
    if (!tgt) {
      message.warning('请输入需要锁定的目标术语')
      return
    }
    const src = glossSrc.trim()
    setGlossary((prev) => {
      const filtered = prev.filter((g) => g.target.toLowerCase() !== tgt.toLowerCase())
      return [...filtered, { source: src, target: tgt }].slice(0, 25)
    })
    setGlossSrc('')
    setGlossTgt('')
  }

  const handleExtractTerms = async () => {
    if (!boundPids.length) {
      message.warning('请先在左侧下拉框选择 1~3 篇参考论文')
      return
    }
    setExtractingTerms(true)
    try {
      const res = await api<{ terms: GlossaryEntry[] }>('/copilot/polish/terms', {
        method: 'POST',
        body: JSON.stringify({ paper_ids: boundPids }),
      })
      const incoming = res.terms || []
      if (!incoming.length) {
        message.info('未能从所选论文中提取出新术语')
        return
      }
      setGlossary((prev) => {
        const seen = new Set(prev.map((g) => g.target.toLowerCase()))
        const merged = [...prev]
        for (const t of incoming) {
          if (t.target && !seen.has(t.target.toLowerCase())) {
            seen.add(t.target.toLowerCase())
            merged.push(t)
          }
        }
        return merged.slice(0, 25)
      })
      message.success(`已从关联论文提取并锁定 ${incoming.length} 组核心领域术语`)
    } catch (e) {
      message.error((e as Error).message || '术语提取失败')
    } finally {
      setExtractingTerms(false)
    }
  }

  const runPolish = async () => {
    const clean = sourceText.trim()
    if (clean.length < 2) {
      message.warning('请先粘贴至少 2 个字符的学术段落，或点击「填入示例段落」')
      return
    }
    if (clean.length > MAX_CHARS) {
      message.warning(`当前输入 ${clean.length} 字符，超过单次 ${MAX_CHARS} 字符上限，请分段处理`)
      return
    }

    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setLoading(true)
    setLoadingStage(
      telemetry.formulas + telemetry.citations > 0
        ? `已锁定 ${telemetry.formulas} 处公式与 ${telemetry.citations} 处引用 → 正在执行 ${venue} 学术润色与完整性核验…`
        : `正在按「${venue}」规范执行学术润色与逐句对齐…`,
    )
    try {
      const res = await api<PolishApiRes>('/copilot/polish', {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify({
          text: clean,
          mode,
          venue,
          intensity,
          section_type: sectionType,
          glossary: glossary.map((g) => ({ source: g.source, target: g.target })),
          custom_instruction: customInstr.trim(),
          paper_ids: boundPids,
        }),
      })
      const snap: PolishSnapshot = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        label: `${MODE_META[res.mode].label} · ${clean.slice(0, 14)}`,
        source: res.source || clean,
        polished: res.polished || res.english || '',
        mode: res.mode || mode,
        venue: (res.venue as PolishVenue) || venue,
        intensity: (res.intensity as PolishIntensity) || intensity,
        sectionType: (res.section_type as PolishSection) || sectionType,
        sentences: res.sentences || [],
        notes: res.notes || [],
        integrity: res.integrity,
      }
      pushSnapshot(snap)
      setCritique(null)
      if (snap.integrity?.status === 'warning') {
        message.warning('已完成润色，但完整性护盾检测到需要注意的提示，请查看右侧上方详情')
      } else {
        message.success('学术润色完成，LaTeX 公式、引用与数值完整性核验通过')
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      message.error((e as Error).message || '学术润色请求失败')
    } finally {
      if (abortRef.current === ctrl) {
        setLoading(false)
        setLoadingStage('')
      }
    }
  }

  const runRefine = async (quickInstr?: string) => {
    const instr = (quickInstr ?? refineText).trim()
    if (!currentSnap || !instr) {
      message.warning('请输入要继续精修的具体要求')
      return
    }
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setRefining(true)
    try {
      const res = await api<PolishApiRes>('/copilot/polish/refine', {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify({
          source_text: currentSnap.source,
          current_polished: effectiveOutput || currentSnap.polished,
          instruction: instr,
          mode: currentSnap.mode,
          venue: currentSnap.venue,
          glossary: glossary.map((g) => ({ source: g.source, target: g.target })),
        }),
      })
      const snap: PolishSnapshot = {
        ...currentSnap,
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        label: `精修 · ${instr.slice(0, 12)}`,
        polished: res.polished || res.english || '',
        sentences: res.sentences || [],
        notes: res.notes || [],
        integrity: res.integrity,
      }
      pushSnapshot(snap)
      setRefineText('')
      message.success('已完成本轮增量精修并重新通过完整性护盾校验')
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      message.error((e as Error).message || '多轮精修失败')
    } finally {
      if (abortRef.current === ctrl) setRefining(false)
    }
  }

  const runCritique = async () => {
    const target = (effectiveOutput || sourceText).trim()
    if (target.length < 10) {
      message.warning('请先输入或生成至少 10 个字符的学术文稿再进行审稿人诊断')
      return
    }
    setCritiquing(true)
    try {
      const res = await api<CritiqueResult>('/copilot/polish/critique', {
        method: 'POST',
        body: JSON.stringify({
          text: target,
          venue,
          section_type: sectionType,
        }),
      })
      setCritique(res)
      message.success(`审稿人 5 维诊断完成（综合评分 ${res.overall_score}/100）`)
    } catch (e) {
      message.error((e as Error).message || '审稿人诊断失败')
    } finally {
      setCritiquing(false)
    }
  }

  const restoreHistory = (idx: number) => {
    const snap = history[idx]
    if (!snap) return
    setHistIdx(idx)
    setSourceText(snap.source)
    setMode(snap.mode)
    setVenue(snap.venue)
    setIntensity(snap.intensity)
    setSectionType(snap.sectionType)
  }

  const buildBilingualMarkdown = () => {
    if (!currentSnap) return ''
    const header = `# Academic Polish Export (${currentSnap.venue} · ${MODE_META[currentSnap.mode].label})\n\n`
    const body = `## Polished Manuscript\n\n${effectiveOutput}\n\n## Sentence-by-Sentence Alignment\n\n`
    const rows = currentSnap.sentences
      .map(
        (s, i) =>
          `### Sentence ${i + 1}${revertedMap[i] ? ' (Reverted to Original)' : ''}\n- **Source**: ${s.src}\n- **Polished**: ${s.dst}${s.note ? `\n- **Note**: ${s.note}` : ''}`,
      )
      .join('\n\n')
    const notes = currentSnap.notes.length
      ? `\n\n## Revision Notes\n\n${currentSnap.notes.map((n) => `- ${n}`).join('\n')}\n`
      : ''
    return header + body + rows + notes
  }

  const curMeta = MODE_META[mode]
  const isSameLangSnap = currentSnap ? currentSnap.mode === 'en2en' || currentSnap.mode === 'zh2zh' : false

  const exportMenuItems = [
    {
      key: 'copy_final',
      label: revertedCount > 0 ? `复制定制成品（保留 ${revertedCount} 句原稿）` : '复制无损 LaTeX 成品',
      icon: <Copy size={13} />,
      onClick: () => void copySafe(effectiveOutput, '学术成品'),
    },
    {
      key: 'tex',
      label: '导出 LaTeX 段落 (.tex)',
      icon: <Download size={13} />,
      onClick: () => {
        downloadTextFile(`polished_${sectionType}.tex`, effectiveOutput, 'text/x-tex;charset=utf-8')
        message.success('已导出 .tex 文件')
      },
    },
    {
      key: 'md',
      label: '导出双语逐句对照稿 (.md)',
      icon: <Download size={13} />,
      onClick: () => {
        downloadTextFile(`polished_${sectionType}_bilingual.md`, buildBilingualMarkdown(), 'text/markdown;charset=utf-8')
        message.success('已导出双语逐句对照 Markdown')
      },
    },
    { type: 'divider' as const },
    {
      key: 'promote',
      label: '送回左侧原稿框继续二轮编辑',
      icon: <ArrowLeftRight size={13} />,
      onClick: () => {
        if (!effectiveOutput) return
        setSourceText(effectiveOutput)
        if (currentSnap?.mode === 'zh2en') setMode('en2en')
        else if (currentSnap?.mode === 'en2zh') setMode('zh2zh')
        message.success('已送回左侧编辑框，可直接继续精修或换强度润色')
      },
    },
    ...(onSendToOutline
      ? [
          {
            key: 'outline',
            label: '写入「论文大纲」构想区',
            icon: <FilePenLine size={13} />,
            onClick: () => onSendToOutline(effectiveOutput),
          },
        ]
      : []),
  ]

  const integ = currentSnap?.integrity

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 顶部四维学术控制栏 + 可折叠术语表与文献绑定 */}
      <Card className="sa-panel" size="small" styles={{ body: { padding: '11px 14px' } }}>
        <Space direction="vertical" style={{ width: '100%' }} size={9}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Space size={8} wrap>
              <Segmented
                size="small"
                disabled={loading || refining}
                value={mode}
                onChange={(v) => handleModeChange(v as PolishMode)}
                options={(Object.keys(MODE_META) as PolishMode[]).map((k) => ({
                  value: k,
                  label: MODE_META[k].label,
                }))}
              />
              <Select
                size="small"
                value={venue}
                onChange={(v) => setVenue(v as PolishVenue)}
                style={{ width: 152 }}
                options={[
                  { value: 'IEEE / NeurIPS', label: 'IEEE / NeurIPS' },
                  { value: 'ACL / EMNLP', label: 'ACL / EMNLP' },
                  { value: 'Nature / Science', label: 'Nature / Science' },
                  { value: 'CVPR / ICCV', label: 'CVPR / ICCV' },
                  { value: '中文顶刊 / 国自然', label: '中文顶刊 / 国自然' },
                  { value: '博硕士学位论文', label: '博硕士学位论文' },
                ]}
              />
              <Select
                size="small"
                value={intensity}
                onChange={(v) => setIntensity(v as PolishIntensity)}
                style={{ width: 112 }}
                options={[
                  { value: 'light', label: '轻度纠错' },
                  { value: 'standard', label: '顶会润色' },
                  { value: 'deep', label: '深度重写' },
                  { value: 'concise', label: '精简降重' },
                ]}
              />
              <Select
                size="small"
                value={sectionType}
                onChange={(v) => setSectionType(v as PolishSection)}
                style={{ width: 126 }}
                options={[
                  { value: 'general', label: '通用章节' },
                  { value: 'abstract', label: 'Abstract 摘要' },
                  { value: 'introduction', label: 'Introduction' },
                  { value: 'related_work', label: 'Related Work' },
                  { value: 'method', label: 'Method 方法' },
                  { value: 'experiment', label: 'Experiment' },
                  { value: 'caption', label: '图表 Caption' },
                  { value: 'rebuttal', label: 'Rebuttal 回复' },
                ]}
              />
              <Button
                size="small"
                type="text"
                icon={termPanelOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                onClick={() => setTermPanelOpen((v) => !v)}
              >
                术语锁定{glossary.length > 0 ? ` (${glossary.length})` : ''}
              </Button>
            </Space>

            <Space size={6} wrap>
              <Tooltip title="撤销上一润色版本">
                <Button
                  size="small"
                  type="text"
                  icon={<Undo2 size={13} />}
                  disabled={histIdx >= history.length - 1}
                  onClick={() => restoreHistory(histIdx + 1)}
                />
              </Tooltip>
              <Tooltip title="重做下一润色版本">
                <Button
                  size="small"
                  type="text"
                  icon={<Redo2 size={13} />}
                  disabled={histIdx <= 0}
                  onClick={() => restoreHistory(histIdx - 1)}
                />
              </Tooltip>
              {history.length > 1 && (
                <Dropdown
                  menu={{
                    items: history.map((h, idx) => ({
                      key: h.id,
                      label: (
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 12 }}>
                          <span style={{ fontWeight: idx === histIdx ? 600 : 400 }}>
                            {idx === histIdx ? '● ' : ''}
                            {h.label}
                          </span>
                          <Text type="secondary" style={{ fontSize: 11 }}>
                            {h.createdAt}
                          </Text>
                        </div>
                      ),
                      onClick: () => restoreHistory(idx),
                    })),
                  }}
                >
                  <Button size="small" type="text" icon={<History size={13} />}>
                    {history.length}
                  </Button>
                </Dropdown>
              )}
              <Button
                size="small"
                icon={<Stethoscope size={13} />}
                loading={critiquing}
                disabled={loading || refining}
                onClick={() => void runCritique()}
              >
                审稿人挑刺
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<Sparkles size={13} />}
                loading={loading}
                onClick={() => void runPolish()}
              >
                {curMeta.btn}
              </Button>
            </Space>
          </div>

          {/* 可折叠：库内论文术语提取 + 锁定术语表 + 附加写作指令 */}
          {termPanelOpen && (
            <div
              style={{
                borderTop: '1px solid rgba(226, 232, 240, 0.85)',
                paddingTop: 9,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Select
                  mode="multiple"
                  size="small"
                  allowClear
                  showSearch
                  maxCount={3}
                  optionFilterProp="label"
                  maxTagCount="responsive"
                  prefix={<BookOpen size={12} />}
                  placeholder="绑定 1~3 篇库内论文对齐领域术语（可选）"
                  style={{ flex: '1 1 260px', minWidth: 220, maxWidth: 420 }}
                  value={boundPids}
                  onChange={setBoundPids}
                  options={readyPapers.map((p) => ({
                    value: p.id,
                    label: `${formatPaperTitle(p.title || p.filename)}${p.year ? ` (${p.year})` : ''}`,
                  }))}
                />
                <Button
                  size="small"
                  icon={<BookOpen size={12} />}
                  loading={extractingTerms}
                  disabled={!boundPids.length}
                  onClick={() => void handleExtractTerms()}
                >
                  提取并锁定论文术语
                </Button>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flex: '1 1 260px' }}>
                  <Input
                    size="small"
                    placeholder="原词（如 混合检索）"
                    value={glossSrc}
                    onChange={(e) => setGlossSrc(e.target.value)}
                    style={{ maxWidth: 140 }}
                  />
                  <Input
                    size="small"
                    placeholder="锁定目标词（如 hybrid retrieval）"
                    value={glossTgt}
                    onChange={(e) => setGlossTgt(e.target.value)}
                    onPressEnter={addGlossaryItem}
                    style={{ maxWidth: 185 }}
                  />
                  <Button size="small" icon={<Plus size={12} />} onClick={addGlossaryItem}>
                    锁定
                  </Button>
                </div>
              </div>

              {glossary.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Text type="secondary" style={{ fontSize: 11.5 }}>
                    已锁定术语：
                  </Text>
                  {glossary.map((g, idx) => (
                    <span
                      key={`${g.target}_${idx}`}
                      className="sa-pill"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}
                      title={g.note || ''}
                    >
                      <span>{g.source ? `${g.source} → ${g.target}` : g.target}</span>
                      <button
                        type="button"
                        style={{
                          border: 'none',
                          background: 'transparent',
                          cursor: 'pointer',
                          padding: 0,
                          color: '#64748b',
                          display: 'inline-flex',
                        }}
                        onClick={() => setGlossary((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                  <Button size="small" type="link" style={{ padding: 0, height: 'auto', fontSize: 11.5 }} onClick={() => setGlossary([])}>
                    清空
                  </Button>
                </div>
              )}

              <Input
                size="small"
                allowClear
                prefix={<Wand2 size={12} style={{ color: '#64748b' }} />}
                placeholder="可选附加写作要求：如「通篇采用 We 主动语态」「强调实时性与低显存优势」（留空按默认顶会规则执行）"
                value={customInstr}
                onChange={(e) => setCustomInstr(e.target.value)}
              />
            </div>
          )}
        </Space>
      </Card>

      {/* 双栏主工作台：左稿输入 + 右侧四视图结果与护盾 */}
      <div className="sa-two-col" style={{ alignItems: 'start' }}>
        {/* 左栏：学术原稿编辑器 + 实时保护检测 + Abstract 词数预算 */}
        <Card
          className="sa-panel"
          size="small"
          title={
            <Space size={6}>
              <Languages size={14} style={{ color: '#2563eb' }} />
              <span>{curMeta.inTitle}</span>
            </Space>
          }
          extra={
            <Space size={6}>
              <button
                type="button"
                className="sa-filter-btn"
                style={{ padding: '1px 10px', fontSize: 12 }}
                onClick={() => setSourceText(SAMPLES[mode])}
              >
                填入含公式示例
              </button>
              {sourceText && (
                <Button size="small" type="text" icon={<Trash2 size={12} />} onClick={() => setSourceText('')}>
                  清空
                </Button>
              )}
            </Space>
          }
        >
          <Space direction="vertical" style={{ width: '100%' }} size={8}>
            <Input.TextArea
              rows={13}
              placeholder={curMeta.placeholder}
              value={sourceText}
              onChange={(e) => setSourceText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void runPolish()
                }
              }}
              style={{ fontSize: 13.5, lineHeight: 1.75 }}
            />

            {/* 底部实时统计与 LaTeX 护盾预检 */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <Space size={6} wrap>
                <span className="sa-pill" style={{ fontSize: 11.5 }}>
                  {telemetry.words} 词 · {telemetry.sentences} 句 ·{' '}
                  <span style={{ color: telemetry.chars > MAX_CHARS ? '#dc2626' : undefined }}>
                    {telemetry.chars}/{MAX_CHARS} 字符
                  </span>
                </span>
                {(telemetry.formulas > 0 || telemetry.citations > 0 || telemetry.macros > 0) && (
                  <Tooltip title="润色前将以不可变哨兵自动锁定这些 LaTeX 片段，润色后原样还原并执行完整性核验">
                    <span className="sa-pill accent" style={{ fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <ShieldCheck size={12} />
                      自动锁定 {telemetry.formulas} 公式 · {telemetry.citations} 引用
                      {telemetry.macros > 0 ? ` · ${telemetry.macros} 宏` : ''}
                    </span>
                  </Tooltip>
                )}
              </Space>
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                Ctrl+Enter 快捷润色
              </Text>
            </div>

            {sectionType === 'abstract' && telemetry.words > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
                <Text type="secondary" style={{ whiteSpace: 'nowrap' }}>
                  Abstract 建议预算 (≤250词)：
                </Text>
                <Progress
                  percent={Math.min(100, Math.round((telemetry.words / 250) * 100))}
                  size="small"
                  status={telemetry.words > 260 ? 'exception' : 'normal'}
                  format={() => `${telemetry.words}/250`}
                  style={{ marginBottom: 0, flex: 1 }}
                />
              </div>
            )}
          </Space>
        </Card>

        {/* 右栏：四视图成品台 + 完整性护盾 + 多轮精修 */}
        <Card
          className="sa-panel"
          size="small"
          title={curMeta.outTitle}
          extra={
            currentSnap && (
              <Space size={6} wrap>
                <Segmented
                  size="small"
                  value={viewMode}
                  onChange={(v) => setViewMode(v as typeof viewMode)}
                  options={[
                    { value: 'clean', label: '纯净预览' },
                    ...(isSameLangSnap ? [{ value: 'diff', label: '修订对比' }] : []),
                    { value: 'sentences', label: `逐句对照 (${currentSnap.sentences.length})` },
                    { value: 'latex', label: 'LaTeX 源码' },
                  ]}
                />
                <Button
                  size="small"
                  icon={<Copy size={13} />}
                  onClick={() => void copySafe(effectiveOutput, '润色成品')}
                >
                  复制
                </Button>
                <Dropdown menu={{ items: exportMenuItems }}>
                  <Button size="small" type="primary" ghost icon={<Download size={13} />}>
                    导出
                  </Button>
                </Dropdown>
              </Space>
            )
          }
        >
          {loading ? (
            <div style={{ padding: '56px 18px', textAlign: 'center' }}>
              <Spin size="large" />
              <div style={{ marginTop: 14, fontWeight: 600, color: '#16181d', fontSize: 13.5 }}>
                {loadingStage || '正在执行顶会学术润色与完整性核验…'}
              </div>
              <Button
                size="small"
                type="text"
                style={{ marginTop: 10 }}
                onClick={() => {
                  abortRef.current?.abort()
                  setLoading(false)
                }}
              >
                取消本次请求
              </Button>
            </div>
          ) : currentSnap ? (
            <Space direction="vertical" style={{ width: '100%' }} size={10}>
              {/* LaTeX 与数值完整性护盾状态条 */}
              {integ && (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 6,
                    padding: '6px 10px',
                    borderRadius: 10,
                    background: integ.status === 'verified' ? '#f0fdf4' : '#fffbeb',
                    border: `1px solid ${integ.status === 'verified' ? '#bbf7d0' : '#fde68a'}`,
                    fontSize: 12,
                  }}
                >
                  <Space size={6} wrap>
                    {integ.status === 'verified' ? (
                      <ShieldCheck size={14} style={{ color: '#15803d' }} />
                    ) : (
                      <AlertTriangle size={14} style={{ color: '#d97706' }} />
                    )}
                    <span style={{ fontWeight: 600, color: integ.status === 'verified' ? '#166534' : '#92400e' }}>
                      {integ.status === 'verified' ? '护盾核验通过' : '完整性提醒'}
                    </span>
                    <span style={{ color: '#475569' }}>
                      公式 {integ.formulas_dst}/{integ.formulas_src} · 引用 {integ.citations_dst}/{integ.citations_src}
                      {integ.metrics.chunks_used > 1 ? ` · 长文分段 ${integ.metrics.chunks_used} 段` : ''}
                    </span>
                  </Space>
                  <span style={{ fontSize: 11.5, color: '#334155', fontVariantNumeric: 'tabular-nums' }}>
                    {integ.metrics.src_words} → <b>{integ.metrics.dst_words}</b> 词（
                    {integ.metrics.delta_pct > 0 ? `+${integ.metrics.delta_pct}%` : `${integ.metrics.delta_pct}%`}）
                  </span>
                </div>
              )}

              {integ &&
                (integ.missing_tokens.length > 0 ||
                  integ.numeric_warnings.length > 0 ||
                  integ.balance_warnings.length > 0 ||
                  integ.glossary_missed.length > 0) && (
                  <Alert
                    type="warning"
                    showIcon
                    message="请人工复核以下保真提醒"
                    description={
                      <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12 }}>
                        {integ.missing_tokens.map((t, i) => (
                          <li key={`m_${i}`}>未检出原稿 LaTeX/引用片段：<code>{t}</code></li>
                        ))}
                        {integ.numeric_warnings.map((w, i) => (
                          <li key={`n_${i}`}>{w}</li>
                        ))}
                        {integ.balance_warnings.map((w, i) => (
                          <li key={`b_${i}`}>{w}</li>
                        ))}
                        {integ.glossary_missed.length > 0 && (
                          <li>未命中的锁定术语：{integ.glossary_missed.join('；')}</li>
                        )}
                      </ul>
                    }
                  />
                )}

              {revertedCount > 0 && (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '5px 10px',
                    borderRadius: 9,
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    fontSize: 12,
                    color: '#1e40af',
                  }}
                >
                  <span>已在「逐句对照」中选择保留 {revertedCount} 句原稿，复制与导出将自动采用定制拼合版本。</span>
                  <Button size="small" type="link" style={{ padding: 0, height: 'auto' }} onClick={() => setRevertedMap({})}>
                    全部采纳润色
                  </Button>
                </div>
              )}

              {/* 四大输出视图 */}
              {viewMode === 'clean' && (
                <div
                  style={{
                    fontSize: 14,
                    lineHeight: 1.82,
                    padding: '6px 4px',
                    maxHeight: 420,
                    overflowY: 'auto',
                  }}
                >
                  <MarkdownView content={effectiveOutput} academicProse />
                </div>
              )}

              {viewMode === 'diff' && isSameLangSnap && (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <Text type="secondary" style={{ fontSize: 11.5 }}>
                      绿色为新增/润色替换，红色删除线为原稿删改（完整呈现全部段落，无截断）
                    </Text>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: '#475569' }}>
                      <Switch size="small" checked={showDeletions} onChange={setShowDeletions} />
                      显示删改原文
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 14,
                      lineHeight: 1.88,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      padding: '10px 12px',
                      borderRadius: 12,
                      background: '#fbfdff',
                      border: '1px solid #e2e8f0',
                      maxHeight: 400,
                      overflowY: 'auto',
                    }}
                  >
                    {diffSegments.map((seg, idx) => {
                      if (seg.kind === 'eq') return <React.Fragment key={idx}>{seg.text}</React.Fragment>
                      if (seg.kind === 'add') {
                        return (
                          <span key={idx} className="sa-diff-add">
                            {seg.text}
                          </span>
                        )
                      }
                      if (!showDeletions) return null
                      return (
                        <span key={idx} className="sa-diff-del">
                          {seg.text}
                        </span>
                      )
                    })}
                  </div>
                </div>
              )}

              {viewMode === 'sentences' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 430, overflowY: 'auto', paddingRight: 2 }}>
                  {currentSnap.sentences.map((s, idx) => {
                    const isReverted = Boolean(revertedMap[idx])
                    const tagMeta = TAG_STYLE[s.tag] || TAG_STYLE.academic
                    return (
                      <div
                        key={idx}
                        className={`sa-polish-sentence-card ${isReverted ? 'is-reverted' : ''}`}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 5 }}>
                          <Space size={6}>
                            <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }}>#{idx + 1}</span>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                padding: '1px 7px',
                                borderRadius: 999,
                                background: tagMeta.bg,
                                color: tagMeta.color,
                              }}
                            >
                              {tagMeta.label}
                            </span>
                            {s.note && (
                              <Text type="secondary" style={{ fontSize: 11.5 }}>
                                {s.note}
                              </Text>
                            )}
                          </Space>
                          <Button
                            size="small"
                            type={isReverted ? 'default' : 'text'}
                            icon={isReverted ? <Check size={12} /> : <RotateCcw size={12} />}
                            onClick={() => setRevertedMap((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                          >
                            {isReverted ? '恢复润色句' : '保留原句'}
                          </Button>
                        </div>
                        <div style={{ fontSize: 12.5, color: '#64748b', lineHeight: 1.6, marginBottom: 4 }}>
                          <Text strong style={{ fontSize: 11.5, color: '#94a3b8' }}>原句：</Text>
                          {s.src}
                        </div>
                        <div
                          style={{
                            fontSize: 13.5,
                            color: isReverted ? '#94a3b8' : '#0f172a',
                            textDecoration: isReverted ? 'line-through' : 'none',
                            lineHeight: 1.68,
                          }}
                        >
                          <Text strong style={{ fontSize: 11.5, color: '#0f766e' }}>润色：</Text>
                          {s.dst}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {viewMode === 'latex' && (
                <div>
                  <Text type="secondary" style={{ fontSize: 11.5, display: 'block', marginBottom: 6 }}>
                    原样无损纯文本 / LaTeX 源码（可直接粘贴至 Overleaf .tex 编辑器）
                  </Text>
                  <pre className="sa-code-block light" style={{ maxHeight: 380, userSelect: 'all' }}>
                    {effectiveOutput}
                  </pre>
                </div>
              )}

              {/* 多轮自然语言增量精修条 */}
              <div
                style={{
                  padding: '9px 11px',
                  borderRadius: 12,
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', gap: 6 }}>
                  <Input
                    size="small"
                    placeholder="想继续打磨？输入精修要求（如：再精简 15%、把第二句改成客观被动语态、控制到 200 词内）…"
                    value={refineText}
                    onChange={(e) => setRefineText(e.target.value)}
                    onPressEnter={() => void runRefine()}
                  />
                  <Button
                    size="small"
                    type="primary"
                    icon={<Wand2 size={13} />}
                    loading={refining}
                    onClick={() => void runRefine()}
                  >
                    继续精修
                  </Button>
                </div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {QUICK_REFINES.map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="sa-filter-btn"
                      style={{ fontSize: 11, padding: '1px 8px' }}
                      disabled={refining}
                      onClick={() => void runRefine(q)}
                    >
                      {q.slice(0, 14)}
                    </button>
                  ))}
                </div>
              </div>

              {/* 中文修改说明 */}
              {currentSnap.notes.length > 0 && (
                <div
                  style={{
                    padding: '9px 12px',
                    borderRadius: 12,
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: '#1e293b', marginBottom: 4 }}>
                    润色与学术表达说明
                  </div>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.72, color: '#334155' }}>
                    {currentSnap.notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}
            </Space>
          ) : (
            <Empty
              description="粘贴段落或点「填入含公式示例」开始润色；自动锁定 LaTeX 公式、\\cite{} 与实验数值零破坏，并提供逐句对照、修订对比与审稿人挑刺。"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          )}
        </Card>
      </div>

      {/* 顶会审稿人 5 维挑刺诊断卡片（点击「审稿人挑刺」后展开） */}
      {critique && (
        <Card
          className="sa-panel"
          size="small"
          title={
            <Space size={8}>
              <Stethoscope size={15} style={{ color: '#0d9488' }} />
              <span>{critique.venue} 审稿人视角 5 维质量诊断</span>
              <span
                className="sa-pill primary"
                style={{
                  background: critique.overall_score >= 85 ? '#dcfce7' : critique.overall_score >= 70 ? '#eff6ff' : '#fef3c7',
                  color: critique.overall_score >= 85 ? '#166534' : critique.overall_score >= 70 ? '#1d4ed8' : '#92400e',
                }}
              >
                综合评分 {critique.overall_score} / 100
              </span>
            </Space>
          }
          extra={
            <Button size="small" type="text" icon={<X size={13} />} onClick={() => setCritique(null)}>
              收起
            </Button>
          }
        >
          <Space direction="vertical" style={{ width: '100%' }} size={10}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              {(
                [
                  ['clarity', '表达清晰度'],
                  ['conciseness', '语言精炼度'],
                  ['academic_tone', '顶会学术规范'],
                  ['logic_flow', '逻辑衔接度'],
                  ['claim_rigor', '论断严谨度'],
                ] as const
              ).map(([k, lbl]) => (
                <div key={k} style={{ padding: '7px 10px', borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
                    <span style={{ color: '#475569' }}>{lbl}</span>
                    <b>{critique.scores[k]}</b>
                  </div>
                  <Progress
                    percent={critique.scores[k]}
                    showInfo={false}
                    size="small"
                    strokeColor={critique.scores[k] >= 85 ? '#10b981' : critique.scores[k] >= 70 ? '#2563eb' : '#f59e0b'}
                    style={{ marginBottom: 0 }}
                  />
                </div>
              ))}
            </div>

            {critique.summary && (
              <div style={{ fontSize: 13, lineHeight: 1.7, color: '#1e293b', padding: '7px 11px', background: '#f0fdfa', borderRadius: 10, borderLeft: '3px solid #0d9488' }}>
                <b>审稿总评：</b>
                {critique.summary}
              </div>
            )}

            {critique.issues.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {critique.issues.map((it, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: '8px 11px',
                      borderRadius: 10,
                      background: '#ffffff',
                      border: '1px solid #e2e8f0',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: 10,
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 1.65 }}>
                      <Space size={6} style={{ marginBottom: 3 }}>
                        <span
                          className="sa-pill"
                          style={{
                            fontSize: 11,
                            background: it.severity === 'high' ? '#fee2e2' : it.severity === 'medium' ? '#fef3c7' : '#f1f5f9',
                            color: it.severity === 'high' ? '#b91c1c' : it.severity === 'medium' ? '#b45309' : '#475569',
                          }}
                        >
                          {it.severity === 'high' ? '重要' : it.severity === 'medium' ? '建议' : '细节'} · {it.category}
                        </span>
                        {it.quote && (
                          <Text code style={{ fontSize: 11.5 }}>
                            “{it.quote}”
                          </Text>
                        )}
                      </Space>
                      <div style={{ color: '#334155' }}>{it.issue}</div>
                      {it.suggestion && (
                        <div style={{ color: '#0f766e', marginTop: 2 }}>
                          <b>修改方向：</b>
                          {it.suggestion}
                        </div>
                      )}
                    </div>
                    {currentSnap && it.suggestion && (
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        loading={refining}
                        onClick={() => void runRefine(`针对审稿意见（${it.category}）：${it.suggestion}`)}
                      >
                        按此精修
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Space>
        </Card>
      )}
    </div>
  )
}
