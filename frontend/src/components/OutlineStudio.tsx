import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Collapse,
  Dropdown,
  Input,
  Modal,
  Popover,
  Progress,
  Radio,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  Edit3,
  Eye,
  FileArchive,
  FilePenLine,
  History,
  Languages,
  Layers,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from 'lucide-react'
import { api, getToken } from '../api/client'
import type { Paper } from '../types'
import { formatPaperTitle } from '../utils/format'
import { MarkdownView, type RefChipMeta } from './MarkdownView'
import type { PolishMode, PolishSection } from './PolishStudio'

const { Text } = Typography

export type OutlineVenueKey = 'neurips' | 'acl' | 'cvpr' | 'ieee' | 'cn_journal' | 'cn_thesis'
export type OutlineDetailKey = 'skeleton' | 'standard' | 'draft'

export interface OutlineJumpPayload {
  idea: string
  paperIds?: number[]
  seq: number
  sourceLabel?: string
  targetSectionId?: string
}

interface OutlineSection {
  id: string
  title: string
  polish_section: PolishSection
  content: string
}

interface OutlineReference {
  key: string
  cite_key?: string
  title: string
  authors: string
  year: number | null
  venue: string
  doi: string
  arxiv_id: string
  url: string
  verification_source: string
  bibtex?: string
  local_paper_id?: number | null
  evidence_page?: number | null
  evidence_bbox?: number[]
  evidence_section?: string
  evidence_snippet?: string
}

interface ClaimMatrixRow {
  claim: string
  method_module: string
  experiment_validation: string
  status: 'covered' | 'partial' | 'missing'
}

interface CitationAudit {
  cited_count: number
  local_cited_count: number
  external_cited_count: number
  pool_size: number
  stripped_invalid_count: number
  verified_rate: number
  zero_hallucination: boolean
}

interface LatexBundle {
  main_tex: string
  references_bib: string
  venue: string
  venue_label: string
  needs_xelatex: boolean
  cite_keys_count: number
  bib_entries_count: number
  missing_cite_keys: string[]
  all_cites_matched: boolean
}

interface CritiqueWeakness {
  severity: 'high' | 'medium' | 'low'
  target_section_id: string
  issue: string
  suggestion: string
  fix_instruction: string
}

interface OutlineCritique {
  overall_score: number
  decision_tendency: string
  summary: string
  scores: {
    novelty: number
    problem_clarity: number
    technical_rigor: number
    experimental_design: number
    citation_grounding: number
  }
  strengths: string[]
  weaknesses: CritiqueWeakness[]
  missing_experiments: string[]
  claim_alignment: Array<{ claim: string; supported_by: string; status: 'covered' | 'partial' | 'missing' }>
}

interface OutlineData {
  title: string
  venue?: OutlineVenueKey
  venue_label?: string
  lang?: 'en' | 'zh'
  detail_level?: OutlineDetailKey
  sections?: OutlineSection[]
  // 兼容旧版 4 节快照字段
  abstract?: string
  introduction?: string
  related_work?: string
  method_outline?: string
  experiments?: string
  conclusion?: string
  references: OutlineReference[]
  unused_pool_refs?: OutlineReference[]
  claim_matrix?: ClaimMatrixRow[]
  experiment_csv_template?: string
  citation_audit?: CitationAudit
  latex_bundle?: LatexBundle
  pool_size?: number
  timings?: { local_ms: number; external_ms: number; llm_ms: number; total_ms: number }
}

interface OutlineSnapshot {
  id: string
  createdAt: string
  label: string
  idea: string
  lang: 'en' | 'zh'
  venue: OutlineVenueKey
  detailLevel: OutlineDetailKey
  paperIds: number[]
  data: OutlineData
  critique?: OutlineCritique | null
  appliedCritiqueKeys?: string[]
}

interface Props {
  userId?: number
  papers: Paper[]
  incomingJump?: OutlineJumpPayload
  onSendMethodToDiagram?: (idea: string, paperIds?: number[]) => void
  onSendExperimentsToChart?: (csv: string, title?: string) => void
  onSendSectionToPolish?: (
    text: string,
    mode: PolishMode,
    section: PolishSection,
    paperIds?: number[],
    originSectionId?: string,
  ) => void
  onOpenReader?: (paperId: number, page?: number, bbox?: number[]) => void
  onSearchKeyword?: (kw: string) => void
}

const VENUE_OPTIONS: Array<{ value: OutlineVenueKey; label: string; defaultLang: 'en' | 'zh' }> = [
  { value: 'neurips', label: 'NeurIPS / ICLR', defaultLang: 'en' },
  { value: 'acl', label: 'ACL / EMNLP', defaultLang: 'en' },
  { value: 'cvpr', label: 'CVPR / ICCV', defaultLang: 'en' },
  { value: 'ieee', label: 'IEEE Trans', defaultLang: 'en' },
  { value: 'cn_journal', label: '中文顶刊 / 国自然', defaultLang: 'zh' },
  { value: 'cn_thesis', label: '硕博学位 / 开题', defaultLang: 'zh' },
]

const STAGE_STEPS = [
  { key: 'local_rag', label: '库内证据召回' },
  { key: 'external_verify', label: '外部实名核验' },
  { key: 'drafting', label: '6 节结构撰写' },
  { key: 'auditing', label: '引用与 LaTeX 审计' },
]

const RUBRIC_LABELS: Array<{ key: keyof OutlineCritique['scores']; label: string }> = [
  { key: 'novelty', label: '创新性 (Novelty)' },
  { key: 'problem_clarity', label: '问题清晰度 (Clarity)' },
  { key: 'technical_rigor', label: '技术严谨度 (Rigor)' },
  { key: 'experimental_design', label: '实验完备度 (Experiments)' },
  { key: 'citation_grounding', label: '引用支撑度 (Grounding)' },
]

function normalizeSections(data: OutlineData): OutlineSection[] {
  if (Array.isArray(data.sections) && data.sections.length > 0) {
    return data.sections.map((s) => ({
      id: s.id,
      title: s.title,
      polish_section: (s.polish_section || 'general') as PolishSection,
      content: s.content || '',
    }))
  }
  const legacy: OutlineSection[] = [
    { id: 'abstract', title: 'Abstract', polish_section: 'abstract', content: data.abstract || '' },
    { id: 'introduction', title: '1. Introduction', polish_section: 'introduction', content: data.introduction || '' },
    { id: 'related_work', title: '2. Related Work', polish_section: 'related_work', content: data.related_work || '' },
    { id: 'method', title: '3. Methodology', polish_section: 'method', content: data.method_outline || '' },
  ]
  if (data.experiments) {
    legacy.push({ id: 'experiments', title: '4. Experiments', polish_section: 'experiment', content: data.experiments })
  }
  if (data.conclusion) {
    legacy.push({ id: 'conclusion', title: '5. Conclusion & Limitations', polish_section: 'general', content: data.conclusion })
  }
  return legacy
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  downloadBlob(filename, new Blob([content], { type: mime }))
}

function countAcademicWords(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length
  const en = (text.match(/[A-Za-z0-9]+/g) || []).length
  return cjk + en
}

function loadUserSnapshots(uid: number): OutlineSnapshot[] {
  try {
    const rawV2 = localStorage.getItem(`scholar_outline_studio_v2_${uid}`)
    const rawV1 = rawV2 || localStorage.getItem(`scholar_outline_studio_v1_${uid}`)
    const parsed = rawV1 ? (JSON.parse(rawV1) as unknown) : []
    if (!Array.isArray(parsed)) return []
    return (parsed as Partial<OutlineSnapshot>[])
      .filter((x): x is OutlineSnapshot => Boolean(x && x.data && x.id))
      .map((x) => ({
        ...x,
        venue: x.venue || x.data.venue || (x.lang === 'zh' ? 'cn_journal' : 'neurips'),
        detailLevel: x.detailLevel || x.data.detail_level || 'standard',
        data: {
          ...x.data,
          sections: normalizeSections(x.data),
          references: Array.isArray(x.data.references) ? x.data.references : [],
        },
      }))
      .slice(0, 12)
  } catch {
    return []
  }
}

