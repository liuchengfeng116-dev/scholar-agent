import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Progress,
  Select,
  Space,
  Spin,
  Tabs,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Compass,
  Copy,
  Download,
  FilePenLine,
  FlaskConical,
  Gavel,
  GitBranch,
  GitFork,
  Languages,
  Layers,
  Lightbulb,
  Link2,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import type { CollectionItem, Paper } from '../types'
import { formatBibtex } from '../utils/citation'
import { formatPaperTitle } from '../utils/format'
import {
  BatchImportStickyBar,
  ExternalPaperCard,
  ImportReportAlert,
  SOURCE_LABELS,
  copyText,
  paperKey,
  useExternalPaperImport,
  type ExternalPaperHit,
} from './ExternalPaperCard'

const { Title, Text } = Typography

export interface IdeaScorecard {
  novelty: number
  feasibility: number
  impact: number
  differentiation: number
  verdict: string
  killer_weaknesses: Array<{ risk: string; severity: 'high' | 'medium' | 'low' | string; mitigation: string }>
}

export interface IdeaHypothesis {
  id?: string
  title: string
  claim?: string
  mechanism?: string
  baseline_gap?: string
  risk_level?: 'low' | 'medium' | 'high' | string
  detail: string
}

export interface IdeaExperimentPlan {
  datasets: string[]
  baselines: string[]
  metrics: string[]
  ablations: string[]
  compute_estimate: string
}

export interface IdeaDirection {
  id: string
  title: string
  stage: string
  why: string
  search_query: string
  used_query?: string
  relaxed?: boolean
  keywords: string[]
  extension_question: string
  papers: ExternalPaperHit[]
}

export interface IdeaLocalMatch {
  id: number
  title: string
  year: number | null
  venue?: string
  arxiv_id: string
  similarity: number
  reason?: string
  match_method?: string
}

export interface IdeaBoundPaper {
  id: number
  title: string
  year: number | null
  venue?: string
  arxiv_id: string
}

export interface IdeaGuideResult {
  idea: string
  focus_direction: string
  refined_topic: string
  english_working_title?: string
  problem_diagnosis: string
  scorecard?: IdeaScorecard
  innovation_hypotheses: IdeaHypothesis[]
  experiment_plan?: IdeaExperimentPlan
  directions: IdeaDirection[]
  roadmap: Array<{ step: number; phase?: string; title: string; detail: string }>
  followup_prompts: string[]
  bound_papers?: IdeaBoundPaper[]
  local_matches: IdeaLocalMatch[]
  constraints?: {
    target_venue?: string
    compute_budget?: string
    research_stage?: string
  }
  source_status?: Record<string, string>
  elapsed_ms?: number
  cached?: boolean
}

export interface IdeaCritiqueResult {
  overall_decision: string
  decision_label_zh: string
  summary: string
  revised_scores: {
    novelty: number
    feasibility: number
    impact: number
    differentiation: number
  }
  closest_competitors: Array<{
    title: string
    overlap_risk: 'high' | 'medium' | 'low' | string
    overlap_analysis: string
    differentiation_advice: string
  }>
  reviewer_attacks: Array<{
    category: string
    severity: 'fatal' | 'major' | 'minor' | string
    question: string
    concrete_defense: string
  }>
  pivot_suggestions: Array<{
    title: string
    rationale: string
    focus_prompt: string
  }>
  elapsed_ms?: number
}

interface IdeaConstraints {
  target_venue: string
  compute_budget: string
  research_stage: string
}

interface IdeaSession {
  id: string
  title: string
  updatedAt: number
  trail: IdeaGuideResult[]
  activeTrailIdx: number
  selectedHypIdx: number
  boundPaperIds: number[]
  constraints: IdeaConstraints
  critiques: Record<number, IdeaCritiqueResult>
}

export interface IdeaJumpPayload {
  idea: string
  paperIds?: number[]
  seq: number
}

const DEFAULT_CONSTRAINTS: IdeaConstraints = {
  target_venue: '',
  compute_budget: '',
  research_stage: '',
}

const IDEA_PRESETS: Array<{ tag: string; text: string }> = [
  {
    tag: 'RAG · 抗幻觉',
    text: '结合引用图谱拓扑与多智能体核查，降低大模型在长篇学术论文问答中的事实幻觉',
  },
  {
    tag: 'Agent · 低开销',
    text: '轻量化大模型 Agent 在复杂工具调用规划中如何通过动态路由与早期剪枝降低推理步数与 Token 成本',
  },
  {
    tag: '多模态 · 解析',
    text: '面向双栏与扫描版科学文献的多模态公式与跨页表格结构化抽取方法，兼顾端侧推理速度',
  },
  {
    tag: 'AI4S · 科学发现',
    text: '结合几何等变图神经网络与大语言模型先验，在少样本条件下加速新材料与分子性质预测',
  },
]

const VENUE_OPTIONS = [
  { value: '', label: '目标档次：不限' },
  { value: 'NeurIPS / ICML / ICLR / ACL 顶会', label: 'NeurIPS / ICLR / ACL 顶会' },
  { value: 'IEEE TPAMI / Nature 子刊 / SCI 一区', label: 'SCI 一区 / 顶级期刊' },
  { value: '高水平本科毕设 / 学科竞赛创新项目', label: '毕设 / 国赛创新落地' },
]

const BUDGET_OPTIONS = [
  { value: '', label: '算力预算：不限' },
  { value: '仅调用大模型 API 或单卡 24G（无需全量微调）', label: '单卡 24G / API 轻量级' },
  { value: '2~4 张 4090 / A100（可做 LoRA 微调与中等规模评测）', label: '2–4 卡中规模实验' },
  { value: '多机多卡算力充足（可做预训练或大规模强化学习）', label: '多卡集群算力充足' },
]

const STAGE_OPTIONS = [
  { value: '', label: '科研阶段：不限' },
  { value: '0→1 寻找选题方向与高价值切入点', label: '0→1 开题破局' },
  { value: '已有初步思路，需要查撞车并强化方法差异化', label: '强化差异化防撞车' },
  { value: '准备冲刺投稿，聚焦强基线对比与关键消融设计', label: '冲刺投稿补实验' },
]

const PROGRESS_STAGES = [
  '① 本地文献库全量语义 Grounding 与锚点局限提取',
  '② AI4S 导师拆解命题 · 4 维审稿评估 · 实验蓝图规划',
  '③ 独立搜索池 4 方向并发检索 arXiv / OpenAlex / S2',
  '④ Cross-Encoder 相关性精排与本地库状态实时对齐',
]

function stageTone(stage: string): 'warn' | 'primary' | 'accent' | 'violet' | '' {
  if (stage.includes('基石')) return 'warn'
  if (stage.includes('主流') || stage.includes('方法')) return 'primary'
  if (stage.includes('前沿') || stage.includes('突破')) return 'accent'
  if (stage.includes('交叉') || stage.includes('创新')) return 'violet'
  return ''
}

function scoreColor(val: number): string {
  if (val >= 80) return '#0d9488'
  if (val >= 65) return '#2563eb'
  if (val >= 50) return '#d97706'
  return '#dc2626'
}

function decisionPillTone(decision: string): 'accent' | 'primary' | 'warn' | '' {
  const d = decision.toLowerCase()
  if (d.includes('strong accept') || d.includes('weak accept')) return 'accent'
  if (d.includes('borderline')) return 'primary'
  if (d.includes('reject')) return 'warn'
  return ''
}

function downloadTextFile(filename: string, content: string, mime = 'text/markdown;charset=utf-8') {
  try {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    message.success(`已导出 ${filename}`)
  } catch {
    copyText(content, '浏览器下载受限，已改为复制到剪贴板')
  }
}

function loadInitialSessions(userId: number): IdeaSession[] {
  const v2Key = `scholar_idea_sessions_v2_${userId}`
  try {
    const raw = localStorage.getItem(v2Key)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed) && parsed.length > 0) {
        return (parsed as IdeaSession[]).slice(0, 10)
      }
    }
  } catch {
    /* ignore */
  }
  // 无损迁移旧版单轨迹 localStorage
  try {
    const v1Raw = localStorage.getItem(`scholar_idea_trail_v1_${userId}`)
    if (v1Raw) {
      const parsed = JSON.parse(v1Raw) as unknown
      if (Array.isArray(parsed) && parsed.length > 0) {
        const trail = (parsed as IdeaGuideResult[]).slice(-8)
        return [
          {
            id: `sess_${Date.now()}`,
            title: (trail[0]?.refined_topic || trail[0]?.idea || '历史选题').slice(0, 32),
            updatedAt: Date.now(),
            trail,
            activeTrailIdx: trail.length - 1,
            selectedHypIdx: 0,
            boundPaperIds: [],
            constraints: { ...DEFAULT_CONSTRAINTS },
            critiques: {},
          },
        ]
      }
    }
  } catch {
    /* ignore */
  }
  return []
}

function buildProposalMarkdown(guide: IdeaGuideResult, critique?: IdeaCritiqueResult | null): string {
  const lines: string[] = [
    `# ${guide.refined_topic}`,
    guide.english_working_title ? `> **Working Title**: ${guide.english_working_title}` : '',
    '',
    `## 1. 研究动机与问题诊断`,
    `- **原始想法**：${guide.idea}`,
    guide.focus_direction ? `- **当前聚焦方向**：${guide.focus_direction}` : '',
    '',
    guide.problem_diagnosis || '',
    '',
  ]

  if (guide.scorecard) {
    const sc = guide.scorecard
    lines.push(
      `## 2. 顶会审稿视角四维可行性评估`,
      `| 维度 | 评分 (0-100) |`,
      `|---|---:|`,
      `| 新颖性 (Novelty) | ${sc.novelty} |`,
      `| 可行性 (Feasibility) | ${sc.feasibility} |`,
      `| 影响力 (Impact) | ${sc.impact} |`,
      `| 差异化 (Differentiation) | ${sc.differentiation} |`,
      '',
      `**综合判词**：${sc.verdict}`,
      '',
    )
    if (sc.killer_weaknesses?.length) {
      lines.push(`### 潜在致命审稿隐患与缓解策略`)
      sc.killer_weaknesses.forEach((w, i) => {
        lines.push(`${i + 1}. **[${w.severity.toUpperCase()}] ${w.risk}**`)
        if (w.mitigation) lines.push(`   - 破局对策：${w.mitigation}`)
      })
      lines.push('')
    }
  }

  if (guide.innovation_hypotheses?.length) {
    lines.push(`## 3. 结构化可证伪创新假设`)
    guide.innovation_hypotheses.forEach((h, i) => {
      lines.push(`### 假设 ${i + 1}：${h.title}`)
      if (h.claim) lines.push(`- **核心主张**：${h.claim}`)
      if (h.mechanism) lines.push(`- **技术机制**：${h.mechanism}`)
      if (h.baseline_gap) lines.push(`- **突破基线瓶颈**：${h.baseline_gap}`)
      if (!h.claim && h.detail) lines.push(`- **说明**：${h.detail}`)
      lines.push('')
    })
  }

  if (guide.experiment_plan) {
    const ep = guide.experiment_plan
    lines.push(`## 4. 最小可行实验蓝图（MVP Blueprint）`)
    if (ep.datasets?.length) lines.push(`- **推荐数据集**：${ep.datasets.join('；')}`)
    if (ep.baselines?.length) lines.push(`- **必打基线**：${ep.baselines.join('；')}`)
    if (ep.metrics?.length) lines.push(`- **核心指标**：${ep.metrics.join('；')}`)
    if (ep.ablations?.length) lines.push(`- **关键消融**：${ep.ablations.join('；')}`)
    if (ep.compute_estimate) lines.push(`- **算力与周期估算**：${ep.compute_estimate}`)
    lines.push('')
  }

  if (guide.directions?.length) {
    lines.push(`## 5. 四层定向文献调研清单`)
    guide.directions.forEach((d, idx) => {
      lines.push(`### 方向 ${idx + 1}（${d.stage}）：${d.title}`)
      lines.push(`- **调研目的**：${d.why}`)
      lines.push(`- **检索式**：\`${d.used_query || d.search_query}\``)
      d.papers.forEach((p) => {
        const meta = [p.authors, p.year, p.venue, p.arxiv_id ? `arXiv:${p.arxiv_id}` : '', p.doi ? `DOI:${p.doi}` : '']
          .filter(Boolean)
          .join(' · ')
        lines.push(`  - **${p.title}** (${meta})`)
      })
      lines.push('')
    })
  }

  if (guide.roadmap?.length) {
    lines.push(`## 6. 分阶段落地路线图`)
    guide.roadmap.forEach((r) => {
      lines.push(`${r.step}. **${r.phase ? `[${r.phase}] ` : ''}${r.title}**：${r.detail}`)
    })
    lines.push('')
  }

  if (critique) {
    lines.push(
      `## 7. 审稿人压力测试报告（${critique.overall_decision} · ${critique.decision_label_zh}）`,
      critique.summary,
      '',
    )
    if (critique.closest_competitors?.length) {
      lines.push(`### 最接近竞品撞车核查`)
      critique.closest_competitors.forEach((c) => {
        lines.push(`- **${c.title}**（撞车风险：${c.overlap_risk}）：${c.overlap_analysis} → 差异化建议：${c.differentiation_advice}`)
      })
      lines.push('')
    }
    if (critique.reviewer_attacks?.length) {
      lines.push(`### Reviewer #2 质询与破局防御`)
      critique.reviewer_attacks.forEach((a, i) => {
        lines.push(`${i + 1}. **[${a.category} / ${a.severity}]** ${a.question}`)
        lines.push(`   - 防御与改写策略：${a.concrete_defense}`)
      })
      lines.push('')
    }
  }

  return lines.filter((x) => x !== undefined).join('\n')
}

interface Props {
  userId?: number
  papers: Paper[]
  allPapers?: Paper[]
  activeCollection?: CollectionItem | null
  onCollectionsChanged?: () => void
  ideaJump?: IdeaJumpPayload
  onLibraryChanged: () => void
  onOpenReader: (paperId: number, page?: number) => void
  onOpenLibrary?: () => void
  onSearchKeyword?: (query: string) => void
  onAskPaper?: (paperId: number) => void
  onAskPapers?: (paperIds: number[]) => void
  onBuildGraphPapers?: (paperIds: number[]) => void
  onSendIdeaToOutline?: (idea: string, paperIds?: number[]) => void
  onSendIdeaToDiagram?: (idea: string, paperIds?: number[]) => void
  onSendIdeaToPolish?: (text: string, paperIds?: number[]) => void
}