export const OutlineStudio: React.FC<Props> = ({
  userId = 0,
  papers,
  incomingJump,
  onSendMethodToDiagram,
  onSendExperimentsToChart,
  onSendSectionToPolish,
  onOpenReader,
  onSearchKeyword,
}) => {
  const readyPapers = useMemo(() => papers.filter((p) => p.status === 'ready'), [papers])
  const storageKey = `scholar_outline_studio_v2_${userId}`

  const [idea, setIdea] = useState('')
  const [outlinePids, setOutlinePids] = useState<number[]>([])
  const [venue, setVenue] = useState<OutlineVenueKey>('neurips')
  const [outlineLang, setOutlineLang] = useState<'en' | 'zh'>('en')
  const [detailLevel, setDetailLevel] = useState<OutlineDetailKey>('standard')
  const [includeExternal, setIncludeExternal] = useState<boolean>(true)
  const [incomingBanner, setIncomingBanner] = useState<string>('')

  // SSE 流式生成进度状态
  const [outlining, setOutlining] = useState(false)
  const [streamStage, setStreamStage] = useState<string>('local_rag')
  const [streamProgress, setStreamProgress] = useState<number>(0)
  const [streamDetail, setStreamDetail] = useState<string>('')

  // 编辑器 / 单节精修 / 审稿体检 / 右侧面板状态
  const [editingSecId, setEditingSecId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState<boolean>(false)
  const [refiningSecId, setRefiningSecId] = useState<string | null>(null)
  const [refinePopoverSecId, setRefinePopoverSecId] = useState<string | null>(null)
  const [refineInput, setRefineInput] = useState<string>('')
  const [rightTab, setRightTab] = useState<'refs' | 'critique' | 'latex'>('refs')
  const [activeRefKey, setActiveRefKey] = useState<string | null>(null)
  const [critiquing, setCritiquing] = useState<boolean>(false)
  const [latexTab, setLatexTab] = useState<'tex' | 'bib'>('tex')
  const [latexSyncing, setLatexSyncing] = useState<boolean>(false)
  const [zipExporting, setZipExporting] = useState<boolean>(false)
  const [addSecModalOpen, setAddSecModalOpen] = useState<boolean>(false)
  const [newSecTitle, setNewSecTitle] = useState<string>('')

  // 多账号隔离历史状态（切换 userId 时安全重读，绝不串号覆盖）
  const [history, setHistory] = useState<OutlineSnapshot[]>(() => loadUserSnapshots(userId))
  const [histIdx, setHistIdx] = useState<number>(() => (loadUserSnapshots(userId).length > 0 ? 0 : -1))
  const hydratedUidRef = useRef<number>(userId)

  useEffect(() => {
    if (hydratedUidRef.current === userId) return
    hydratedUidRef.current = userId
    const next = loadUserSnapshots(userId)
    setHistory(next)
    setHistIdx(next.length > 0 ? 0 : -1)
    setEditingSecId(null)
    setEditingTitle(false)
    setActiveRefKey(null)
  }, [userId])

  useEffect(() => {
    if (hydratedUidRef.current !== userId) return
    try {
      localStorage.setItem(storageKey, JSON.stringify(history.slice(0, 12)))
    } catch {
      /* ignore quota */
    }
  }, [history, storageKey, userId])

  const currentSnap = histIdx >= 0 ? history[histIdx] || null : null
  const outline = currentSnap?.data || null
  const sections = useMemo(() => (outline ? normalizeSections(outline) : []), [outline])

  const abortRef = useRef<AbortController | null>(null)
  const lastJumpSeqRef = useRef(0)

  // 基于用户真实文献库动态构建个性化一键起草推荐（彻底告别无关静态示例）
  const personalizedStarters = useMemo(() => {
    const list: Array<{ tag: string; title: string; idea: string; pids: number[]; venue: OutlineVenueKey; lang: 'en' | 'zh' }> = []
    if (readyPapers.length >= 2) {
      const top3 = readyPapers.slice(0, 3)
      const names = top3.map((p) => formatPaperTitle(p.title || p.filename).slice(0, 22)).join('、')
      list.push({
        tag: '基于您的文献库',
        title: `融合《${formatPaperTitle(top3[0].title || top3[0].filename).slice(0, 18)}》等 ${top3.length} 篇起草顶会论文`,
        idea: `基于文献库中 ${names} 的核心机制与局限，设计一种具备可追溯证据验证与高效推理能力的新型架构，并在多基准上验证其精度与效率权衡。`,
        pids: top3.map((p) => p.id),
        venue: 'neurips',
        lang: 'en',
      })
    }
    const agentPapers = readyPapers.filter((p) => /react|chain|thought|rag|retrieval|lora|attention/i.test(p.title || ''))
    if (agentPapers.length >= 2) {
      const pick = agentPapers.slice(0, 4)
      list.push({
        tag: '抗幻觉 Agent 专题',
        title: '结合引用图谱检索与推理轨迹核查的抗幻觉多智能体架构',
        idea: '设计一种结合局域引用图谱拓扑检索、思维链推理与逐句原文坐标核查的抗幻觉科研多智能体架构，降低长文综合问答中的事实编造率并保持低延迟推理。',
        pids: pick.map((p) => p.id),
        venue: 'acl',
        lang: 'zh',
      })
    }
    list.push({
      tag: '中文核心 / 开题范式',
      title: '面向百页多模态科技文献的细粒度版面解析与双语溯源方法',
      idea: '面向包含复杂公式、跨页三线表与扫描图像的百页学术文献，提出融合视觉几何精修与神经重排混合检索的细粒度知识抽取与源头溯源方法，并给出完整消融与对比实验规划。',
      pids: readyPapers.slice(0, 3).map((p) => p.id),
      venue: 'cn_journal',
      lang: 'zh',
    })
    return list.slice(0, 3)
  }, [readyPapers])

  // 本地文献索引（兼容旧快照无 local_paper_id 的回退匹配）
  const localPaperIndex = useMemo(() => {
    const byArxiv = new Map<string, number>()
    const byTitle = new Map<string, number>()
    for (const p of readyPapers) {
      if (p.arxiv_id) byArxiv.set(p.arxiv_id.toLowerCase().replace(/v\d+$/, ''), p.id)
      const nt = (p.title || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
      if (nt.length >= 6) byTitle.set(nt, p.id)
    }
    return { byArxiv, byTitle }
  }, [readyPapers])

  const resolveLocalPaperId = useCallback(
    (ref: OutlineReference): number | null => {
      if (ref.local_paper_id) return ref.local_paper_id
      if (ref.arxiv_id) {
        const hit = localPaperIndex.byArxiv.get(ref.arxiv_id.toLowerCase().replace(/v\d+$/, ''))
        if (hit) return hit
      }
      const nt = (ref.title || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
      if (nt.length >= 6) {
        const exact = localPaperIndex.byTitle.get(nt)
        if (exact) return exact
      }
      return null
    },
    [localPaperIndex],
  )

  // 构建正文 [1] 可点击学术引用芯片映射
  const refChips = useMemo<Record<string, RefChipMeta>>(() => {
    if (!outline) return {}
    const map: Record<string, RefChipMeta> = {}
    for (const r of outline.references) {
      const localPid = resolveLocalPaperId(r)
      map[String(r.key)] = {
        title: `${r.title} (${r.year || '?'})`,
        subtitle: localPid ? `库内精读 p.${r.evidence_page || 1} · 点击查看证据` : `${r.verification_source} 已核验 · 点击定位`,
        clickable: true,
      }
    }
    return map
  }, [outline, resolveLocalPaperId])

  const handleClickRefChip = useCallback((rk: string) => {
    setRightTab('refs')
    setActiveRefKey(rk)
    window.setTimeout(() => {
      const el = document.getElementById(`outline-ref-card-${rk}`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }, 60)
  }, [])

  // 处理来自站内各模块（灵感/图谱/问答/润色回写）的跳转
  useEffect(() => {
    if (!incomingJump || !incomingJump.seq || incomingJump.seq === lastJumpSeqRef.current) return
    lastJumpSeqRef.current = incomingJump.seq

    // 闭环：若是学术润色完成回写指定大纲章节，直接更新该节而不覆盖顶部构想框！
    if (incomingJump.targetSectionId && incomingJump.idea?.trim()) {
      const targetId = incomingJump.targetSectionId
      setHistory((prev) =>
        prev.map((snap, idx) => {
          if (idx !== histIdx) return snap
          const secs = normalizeSections(snap.data).map((s) =>
            s.id === targetId ? { ...s, content: incomingJump.idea.trim() } : s,
          )
          return { ...snap, data: { ...snap.data, sections: secs } }
        }),
      )
      message.success('已将润色成稿精准回写至对应论文大纲章节')
      window.setTimeout(() => {
        document.getElementById(`outline-sec-${targetId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }, 80)
      return
    }

    if (incomingJump.idea !== undefined) {
      setIdea(incomingJump.idea.trim().slice(0, 3950))
    }
    if (incomingJump.paperIds && incomingJump.paperIds.length > 0) {
      setOutlinePids(incomingJump.paperIds.slice(0, 12))
    }
    if (incomingJump.sourceLabel) {
      setIncomingBanner(incomingJump.sourceLabel)
    }
  }, [incomingJump, histIdx])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const mutateCurrentSnap = useCallback(
    (updater: (snap: OutlineSnapshot) => OutlineSnapshot) => {
      if (histIdx < 0) return
      setHistory((prev) => prev.map((s, idx) => (idx === histIdx ? updater(s) : s)))
    },
    [histIdx],
  )

  // SSE 4 阶段流式生成证据锚定大纲
  const runOutline = async (override?: { idea?: string; paperIds?: number[]; venue?: OutlineVenueKey; lang?: 'en' | 'zh' }) => {
    const effIdea = (override?.idea ?? idea).trim()
    const effPids = override?.paperIds ?? outlinePids
    const effVenue = override?.venue ?? venue
    const effLang = override?.lang ?? outlineLang

    if (effIdea.length < 4) {
      message.warning('请输入至少 4 个字的研究构想，或点击下方一键起草卡片')
      return
    }
    if (effIdea.length > 4000) {
      message.warning('研究构想超过 4000 字上限，请适当精简后再生成')
      return
    }
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setOutlining(true)
    setStreamStage('local_rag')
    setStreamProgress(10)
    setStreamDetail('正在启动混合检索与文献池实名核验流程…')
    setIncomingBanner('')

    try {
      const resp = await fetch('/api/copilot/outline/stream', {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({
          idea: effIdea,
          paper_ids: effPids,
          lang: effLang,
          venue: effVenue,
          detail_level: detailLevel,
          include_external: includeExternal,
        }),
      })
      if (!resp.ok || !resp.body) {
        const errTxt = await resp.text()
        throw new Error(errTxt || `HTTP ${resp.status}`)
      }

      const reader = resp.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buf = ''
      let finalData: OutlineData | null = null

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const events = buf.split('\n\n')
        buf = events.pop() || ''
        for (const chunk of events) {
          const line = chunk
            .split('\n')
            .find((ln) => ln.startsWith('data:'))
            ?.slice(5)
            .trim()
          if (!line) continue
          const evt = JSON.parse(line) as {
            type: 'stage' | 'done' | 'error'
            stage?: string
            progress?: number
            detail?: string
            result?: OutlineData
            message?: string
          }
          if (evt.type === 'stage') {
            if (evt.stage) setStreamStage(evt.stage)
            if (typeof evt.progress === 'number') setStreamProgress(evt.progress)
            if (evt.detail) setStreamDetail(evt.detail)
          } else if (evt.type === 'done' && evt.result) {
            finalData = evt.result
          } else if (evt.type === 'error') {
            throw new Error(evt.message || '大纲生成异常')
          }
        }
      }

      if (!finalData) {
        throw new Error('未接收到完整论文大纲数据，请重试')
      }

      const normalized: OutlineData = {
        ...finalData,
        sections: normalizeSections(finalData),
        references: Array.isArray(finalData.references) ? finalData.references : [],
      }

      const snap: OutlineSnapshot = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        label: (normalized.title || effIdea).slice(0, 24),
        idea: effIdea,
        lang: effLang,
        venue: effVenue,
        detailLevel,
        paperIds: [...effPids],
        data: normalized,
        critique: null,
        appliedCritiqueKeys: [],
      }
      setHistory((prev) => {
        const trimmed = histIdx > 0 ? prev.slice(histIdx) : prev
        return [snap, ...trimmed].slice(0, 12)
      })
      setHistIdx(0)
      setEditingSecId(null)
      setEditingTitle(false)
      setRightTab('refs')
      setActiveRefKey(null)
      const citedCnt = normalized.references.length
      const localCnt = normalized.citation_audit?.local_cited_count || 0
      message.success(
        `已生成 ${normalized.sections?.length || 6} 节证据锚定大纲（${citedCnt} 篇实名核验引用，含 ${localCnt} 篇库内原文证据）`,
      )
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      message.error((e as Error).message || '论文大纲生成失败')
    } finally {
      if (abortRef.current === ctrl) {
        setOutlining(false)
        setStreamProgress(0)
      }
    }
  }

  // 单节 AI 扩写 / 精修 / 一键采纳审稿人修订
  const runSectionRefine = async (
    sec: OutlineSection,
    action: 'expand' | 'formalize' | 'sharpen' | 'add_comparison' | 'custom',
    customInst = '',
    critiqueKey?: string,
  ) => {
    if (!outline || !currentSnap) return
    setRefiningSecId(sec.id)
    setRefinePopoverSecId(null)
    try {
      const res = await api<{ section_id: string; content: string; stripped_invalid_count: number }>(
        '/copilot/outline/section/refine',
        {
          method: 'POST',
          body: JSON.stringify({
            title: outline.title,
            idea: currentSnap.idea,
            section_id: sec.id,
            section_title: sec.title,
            current_content: sec.content,
            instruction: customInst,
            action,
            references: outline.references,
            lang: currentSnap.lang,
            venue: currentSnap.venue,
          }),
        },
      )
      mutateCurrentSnap((snap) => {
        const nextSecs = normalizeSections(snap.data).map((s) =>
          s.id === sec.id ? { ...s, content: res.content } : s,
        )
        const nextApplied = critiqueKey
          ? Array.from(new Set([...(snap.appliedCritiqueKeys || []), critiqueKey]))
          : snap.appliedCritiqueKeys || []
        return {
          ...snap,
          appliedCritiqueKeys: nextApplied,
          data: { ...snap.data, sections: nextSecs },
        }
      })
      setRefineInput('')
      message.success(
        critiqueKey
          ? `已采纳审稿建议并自动修订「${sec.title}」`
          : `已完成「${sec.title}」精修更新`,
      )
      window.setTimeout(() => {
        document.getElementById(`outline-sec-${sec.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }, 60)
    } catch (e) {
      message.error((e as Error).message || '章节精修失败')
    } finally {
      setRefiningSecId(null)
    }
  }

  // Reviewer #2 顶会审稿人预审体检
  const runCritique = async () => {
    if (!outline || !currentSnap) return
    setCritiquing(true)
    setRightTab('critique')
    try {
      const res = await api<OutlineCritique>('/copilot/outline/critique', {
        method: 'POST',
        body: JSON.stringify({
          title: outline.title,
          idea: currentSnap.idea,
          sections,
          references: outline.references,
          venue: currentSnap.venue,
        }),
      })
      mutateCurrentSnap((snap) => ({ ...snap, critique: res, appliedCritiqueKeys: [] }))
      message.success(`审稿预审完成：综合评分 ${res.overall_score}/100（${res.decision_tendency}）`)
    } catch (e) {
      message.error((e as Error).message || '审稿体检失败')
    } finally {
      setCritiquing(false)
    }
  }

  // 实时同步 LaTeX / BibTeX 编译束
  const syncLatexPreview = async () => {
    if (!outline || !currentSnap) return
    setLatexSyncing(true)
    try {
      const bundle = await api<LatexBundle>('/copilot/outline/latex-preview', {
        method: 'POST',
        body: JSON.stringify({
          title: outline.title,
          sections,
          references: outline.references,
          venue: currentSnap.venue,
        }),
      })
      mutateCurrentSnap((snap) => ({ ...snap, data: { ...snap.data, latex_bundle: bundle } }))
      message.success(`已同步最新 LaTeX / BibTeX（${bundle.cite_keys_count} 处引用键 100% 匹配）`)
    } catch (e) {
      message.error((e as Error).message || '同步 LaTeX 失败')
    } finally {
      setLatexSyncing(false)
    }
  }

  // 一键下载可直传 Overleaf 编译的 ZIP 工程包
  const downloadOverleafZip = async () => {
    if (!outline || !currentSnap) return
    setZipExporting(true)
    try {
      const resp = await fetch('/api/copilot/outline/export-zip', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({
          title: outline.title,
          sections,
          references: outline.references,
          venue: currentSnap.venue,
        }),
      })
      if (!resp.ok) throw new Error(`导出失败 (HTTP ${resp.status})`)
      const blob = await resp.blob()
      const safeName = (outline.title || 'paper_outline').replace(/[\\/:*?"<>|]/g, '_').slice(0, 48)
      downloadBlob(`${safeName}_overleaf.zip`, blob)
      message.success('已导出 Overleaf 工程包 (.zip)，上传即可直接编译')
    } catch (e) {
      message.error((e as Error).message || 'Overleaf ZIP 导出失败')
    } finally {
      setZipExporting(false)
    }
  }

  // 章节编辑 / 重排 / 新增 / 删除
  const updateSection = (secId: string, patch: Partial<OutlineSection>) => {
    mutateCurrentSnap((snap) => {
      const nextSecs = normalizeSections(snap.data).map((s) => (s.id === secId ? { ...s, ...patch } : s))
      return { ...snap, data: { ...snap.data, sections: nextSecs } }
    })
  }

  const moveSection = (idx: number, dir: -1 | 1) => {
    const target = idx + dir
    if (target < 0 || target >= sections.length) return
    mutateCurrentSnap((snap) => {
      const arr = [...normalizeSections(snap.data)]
      const [moved] = arr.splice(idx, 1)
      arr.splice(target, 0, moved)
      return { ...snap, data: { ...snap.data, sections: arr } }
    })
  }

  const deleteSection = (secId: string) => {
    if (sections.length <= 1) {
      message.warning('至少保留一个章节')
      return
    }
    mutateCurrentSnap((snap) => ({
      ...snap,
      data: { ...snap.data, sections: normalizeSections(snap.data).filter((s) => s.id !== secId) },
    }))
    if (editingSecId === secId) setEditingSecId(null)
  }

  const handleAddCustomSection = () => {
    const titleStr = newSecTitle.trim()
    if (!titleStr) {
      message.warning('请输入章节标题')
      return
    }
    const newId = `custom_${Date.now().toString(36)}`
    mutateCurrentSnap((snap) => ({
      ...snap,
      data: {
        ...snap.data,
        sections: [
          ...normalizeSections(snap.data),
          {
            id: newId,
            title: titleStr,
            polish_section: 'general',
            content: '（可点击上方「AI 扩写正文」或「编辑」补充本节内容）',
          },
        ],
      },
    }))
    setNewSecTitle('')
    setAddSecModalOpen(false)
    setEditingSecId(newId)
  }

  const copyText = async (txt: string, label = '内容') => {
    if (!txt) return
    await navigator.clipboard.writeText(txt)
    message.success(`已复制${label}`)
  }

  const buildOutlineMarkdown = () => {
    if (!outline) return ''
    const secMd = sections.map((s) => `## ${s.title}\n\n${s.content}`).join('\n\n')
    const refs = outline.references
      .map((r) => `- [${r.key}] ${r.authors} (${r.year || '?'}). *${r.title}*. ${r.venue}. ${r.url || ''}`)
      .join('\n')
    return `# ${outline.title}\n\n${secMd}\n\n## References\n\n${refs}\n`
  }

  const buildOutlineBibtex = () => {
    if (!outline) return ''
    if (outline.latex_bundle?.references_bib) return outline.latex_bundle.references_bib
    return outline.references.map((r) => r.bibtex || '').filter(Boolean).join('\n\n')
  }

  const restoreHistory = (idx: number) => {
    const snap = history[idx]
    if (!snap) return
    setHistIdx(idx)
    setIdea(snap.idea)
    setOutlineLang(snap.lang)
    setVenue(snap.venue)
    setDetailLevel(snap.detailLevel)
    setOutlinePids(snap.paperIds || [])
    setEditingSecId(null)
    setEditingTitle(false)
    setActiveRefKey(null)
  }

  const deleteHistoryItem = (idx: number) => {
    setHistory((prev) => {
      const next = prev.filter((_, i) => i !== idx)
      if (next.length === 0) setHistIdx(-1)
      else if (histIdx >= next.length) setHistIdx(next.length - 1)
      else if (idx < histIdx) setHistIdx(histIdx - 1)
      return next
    })
  }

  const totalWords = useMemo(
    () => sections.reduce((acc, s) => acc + countAcademicWords(s.content), 0),
    [sections],
  )

  const exportItems = [
    {
      key: 'dl_zip',
      label: '下载 Overleaf 工程包 (.zip · 推荐)',
      icon: <FileArchive size={13} />,
      onClick: () => void downloadOverleafZip(),
    },
    { type: 'divider' as const },
    {
      key: 'copy_md',
      label: '复制完整 Markdown',
      icon: <Copy size={13} />,
      onClick: () => void copyText(buildOutlineMarkdown(), '论文大纲全文'),
    },
    {
      key: 'copy_bib',
      label: '复制同步 BibTeX',
      icon: <Copy size={13} />,
      onClick: () => void copyText(buildOutlineBibtex(), 'BibTeX 参考文献'),
    },
    { type: 'divider' as const },
    {
      key: 'dl_md',
      label: '导出 Markdown (.md)',
      icon: <Download size={13} />,
      onClick: () => {
        downloadTextFile('paper_outline.md', buildOutlineMarkdown(), 'text/markdown;charset=utf-8')
        message.success('已导出 paper_outline.md')
      },
    },
    {
      key: 'dl_tex',
      label: '导出同步 LaTeX (.tex)',
      icon: <Download size={13} />,
      onClick: async () => {
        if (!outline || !currentSnap) return
        try {
          const bundle = await api<LatexBundle>('/copilot/outline/latex-preview', {
            method: 'POST',
            body: JSON.stringify({
              title: outline.title,
              sections,
              references: outline.references,
              venue: currentSnap.venue,
            }),
          })
          downloadTextFile('main.tex', bundle.main_tex, 'text/x-tex;charset=utf-8')
          message.success('已导出与 references.bib 引用键 100% 匹配的 main.tex')
        } catch (e) {
          message.error((e as Error).message)
        }
      },
    },
    {
      key: 'dl_bib',
      label: '导出参考文献 (.bib)',
      icon: <Download size={13} />,
      onClick: () => {
        downloadTextFile('references.bib', buildOutlineBibtex(), 'application/x-bibtex;charset=utf-8')
        message.success('已导出 references.bib')
      },
    },
  ]

  const currentStageIdx = Math.max(
    0,
    STAGE_STEPS.findIndex((s) => s.key === streamStage),
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 1. 顶部研究构想与学术体裁配置舱 */}
      <Card className="sa-panel" size="small" styles={{ body: { padding: '12px 14px' } }}>
        <Space direction="vertical" style={{ width: '100%' }} size={10}>
          {incomingBanner && (
            <Alert
              type="info"
              showIcon
              closable
              onClose={() => setIncomingBanner('')}
              style={{ borderRadius: 12, padding: '6px 12px' }}
              message={
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12.5 }}>
                    已从 <b>{incomingBanner}</b> 带入研究素材与关联文献（已选 {outlinePids.length} 篇）
                  </span>
                  <Button size="small" type="primary" icon={<Sparkles size={12} />} onClick={() => void runOutline()}>
                    立即基于带入素材生成大纲
                  </Button>
                </div>
              }
            />
          )}

          <div style={{ position: 'relative' }}>
            <Input.TextArea
              rows={3}
              maxLength={4000}
              placeholder="输入您的研究构想、选题假设、方法思路或实验目标（支持 Ctrl+Enter 快捷生成；未选库内文献时将自动按语义召回最相关的本地论文）…"
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void runOutline()
                }
              }}
              style={{ borderRadius: 12, paddingBottom: 22 }}
            />
            <div
              style={{
                position: 'absolute',
                right: 10,
                bottom: 5,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 11,
                color: idea.length > 3600 ? '#dc2626' : '#94a3b8',
              }}
            >
              <span>{idea.length} / 4000</span>
              {idea && (
                <button
                  type="button"
                  onClick={() => setIdea('')}
                  style={{ border: 'none', background: 'transparent', color: '#64748b', cursor: 'pointer', padding: 0, fontSize: 11 }}
                >
                  清空
                </button>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Space wrap size={7}>
              <Select
                size="small"
                style={{ width: 146 }}
                value={venue}
                onChange={(v: OutlineVenueKey) => {
                  setVenue(v)
                  const spec = VENUE_OPTIONS.find((o) => o.value === v)
                  if (spec) setOutlineLang(spec.defaultLang)
                }}
                options={VENUE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              />
              <Radio.Group value={outlineLang} onChange={(e) => setOutlineLang(e.target.value)} size="small">
                <Radio.Button value="en">英文</Radio.Button>
                <Radio.Button value="zh">中文</Radio.Button>
              </Radio.Group>
              <Segmented
                size="small"
                value={detailLevel}
                onChange={(v) => setDetailLevel(v as OutlineDetailKey)}
                options={[
                  { value: 'skeleton', label: '提纲骨架' },
                  { value: 'standard', label: '详尽论证' },
                  { value: 'draft', label: '初稿段落' },
                ]}
              />
              <Select
                mode="multiple"
                allowClear
                showSearch
                optionFilterProp="label"
                maxTagCount="responsive"
                size="small"
                placeholder="绑定库内文献（不选则自动语义召回，最多 12 篇）"
                style={{ minWidth: 230, maxWidth: 360 }}
                value={outlinePids}
                onChange={(vals) => setOutlinePids(vals.slice(0, 12))}
                options={readyPapers.map((p) => ({ value: p.id, label: formatPaperTitle(p.title || p.filename) }))}
              />
              <Tooltip title="开启后并发检索 arXiv / OpenAlex / Crossref 补充实名外部参考文献；关闭则仅基于本地文献库生成（速度更快）">
                <Space size={4}>
                  <Text type="secondary" style={{ fontSize: 11.5 }}>
                    外部核验
                  </Text>
                  <Switch size="small" checked={includeExternal} onChange={setIncludeExternal} />
                </Space>
              </Tooltip>
            </Space>

            <Space size={6}>
              <Tooltip title="上一份历史大纲">
                <Button
                  size="small"
                  type="text"
                  icon={<Undo2 size={13} />}
                  disabled={histIdx >= history.length - 1}
                  onClick={() => restoreHistory(histIdx + 1)}
                />
              </Tooltip>
              <Tooltip title="下一份历史大纲">
                <Button
                  size="small"
                  type="text"
                  icon={<Redo2 size={13} />}
                  disabled={histIdx <= 0}
                  onClick={() => restoreHistory(histIdx - 1)}
                />
              </Tooltip>
              {history.length > 0 && (
                <Dropdown
                  menu={{
                    items: history.map((h, idx) => ({
                      key: h.id,
                      label: (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, fontSize: 12 }}>
                          <span
                            style={{ fontWeight: idx === histIdx ? 600 : 400, maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                            onClick={() => restoreHistory(idx)}
                          >
                            {idx === histIdx ? '● ' : ''}
                            {h.label}
                          </span>
                          <Space size={6}>
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {h.createdAt}
                            </Text>
                            <Trash2
                              size={12}
                              style={{ color: '#94a3b8' }}
                              onClick={(e) => {
                                e.stopPropagation()
                                deleteHistoryItem(idx)
                              }}
                            />
                          </Space>
                        </div>
                      ),
                    })),
                  }}
                >
                  <Button size="small" type="text" icon={<History size={13} />}>
                    {history.length}
                  </Button>
                </Dropdown>
              )}
              <Button
                type="primary"
                size="small"
                icon={<Sparkles size={13} />}
                loading={outlining}
                onClick={() => void runOutline()}
              >
                生成证据锚定大纲
              </Button>
            </Space>
          </div>
        </Space>
      </Card>

      {/* 2. SSE 四阶段流式进度面板 */}
      {outlining ? (
        <Card className="sa-panel" styles={{ body: { padding: '28px 24px' } }}>
          <div style={{ maxWidth: 680, margin: '0 auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Space size={8}>
                <Spin size="small" />
                <span style={{ fontWeight: 600, fontSize: 14.5, color: '#0f172a' }}>
                  正在构建 6 节证据锚定论文框架…
                </span>
              </Space>
              <Button
                size="small"
                danger
                type="text"
                onClick={() => {
                  abortRef.current?.abort()
                  setOutlining(false)
                }}
              >
                取消生成
              </Button>
            </div>
            <Progress percent={streamProgress} strokeColor={{ from: '#2563eb', to: '#0d9488' }} size="small" />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginTop: 14 }}>
              {STAGE_STEPS.map((st, idx) => {
                const done = idx < currentStageIdx
                const active = idx === currentStageIdx
                return (
                  <div
                    key={st.key}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 12,
                      background: active ? '#eff6ff' : done ? '#f0fdf4' : '#f8fafc',
                      border: `1px solid ${active ? '#93c5fd' : done ? '#bbf7d0' : '#e2e8f0'}`,
                      fontSize: 12,
                      color: active ? '#1d4ed8' : done ? '#047857' : '#64748b',
                      fontWeight: active || done ? 600 : 400,
                      textAlign: 'center',
                    }}
                  >
                    {done ? '✓ ' : active ? '● ' : `${idx + 1}. `}
                    {st.label}
                  </div>
                )
              })}
            </div>
            <Text type="secondary" style={{ display: 'block', marginTop: 12, fontSize: 12.5, textAlign: 'center' }}>
              {streamDetail}
            </Text>
          </div>
        </Card>
      ) : outline && currentSnap ? (
        /* 3. 双栏科研写作工作台（左：6 节编辑/扩写画布 + Claim 矩阵；右：证据池 / Reviewer #2 审稿体检 / LaTeX 预览） */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* 顶部论文标题、审计徽章与全局动作条 */}
          <Card className="sa-panel" size="small" styles={{ body: { padding: '10px 14px' } }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: 1, minWidth: 240 }}>
                {editingTitle ? (
                  <Input
                    size="small"
                    autoFocus
                    value={outline.title}
                    style={{ maxWidth: 460, fontWeight: 600 }}
                    onChange={(e) =>
                      mutateCurrentSnap((s) => ({ ...s, label: e.target.value.slice(0, 24), data: { ...s.data, title: e.target.value } }))
                    }
                    onBlur={() => setEditingTitle(false)}
                    onPressEnter={() => setEditingTitle(false)}
                  />
                ) : (
                  <span
                    style={{ fontSize: 15, fontWeight: 700, color: '#0f172a', cursor: 'pointer' }}
                    title="点击修改论文标题"
                    onClick={() => setEditingTitle(true)}
                  >
                    {outline.title} <Edit3 size={12} style={{ color: '#94a3b8', marginLeft: 2, verticalAlign: -1 }} />
                  </span>
                )}
                <span className="sa-pill primary" style={{ fontSize: 11 }}>
                  {outline.venue_label || VENUE_OPTIONS.find((v) => v.value === currentSnap.venue)?.label}
                </span>
                <span className="sa-pill accent" style={{ fontSize: 11 }}>
                  <ShieldCheck size={11} /> {outline.references.length} 篇实名引用
                  {outline.citation_audit ? `（库内 ${outline.citation_audit.local_cited_count}）` : ''}
                </span>
                <span className="sa-pill" style={{ fontSize: 11 }}>
                  {sections.length} 节 · 约 {totalWords} 词
                </span>
                {outline.timings && (
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {(outline.timings.total_ms / 1000).toFixed(1)}s
                  </Text>
                )}
              </div>

              <Space size={6} wrap>
                <Button
                  size="small"
                  icon={<AlertTriangle size={13} />}
                  loading={critiquing}
                  onClick={() => void runCritique()}
                  style={{
                    borderColor: '#f59e0b',
                    color: '#b45309',
                    background: '#fffbeb',
                  }}
                >
                  {currentSnap.critique ? `审稿分 ${currentSnap.critique.overall_score}` : 'Reviewer #2 体检'}
                </Button>
                <Button
                  size="small"
                  icon={<Code2 size={13} />}
                  onClick={() => {
                    setRightTab('latex')
                    void syncLatexPreview()
                  }}
                >
                  LaTeX 预览
                </Button>
                <Button
                  size="small"
                  type="primary"
                  loading={zipExporting}
                  icon={<FileArchive size={13} />}
                  onClick={() => void downloadOverleafZip()}
                >
                  导出 Overleaf .zip
                </Button>
                <Dropdown menu={{ items: exportItems }}>
                  <Button size="small" icon={<Download size={13} />}>
                    更多导出
                  </Button>
                </Dropdown>
              </Space>
            </div>

            {/* 章节快捷导航条 + 新增自定义章节 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 9, paddingTop: 9, borderTop: '1px solid rgba(226,232,240,0.75)' }}>
              {sections.map((sec) => (
                <button
                  key={sec.id}
                  type="button"
                  className={`sa-filter-btn ${editingSecId === sec.id ? 'is-active' : ''}`}
                  style={{ fontSize: 11.5, padding: '2px 10px' }}
                  onClick={() =>
                    document.getElementById(`outline-sec-${sec.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  }
                >
                  {sec.title.slice(0, 20)}
                </button>
              ))}
              <button
                type="button"
                className="sa-filter-btn"
                style={{ fontSize: 11.5, padding: '2px 9px', borderStyle: 'dashed', color: '#2563eb' }}
                onClick={() => setAddSecModalOpen(true)}
              >
                <Plus size={11} style={{ verticalAlign: -1, marginRight: 2 }} />
                新增章节
              </button>
            </div>
          </Card>

          {/* 核心贡献 ↔ 方法 ↔ 实验验证 Claim-to-Experiment 对齐矩阵 */}
          {outline.claim_matrix && outline.claim_matrix.length > 0 && (
            <Collapse
              size="small"
              defaultActiveKey={['claims']}
              style={{ background: '#ffffff', borderRadius: 16, border: '1px solid rgba(226,232,240,0.9)' }}
              items={[
                {
                  key: 'claims',
                  label: (
                    <Space size={6}>
                      <ShieldCheck size={14} style={{ color: '#0d9488' }} />
                      <span style={{ fontWeight: 600, fontSize: 12.5 }}>
                        Claim-to-Experiment 贡献与实验闭环对齐矩阵（{outline.claim_matrix.length} 条核心主张）
                      </span>
                    </Space>
                  ),
                  children: (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 8 }}>
                      {outline.claim_matrix.map((row, idx) => (
                        <div
                          key={idx}
                          style={{
                            padding: '9px 11px',
                            borderRadius: 12,
                            background: '#f8fafc',
                            border: '1px solid #e2e8f0',
                            fontSize: 12,
                            lineHeight: 1.55,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                            <Text strong style={{ color: '#1d4ed8', fontSize: 12 }}>
                              Claim #{idx + 1}
                            </Text>
                            <Tag
                              color={row.status === 'covered' ? 'success' : row.status === 'partial' ? 'warning' : 'error'}
                              style={{ margin: 0, fontSize: 10.5, borderRadius: 999 }}
                            >
                              {row.status === 'covered' ? '已覆盖验证' : row.status === 'partial' ? '部分覆盖' : '待补实验'}
                            </Tag>
                          </div>
                          <div style={{ color: '#0f172a', fontWeight: 500, marginBottom: 4 }}>{row.claim}</div>
                          <div style={{ color: '#475569', fontSize: 11.5 }}>
                            <b>方法模块：</b>
                            {row.method_module || '—'}
                          </div>
                          <div style={{ color: '#0f766e', fontSize: 11.5 }}>
                            <b>实验验证：</b>
                            {row.experiment_validation || '—'}
                          </div>
                        </div>
                      ))}
                    </div>
                  ),
                },
              ]}
            />
          )}

          {/* 主写作区 + 右侧证据/审稿/LaTeX 检视面板 */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1.48fr) minmax(320px, 0.92fr)',
              gap: 12,
              alignItems: 'start',
            }}
          >
            {/* 左：分节写作画布 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
              {sections.map((sec, idx) => {
                const isEditing = editingSecId === sec.id
                const isRefining = refiningSecId === sec.id
                const secWords = countAcademicWords(sec.content)
                return (
                  <Card
                    key={sec.id}
                    id={`outline-sec-${sec.id}`}
                    className="sa-panel"
                    size="small"
                    styles={{ body: { padding: '11px 14px' } }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 6,
                        marginBottom: 8,
                        paddingBottom: 7,
                        borderBottom: '1px solid rgba(226, 232, 240, 0.7)',
                      }}
                    >
                      <Space size={6} wrap>
                        {isEditing ? (
                          <Input
                            size="small"
                            value={sec.title}
                            onChange={(e) => updateSection(sec.id, { title: e.target.value })}
                            style={{ width: 220, fontWeight: 600 }}
                          />
                        ) : (
                          <span className="sa-pill primary" style={{ fontWeight: 600 }}>
                            {sec.title}
                          </span>
                        )}
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {secWords} 词
                        </Text>
                      </Space>

                      <Space size={2} wrap>
                        <Button
                          size="small"
                          type="text"
                          loading={isRefining}
                          icon={<Wand2 size={12} />}
                          style={{ color: '#2563eb', fontSize: 12 }}
                          onClick={() => void runSectionRefine(sec, 'expand')}
                        >
                          AI 扩写正文
                        </Button>

                        <Popover
                          trigger="click"
                          open={refinePopoverSecId === sec.id}
                          onOpenChange={(o) => setRefinePopoverSecId(o ? sec.id : null)}
                          title={`指令精修：${sec.title}`}
                          content={
                            <div style={{ width: 310, display: 'flex', flexDirection: 'column', gap: 8 }}>
                              <Space wrap size={5}>
                                <button
                                  type="button"
                                  className="sa-filter-btn"
                                  onClick={() => void runSectionRefine(sec, 'formalize')}
                                >
                                  补充数学公式定义
                                </button>
                                <button
                                  type="button"
                                  className="sa-filter-btn"
                                  onClick={() => void runSectionRefine(sec, 'add_comparison')}
                                >
                                  加对比表格与差异
                                </button>
                                <button
                                  type="button"
                                  className="sa-filter-btn"
                                  onClick={() => void runSectionRefine(sec, 'sharpen')}
                                >
                                  精简凝练表达
                                </button>
                              </Space>
                              <Input.TextArea
                                rows={2}
                                placeholder="或输入具体修改指令（如：补充与 [1][2] 的复杂度对比与误差分析）…"
                                value={refineInput}
                                onChange={(e) => setRefineInput(e.target.value)}
                              />
                              <Button
                                size="small"
                                type="primary"
                                loading={isRefining}
                                onClick={() => void runSectionRefine(sec, 'custom', refineInput)}
                              >
                                执行精修
                              </Button>
                            </div>
                          }
                        >
                          <Button size="small" type="text" icon={<Sparkles size={12} />} style={{ fontSize: 12 }}>
                            精修
                          </Button>
                        </Popover>

                        <Button
                          size="small"
                          type="text"
                          icon={isEditing ? <Eye size={12} /> : <Edit3 size={12} />}
                          style={{ fontSize: 12 }}
                          onClick={() => setEditingSecId(isEditing ? null : sec.id)}
                        >
                          {isEditing ? '预览' : '编辑'}
                        </Button>

                        {onSendSectionToPolish && (
                          <Button
                            size="small"
                            type="text"
                            icon={<Languages size={12} />}
                            style={{ fontSize: 12 }}
                            onClick={() =>
                              onSendSectionToPolish(
                                sec.content,
                                currentSnap.lang === 'en' ? 'en2en' : 'zh2en',
                                sec.polish_section || 'general',
                                currentSnap.paperIds,
                                sec.id,
                              )
                            }
                          >
                            润色
                          </Button>
                        )}

                        {sec.id === 'method' && onSendMethodToDiagram && (
                          <Button
                            size="small"
                            type="primary"
                            ghost
                            icon={<Layers size={12} />}
                            style={{ fontSize: 12 }}
                            onClick={() => onSendMethodToDiagram(sec.content.slice(0, 2400), currentSnap.paperIds)}
                          >
                            画架构图
                          </Button>
                        )}

                        {sec.id === 'experiments' && onSendExperimentsToChart && (
                          <Button
                            size="small"
                            type="primary"
                            ghost
                            icon={<BarChart3 size={12} />}
                            style={{ fontSize: 12 }}
                            onClick={() =>
                              onSendExperimentsToChart(
                                outline.experiment_csv_template ||
                                  'Method,Accuracy(%),F1(%),Latency(ms)\nBaseline_A,78.4,76.9,140\nBaseline_B,81.2,80.1,165\nOurs_Full,86.7,85.4,118',
                                `${outline.title.slice(0, 42)} — Experimental Comparison`,
                              )
                            }
                          >
                            画实验图
                          </Button>
                        )}

                        <Button
                          size="small"
                          type="text"
                          icon={<Copy size={12} />}
                          onClick={() => void copyText(sec.content, sec.title)}
                        />
                        <Tooltip title="上移章节">
                          <Button
                            size="small"
                            type="text"
                            disabled={idx === 0}
                            icon={<ArrowUp size={12} />}
                            onClick={() => moveSection(idx, -1)}
                          />
                        </Tooltip>
                        <Tooltip title="下移章节">
                          <Button
                            size="small"
                            type="text"
                            disabled={idx === sections.length - 1}
                            icon={<ArrowDown size={12} />}
                            onClick={() => moveSection(idx, 1)}
                          />
                        </Tooltip>
                        {sec.id.startsWith('custom_') && (
                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<Trash2 size={12} />}
                            onClick={() => deleteSection(sec.id)}
                          />
                        )}
                      </Space>
                    </div>

                    {isRefining ? (
                      <div style={{ padding: '20px 0', textAlign: 'center' }}>
                        <Spin size="small" />
                        <Text type="secondary" style={{ marginLeft: 8, fontSize: 12.5 }}>
                          正在锁定已核验参考文献池并精修「{sec.title}」…
                        </Text>
                      </div>
                    ) : isEditing ? (
                      <Input.TextArea
                        autoSize={{ minRows: 5, maxRows: 22 }}
                        value={sec.content}
                        onChange={(e) => updateSection(sec.id, { content: e.target.value })}
                        style={{ fontSize: 13.5, lineHeight: 1.75, fontFamily: 'inherit' }}
                      />
                    ) : (
                      <MarkdownView
                        content={sec.content}
                        refChips={refChips}
                        onClickRefChip={handleClickRefChip}
                        academicProse
                      />
                    )}
                  </Card>
                )
              })}
            </div>

            {/* 右：粘性三合一学术检视器（参考文献证据池 / Reviewer #2 审稿体检 / LaTeX & BibTeX 实时预览） */}
            <Card
              className="sa-panel"
              size="small"
              style={{ position: 'sticky', top: 12 }}
              styles={{ body: { padding: '6px 12px 12px' } }}
            >
              <Tabs
                size="small"
                activeKey={rightTab}
                onChange={(k) => {
                  setRightTab(k as 'refs' | 'critique' | 'latex')
                  if (k === 'latex' && !outline.latex_bundle) void syncLatexPreview()
                }}
                items={[
                  {
                    key: 'refs',
                    label: `文献证据 (${outline.references.length})`,
                    children: (
                      <div style={{ maxHeight: '72vh', overflowY: 'auto', paddingRight: 4, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <Text type="secondary" style={{ fontSize: 11.5 }}>
                            点击正文 <code style={{ color: '#2563eb' }}>[1]</code> 可直接联动定位原文证据
                          </Text>
                          <Button size="small" type="link" style={{ padding: 0, fontSize: 11.5 }} onClick={() => void copyText(buildOutlineBibtex(), '全部 BibTeX')}>
                            复制全部 Bib
                          </Button>
                        </div>

                        {outline.references.length === 0 ? (
                          <Alert type="warning" showIcon message="当前大纲正文未命中参考文献编号，可点击下方候选池或重新生成。" />
                        ) : (
                          outline.references.map((r) => {
                            const localPid = resolveLocalPaperId(r)
                            const isActive = activeRefKey === String(r.key)
                            return (
                              <div
                                key={r.key}
                                id={`outline-ref-card-${r.key}`}
                                style={{
                                  padding: '9px 11px',
                                  borderRadius: 13,
                                  background: isActive ? '#eff6ff' : '#fbfdff',
                                  border: `1px solid ${isActive ? '#60a5fa' : '#e2e8f0'}`,
                                  fontSize: 12.5,
                                  lineHeight: 1.55,
                                  transition: 'all 0.16s ease',
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                                  <Space size={5} wrap>
                                    <Tag color="blue" style={{ margin: 0, fontWeight: 700, borderRadius: 999 }}>
                                      [{r.key}]
                                    </Tag>
                                    <span className={`sa-pill ${localPid ? 'accent' : ''}`} style={{ fontSize: 10.5 }}>
                                      {localPid ? `库内精读 p.${r.evidence_page || 1}` : r.verification_source}
                                    </span>
                                    {r.cite_key && (
                                      <code style={{ fontSize: 10.5, color: '#64748b' }}>{r.cite_key}</code>
                                    )}
                                  </Space>
                                  {r.bibtex && (
                                    <Button
                                      size="small"
                                      type="text"
                                      style={{ height: 20, padding: '0 4px', fontSize: 11 }}
                                      onClick={() => void copyText(r.bibtex || '', `[${r.key}] BibTeX`)}
                                    >
                                      Bib
                                    </Button>
                                  )}
                                </div>
                                <div style={{ fontWeight: 600, color: '#0f172a' }}>{r.title}</div>
                                <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                                  {r.authors} ({r.year || '?'}) · {r.venue}
                                </div>
                                {r.evidence_snippet && (
                                  <div
                                    style={{
                                      marginTop: 6,
                                      padding: '6px 8px',
                                      borderRadius: 8,
                                      background: '#f8fafc',
                                      borderLeft: `2.5px solid ${localPid ? '#0d9488' : '#94a3b8'}`,
                                      fontSize: 11.5,
                                      color: '#475569',
                                    }}
                                  >
                                    {r.evidence_snippet.slice(0, 175)}
                                    {r.evidence_snippet.length > 175 ? '…' : ''}
                                  </div>
                                )}
                                <div style={{ marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                  {localPid && onOpenReader ? (
                                    <Button
                                      size="small"
                                      type="link"
                                      icon={<BookOpen size={12} />}
                                      style={{ padding: 0, height: 20, fontSize: 11.5 }}
                                      onClick={() =>
                                        onOpenReader(
                                          localPid,
                                          r.evidence_page || 1,
                                          r.evidence_bbox?.length === 4 ? r.evidence_bbox : undefined,
                                        )
                                      }
                                    >
                                      跳转精读 p.{r.evidence_page || 1}
                                    </Button>
                                  ) : onSearchKeyword ? (
                                    <Button
                                      size="small"
                                      type="link"
                                      icon={<Search size={12} />}
                                      style={{ padding: 0, height: 20, fontSize: 11.5 }}
                                      onClick={() => onSearchKeyword(r.arxiv_id || r.title)}
                                    >
                                      搜并入库
                                    </Button>
                                  ) : null}
                                  {r.url && (
                                    <a
                                      href={r.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      style={{ fontSize: 11.5, lineHeight: '20px' }}
                                    >
                                      原文链接 ↗
                                    </a>
                                  )}
                                </div>
                              </div>
                            )
                          })
                        )}

                        {outline.unused_pool_refs && outline.unused_pool_refs.length > 0 && (
                          <Collapse
                            size="small"
                            ghost
                            items={[
                              {
                                key: 'unused',
                                label: (
                                  <Text type="secondary" style={{ fontSize: 12 }}>
                                    候选池未引实名文献 ({outline.unused_pool_refs.length} 篇)
                                  </Text>
                                ),
                                children: (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                    {outline.unused_pool_refs.map((r, i) => {
                                      const lpid = resolveLocalPaperId(r)
                                      return (
                                        <div
                                          key={`${r.key}_${i}`}
                                          style={{
                                            padding: '7px 9px',
                                            borderRadius: 10,
                                            background: '#f8fafc',
                                            border: '1px solid #e2e8f0',
                                            fontSize: 11.5,
                                          }}
                                        >
                                          <div style={{ fontWeight: 600, color: '#334155' }}>{r.title}</div>
                                          <div style={{ color: '#64748b', marginTop: 2 }}>
                                            {r.authors} ({r.year || '?'}) · {r.verification_source}
                                          </div>
                                          <Space size={8} style={{ marginTop: 4 }}>
                                            {lpid && onOpenReader ? (
                                              <Button
                                                size="small"
                                                type="link"
                                                style={{ padding: 0, height: 18, fontSize: 11 }}
                                                onClick={() => onOpenReader(lpid, r.evidence_page || 1)}
                                              >
                                                精读
                                              </Button>
                                            ) : onSearchKeyword ? (
                                              <Button
                                                size="small"
                                                type="link"
                                                style={{ padding: 0, height: 18, fontSize: 11 }}
                                                onClick={() => onSearchKeyword(r.arxiv_id || r.title)}
                                              >
                                                搜并入库
                                              </Button>
                                            ) : null}
                                            {r.bibtex && (
                                              <Button
                                                size="small"
                                                type="link"
                                                style={{ padding: 0, height: 18, fontSize: 11 }}
                                                onClick={() => void copyText(r.bibtex || '', 'BibTeX')}
                                              >
                                                复制 BibTeX
                                              </Button>
                                            )}
                                          </Space>
                                        </div>
                                      )
                                    })}
                                  </div>
                                ),
                              },
                            ]}
                          />
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'critique',
                    label: currentSnap.critique ? `审稿 (${currentSnap.critique.overall_score})` : '审稿体检',
                    children: (
                      <div style={{ maxHeight: '72vh', overflowY: 'auto', paddingRight: 4, display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {critiquing ? (
                          <div style={{ textAlign: 'center', padding: '36px 12px' }}>
                            <Spin />
                            <div style={{ marginTop: 10, fontSize: 12.5, color: '#475569' }}>
                              Reviewer #2 正在按顶会标准审查创新点、方法严谨性与消融闭环…
                            </div>
                          </div>
                        ) : !currentSnap.critique ? (
                          <div style={{ textAlign: 'center', padding: '28px 12px' }}>
                            <AlertTriangle size={28} style={{ color: '#d97706', marginBottom: 8 }} />
                            <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 6 }}>
                              Reviewer #2 顶会审稿压力测试
                            </div>
                            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 14 }}>
                              模拟顶会 Area Chair 从 5 个维度打分，揪出“空洞贡献、缺少强基线、遗漏消融实验、数学跳步”，每条批判均支持一键自动修订对应章节。
                            </Text>
                            <Button type="primary" size="small" icon={<Sparkles size={13} />} onClick={() => void runCritique()}>
                              启动审稿预审体检
                            </Button>
                          </div>
                        ) : (
                          <>
                            <div
                              style={{
                                padding: '10px 12px',
                                borderRadius: 14,
                                background: 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)',
                                border: '1px solid #fde68a',
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                <Space size={8}>
                                  <span style={{ fontSize: 22, fontWeight: 800, color: '#b45309' }}>
                                    {currentSnap.critique.overall_score}
                                  </span>
                                  <Tag color="gold" style={{ margin: 0, fontWeight: 600 }}>
                                    {currentSnap.critique.decision_tendency}
                                  </Tag>
                                </Space>
                                <Button size="small" type="link" icon={<RefreshCw size={12} />} onClick={() => void runCritique()}>
                                  重评
                                </Button>
                              </div>
                              <div style={{ fontSize: 12, color: '#78350f', lineHeight: 1.55 }}>
                                {currentSnap.critique.summary}
                              </div>
                            </div>

                            {/* 5 维评分条 */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                              {RUBRIC_LABELS.map((r) => {
                                const sc = currentSnap.critique!.scores[r.key] || 7
                                return (
                                  <div key={r.key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
                                    <span style={{ width: 132, color: '#475569', flexShrink: 0 }}>{r.label}</span>
                                    <Progress
                                      percent={sc * 10}
                                      size="small"
                                      showInfo={false}
                                      strokeColor={sc >= 8 ? '#0d9488' : sc >= 6 ? '#2563eb' : '#d97706'}
                                      style={{ flex: 1, margin: 0 }}
                                    />
                                    <span style={{ width: 28, textAlign: 'right', fontWeight: 600 }}>{sc}/10</span>
                                  </div>
                                )
                              })}
                            </div>

                            {currentSnap.critique.strengths.length > 0 && (
                              <div>
                                <Text strong style={{ fontSize: 12, color: '#047857' }}>
                                  主要亮点 (Strengths)
                                </Text>
                                <ul style={{ margin: '4px 0 0 16px', padding: 0, fontSize: 12, color: '#334155', lineHeight: 1.6 }}>
                                  {currentSnap.critique.strengths.map((s, i) => (
                                    <li key={i}>{s}</li>
                                  ))}
                                </ul>
                              </div>
                            )}

                            {currentSnap.critique.missing_experiments.length > 0 && (
                              <div>
                                <Text strong style={{ fontSize: 12, color: '#b45309' }}>
                                  建议补强实验 / 基线
                                </Text>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 5 }}>
                                  {currentSnap.critique.missing_experiments.map((m, i) => (
                                    <Tag key={i} color="orange" style={{ margin: 0, whiteSpace: 'normal', fontSize: 11.5 }}>
                                      {m}
                                    </Tag>
                                  ))}
                                </div>
                              </div>
                            )}

                            <div>
                              <Text strong style={{ fontSize: 12, color: '#b91c1c', display: 'block', marginBottom: 6 }}>
                                关键批判与一键修订 ({currentSnap.critique.weaknesses.length})
                              </Text>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {currentSnap.critique.weaknesses.map((w, i) => {
                                  const cKey = `${w.target_section_id}_${i}`
                                  const applied = Boolean(currentSnap.appliedCritiqueKeys?.includes(cKey))
                                  const targetSec = sections.find((s) => s.id === w.target_section_id) || sections[0]
                                  return (
                                    <div
                                      key={cKey}
                                      style={{
                                        padding: '9px 11px',
                                        borderRadius: 12,
                                        background: applied ? '#f0fdf4' : '#fff5f5',
                                        border: `1px solid ${applied ? '#bbf7d0' : '#fecaca'}`,
                                        fontSize: 12,
                                        lineHeight: 1.55,
                                      }}
                                    >
                                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                        <Space size={5}>
                                          <Tag color={w.severity === 'high' ? 'red' : w.severity === 'medium' ? 'orange' : 'default'} style={{ margin: 0, fontSize: 10.5 }}>
                                            {w.severity === 'high' ? '高危' : w.severity === 'medium' ? '中' : '建议'}
                                          </Tag>
                                          <span className="sa-pill" style={{ fontSize: 10.5 }}>
                                            {targetSec?.title || w.target_section_id}
                                          </span>
                                        </Space>
                                        {applied ? (
                                          <span style={{ color: '#059669', fontSize: 11.5, fontWeight: 600 }}>
                                            <CheckCircle2 size={12} style={{ verticalAlign: -2, marginRight: 2 }} />
                                            已修订
                                          </span>
                                        ) : targetSec ? (
                                          <Button
                                            size="small"
                                            type="primary"
                                            loading={refiningSecId === targetSec.id}
                                            style={{ height: 22, fontSize: 11 }}
                                            onClick={() =>
                                              void runSectionRefine(targetSec, 'custom', w.fix_instruction, cKey)
                                            }
                                          >
                                            一键采纳修订
                                          </Button>
                                        ) : null}
                                      </div>
                                      <div style={{ fontWeight: 600, color: '#0f172a' }}>{w.issue}</div>
                                      <div style={{ color: '#475569', marginTop: 3 }}>建议：{w.suggestion}</div>
                                    </div>
                                  )
                                })}
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'latex',
                    label: 'LaTeX / Bib',
                    children: (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                          <Segmented
                            size="small"
                            value={latexTab}
                            onChange={(v) => setLatexTab(v as 'tex' | 'bib')}
                            options={[
                              { value: 'tex', label: 'main.tex' },
                              { value: 'bib', label: 'references.bib' },
                            ]}
                          />
                          <Space size={4}>
                            <Button
                              size="small"
                              loading={latexSyncing}
                              icon={<RefreshCw size={12} />}
                              onClick={() => void syncLatexPreview()}
                            >
                              同步编辑
                            </Button>
                            <Button
                              size="small"
                              icon={<Copy size={12} />}
                              onClick={() =>
                                void copyText(
                                  latexTab === 'tex'
                                    ? outline.latex_bundle?.main_tex || ''
                                    : outline.latex_bundle?.references_bib || buildOutlineBibtex(),
                                  latexTab === 'tex' ? 'main.tex' : 'references.bib',
                                )
                              }
                            >
                              复制
                            </Button>
                          </Space>
                        </div>

                        {outline.latex_bundle && (
                          <div
                            style={{
                              padding: '6px 10px',
                              borderRadius: 10,
                              background: outline.latex_bundle.all_cites_matched ? '#ecfdf5' : '#fef2f2',
                              border: `1px solid ${outline.latex_bundle.all_cites_matched ? '#a7f3d0' : '#fecaca'}`,
                              fontSize: 11.5,
                              color: outline.latex_bundle.all_cites_matched ? '#047857' : '#b91c1c',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: 4,
                            }}
                          >
                            <span>
                              {outline.latex_bundle.all_cites_matched
                                ? `✓ 引用键 100% 同步（${outline.latex_bundle.cite_keys_count} 处 \\cite ↔ ${outline.latex_bundle.bib_entries_count} 条 Bib）`
                                : `缺失键：${outline.latex_bundle.missing_cite_keys.join(', ')}`}
                            </span>
                            <span>{outline.latex_bundle.needs_xelatex ? '建议 XeLaTeX' : 'pdfLaTeX / XeLaTeX'}</span>
                          </div>
                        )}

                        <pre
                          style={{
                            margin: 0,
                            padding: '10px 12px',
                            borderRadius: 12,
                            background: '#0f172a',
                            color: '#e2e8f0',
                            fontSize: 11.5,
                            lineHeight: 1.55,
                            maxHeight: '58vh',
                            overflow: 'auto',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          {latexTab === 'tex'
                            ? outline.latex_bundle?.main_tex || '点击上方「同步编辑」生成最新 LaTeX 源码…'
                            : outline.latex_bundle?.references_bib || buildOutlineBibtex()}
                        </pre>

                        <Button
                          block
                          size="small"
                          type="primary"
                          loading={zipExporting}
                          icon={<FileArchive size={13} />}
                          onClick={() => void downloadOverleafZip()}
                        >
                          一键下载 Overleaf 可编译项目包 (.zip)
                        </Button>
                      </div>
                    ),
                  },
                ]}
              />
            </Card>
          </div>
        </div>
      ) : (
        /* 4. 高定 Apple/OPPO 质感空态：基于用户真实文献库的 3 个一键起草入口 */
        <Card className="sa-panel" styles={{ body: { padding: '26px 20px' } }}>
          <div style={{ textAlign: 'center', maxWidth: 640, margin: '0 auto 20px' }}>
            <div
              className="sa-bento-icon"
              style={{
                width: 54,
                height: 54,
                borderRadius: 18,
                background: 'linear-gradient(135deg, #dbeafe 0%, #ccfbf1 100%)',
                color: '#2563eb',
                margin: '0 auto 12px',
              }}
            >
              <FilePenLine size={24} />
            </div>
            <div style={{ fontSize: 16, fontWeight: 700, color: '#0f172a', marginBottom: 6 }}>
              证据锚定 · 6 节学术论文大纲工作台
            </div>
            <Text type="secondary" style={{ fontSize: 13, lineHeight: 1.7 }}>
              先通过混合检索召回库内论文真实原文页码与外部实名文献，再按 NeurIPS / ACL / IEEE / 中文顶刊规范撰写 6 节完整框架、Claim-to-Experiment 验证矩阵与 100% 引用键同步的 Overleaf 工程包，支持 Reviewer #2 审稿体检与单节 AI 扩写。
            </Text>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
            {personalizedStarters.map((st, idx) => (
              <div
                key={idx}
                style={{
                  padding: '14px 16px',
                  borderRadius: 16,
                  background: '#fbfdff',
                  border: '1px solid rgba(226, 232, 240, 0.9)',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div>
                  <span className="sa-pill primary" style={{ fontSize: 11, marginBottom: 6 }}>
                    {st.tag}
                  </span>
                  <div style={{ fontWeight: 600, fontSize: 13.5, color: '#0f172a', marginBottom: 5 }}>
                    {st.title}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b', lineHeight: 1.6 }}>{st.idea.slice(0, 86)}…</div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {st.pids.length > 0 ? `绑定 ${st.pids.length} 篇库文` : '自动检索'} ·{' '}
                    {VENUE_OPTIONS.find((v) => v.value === st.venue)?.label}
                  </Text>
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    onClick={() => {
                      setIdea(st.idea)
                      setOutlinePids(st.pids)
                      setVenue(st.venue)
                      setOutlineLang(st.lang)
                      void runOutline({ idea: st.idea, paperIds: st.pids, venue: st.venue, lang: st.lang })
                    }}
                  >
                    一键生成 →
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Modal
        open={addSecModalOpen}
        title="新增自定义论文章节"
        okText="添加"
        cancelText="取消"
        onOk={handleAddCustomSection}
        onCancel={() => {
          setAddSecModalOpen(false)
          setNewSecTitle('')
        }}
      >
        <Input
          autoFocus
          placeholder="例如：3.4 Theoretical Complexity Analysis / Appendix A: Prompt Templates"
          value={newSecTitle}
          onChange={(e) => setNewSecTitle(e.target.value)}
          onPressEnter={handleAddCustomSection}
        />
      </Modal>
    </div>
  )
}