export const IdeaStudio: React.FC<Props> = ({
  userId = 0,
  papers,
  allPapers,
  activeCollection = null,
  onCollectionsChanged,
  ideaJump,
  onLibraryChanged,
  onOpenReader,
  onOpenLibrary,
  onSearchKeyword,
  onAskPaper,
  onAskPapers,
  onBuildGraphPapers,
  onSendIdeaToOutline,
  onSendIdeaToDiagram,
  onSendIdeaToPolish,
}) => {
  const storageKey = `scholar_idea_sessions_v2_${userId}`
  const [sessions, setSessions] = useState<IdeaSession[]>(() => loadInitialSessions(userId))
  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    const init = loadInitialSessions(userId)
    return init[0]?.id || ''
  })

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || null,
    [sessions, activeSessionId],
  )

  const [ideaInput, setIdeaInput] = useState<string>(() => {
    const init = loadInitialSessions(userId)
    return init[0]?.trail[0]?.idea || ''
  })
  const [boundPaperIds, setBoundPaperIds] = useState<number[]>(() => {
    const init = loadInitialSessions(userId)
    return init[0]?.boundPaperIds || []
  })
  const [constraints, setConstraints] = useState<IdeaConstraints>(() => {
    const init = loadInitialSessions(userId)
    return init[0]?.constraints || { ...DEFAULT_CONSTRAINTS }
  })
  const [arrivalNotice, setArrivalNotice] = useState<string>('')

  const [guiding, setGuiding] = useState(false)
  const [progressStage, setProgressStage] = useState(0)
  const [extensionInput, setExtensionInput] = useState('')
  const [activeTab, setActiveTab] = useState<'papers' | 'blueprint' | 'critique'>('papers')
  const [stageFilter, setStageFilter] = useState<string>('all')

  // 单方向在线检索式编辑与秒级刷新状态
  const [dirQueryDrafts, setDirQueryDrafts] = useState<Record<string, string>>({})
  const [dirRefreshing, setDirRefreshing] = useState<Record<string, boolean>>({})

  // 审稿人压力测试加载状态
  const [critiquing, setCritiquing] = useState(false)

  const ideaAbortRef = useRef<AbortController | null>(null)
  const lastJumpSeqRef = useRef(0)

  const imp = useExternalPaperImport(allPapers || papers, onLibraryChanged, {
    collectionId: activeCollection?.id ?? null,
    collectionName: activeCollection?.name || '',
    onCollectionChanged: onCollectionsChanged,
  })

  // 持久化多会话（最多 10 个）
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(sessions.slice(0, 10)))
    } catch {
      /* ignore quota */
    }
  }, [sessions, storageKey])

  // 活文献索引：彻底杜绝显示已删除的本地论文
  const readyPapers = useMemo(() => papers.filter((p) => p.status === 'ready'), [papers])
  const readyPaperMap = useMemo(() => new Map(readyPapers.map((p) => [p.id, p])), [readyPapers])

  // 当全局 papers 变化时，过滤已删除的绑定论文 ID
  useEffect(() => {
    setBoundPaperIds((prev) => {
      const filtered = prev.filter((id) => readyPaperMap.has(id))
      return filtered.length === prev.length ? prev : filtered
    })
  }, [readyPaperMap])

  // 响应上游模块（精读 / 问答 / 图谱 / Ctrl+K）带入的新想法与锚点文献
  useEffect(() => {
    if (!ideaJump || ideaJump.seq <= 0 || ideaJump.seq === lastJumpSeqRef.current) return
    if (!ideaJump.idea.trim()) return
    lastJumpSeqRef.current = ideaJump.seq
    setIdeaInput(ideaJump.idea)
    const validPids = (ideaJump.paperIds || []).filter((id) => readyPaperMap.has(id)).slice(0, 6)
    if (validPids.length > 0) {
      setBoundPaperIds(validPids)
      setArrivalNotice(`已载入来自上游模块的研究灵感，并自动绑定 ${validPids.length} 篇关联锚点文献（按 Ctrl+Enter 立即剖析）`)
    } else {
      setArrivalNotice('已载入来自上游模块的研究灵感，可补充约束条件或按 Ctrl+Enter 立即剖析')
    }
    setActiveSessionId('')
    imp.clearSelection()
    imp.setLastImportReport(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ideaJump, readyPaperMap])

  // 4 阶段加载动画节拍器
  useEffect(() => {
    if (!guiding) {
      setProgressStage(0)
      return
    }
    setProgressStage(0)
    const timer = window.setInterval(() => {
      setProgressStage((prev) => (prev < PROGRESS_STAGES.length - 1 ? prev + 1 : prev))
    }, 2600)
    return () => window.clearInterval(timer)
  }, [guiding])

  useEffect(() => {
    return () => {
      ideaAbortRef.current?.abort()
    }
  }, [])

  const currentGuide: IdeaGuideResult | null = useMemo(() => {
    if (!activeSession) return null
    const idx = activeSession.activeTrailIdx
    if (idx < 0 || idx >= activeSession.trail.length) return activeSession.trail[activeSession.trail.length - 1] || null
    return activeSession.trail[idx] || null
  }, [activeSession])

  const currentCritique: IdeaCritiqueResult | null = useMemo(() => {
    if (!activeSession) return null
    return activeSession.critiques?.[activeSession.activeTrailIdx] || null
  }, [activeSession])

  const selectedHypIdx = activeSession?.selectedHypIdx ?? 0
  const selectedHyp: IdeaHypothesis | null =
    currentGuide?.innovation_hypotheses?.[selectedHypIdx] || currentGuide?.innovation_hypotheses?.[0] || null

  // 切换当前 guide 时同步各方向检索式草稿
  useEffect(() => {
    if (!currentGuide) {
      setDirQueryDrafts({})
      return
    }
    const nextDrafts: Record<string, string> = {}
    for (const d of currentGuide.directions) {
      nextDrafts[d.id] = d.used_query || d.search_query
    }
    setDirQueryDrafts(nextDrafts)
    setStageFilter('all')
  }, [currentGuide])

  // 实时过滤未删除的绑定文献与自动命中本地库文献
  const liveBoundPapers = useMemo(
    () => (currentGuide?.bound_papers || []).filter((p) => readyPaperMap.has(p.id)),
    [currentGuide, readyPaperMap],
  )
  const liveLocalMatches = useMemo(
    () => (currentGuide?.local_matches || []).filter((m) => readyPaperMap.has(m.id)),
    [currentGuide, readyPaperMap],
  )

  // 收集当前方案相关的全部本地文献 ID（绑定锚点 + 本地命中 + 4 方向中已在库/刚导入论文）用于下游无损交接
  const collectRelevantPaperIds = useCallback((): number[] => {
    const ids = new Set<number>()
    for (const pid of boundPaperIds) {
      if (readyPaperMap.has(pid)) ids.add(pid)
    }
    for (const bp of liveBoundPapers) ids.add(bp.id)
    for (const lm of liveLocalMatches) ids.add(lm.id)
    if (currentGuide) {
      for (const d of currentGuide.directions) {
        for (const p of d.papers) {
          const st = imp.resolveLibState(p)
          if (st.inLibrary && st.paperId && st.status !== 'failed') {
            ids.add(st.paperId)
          }
        }
      }
    }
    return Array.from(ids).slice(0, 12)
  }, [boundPaperIds, readyPaperMap, liveBoundPapers, liveLocalMatches, currentGuide, imp])

  const updateActiveSession = useCallback(
    (updater: (s: IdeaSession) => IdeaSession) => {
      if (!activeSessionId) return
      setSessions((prev) => prev.map((s) => (s.id === activeSessionId ? updater(s) : s)))
    },
    [activeSessionId],
  )

  const selectSession = (sess: IdeaSession) => {
    setActiveSessionId(sess.id)
    setIdeaInput(sess.trail[0]?.idea || '')
    setBoundPaperIds((sess.boundPaperIds || []).filter((id) => readyPaperMap.has(id)))
    setConstraints(sess.constraints || { ...DEFAULT_CONSTRAINTS })
    setArrivalNotice('')
    setActiveTab('papers')
    imp.clearSelection()
    imp.setLastImportReport(null)
  }

  const startNewSession = () => {
    setActiveSessionId('')
    setIdeaInput('')
    setBoundPaperIds([])
    setArrivalNotice('')
    setExtensionInput('')
    setActiveTab('papers')
    imp.clearSelection()
    imp.setLastImportReport(null)
  }

  const deleteSession = (sessId: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== sessId)
      if (activeSessionId === sessId) {
        const fallback = next[0] || null
        setActiveSessionId(fallback?.id || '')
        setIdeaInput(fallback?.trail[0]?.idea || '')
        setBoundPaperIds(fallback ? fallback.boundPaperIds.filter((id) => readyPaperMap.has(id)) : [])
        setConstraints(fallback?.constraints || { ...DEFAULT_CONSTRAINTS })
      }
      return next
    })
    imp.clearSelection()
    imp.setLastImportReport(null)
  }

  const switchTrailNode = (idx: number) => {
    imp.clearSelection()
    imp.setLastImportReport(null)
    updateActiveSession((s) => ({
      ...s,
      activeTrailIdx: idx,
      selectedHypIdx: 0,
    }))
  }

  const cancelGuiding = () => {
    ideaAbortRef.current?.abort()
    ideaAbortRef.current = null
    setGuiding(false)
    message.info('已取消本次剖析，先前的结果已完整保留')
  }

  const runIdeaGuide = async (opts?: {
    idea?: string
    focusDirection?: string
    append?: boolean
    forceRefresh?: boolean
  }) => {
    const baseIdea = (opts?.idea ?? ideaInput).trim()
    if (baseIdea.length < 4) {
      message.warning('请先输入一段清晰的研究想法或问题（至少 4 个有效字符）')
      return
    }
    ideaAbortRef.current?.abort()
    const ctrl = new AbortController()
    ideaAbortRef.current = ctrl
    setGuiding(true)
    setArrivalNotice('')

    // 真分支历史：仅截取到当前活跃节点（activeTrailIdx），绝不把已废弃的旧分支发给后端！
    const baseBranch =
      opts?.append && activeSession
        ? activeSession.trail.slice(0, activeSession.activeTrailIdx + 1)
        : []
    const history = baseBranch.map((g) =>
      g.focus_direction ? `${g.refined_topic}（深化：${g.focus_direction}）` : g.refined_topic,
    )

    try {
      const res = await api<IdeaGuideResult>('/scout/idea-guide', {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify({
          idea: baseIdea,
          focus_direction: opts?.focusDirection || '',
          extension_history: history,
          paper_ids: boundPaperIds,
          target_venue: constraints.target_venue,
          compute_budget: constraints.compute_budget,
          research_stage: constraints.research_stage,
          force_refresh: Boolean(opts?.forceRefresh),
        }),
      })

      imp.clearSelection()
      imp.setLastImportReport(null)
      setExtensionInput('')
      setActiveTab('papers')

      if (opts?.append && activeSession) {
        const nextTrail = [...baseBranch, res].slice(-8)
        const nextIdx = nextTrail.length - 1
        // 清理被分支截断后的旧 critique 缓存
        const nextCritiques: Record<number, IdeaCritiqueResult> = {}
        for (const [kStr, val] of Object.entries(activeSession.critiques || {})) {
          const kNum = Number(kStr)
          if (kNum < nextIdx) nextCritiques[kNum] = val
        }
        setSessions((prev) =>
          prev.map((s) =>
            s.id === activeSession.id
              ? {
                  ...s,
                  updatedAt: Date.now(),
                  trail: nextTrail,
                  activeTrailIdx: nextIdx,
                  selectedHypIdx: 0,
                  boundPaperIds: [...boundPaperIds],
                  constraints: { ...constraints },
                  critiques: nextCritiques,
                }
              : s,
          ),
        )
      } else {
        const newId = `sess_${Date.now()}`
        const newSess: IdeaSession = {
          id: newId,
          title: (res.refined_topic || baseIdea).slice(0, 32),
          updatedAt: Date.now(),
          trail: [res],
          activeTrailIdx: 0,
          selectedHypIdx: 0,
          boundPaperIds: [...boundPaperIds],
          constraints: { ...constraints },
          critiques: {},
        }
        setSessions((prev) => [newSess, ...prev].slice(0, 10))
        setActiveSessionId(newId)
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        message.error((e as Error).message)
      }
    } finally {
      if (ideaAbortRef.current === ctrl) {
        setGuiding(false)
      }
    }
  }

  // 单方向在线微调检索式并秒级刷新（排除其他 3 个方向已展示论文）
  const handleRefreshDirection = async (dir: IdeaDirection) => {
    if (!currentGuide || !activeSession) return
    const q = (dirQueryDrafts[dir.id] || dir.search_query || '').trim()
    if (q.length < 2) {
      message.warning('请输入至少 2 个字符的检索词')
      return
    }
    const excludeKeys: string[] = []
    for (const other of currentGuide.directions) {
      if (other.id === dir.id) continue
      for (const p of other.papers) {
        excludeKeys.push(paperKey(p))
      }
    }
    setDirRefreshing((prev) => ({ ...prev, [dir.id]: true }))
    try {
      const res = await api<{
        search_query: string
        used_query: string
        relaxed: boolean
        source_status: Record<string, string>
        papers: ExternalPaperHit[]
        elapsed_ms: number
      }>('/scout/idea-refresh-direction', {
        method: 'POST',
        body: JSON.stringify({
          direction_title: dir.title,
          search_query: q,
          exclude_keys: excludeKeys,
          limit: 4,
        }),
      })
      updateActiveSession((s) => {
        const nextTrail = s.trail.map((g, idx) => {
          if (idx !== s.activeTrailIdx) return g
          return {
            ...g,
            directions: g.directions.map((d) =>
              d.id === dir.id
                ? {
                    ...d,
                    search_query: res.search_query,
                    used_query: res.used_query,
                    relaxed: res.relaxed,
                    papers: res.papers,
                  }
                : d,
            ),
          }
        })
        return { ...s, trail: nextTrail, updatedAt: Date.now() }
      })
      message.success(`已刷新「${dir.stage}」文献（${res.papers.length} 篇 · ${(res.elapsed_ms / 1000).toFixed(1)}s）`)
    } catch (e) {
      message.error(`刷新方向失败：${(e as Error).message}`)
    } finally {
      setDirRefreshing((prev) => ({ ...prev, [dir.id]: false }))
    }
  }

  // 启动基于本轮真实检出论文的顶会审稿人压力测试
  const handleRunCritique = async () => {
    if (!currentGuide || !activeSession) return
    setCritiquing(true)
    try {
      const retrieved: Array<Record<string, unknown>> = []
      for (const d of currentGuide.directions) {
        for (const p of d.papers) {
          retrieved.push({
            title: p.title,
            year: p.year,
            venue: p.venue,
            citations: p.citations,
            abstract: (p.abstract || '').slice(0, 320),
            direction_stage: d.stage,
          })
        }
      }
      const res = await api<IdeaCritiqueResult>('/scout/idea-critique', {
        method: 'POST',
        body: JSON.stringify({
          idea: currentGuide.idea,
          refined_topic: currentGuide.refined_topic,
          problem_diagnosis: currentGuide.problem_diagnosis,
          innovation_hypotheses: currentGuide.innovation_hypotheses,
          experiment_plan: currentGuide.experiment_plan || {},
          retrieved_papers: retrieved.slice(0, 16),
          target_venue: currentGuide.constraints?.target_venue || constraints.target_venue,
          compute_budget: currentGuide.constraints?.compute_budget || constraints.compute_budget,
        }),
      })
      updateActiveSession((s) => ({
        ...s,
        updatedAt: Date.now(),
        critiques: { ...(s.critiques || {}), [s.activeTrailIdx]: res },
      }))
      message.success('审稿人压力测试完成')
    } catch (e) {
      message.error(`压力测试失败：${(e as Error).message}`)
    } finally {
      setCritiquing(false)
    }
  }

  // 全部外部推荐论文统计与方向筛选
  const totalExternalPapers = useMemo(
    () => (currentGuide ? currentGuide.directions.reduce((acc, d) => acc + d.papers.length, 0) : 0),
    [currentGuide],
  )

  const visibleDirections = useMemo(() => {
    if (!currentGuide) return []
    if (stageFilter === 'all') return currentGuide.directions
    return currentGuide.directions.filter((d) => d.stage === stageFilter)
  }, [currentGuide, stageFilter])

  const selectImportablePapers = (hits: ExternalPaperHit[], label: string) => {
    const next = { ...imp.selectedMap }
    let added = 0
    for (const h of hits) {
      const st = imp.resolveLibState(h)
      if ((!st.inLibrary || st.status === 'failed') && h.has_pdf) {
        next[paperKey(h)] = h
        added += 1
      }
    }
    imp.setSelectedMap(next)
    if (added > 0) message.success(`已勾选${label} ${added} 篇可直下论文`)
    else message.info(`${label}无可勾选的新增开放 PDF 论文`)
  }

  const handleExportBibtexAll = () => {
    if (!currentGuide) return
    const allHits = currentGuide.directions.flatMap((d) => d.papers)
    if (!allHits.length) {
      message.warning('当前暂无可导出的外部推荐论文')
      return
    }
    const bib = allHits.map((h) => formatBibtex(h)).join('\n\n')
    downloadTextFile('idea_references.bib', bib, 'text/plain;charset=utf-8')
  }

  const handleExportProposal = () => {
    if (!currentGuide) return
    const md = buildProposalMarkdown(currentGuide, currentCritique)
    downloadTextFile('research_proposal.md', md)
  }

  const handleHandoffOutline = () => {
    if (!currentGuide || !onSendIdeaToOutline) return
    const hypText = selectedHyp
      ? `\n主攻创新假设：${selectedHyp.title} — ${selectedHyp.claim || selectedHyp.detail}${selectedHyp.mechanism ? `（技术机制：${selectedHyp.mechanism}）` : ''}`
      : ''
    const expText = currentGuide.experiment_plan?.datasets?.length
      ? `\n拟验证数据集与基线：${currentGuide.experiment_plan.datasets.slice(0, 3).join('、')}；基线：${(currentGuide.experiment_plan.baselines || []).slice(0, 3).join('、')}`
      : ''
    const payload = `${currentGuide.refined_topic}${currentGuide.english_working_title ? ` (${currentGuide.english_working_title})` : ''}\n${currentGuide.problem_diagnosis}${hypText}${expText}`
    onSendIdeaToOutline(payload, collectRelevantPaperIds())
  }

  const handleHandoffDiagram = () => {
    if (!currentGuide || !onSendIdeaToDiagram) return
    const hypText = selectedHyp
      ? `${selectedHyp.title}：${selectedHyp.mechanism || selectedHyp.claim || selectedHyp.detail}`
      : currentGuide.innovation_hypotheses.map((h) => h.title).join('、')
    onSendIdeaToDiagram(`${currentGuide.refined_topic}\n核心架构机制：${hypText}`, collectRelevantPaperIds())
  }

  const handleHandoffPolish = () => {
    if (!currentGuide || !onSendIdeaToPolish) return
    const draft = [
      currentGuide.english_working_title ? `Title: ${currentGuide.english_working_title}` : '',
      `研究命题：${currentGuide.refined_topic}`,
      currentGuide.problem_diagnosis,
      selectedHyp ? `核心创新假设（${selectedHyp.title}）：${selectedHyp.claim || selectedHyp.detail}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
    onSendIdeaToPolish(draft, collectRelevantPaperIds())
  }

  const degradedSources = useMemo(() => {
    const st = currentGuide?.source_status || {}
    return Object.entries(st)
      .filter(([, v]) => v && v !== 'ok')
      .map(
        ([name, v]) =>
          `${SOURCE_LABELS[name] || name}(${v === 'rate_limited' ? '限流' : v === 'timeout' ? '超时' : '降级'})`,
      )
  }, [currentGuide])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
      <BatchImportStickyBar
        count={imp.selectedItems.length}
        loading={imp.batchImporting}
        onClear={imp.clearSelection}
        onImport={() => void imp.handleImportList(imp.selectedItems, true)}
      />

      <ImportReportAlert
        report={imp.lastImportReport}
        onClose={() => imp.setLastImportReport(null)}
        onOpenLibrary={onOpenLibrary}
      />

      {/* 多会话管理条（最多保存 10 个独立选题孵化记录） */}
      {sessions.length > 0 && (
        <div className="sa-idea-session-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
            <Text type="secondary" style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Lightbulb size={13} style={{ color: '#d97706' }} /> 选题档案：
            </Text>
            {sessions.map((s) => {
              const isCur = s.id === activeSessionId
              return (
                <div
                  key={s.id}
                  role="button"
                  tabIndex={0}
                  className={`sa-idea-session-chip ${isCur ? 'is-active' : ''}`}
                  onClick={() => selectSession(s)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') selectSession(s)
                  }}
                >
                  <span className="truncate" style={{ maxWidth: 165 }}>
                    {s.title}
                  </span>
                  {s.trail.length > 1 && <span className="sa-idea-session-turns">{s.trail.length}轮</span>}
                  <button
                    type="button"
                    aria-label="删除该选题档案"
                    className="sa-idea-session-del"
                    onClick={(e) => deleteSession(s.id, e)}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              )
            })}
          </div>
          <Button size="small" icon={<Plus size={13} />} onClick={startNewSession}>
            新选题
          </Button>
        </div>
      )}

      {/* 上游跳转带入提示条 */}
      {arrivalNotice && (
        <Alert
          type="info"
          showIcon
          closable
          onClose={() => setArrivalNotice('')}
          style={{ borderRadius: 14 }}
          message={arrivalNotice}
        />
      )}

      {/* Hero 输入区：想法输入 + 锚点文献绑定 + 研究约束配置 */}
      <div className="sa-visual-hero tone-apricot">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <span className="sa-pill warn">
              <Sparkles size={12} /> 顶会视角选题孵化
            </span>
            <span className="sa-pill primary">全库 Rerank 对齐</span>
            <span className="sa-pill accent">实验蓝图 · 审稿人压力测试</span>
          </div>
          <Title level={4} style={{ margin: '0 0 10px', fontSize: 19, color: '#0f172a', letterSpacing: -0.2 }}>
            输入你的研究想法，获取四维审稿评估、实验蓝图与四层定向真文献
          </Title>

          <Input.TextArea
            rows={3}
            maxLength={2000}
            showCount
            value={ideaInput}
            onChange={(e) => setIdeaInput(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !guiding) {
                e.preventDefault()
                void runIdeaGuide({ append: false })
              }
            }}
            placeholder="例如：我想研究如何结合引用图谱拓扑与多智能体核查，降低大模型在长篇论文问答中的幻觉，同时把推理延迟控制在单卡可接受范围内…（Ctrl+Enter 快捷剖析）"
            style={{ fontSize: 13.5, background: 'rgba(255,255,255,0.94)', marginBottom: 18 }}
          />

          {/* 锚点文献绑定 + 研究约束行 */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
            <Select
              mode="multiple"
              size="small"
              allowClear
              maxCount={6}
              maxTagCount="responsive"
              placeholder={
                readyPapers.length > 0
                  ? '可选：绑定 1~6 篇本地锚点文献（提取摘要与局限性参与规划）'
                  : '本地暂无已解析文献（剖析后可直接勾选导入）'
              }
              disabled={readyPapers.length === 0}
              value={boundPaperIds}
              onChange={(vals) => setBoundPaperIds(vals.slice(0, 6))}
              optionFilterProp="label"
              style={{ flex: '1 1 280px', minWidth: 220 }}
              options={readyPapers.map((p) => ({
                value: p.id,
                label: `${formatPaperTitle(p.title || p.filename).slice(0, 46)}${p.year ? ` (${p.year})` : ''}`,
              }))}
            />
            <Select
              size="small"
              value={constraints.target_venue}
              onChange={(v) => setConstraints((c) => ({ ...c, target_venue: v }))}
              style={{ width: 175 }}
              options={VENUE_OPTIONS}
            />
            <Select
              size="small"
              value={constraints.compute_budget}
              onChange={(v) => setConstraints((c) => ({ ...c, compute_budget: v }))}
              style={{ width: 165 }}
              options={BUDGET_OPTIONS}
            />
            <Select
              size="small"
              value={constraints.research_stage}
              onChange={(v) => setConstraints((c) => ({ ...c, research_stage: v }))}
              style={{ width: 150 }}
              options={STAGE_OPTIONS}
            />
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 1 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                示例灵感：
              </Text>
              {IDEA_PRESETS.map((p) => (
                <Tooltip key={p.tag} title={p.text}>
                  <button
                    type="button"
                    className="sa-filter-btn"
                    style={{ fontSize: 12 }}
                    onClick={() => setIdeaInput(p.text)}
                  >
                    {p.tag}
                  </button>
                </Tooltip>
              ))}
            </div>
            <Space size={8}>
              {currentGuide && !guiding && (
                <Tooltip title="绕过 15 分钟缓存，重新调用大模型规划并拉取最新外部文献">
                  <Button
                    icon={<RefreshCw size={14} />}
                    onClick={() => void runIdeaGuide({ append: false, forceRefresh: true })}
                  >
                    强制重算
                  </Button>
                </Tooltip>
              )}
              <Button
                type="primary"
                loading={guiding}
                icon={<Compass size={15} />}
                onClick={() => void runIdeaGuide({ append: false })}
              >
                深度剖析与定向查文
              </Button>
            </Space>
          </div>
        </div>
        <img src="/art/spot-idea.jpg" alt="选题灵感" className="sa-visual-hero-art" />
      </div>

      {/* 真分支轨迹面包屑 */}
      {activeSession && activeSession.trail.length > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '0 2px' }}>
          <Text type="secondary" style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <GitBranch size={13} style={{ color: '#2563eb' }} /> 延伸轨迹（回溯任意节点再延伸将开启新分支）：
          </Text>
          {activeSession.trail.map((g, idx) => (
            <React.Fragment key={`${g.refined_topic}-${idx}`}>
              {idx > 0 && <ArrowRight size={12} style={{ color: '#94a3b8' }} />}
              <button
                type="button"
                className={`sa-filter-btn ${idx === activeSession.activeTrailIdx ? 'is-active' : ''}`}
                onClick={() => switchTrailNode(idx)}
              >
                {idx === 0 ? '初始命题' : `延伸 ${idx}`}：
                <span className="truncate" style={{ maxWidth: 180 }}>
                  {g.focus_direction || g.refined_topic}
                </span>
              </button>
            </React.Fragment>
          ))}
        </div>
      )}

      {/* 可取消的 4 阶段透明进度卡（绝不抹除旧结果） */}
      {guiding && (
        <Card className="sa-panel" styles={{ body: { padding: '28px 24px' } }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <Space size={12}>
              <Spin />
              <div>
                <div style={{ fontWeight: 600, fontSize: 15, color: '#0f172a' }}>
                  正在执行全链路科研剖析与四层真文献匹配…
                </div>
                <Text type="secondary" style={{ fontSize: 12.5 }}>
                  隔离并发检索引擎 + Cross-Encoder 语义重排，通常 8~16 秒完成
                </Text>
              </div>
            </Space>
            <Button size="small" danger ghost icon={<X size={13} />} onClick={cancelGuiding}>
              取消本次剖析
            </Button>
          </div>
          <div
            style={{
              marginTop: 16,
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 8,
            }}
          >
            {PROGRESS_STAGES.map((label, i) => {
              const done = i < progressStage
              const active = i === progressStage
              return (
                <div
                  key={label}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 12,
                    border: active ? '1px solid #93c5fd' : '1px solid rgba(226, 232, 240, 0.9)',
                    background: done ? '#f0fdfa' : active ? '#eff6ff' : '#f8fafc',
                    color: done ? '#0f766e' : active ? '#1d4ed8' : '#64748b',
                    fontSize: 12,
                    fontWeight: active || done ? 600 : 400,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  {done ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
                  <span>{label}</span>
                </div>
              )
            })}
          </div>
        </Card>
      )}

      {/* 初始空态引导三联卡 */}
      {!guiding && !currentGuide && (
        <div className="sa-guide-trio">
          {[
            {
              icon: <Gavel size={19} />,
              bg: 'linear-gradient(135deg, #fef3c7 0%, #fed7aa 100%)',
              color: '#d97706',
              cardBg: 'linear-gradient(145deg, #ffffff 0%, #fffbeb 100%)',
              title: '01 · 顶会审稿视角四维诊断',
              desc: '拒绝空洞夸奖：从新颖性、可行性、影响力、差异化 4 个维度打分，直指审稿人最可能拒稿的致命隐患与破局对策。',
            },
            {
              icon: <Compass size={19} />,
              bg: 'linear-gradient(135deg, #cffafe 0%, #bfdbfe 100%)',
              color: '#0284c7',
              cardBg: 'linear-gradient(145deg, #ffffff 0%, #f0f9ff 100%)',
              title: '02 · 四层定向真文献与单向微调',
              desc: '按基石、主流、前沿、交叉 4 层并发拉取真实论文并做 Cross-Encoder 精排，支持在线改检索式 3 秒刷新与分片批量入库。',
            },
            {
              icon: <FlaskConical size={19} />,
              bg: 'linear-gradient(135deg, #ede9fe 0%, #ddd6fe 100%)',
              color: '#7c3aed',
              cardBg: 'linear-gradient(145deg, #ffffff 0%, #f5f3ff 100%)',
              title: '03 · 实验蓝图 · 压力测试 · 写作闭环',
              desc: '自动生成数据集/基线/消融蓝图，基于真实竞品发起 Reviewer #2 压力测试，一键导出立项书或直送大纲/绘图/润色。',
            },
          ].map((step) => (
            <div
              key={step.title}
              className="sa-bento-card"
              style={{ cursor: 'default', background: step.cardBg, padding: '20px 22px' }}
            >
              <span className="sa-bento-icon" style={{ background: step.bg, color: step.color }}>
                {step.icon}
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 14.5, color: '#0f172a', marginBottom: 6 }}>{step.title}</div>
                <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.65 }}>{step.desc}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 核心结果工作区 */}
      {!guiding && currentGuide && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 1) 命题诊断 + 四维评估卡 + 创新假设选择器 + 全链路交付动作 */}
          <Card className="sa-panel" styles={{ body: { padding: '18px 20px' } }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 260 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 6, flexWrap: 'wrap' }}>
                  <span className="sa-pill primary">凝练研究命题</span>
                  {currentGuide.focus_direction && (
                    <span className="sa-pill accent">聚焦延伸：{currentGuide.focus_direction}</span>
                  )}
                  {typeof currentGuide.elapsed_ms === 'number' && (
                    <span className="sa-pill" style={{ fontSize: 11, color: '#64748b' }}>
                      {currentGuide.cached ? '缓存秒回' : `耗时 ${(currentGuide.elapsed_ms / 1000).toFixed(1)}s`}
                    </span>
                  )}
                </div>
                <Title level={4} style={{ margin: '0 0 4px', fontSize: 18.5, color: '#0f172a', lineHeight: 1.38 }}>
                  {currentGuide.refined_topic}
                </Title>
                {currentGuide.english_working_title && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                    <Text style={{ fontSize: 12.5, color: '#475569', fontStyle: 'italic' }}>
                      Working Title: {currentGuide.english_working_title}
                    </Text>
                    <Tooltip title="复制英文工作标题">
                      <button
                        type="button"
                        className="sa-inline-action"
                        onClick={() => copyText(currentGuide.english_working_title || '', '已复制英文工作标题')}
                      >
                        <Copy size={11} />
                      </button>
                    </Tooltip>
                  </div>
                )}
              </div>

              <Space size={6} wrap>
                <Button size="small" icon={<Download size={13} />} onClick={handleExportProposal}>
                  导出立项书 (.md)
                </Button>
                <Button size="small" icon={<Copy size={13} />} onClick={handleExportBibtexAll}>
                  导出 BibTeX
                </Button>
                {onSendIdeaToOutline && (
                  <Button size="small" type="primary" ghost icon={<FilePenLine size={13} />} onClick={handleHandoffOutline}>
                    带入论文大纲
                  </Button>
                )}
                {onSendIdeaToDiagram && (
                  <Button size="small" icon={<Layers size={13} />} onClick={handleHandoffDiagram}>
                    画架构草案
                  </Button>
                )}
                {onSendIdeaToPolish && (
                  <Button size="small" icon={<Languages size={13} />} onClick={handleHandoffPolish}>
                    送去学术润色
                  </Button>
                )}
              </Space>
            </div>

            {currentGuide.problem_diagnosis && (
              <div
                style={{
                  margin: '12px 0 14px',
                  padding: '11px 15px',
                  borderLeft: '3px solid #2563eb',
                  background: 'linear-gradient(135deg, #f8fbff 0%, #f1f5f9 100%)',
                  borderRadius: '0 12px 12px 0',
                  fontSize: 13.5,
                  color: '#334155',
                  lineHeight: 1.68,
                }}
              >
                {currentGuide.problem_diagnosis}
              </div>
            )}

            {/* 4 维审稿人可行性评分卡 + 致命隐患 */}
            {currentGuide.scorecard && (
              <div className="sa-score-card" style={{ marginBottom: 14 }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                    gap: 12,
                    marginBottom: 12,
                  }}
                >
                  {[
                    { key: 'novelty', label: '新颖性 Novelty', val: currentGuide.scorecard.novelty },
                    { key: 'feasibility', label: '可行性 Feasibility', val: currentGuide.scorecard.feasibility },
                    { key: 'impact', label: '影响力 Impact', val: currentGuide.scorecard.impact },
                    { key: 'differentiation', label: '差异化 Differentiation', val: currentGuide.scorecard.differentiation },
                  ].map((axis) => (
                    <div key={axis.key} className="sa-score-axis">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
                        <span style={{ fontSize: 12, color: '#475569', fontWeight: 500 }}>{axis.label}</span>
                        <span
                          style={{
                            fontSize: 16,
                            fontWeight: 700,
                            color: scoreColor(axis.val),
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {axis.val}
                        </span>
                      </div>
                      <Progress
                        percent={axis.val}
                        showInfo={false}
                        size="small"
                        strokeColor={scoreColor(axis.val)}
                        trailColor="rgba(226, 232, 240, 0.7)"
                      />
                    </div>
                  ))}
                </div>

                <div style={{ fontSize: 12.5, color: '#1e293b', lineHeight: 1.6, marginBottom: currentGuide.scorecard.killer_weaknesses?.length ? 10 : 0 }}>
                  <Text strong style={{ color: '#1d4ed8' }}>
                    审稿视角总评：
                  </Text>
                  {currentGuide.scorecard.verdict}
                </div>

                {currentGuide.scorecard.killer_weaknesses?.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {currentGuide.scorecard.killer_weaknesses.map((w, i) => (
                      <div key={i} className="sa-weakness-row">
                        <AlertTriangle
                          size={14}
                          style={{ color: w.severity === 'high' ? '#dc2626' : '#d97706', flexShrink: 0, marginTop: 2 }}
                        />
                        <div style={{ fontSize: 12.5, lineHeight: 1.55, flex: 1 }}>
                          <span style={{ fontWeight: 600, color: '#0f172a' }}>隐患 {i + 1}：{w.risk}</span>
                          {w.mitigation && (
                            <div style={{ color: '#0f766e', marginTop: 2 }}>
                              破局对策：{w.mitigation}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 可点选结构化创新假设卡（选中即作为大纲/绘图/润色的主攻假设） */}
            {currentGuide.innovation_hypotheses.length > 0 && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <Text strong style={{ fontSize: 13.5, color: '#0f172a' }}>
                    可证伪创新假设（点选设为「主攻假设」，将自动带入大纲与架构草案）
                  </Text>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))',
                    gap: 11,
                  }}
                >
                  {currentGuide.innovation_hypotheses.map((h, i) => {
                    const isSelected = i === selectedHypIdx
                    const riskTone =
                      h.risk_level === 'high' ? 'warn' : h.risk_level === 'low' ? 'accent' : 'primary'
                    const riskLabel =
                      h.risk_level === 'high' ? '高风险高回报' : h.risk_level === 'low' ? '稳健可落地' : '均衡创新'
                    return (
                      <div
                        key={h.id || i}
                        role="button"
                        tabIndex={0}
                        className={`sa-hyp-card ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => updateActiveSession((s) => ({ ...s, selectedHypIdx: i }))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') updateActiveSession((s) => ({ ...s, selectedHypIdx: i }))
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                          <span className={`sa-pill ${isSelected ? 'primary' : ''}`} style={{ fontSize: 11, fontWeight: 600 }}>
                            {isSelected ? '✓ 当前主攻假设' : `假设 ${i + 1}`}
                          </span>
                          <span className={`sa-pill ${riskTone}`} style={{ fontSize: 10.5 }}>
                            {riskLabel}
                          </span>
                        </div>
                        <div style={{ fontWeight: 600, fontSize: 13.5, color: '#0f172a', marginBottom: 6 }}>
                          {h.title}
                        </div>
                        <div style={{ fontSize: 12.5, color: '#334155', lineHeight: 1.6 }}>
                          {h.claim || h.detail}
                        </div>
                        {h.mechanism && (
                          <div style={{ fontSize: 12, color: '#475569', marginTop: 5, lineHeight: 1.55 }}>
                            <strong style={{ color: '#2563eb' }}>机制：</strong>
                            {h.mechanism}
                          </div>
                        )}
                        {h.baseline_gap && (
                          <div style={{ fontSize: 12, color: '#0f766e', marginTop: 4, lineHeight: 1.5 }}>
                            <strong>突破瓶颈：</strong>
                            {h.baseline_gap}
                          </div>
                        )}
                        <div style={{ marginTop: 9, display: 'flex', justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="sa-inline-action"
                            onClick={(e) => {
                              e.stopPropagation()
                              void runIdeaGuide({
                                idea: currentGuide.idea,
                                focusDirection: `围绕假设「${h.title}」深化验证：${h.claim || h.detail}`,
                                append: true,
                              })
                            }}
                          >
                            <Sparkles size={11} /> 以此假设深挖
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </Card>

          {/* 2) 本地文献资产对齐条（绑定锚点 + Rerank 严选命中；已实时过滤删文） */}
          <Card
            className="sa-panel"
            size="small"
            title={
              <Space size={8} wrap>
                <span>本地文献库资产对齐</span>
                {liveBoundPapers.length > 0 && (
                  <span className="sa-pill violet">
                    <Link2 size={11} /> 已绑定锚点 {liveBoundPapers.length} 篇
                  </span>
                )}
                {liveLocalMatches.length > 0 ? (
                  <span className="sa-pill accent">全库精排命中 {liveLocalMatches.length} 篇</span>
                ) : (
                  <span className="sa-pill" style={{ color: '#64748b' }}>
                    未检出高相关本地文献（宁缺毋滥，绝不凑数）
                  </span>
                )}
              </Space>
            }
            extra={
              liveBoundPapers.length + liveLocalMatches.length > 0 ? (
                <Space size={6}>
                  {onAskPapers && (
                    <Button
                      size="small"
                      icon={<MessageSquareText size={12} />}
                      onClick={() =>
                        onAskPapers([
                          ...liveBoundPapers.map((p) => p.id),
                          ...liveLocalMatches.map((m) => m.id),
                        ])
                      }
                    >
                      联合问答
                    </Button>
                  )}
                  {onBuildGraphPapers && liveBoundPapers.length + liveLocalMatches.length >= 2 && (
                    <Button
                      size="small"
                      icon={<GitFork size={12} />}
                      onClick={() =>
                        onBuildGraphPapers([
                          ...liveBoundPapers.map((p) => p.id),
                          ...liveLocalMatches.map((m) => m.id),
                        ])
                      }
                    >
                      引用图谱
                    </Button>
                  )}
                </Space>
              ) : null
            }
          >
            {liveBoundPapers.length === 0 && liveLocalMatches.length === 0 ? (
              <div style={{ fontSize: 12.5, color: '#64748b', padding: '2px 0' }}>
                当前本地文献库中暂无与该研究想法高度语义契合的论文，建议优先从下方「四层定向查文」勾选相关论文一键入库。
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))', gap: 9 }}>
                {liveBoundPapers.map((bp) => (
                  <div key={`b-${bp.id}`} className="sa-local-match-card is-bound">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="truncate" style={{ fontWeight: 600, fontSize: 13, color: '#0f172a' }} title={bp.title}>
                        {formatPaperTitle(bp.title)}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                        <span style={{ color: '#7c3aed', fontWeight: 600 }}>锚点文献</span>
                        {bp.year ? ` · ${bp.year}` : ''}
                        {bp.arxiv_id ? ` · arXiv:${bp.arxiv_id}` : ''}
                      </div>
                    </div>
                    <Space size={4}>
                      <Button size="small" icon={<BookOpen size={12} />} onClick={() => onOpenReader(bp.id, 1)}>
                        精读
                      </Button>
                      {onAskPaper && (
                        <Button size="small" icon={<MessageSquareText size={12} />} onClick={() => onAskPaper(bp.id)}>
                          提问
                        </Button>
                      )}
                    </Space>
                  </div>
                ))}
                {liveLocalMatches.map((m) => (
                  <div key={`m-${m.id}`} className="sa-local-match-card">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="truncate" style={{ fontWeight: 600, fontSize: 13, color: '#0f172a' }} title={m.title}>
                        {formatPaperTitle(m.title)}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                        {m.year || ''} {m.arxiv_id ? `· arXiv:${m.arxiv_id}` : ''} ·{' '}
                        <span style={{ color: '#0f766e', fontWeight: 600 }}>
                          语义关联 {Math.round(m.similarity * 100)}%
                        </span>
                      </div>
                      {m.reason && (
                        <div className="truncate" style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }} title={m.reason}>
                          {m.reason}
                        </div>
                      )}
                    </div>
                    <Space size={4}>
                      <Button size="small" icon={<BookOpen size={12} />} onClick={() => onOpenReader(m.id, 1)}>
                        精读
                      </Button>
                      {onAskPaper && (
                        <Button size="small" icon={<MessageSquareText size={12} />} onClick={() => onAskPaper(m.id)}>
                          提问
                        </Button>
                      )}
                    </Space>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* 3) 核心三标签工作区：彻底消灭 4,500px 瀑布流 */}
          <Card className="sa-panel" styles={{ body: { padding: '8px 18px 18px' } }}>
            <Tabs
              activeKey={activeTab}
              onChange={(k) => setActiveTab(k as 'papers' | 'blueprint' | 'critique')}
              items={[
                {
                  key: 'papers',
                  label: (
                    <Space size={6}>
                      <Compass size={14} />
                      <span>四层定向查文 ({totalExternalPapers} 篇)</span>
                    </Space>
                  ),
                  children: (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      {degradedSources.length > 0 && (
                        <div style={{ fontSize: 12, color: '#64748b' }}>
                          数据源提示：部分源暂忙（{degradedSources.join('、')}），已自动采用其他源实时融合结果。
                        </div>
                      )}

                      {/* 方向阶段筛选 + 批量全选可导入 */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className={`sa-filter-btn ${stageFilter === 'all' ? 'is-active' : ''}`}
                            onClick={() => setStageFilter('all')}
                          >
                            全部方向 ({currentGuide.directions.length})
                          </button>
                          {currentGuide.directions.map((d) => (
                            <button
                              key={d.id}
                              type="button"
                              className={`sa-filter-btn ${stageFilter === d.stage ? 'is-active' : ''}`}
                              onClick={() => setStageFilter(d.stage)}
                            >
                              {d.stage} ({d.papers.length})
                            </button>
                          ))}
                        </div>
                        <Button
                          size="small"
                          onClick={() =>
                            selectImportablePapers(
                              visibleDirections.flatMap((d) => d.papers),
                              stageFilter === 'all' ? '全部方向' : stageFilter,
                            )
                          }
                        >
                          全选当前视图可导入论文
                        </Button>
                      </div>

                      {visibleDirections.map((dir, dIdx) => {
                        const importableCount = dir.papers.filter((p) => {
                          const st = imp.resolveLibState(p)
                          return (!st.inLibrary || st.status === 'failed') && p.has_pdf
                        }).length
                        return (
                          <div key={dir.id} className="sa-idea-dir-card">
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'flex-start',
                                flexWrap: 'wrap',
                                gap: 10,
                                marginBottom: 8,
                              }}
                            >
                              <div style={{ flex: 1, minWidth: 240 }}>
                                <Space size={7} wrap>
                                  <span className={`sa-pill ${stageTone(dir.stage)}`} style={{ fontWeight: 600 }}>
                                    方向 {dIdx + 1} · {dir.stage}
                                  </span>
                                  <Text strong style={{ fontSize: 15, color: '#0f172a' }}>
                                    {dir.title}
                                  </Text>
                                  {dir.relaxed && (
                                    <Tooltip title="原检索式命中较少，系统已自动宽松提炼核心英文词补全高相关论文">
                                      <span className="sa-pill" style={{ fontSize: 11, color: '#64748b' }}>
                                        已自动宽松补全
                                      </span>
                                    </Tooltip>
                                  )}
                                </Space>
                                <div style={{ fontSize: 13, color: '#475569', marginTop: 6, lineHeight: 1.6 }}>
                                  {dir.why}
                                </div>
                              </div>

                              <Space size={6} wrap>
                                {importableCount > 0 && (
                                  <Button
                                    size="small"
                                    onClick={() => selectImportablePapers(dir.papers, `「${dir.stage}」`)}
                                  >
                                    全选本方向 ({importableCount})
                                  </Button>
                                )}
                                {onSearchKeyword && (
                                  <Button
                                    size="small"
                                    icon={<Search size={13} />}
                                    onClick={() => onSearchKeyword(dirQueryDrafts[dir.id] || dir.search_query)}
                                  >
                                    全网搜更多
                                  </Button>
                                )}
                                <Button
                                  size="small"
                                  type="primary"
                                  ghost
                                  icon={<Sparkles size={13} />}
                                  onClick={() =>
                                    void runIdeaGuide({
                                      idea: currentGuide.idea,
                                      focusDirection: `${dir.title}（${dir.extension_question || dir.why.slice(0, 50)}）`,
                                      append: true,
                                    })
                                  }
                                >
                                  沿此方向延伸
                                </Button>
                              </Space>
                            </div>

                            {/* 单方向在线检索式微调与秒级刷新条 */}
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                flexWrap: 'wrap',
                                marginBottom: 10,
                                padding: '7px 10px',
                                borderRadius: 12,
                                background: '#f8fafc',
                                border: '1px solid rgba(226, 232, 240, 0.85)',
                              }}
                            >
                              <Text type="secondary" style={{ fontSize: 12, flexShrink: 0 }}>
                                检索式：
                              </Text>
                              <Input
                                size="small"
                                value={dirQueryDrafts[dir.id] ?? dir.search_query}
                                onChange={(e) =>
                                  setDirQueryDrafts((prev) => ({ ...prev, [dir.id]: e.target.value }))
                                }
                                onPressEnter={() => void handleRefreshDirection(dir)}
                                style={{ flex: '1 1 220px', maxWidth: 420, fontSize: 12, background: '#ffffff' }}
                              />
                              <Button
                                size="small"
                                loading={Boolean(dirRefreshing[dir.id])}
                                icon={<RefreshCw size={12} />}
                                onClick={() => void handleRefreshDirection(dir)}
                              >
                                刷新本方向
                              </Button>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                {dir.keywords.slice(0, 4).map((kw) => (
                                  <button
                                    key={kw}
                                    type="button"
                                    className="sa-inline-action"
                                    onClick={() => onSearchKeyword?.(kw)}
                                  >
                                    <Search size={10} /> {kw}
                                  </button>
                                ))}
                              </div>
                            </div>

                            {dir.papers.length > 0 ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {dir.papers.map((p) => {
                                  const k = paperKey(p)
                                  return (
                                    <ExternalPaperCard
                                      key={k}
                                      hit={p}
                                      compact
                                      lib={imp.resolveLibState(p)}
                                      checked={Boolean(imp.selectedMap[k])}
                                      importing={Boolean(imp.importingKeys[k])}
                                      isExpanded={Boolean(imp.expandedAbs[k])}
                                      tldr={imp.tldrMap[k]}
                                      showTldr={Boolean(imp.tldrMap[k] && imp.tldrOpen[k])}
                                      tldrLoading={Boolean(imp.tldrLoading[k])}
                                      onToggleSelect={imp.toggleSelect}
                                      onToggleExpand={imp.toggleExpandAbs}
                                      onToggleTldr={(hit) => void imp.handleToggleTldr(hit)}
                                      onHideTldr={imp.hideTldr}
                                      onImportOne={(hit) => void imp.handleImportList([hit], false)}
                                      onOpenReader={onOpenReader}
                                      onAskPaper={onAskPaper}
                                      onOpenLibrary={onOpenLibrary}
                                    />
                                  )
                                })}
                              </div>
                            ) : (
                              <Empty
                                image={Empty.PRESENTED_IMAGE_SIMPLE}
                                description="该检索式暂未命中新文献，可直接修改上方检索式点击「刷新本方向」"
                              />
                            )}

                            {dir.extension_question && (
                              <div
                                style={{
                                  marginTop: 10,
                                  padding: '8px 12px',
                                  borderRadius: 11,
                                  background: 'linear-gradient(135deg, #f8fbff 0%, #f0fdfa 100%)',
                                  border: '1px dashed #cbd5e1',
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: 10,
                                  flexWrap: 'wrap',
                                }}
                              >
                                <Text style={{ fontSize: 12.5, color: '#334155' }}>
                                  <Text strong style={{ color: '#0f766e', fontSize: 12.5 }}>
                                    延伸思考：
                                  </Text>
                                  {dir.extension_question}
                                </Text>
                                <button
                                  type="button"
                                  className="sa-filter-btn"
                                  onClick={() =>
                                    void runIdeaGuide({
                                      idea: currentGuide.idea,
                                      focusDirection: dir.extension_question,
                                      append: true,
                                    })
                                  }
                                >
                                  顺着这个问题深挖 <ArrowRight size={12} />
                                </button>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ),
                },
                {
                  key: 'blueprint',
                  label: (
                    <Space size={6}>
                      <FlaskConical size={14} />
                      <span>最小可行实验蓝图 & 路线图</span>
                    </Space>
                  ),
                  children: (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      {currentGuide.experiment_plan ? (
                        <>
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                              gap: 12,
                            }}
                          >
                            {[
                              { title: '推荐公开数据集 (Datasets)', tone: '#2563eb', items: currentGuide.experiment_plan.datasets },
                              { title: '必打代表性基线 (Baselines)', tone: '#7c3aed', items: currentGuide.experiment_plan.baselines },
                              { title: '核心评测指标 (Metrics)', tone: '#0d9488', items: currentGuide.experiment_plan.metrics },
                              { title: '关键消融实验 (Ablations)', tone: '#d97706', items: currentGuide.experiment_plan.ablations },
                            ].map((box) => (
                              <div key={box.title} className="sa-exp-box">
                                <div style={{ fontWeight: 600, fontSize: 13.5, color: box.tone, marginBottom: 8 }}>
                                  {box.title}
                                </div>
                                {box.items?.length ? (
                                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: '#334155', lineHeight: 1.7 }}>
                                    {box.items.map((it, idx) => (
                                      <li key={idx}>{it}</li>
                                    ))}
                                  </ul>
                                ) : (
                                  <Text type="secondary" style={{ fontSize: 12 }}>
                                    暂无推荐条目
                                  </Text>
                                )}
                              </div>
                            ))}
                          </div>
                          {currentGuide.experiment_plan.compute_estimate && (
                            <div
                              style={{
                                padding: '11px 15px',
                                borderRadius: 14,
                                background: 'linear-gradient(135deg, #eff6ff 0%, #f5f3ff 100%)',
                                border: '1px solid #bfdbfe',
                                fontSize: 13,
                                color: '#1e293b',
                              }}
                            >
                              <Text strong style={{ color: '#1d4ed8' }}>
                                算力与 MVP 验证周期估算：
                              </Text>
                              {currentGuide.experiment_plan.compute_estimate}
                            </div>
                          )}
                        </>
                      ) : (
                        <Empty description="该历史记录生成于旧版本，点击上方「强制重算」即可生成完整实验蓝图" />
                      )}

                      {currentGuide.roadmap.length > 0 && (
                        <div>
                          <Text strong style={{ fontSize: 14, color: '#0f172a', display: 'block', marginBottom: 10 }}>
                            分阶段落地执行路线图
                          </Text>
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                              gap: 10,
                            }}
                          >
                            {currentGuide.roadmap.map((r) => (
                              <div key={r.step} className="sa-exp-box">
                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 6, flexWrap: 'wrap' }}>
                                  <span className="sa-pill primary" style={{ fontWeight: 700 }}>
                                    Step {r.step}
                                  </span>
                                  {r.phase && <span className="sa-pill accent">{r.phase}</span>}
                                </div>
                                <div style={{ fontWeight: 600, fontSize: 13.5, color: '#0f172a', marginBottom: 4 }}>
                                  {r.title}
                                </div>
                                <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.62 }}>{r.detail}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'critique',
                  label: (
                    <Space size={6}>
                      <ShieldAlert size={14} />
                      <span>审稿人压力测试 {currentCritique ? `· ${currentCritique.overall_decision}` : ''}</span>
                    </Space>
                  ),
                  children: (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      {!currentCritique && !critiquing && (
                        <div
                          style={{
                            padding: '28px 22px',
                            borderRadius: 16,
                            background: 'linear-gradient(135deg, #f8fafc 0%, #eff6ff 100%)',
                            border: '1px solid #e2e8f0',
                            textAlign: 'center',
                          }}
                        >
                          <div style={{ fontWeight: 600, fontSize: 15.5, color: '#0f172a', marginBottom: 6 }}>
                            顶会 Area Chair & Reviewer #2 文献实证压力测试
                          </div>
                          <Text type="secondary" style={{ fontSize: 13, display: 'block', maxWidth: 560, margin: '0 auto 14px' }}>
                            系统将把你的研究命题与本轮真实检索到的 {totalExternalPapers} 篇外部论文逐篇比对，检测潜在撞车风险、模拟尖锐拒稿质询，并给出高胜率转向建议。
                          </Text>
                          <Button type="primary" icon={<Gavel size={15} />} onClick={() => void handleRunCritique()}>
                            启动审稿人压力测试
                          </Button>
                        </div>
                      )}

                      {critiquing && (
                        <div style={{ textAlign: 'center', padding: '36px 20px' }}>
                          <Spin size="large" />
                          <div style={{ marginTop: 12, fontWeight: 600, color: '#0f172a' }}>
                            正在模拟 NeurIPS / ACL 审稿人逐篇核查撞车度与攻击点…
                          </div>
                        </div>
                      )}

                      {!critiquing && currentCritique && (
                        <>
                          <div className="sa-score-card">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
                              <Space size={8} wrap>
                                <span
                                  className={`sa-pill ${decisionPillTone(currentCritique.overall_decision)}`}
                                  style={{ fontSize: 13, fontWeight: 700, padding: '2px 12px' }}
                                >
                                  {currentCritique.overall_decision}
                                </span>
                                <Text strong style={{ fontSize: 14.5, color: '#0f172a' }}>
                                  {currentCritique.decision_label_zh}
                                </Text>
                              </Space>
                              <Button size="small" icon={<RefreshCw size={12} />} onClick={() => void handleRunCritique()}>
                                重新压测
                              </Button>
                            </div>
                            <div style={{ fontSize: 13, color: '#334155', lineHeight: 1.68, marginBottom: 12 }}>
                              {currentCritique.summary}
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
                              {(
                                [
                                  ['novelty', '复核新颖性'],
                                  ['feasibility', '复核可行性'],
                                  ['impact', '复核影响力'],
                                  ['differentiation', '复核差异化'],
                                ] as const
                              ).map(([k, lbl]) => {
                                const val = currentCritique.revised_scores[k]
                                const orig = currentGuide.scorecard?.[k]
                                const delta = typeof orig === 'number' ? val - orig : null
                                return (
                                  <div key={k} className="sa-score-axis">
                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#475569' }}>
                                      <span>{lbl}</span>
                                      <span style={{ fontWeight: 700, color: scoreColor(val) }}>
                                        {val}
                                        {delta !== null && delta !== 0 && (
                                          <span style={{ fontSize: 11, marginLeft: 4, color: delta > 0 ? '#0d9488' : '#dc2626' }}>
                                            ({delta > 0 ? `+${delta}` : delta})
                                          </span>
                                        )}
                                      </span>
                                    </div>
                                    <Progress percent={val} showInfo={false} size="small" strokeColor={scoreColor(val)} />
                                  </div>
                                )
                              })}
                            </div>
                          </div>

                          {/* 最接近真实竞品撞车核查 */}
                          {currentCritique.closest_competitors.length > 0 && (
                            <div>
                              <Text strong style={{ fontSize: 14, color: '#0f172a', display: 'block', marginBottom: 8 }}>
                                最接近真实竞品撞车核查（基于本轮真实检出论文）
                              </Text>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {currentCritique.closest_competitors.map((c, idx) => (
                                  <div key={idx} className="sa-critique-attack">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 5 }}>
                                      <span
                                        className={`sa-pill ${c.overlap_risk === 'high' ? 'warn' : c.overlap_risk === 'medium' ? 'primary' : 'accent'}`}
                                        style={{ fontSize: 11, fontWeight: 600 }}
                                      >
                                        撞车风险：{c.overlap_risk === 'high' ? '高' : c.overlap_risk === 'medium' ? '中' : '低'}
                                      </span>
                                      <Text strong style={{ fontSize: 13.5, color: '#0f172a' }}>
                                        {formatPaperTitle(c.title)}
                                      </Text>
                                    </div>
                                    <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.6 }}>
                                      <strong>重叠分析：</strong>
                                      {c.overlap_analysis}
                                    </div>
                                    <div style={{ fontSize: 12.5, color: '#0f766e', marginTop: 4, lineHeight: 1.6 }}>
                                      <strong>拉开差距建议：</strong>
                                      {c.differentiation_advice}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Reviewer #2 攻击与防御 */}
                          {currentCritique.reviewer_attacks.length > 0 && (
                            <div>
                              <Text strong style={{ fontSize: 14, color: '#0f172a', display: 'block', marginBottom: 8 }}>
                                Reviewer #2 尖锐质询与破局防御策略
                              </Text>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {currentCritique.reviewer_attacks.map((a, idx) => (
                                  <div key={idx} className="sa-critique-attack">
                                    <Space size={6} style={{ marginBottom: 5 }}>
                                      <span className={`sa-pill ${a.severity === 'fatal' ? 'warn' : 'primary'}`} style={{ fontSize: 11 }}>
                                        {a.severity === 'fatal' ? '致命质疑' : a.severity === 'major' ? '主要质疑' : '次要建议'}
                                      </span>
                                      <span className="sa-pill" style={{ fontSize: 11 }}>
                                        {a.category}
                                      </span>
                                    </Space>
                                    <div style={{ fontWeight: 600, fontSize: 13, color: '#0f172a', lineHeight: 1.6 }}>
                                      Q{idx + 1}: {a.question}
                                    </div>
                                    <div style={{ fontSize: 12.5, color: '#1d4ed8', marginTop: 5, lineHeight: 1.6 }}>
                                      <strong>破局 / Rebuttal 对策：</strong>
                                      {a.concrete_defense}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* 可一键转向的高胜率微调方案 */}
                          {currentCritique.pivot_suggestions.length > 0 && (
                            <div>
                              <Text strong style={{ fontSize: 14, color: '#0f172a', display: 'block', marginBottom: 8 }}>
                                高胜率转向微调建议（点击直接开启下一轮延伸分支）
                              </Text>
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
                                {currentCritique.pivot_suggestions.map((pv, idx) => (
                                  <div key={idx} className="sa-exp-box" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 8 }}>
                                    <div>
                                      <div style={{ fontWeight: 600, fontSize: 13.5, color: '#1d4ed8', marginBottom: 4 }}>
                                        转向 {idx + 1} · {pv.title}
                                      </div>
                                      <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.6 }}>{pv.rationale}</div>
                                    </div>
                                    <Button
                                      size="small"
                                      type="primary"
                                      ghost
                                      icon={<ArrowRight size={12} />}
                                      onClick={() =>
                                        void runIdeaGuide({
                                          idea: currentGuide.idea,
                                          focusDirection: pv.focus_prompt,
                                          append: true,
                                        })
                                      }
                                    >
                                      采纳并开启新分支
                                    </Button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </Card>

          {/* 4) 底部多轮延伸条 */}
          <Card className="sa-panel" styles={{ body: { padding: '14px 18px' } }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: '#0f172a', marginBottom: 8 }}>
              继续延伸当前命题（自动保留前序轨迹并重新定向匹配文献）：
            </div>
            {currentGuide.followup_prompts.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                {currentGuide.followup_prompts.map((fp) => (
                  <button
                    key={fp}
                    type="button"
                    className="sa-filter-btn"
                    onClick={() =>
                      void runIdeaGuide({
                        idea: currentGuide.idea,
                        focusDirection: fp,
                        append: true,
                      })
                    }
                  >
                    <Sparkles size={12} style={{ color: '#2563eb' }} /> {fp} <ArrowRight size={12} />
                  </button>
                ))}
              </div>
            )}
            <Space.Compact style={{ width: '100%' }}>
              <Input
                placeholder="补充你想进一步聚焦的细分约束或技术方向（如：限定单卡 24G 且对比最新 GraphRAG 基线…）"
                value={extensionInput}
                onChange={(e) => setExtensionInput(e.target.value)}
                onPressEnter={() =>
                  extensionInput.trim() &&
                  void runIdeaGuide({
                    idea: currentGuide.idea,
                    focusDirection: extensionInput.trim(),
                    append: true,
                  })
                }
              />
              <Button
                type="primary"
                icon={<ArrowRight size={14} />}
                disabled={!extensionInput.trim()}
                onClick={() =>
                  void runIdeaGuide({
                    idea: currentGuide.idea,
                    focusDirection: extensionInput.trim(),
                    append: true,
                  })
                }
              >
                继续延伸
              </Button>
            </Space.Compact>
          </Card>
        </div>
      )}
    </div>
  )
}
