import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  Card,
  Drawer,
  Empty,
  Input,
  Popconfirm,
  Progress,
  Segmented,
  Select,
  Space,
  Switch,
  Tabs,
  Timeline,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  FilePenLine,
  FileText,
  History,
  Languages,
  Lightbulb,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Star,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react'
import { api, getToken, streamChat, type ChatMode } from '../api/client'
import type { ChatMessage, CitationAnchor, CollectionItem, Paper, TraceEvent } from '../types'
import { formatPaperTitle } from '../utils/format'
import { MarkdownView } from './MarkdownView'

const { Text } = Typography

interface Conv {
  id: number
  title: string
  paper_ids: number[]
  message_count?: number
  updated_at?: string | null
}

interface MemoryItem {
  id: number
  kind: 'topic' | 'preference' | 'fact' | string
  content: string
  weight: number
}

interface Props {
  papers: Paper[]
  allPapers?: Paper[]
  activeCollection?: CollectionItem | null
  initialPaperIds?: number[]
  scopeSeq?: number
  pendingAsk?: {
    paperId: number
    paperTitle: string
    page: number
    bbox?: number[]
    excerpt: string
    prompt: string
    seq: number
  } | null
  onJumpEvidence: (cit: CitationAnchor) => void
  onSendToOutline?: (idea: string, paperIds?: number[]) => void
  onSendToPolish?: (text: string, paperIds?: number[]) => void
  onSendToIdea?: (idea: string, paperIds?: number[]) => void
  onNavigate?: (key: 'library' | 'search') => void
}

const PRESET_QUESTIONS = [
  {
    tag: '单篇精读',
    color: '#2563eb',
    text: '这篇论文的作者及所属机构有哪些？Adam 的 β1、β2 和训练使用的 GPU 型号与数量是多少？',
  },
  {
    tag: '数据核对',
    color: '#0d9488',
    text: 'WMT 2014 英德与英法翻译任务的 BLEU 分数分别是多少？请列出自注意力复杂度表。',
  },
  {
    tag: '引用溯源',
    color: '#7c3aed',
    text: '请给出参考文献 [11] 的完整引用信息。',
  },
  {
    tag: '跨文对比',
    color: '#d97706',
    text: '对比 BERT 与原始 Transformer 在架构上的承袭与抛弃关系。',
  },
]

const MEMORY_META: Record<string, { label: string; color: string }> = {
  topic: { label: '研究主题', color: '#2563eb' },
  fact: { label: '关键事实', color: '#0d9488' },
  preference: { label: '阅读偏好', color: '#d97706' },
}

// 与 backend/app/agents/planner.py 全部 7 类意图严格对齐
const INTENT_LABELS: Record<string, string> = {
  single_qa: '单篇深度精读',
  multi_compare: '多文献横向对比',
  paper_structure: '论文结构与图表解析',
  scout_fetch: '外部论文补充检索',
  graph_insight: '引用脉络分析',
  writing_copilot: '学术写作辅助',
  general: '综合研学对话',
  qa: '文献精读问答',
}

const AGENT_META: Record<string, { label: string; color: string; bg: string }> = {
  retriever: { label: '检索专家', color: '#2563eb', bg: '#eff6ff' },
  parser: { label: '解析专家', color: '#0d9488', bg: '#f0fdfa' },
  scout: { label: '追踪专家', color: '#7c3aed', bg: '#f5f3ff' },
  graph: { label: '图谱专家', color: '#d97706', bg: '#fffbeb' },
  writer: { label: '写作专家', color: '#db2777', bg: '#fdf2f8' },
  general: { label: '通用协同', color: '#475569', bg: '#f1f5f9' },
}

function summarizePipeline(trace?: TraceEvent[]): { label: string; detail: string } | null {
  if (!trace?.length) return null
  const planEv = trace.find((e) => e.type === 'plan')
  const toolEvs = trace.filter((e) => e.type === 'tool_call')
  const parallelCnt = trace.filter((e) => e.type === 'parallel_dispatch').length
  const replanCnt = trace.filter((e) => e.type === 'replan').length
  const modeTxt =
    planEv?.mode === 'fast' ? '极速直检' : planEv?.mode === 'compare' ? '多文对比' : '深度规划'
  const agents = Array.from(
    new Set(
      toolEvs
        .map((e) => AGENT_META[String(e.agent || 'general')]?.label)
        .filter((x): x is string => Boolean(x)),
    ),
  )
  const parts = [modeTxt]
  if (toolEvs.length > 0) {
    parts.push(`${toolEvs.length} 次工具调用`)
  }
  if (parallelCnt > 0) parts.push('含并发调度')
  if (replanCnt > 0) parts.push('动态补检')
  return {
    label: parts.join(' · '),
    detail: agents.length ? `协同角色：${agents.join(' / ')}` : '查看完整推理轨迹',
  }
}

const TOOL_LABELS: Record<string, string> = {
  hybrid_retrieve: '混合检索论文原文',
  retrieve_papers: '检索论文相关片段',
  search_papers: '多文献混合检索与重排',
  search_single_paper: '单篇论文精准检索',
  get_paper_outline: '读取论文章节目录',
  get_paper_tables_and_formulas: '抽取论文表格与公式',
  get_paper_structure: '读取论文目录与图表',
  lookup_reference: '查证参考文献条目',
  citation_lookup: '查证参考文献条目',
  search_and_fetch_paper: '全网检索候选论文',
  scout_fetch: '检索补充外部论文',
  evaluate_reference_quality: '评估参考文献含金量',
  get_recommended_papers: '获取前沿相关推荐',
  build_and_analyze_citation_graph: '分析论文引用图谱',
  build_graph: '分析论文引用关系',
  draft_paper_outline: '起草结构化论文大纲',
  generate_architecture_diagram: '生成系统架构图',
  academic_polish: '学术润色与中英顶会互译',
}

function formatTracePreview(ev: TraceEvent): string {
  if (typeof ev.summary === 'string' && ev.summary.trim()) {
    return ev.summary.trim()
  }
  const s = String(ev.preview || '').trim()
  if (!s) return ''
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s) as Record<string, unknown> | unknown[]
      if (Array.isArray(parsed)) return `返回 ${parsed.length} 条原文证据`
      if (Array.isArray(parsed.hits)) return `匹配 ${parsed.hits.length} 条相关原文证据`
      if (typeof parsed.message === 'string') return parsed.message.slice(0, 90)
      return '已完成原文检索与证据抽取'
    } catch {
      return '已完成原文检索与证据抽取'
    }
  }
  return s.slice(0, 110)
}

function formatAnswerWithCitations(content: string, citations?: CitationAnchor[]): string {
  if (!citations?.length) return content
  const refs = citations
    .map(
      (c) =>
        `[${c.ref}] ${formatPaperTitle(c.paper_title)} · 第 ${c.page} 页${c.section_path ? `（${c.section_path}）` : ''}`,
    )
    .join('\n')
  return `${content.trim()}\n\n---\n参考原文出处：\n${refs}`
}

function stripCitationTags(text: string): string {
  return text.replace(/\[E\d+\]/g, '').replace(/\s{2,}/g, ' ').trim()
}

export const AgentChatView: React.FC<Props> = ({
  papers,
  allPapers,
  activeCollection = null,
  initialPaperIds,
  scopeSeq = 0,
  pendingAsk,
  onJumpEvidence,
  onSendToOutline,
  onSendToPolish,
  onSendToIdea,
  onNavigate,
}) => {
  const readyPapers = useMemo(() => papers.filter((p) => p.status === 'ready'), [papers])
  const allReadyPapers = useMemo(
    () => (allPapers || papers).filter((p) => p.status === 'ready'),
    [allPapers, papers],
  )
  const readyPaperIdSet = useMemo(() => new Set(allReadyPapers.map((p) => p.id)), [allReadyPapers])
  const starredReadyIds = useMemo(
    () => readyPapers.filter((p) => p.starred).map((p) => p.id),
    [readyPapers],
  )
  const [unlockedGlobal, setUnlockedGlobal] = useState(false)
  const activeColId = activeCollection?.id ?? null
  const lastColIdRef = useRef<number | null>(activeColId)

  // 容器级 ResizeObserver（比 window.innerWidth 更准确，兼顾 App 侧栏展开/收起宽度）
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [isNarrow, setIsNarrow] = useState<boolean>(false)
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width ?? window.innerWidth
      setIsNarrow(w < 1040)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const [convs, setConvs] = useState<Conv[]>([])
  const [convSearch, setConvSearch] = useState('')
  const [convId, setConvId] = useState<number | null>(null)
  const [renamingConvId, setRenamingConvId] = useState<number | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  const [selectedPids, setSelectedPids] = useState<number[]>(() => {
    if (initialPaperIds && initialPaperIds.length > 0) return initialPaperIds
    if (activeCollection) return readyPapers.map((p) => p.id)
    return []
  })
  const [chatMode, setChatMode] = useState<ChatMode>('deep')
  const [useMemory, setUseMemory] = useState<boolean>(true)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [liveTrace, setLiveTrace] = useState<TraceEvent[]>([])
  const [inspectedMsgIdx, setInspectedMsgIdx] = useState<number | null>(null)
  const [rightTab, setRightTab] = useState<'evidence' | 'trace'>('evidence')
  const [showInspector, setShowInspector] = useState<boolean>(false)
  const userToggledInspectorRef = useRef(false)
  const [traceMode, setTraceMode] = useState<'simple' | 'geek'>('simple')
  const [expandedCriticIdx, setExpandedCriticIdx] = useState<Record<number, boolean>>({})
  const [activeAnchor, setActiveAnchor] = useState<{
    paper_id: number
    paper_title: string
    page: number
    bbox?: number[]
    text: string
  } | null>(null)
  const [showHistoryDrawer, setShowHistoryDrawer] = useState<boolean>(false)

  // Memory CRUD 状态
  const [memories, setMemories] = useState<MemoryItem[]>([])
  const [addingMem, setAddingMem] = useState(false)
  const [newMemKind, setNewMemKind] = useState<'topic' | 'preference' | 'fact'>('topic')
  const [newMemContent, setNewMemContent] = useState('')
  const [editingMemId, setEditingMemId] = useState<number | null>(null)
  const [editingMemContent, setEditingMemContent] = useState('')

  // 对话输入与流式状态
  const [query, setQuery] = useState('')
  const [sending, setSending] = useState(false)
  const [streamingAnswer, setStreamingAnswer] = useState('')
  const [streamPhase, setStreamPhase] = useState('准备中…')
  const [failedRetryText, setFailedRetryText] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  const msgBoxRef = useRef<HTMLDivElement | null>(null)
  const nearBottomRef = useRef<boolean>(true)
  const streamAbortRef = useRef<AbortController | null>(null)
  const convReqSeqRef = useRef<number>(0)

  const abortActiveStream = useCallback(() => {
    if (streamAbortRef.current) {
      streamAbortRef.current.abort()
      streamAbortRef.current = null
    }
    setSending(false)
    setStreamingAnswer('')
  }, [])

  // 当库内文献被删除时，清理 selectedPids 中的失效 ID，避免 Select 显示裸数字
  useEffect(() => {
    setSelectedPids((prev) => {
      const next = prev.filter((id) => readyPaperIdSet.has(id))
      return next.length === prev.length ? prev : next
    })
  }, [readyPaperIdSet])

  // 切换研究专题时：若当前为空闲新对话且未锁定历史会话，自动将检索范围切换至新专题
  useEffect(() => {
    if (lastColIdRef.current === activeColId) return
    lastColIdRef.current = activeColId
    setUnlockedGlobal(false)
    if (!convId && messages.length === 0) {
      setSelectedPids(activeColId !== null ? readyPapers.map((p) => p.id) : [])
    }
  }, [activeColId, convId, messages.length, readyPapers])

  const loadSidebar = useCallback(async () => {
    try {
      const [cList, memList] = await Promise.all([
        api<Conv[]>('/conversations'),
        api<MemoryItem[]>('/auth/memories'),
      ])
      setConvs(cList)
      setMemories(memList)
    } catch {
      /* ignore silent sidebar refresh */
    }
  }, [])

  useEffect(() => {
    void loadSidebar()
  }, [loadSidebar])

  // 处理来自「论文精读」的聚焦段落问答跳转
  useEffect(() => {
    if (!pendingAsk) return
    abortActiveStream()
    convReqSeqRef.current += 1
    setConvId(null)
    setMessages([])
    setLiveTrace([])
    setInspectedMsgIdx(null)
    setExpandedCriticIdx({})
    setFailedRetryText(null)
    setSelectedPids([pendingAsk.paperId])
    setActiveAnchor({
      paper_id: pendingAsk.paperId,
      paper_title: pendingAsk.paperTitle,
      page: pendingAsk.page,
      bbox: pendingAsk.bbox,
      text: pendingAsk.excerpt,
    })
    setQuery(pendingAsk.prompt)
  }, [pendingAsk, abortActiveStream])

  // 处理来自文献库 / 图谱的文献范围切换跳转
  useEffect(() => {
    if (scopeSeq > 0) {
      abortActiveStream()
      convReqSeqRef.current += 1
      const validIds = (initialPaperIds || []).filter((id) => readyPaperIdSet.has(id))
      setConvId(null)
      setMessages([])
      setLiveTrace([])
      setInspectedMsgIdx(null)
      setExpandedCriticIdx({})
      setActiveAnchor(null)
      setFailedRetryText(null)
      setSelectedPids(validIds)
      if (validIds.length >= 2) setChatMode('compare')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeSeq])

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort()
    }
  }, [])

  const scrollToBottomIfNear = useCallback((force = false) => {
    const el = msgBoxRef.current
    if (!el) return
    if (force || nearBottomRef.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [])

  const handleMsgScroll = () => {
    const el = msgBoxRef.current
    if (!el) return
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
  }

  // 会话切换（带请求序号防竞态 + 中止旧流 + 清理跨会话残留态）
  const openConv = async (c: Conv) => {
    abortActiveStream()
    const seq = ++convReqSeqRef.current
    setConvId(c.id)
    setSelectedPids((c.paper_ids || []).filter((id) => readyPaperIdSet.has(id)))
    setShowHistoryDrawer(false)
    setExpandedCriticIdx({})
    setActiveAnchor(null)
    setFailedRetryText(null)
    setInspectedMsgIdx(null)
    try {
      const rows = await api<ChatMessage[]>(`/conversations/${c.id}/messages`)
      if (seq !== convReqSeqRef.current) return
      setMessages(rows)
      if (msgBoxRef.current) msgBoxRef.current.scrollTop = 0
      const lastAssistIdx = [...rows].map((m, idx) => ({ m, idx })).reverse().find((x) => x.m.role === 'assistant')?.idx
      if (typeof lastAssistIdx === 'number') {
        setInspectedMsgIdx(lastAssistIdx)
        setLiveTrace(rows[lastAssistIdx].trace || [])
      } else {
        setLiveTrace([])
      }
    } catch (e) {
      if (seq === convReqSeqRef.current) {
        message.error(`加载会话失败：${(e as Error).message}`)
      }
    }
  }

  const startNewConv = () => {
    abortActiveStream()
    convReqSeqRef.current += 1
    setConvId(null)
    setMessages([])
    setLiveTrace([])
    setInspectedMsgIdx(null)
    setExpandedCriticIdx({})
    setActiveAnchor(null)
    setFailedRetryText(null)
    setShowHistoryDrawer(false)
    setSelectedPids(activeCollection && !unlockedGlobal ? readyPapers.map((p) => p.id) : [])
  }

  const handleScopeChange = (nextIds: number[]) => {
    setSelectedPids(nextIds)
    if (convId) {
      void api(`/conversations/${convId}`, {
        method: 'PATCH',
        body: JSON.stringify({ paper_ids: nextIds }),
      })
        .then(() => {
          setConvs((prev) => prev.map((c) => (c.id === convId ? { ...c, paper_ids: nextIds } : c)))
        })
        .catch(() => {
          /* ignore background scope sync error */
        })
    }
  }

  const handleRenameConv = async (id: number) => {
    const clean = renameDraft.trim()
    if (!clean) {
      setRenamingConvId(null)
      return
    }
    try {
      await api(`/conversations/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: clean }),
      })
      setConvs((prev) => prev.map((c) => (c.id === id ? { ...c, title: clean } : c)))
      setRenamingConvId(null)
      message.success('已重命名会话')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const deleteConv = async (id: number) => {
    try {
      await api(`/conversations/${id}`, { method: 'DELETE' })
      if (convId === id) startNewConv()
      void loadSidebar()
      message.success('已删除会话')
    } catch (e) {
      message.error(`删除失败：${(e as Error).message}`)
    }
  }

  // 鉴权 Blob 导出（彻底杜绝 ?token= URL 泄漏 JWT）
  const handleExportMemo = async () => {
    if (!convId || exporting) return
    setExporting(true)
    try {
      const resp = await fetch(`/api/conversations/${convId}/export`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      })
      if (!resp.ok) throw new Error(`导出失败 (${resp.status})`)
      const text = await resp.text()
      const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `scholar_agent_memo_${convId}.md`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      message.success('已导出带溯源与 Critic 核验的研学纪要 (.md)')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  // Memory CRUD
  const handleAddMemory = async () => {
    const clean = newMemContent.trim()
    if (clean.length < 2) {
      message.warning('记忆内容至少需要 2 个字')
      return
    }
    try {
      const created = await api<MemoryItem>('/auth/memories', {
        method: 'POST',
        body: JSON.stringify({ kind: newMemKind, content: clean }),
      })
      setMemories((prev) => [created, ...prev.filter((m) => m.id !== created.id)])
      setNewMemContent('')
      setAddingMem(false)
      message.success('已写入长期研究记忆')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const handleSaveEditMemory = async (id: number) => {
    const clean = editingMemContent.trim()
    if (clean.length < 2) return
    try {
      const updated = await api<MemoryItem>(`/auth/memories/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ content: clean }),
      })
      setMemories((prev) => prev.map((m) => (m.id === id ? updated : m)))
      setEditingMemId(null)
      message.success('已更新记忆')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const deleteMemory = async (id: number) => {
    try {
      await api(`/auth/memories/${id}`, { method: 'DELETE' })
      setMemories((prev) => prev.filter((m) => m.id !== id))
      message.success('已移除该条记忆')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const clearAllMemories = async () => {
    try {
      await api('/auth/memories', { method: 'DELETE' })
      setMemories([])
      message.success('已清空全部研究记忆')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const copyTextSafe = async (text: string, okMsg: string) => {
    try {
      await navigator.clipboard.writeText(text)
      message.success(okMsg)
    } catch {
      message.error('剪贴板写入失败，请手动复制')
    }
  }

  const stopStreaming = () => {
    const partial = streamingAnswer.trim()
    abortActiveStream()
    if (partial) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `${partial}\n\n*（已手动停止生成）*` },
      ])
    }
    message.info('已停止本次流式生成，后台任务已同步中止')
  }

  const dynamicPresets = useMemo(() => {
    const scopeList = selectedPids.length > 0 ? readyPapers.filter((p) => selectedPids.includes(p.id)) : readyPapers
    const p1 = scopeList[0]
    const p2 = scopeList[1]
    if (!p1) return PRESET_QUESTIONS
    const t1 = formatPaperTitle(p1.title || p1.filename).slice(0, 28)
    const t2 = p2 ? formatPaperTitle(p2.title || p2.filename).slice(0, 24) : ''
    return [
      {
        tag: '单篇精读',
        color: '#2563eb',
        text: `概括《${t1}》的核心研究问题、方法创新点与主要实验指标（请附原文出处页码）。`,
      },
      {
        tag: '数据核对',
        color: '#0d9488',
        text: `列出《${t1}》中的核心消融实验与主要对比表格数据，指出各模块带来的真实增益。`,
      },
      {
        tag: '跨工具协同',
        color: '#7c3aed',
        text: `结合《${t1}》的核心方法，帮我在 arXiv 上检索近两年 3 篇可延伸对比的相关论文候选（只返回候选，暂不自动下载）。`,
      },
      t2
        ? {
            tag: '跨文对比',
            color: '#d97706',
            text: `系统对比《${t1}》与《${t2}》在方法架构、实验设置与优缺点上的核心差异。`,
          }
        : PRESET_QUESTIONS[3],
    ]
  }, [readyPapers, selectedPids])

  const handleSend = async (customText?: string, opts?: { targetConvId?: number | null }) => {
    const q = (customText ?? query).trim()
    if (!q || sending) return
    if (!customText) setQuery('')
    setFailedRetryText(null)
    streamAbortRef.current?.abort()
    const ctrl = new AbortController()
    streamAbortRef.current = ctrl
    const runSeq = ++convReqSeqRef.current
    const activeCid = opts?.targetConvId !== undefined ? opts.targetConvId : convId

    setSending(true)
    setStreamPhase(chatMode === 'fast' ? '极速混合检索中…' : '加载记忆与规划步骤…')
    // 仅在宽屏且用户未手动关闭时自动展开右栏
    if (!isNarrow && !userToggledInspectorRef.current) {
      setShowInspector(true)
    }
    setStreamingAnswer('')
    setLiveTrace([])
    setInspectedMsgIdx(null)
    nearBottomRef.current = true
    setMessages((prev) => [...prev, { role: 'user', content: q }])
    window.setTimeout(() => scrollToBottomIfNear(true), 20)

    let localStreamText = ''
    try {
      const anchorSnapshot = activeAnchor
      if (anchorSnapshot) setActiveAnchor(null)
      const { completed } = await streamChat(
        {
          query: q,
          conversation_id: activeCid,
          paper_ids: selectedPids,
          mode: chatMode,
          use_memory: useMemory,
          anchor_context: anchorSnapshot,
        },
        (ev) => {
          if (runSeq !== convReqSeqRef.current) return
          const type = String(ev.type || '')
          if (type === 'meta') {
            if (typeof ev.conversation_id === 'number') setConvId(ev.conversation_id)
            if (typeof ev.user_message_id === 'number') {
              const umid = ev.user_message_id
              setMessages((prev) => {
                if (!prev.length) return prev
                const copy = [...prev]
                const last = copy[copy.length - 1]
                if (last.role === 'user' && !last.id) {
                  copy[copy.length - 1] = { ...last, id: umid }
                }
                return copy
              })
            }
          } else if (type === 'stream_reset') {
            localStreamText = ''
            setStreamingAnswer('')
          } else if (type === 'token') {
            const delta = String(ev.delta || '')
            if (delta) {
              localStreamText += delta
              setStreamPhase('流式生成带溯源回答…')
              setStreamingAnswer(localStreamText)
              scrollToBottomIfNear(false)
            }
          } else if (type === 'done') {
            if (typeof ev.conversation_id === 'number') setConvId(ev.conversation_id)
            localStreamText = ''
            setStreamingAnswer('')
            const assistMsg: ChatMessage = {
              id: typeof ev.message_id === 'number' ? ev.message_id : undefined,
              role: 'assistant',
              content: String(ev.answer || ''),
              citations: (ev.citations as CitationAnchor[]) || [],
              trace: (ev.trace as TraceEvent[]) || [],
              critic: ev.critic as ChatMessage['critic'],
              followups: Array.isArray(ev.followups) ? (ev.followups as string[]) : [],
            }
            setMessages((prev) => {
              const next = [...prev, assistMsg]
              setInspectedMsgIdx(next.length - 1)
              return next
            })
            if (assistMsg.trace?.length) setLiveTrace(assistMsg.trace)
            window.setTimeout(() => scrollToBottomIfNear(false), 30)
            void loadSidebar()
          } else if (type === 'error') {
            localStreamText = ''
            setStreamingAnswer('')
            setFailedRetryText(q)
            message.error(String(ev.detail || 'Agent 执行失败'))
          } else {
            if (type === 'plan') setStreamPhase('按规划执行检索与工具调用…')
            else if (type === 'tool_call') {
              const lbl = TOOL_LABELS[String(ev.tool || '')] || String(ev.tool || '工具')
              setStreamPhase(`正在${lbl}…`)
            } else if (type === 'critic_reflexion') {
              setStreamPhase('Critic 自主反思校准原文事实…')
            } else if (type === 'critic') {
              setStreamPhase('已完成逐句事实核验')
            }
            setLiveTrace((prev) => [...prev, ev as TraceEvent])
          }
        },
        ctrl.signal,
      )
      if (!completed && !ctrl.signal.aborted && runSeq === convReqSeqRef.current) {
        setFailedRetryText(q)
        if (localStreamText) {
          setMessages((prev) => [
            ...prev,
            { role: 'assistant', content: `${localStreamText}\n\n*（连接意外中断，内容可能未完整生成，可点击下方重试）*` },
          ])
          setStreamingAnswer('')
        }
        message.warning('流式连接意外中断，请点击重试')
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError' && runSeq === convReqSeqRef.current) {
        setStreamingAnswer('')
        setFailedRetryText(q)
        message.error((e as Error).message)
      }
    } finally {
      if (streamAbortRef.current === ctrl) {
        streamAbortRef.current = null
        setSending(false)
      }
    }
  }

  // 重新生成指定助手回复（后端无损截断该轮避免 DB 重复，再重新执行）
  const handleRegenerate = async (assistIdx: number) => {
    if (sending) return
    let userIdx = assistIdx - 1
    while (userIdx >= 0 && messages[userIdx].role !== 'user') userIdx -= 1
    if (userIdx < 0) return
    const userMsg = messages[userIdx]
    const targetText = userMsg.content
    if (convId && userMsg.id) {
      try {
        await api(`/conversations/${convId}/messages/${userMsg.id}?truncate_after=true`, { method: 'DELETE' })
      } catch (e) {
        message.error(`重置该轮失败：${(e as Error).message}`)
        return
      }
    }
    setMessages((prev) => prev.slice(0, userIdx))
    void handleSend(targetText, { targetConvId: convId })
  }

  // 编辑并重发某条用户提问
  const handleEditAndResend = async (userIdx: number) => {
    if (sending) return
    const userMsg = messages[userIdx]
    if (!userMsg || userMsg.role !== 'user') return
    if (convId && userMsg.id) {
      try {
        await api(`/conversations/${convId}/messages/${userMsg.id}?truncate_after=true`, { method: 'DELETE' })
      } catch (e) {
        message.error(`回滚消息失败：${(e as Error).message}`)
        return
      }
    }
    setMessages((prev) => prev.slice(0, userIdx))
    setQuery(userMsg.content)
    message.info('已回填该条提问至输入框，修改后按 Enter 重发')
  }

  const filteredConvs = useMemo(() => {
    const kw = convSearch.trim().toLowerCase()
    if (!kw) return convs
    return convs.filter((c) => c.title.toLowerCase().includes(kw))
  }, [convs, convSearch])

  // 当前右侧检视器对应的助手消息（支持点任意历史回答切换查看其证据与轨迹）
  const inspectedMsg: ChatMessage | null = useMemo(() => {
    if (inspectedMsgIdx !== null && messages[inspectedMsgIdx]?.role === 'assistant') {
      return messages[inspectedMsgIdx]
    }
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return messages[i]
    }
    return null
  }, [messages, inspectedMsgIdx])

  const inspectedCitations = inspectedMsg?.citations || []
  const inspectedTrace = sending ? liveTrace : inspectedMsg?.trace?.length ? inspectedMsg.trace : liveTrace

  const gridCols = isNarrow
    ? 'minmax(0, 1fr)'
    : showInspector
      ? '236px minmax(360px, 1fr) 316px'
      : '236px minmax(360px, 1fr)'

  const renderSidebarBody = () => (
    <>
      <Button type="primary" icon={<Plus size={14} />} block onClick={startNewConv} style={{ marginBottom: 8, flexShrink: 0 }}>
        新建研究会话
      </Button>
      <Tabs
        className="sa-fill-tabs"
        size="small"
        items={[
          {
            key: 'convs',
            label: `会话 (${convs.length})`,
            children: (
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <Input
                  size="small"
                  allowClear
                  prefix={<Search size={12} style={{ color: '#94a3b8' }} />}
                  placeholder="筛选会话标题…"
                  value={convSearch}
                  onChange={(e) => setConvSearch(e.target.value)}
                  style={{ flexShrink: 0 }}
                />
                <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {filteredConvs.length === 0 ? (
                    <Empty description="暂无匹配会话" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                  ) : (
                    filteredConvs.map((c) => {
                      const active = c.id === convId
                      const isRenaming = renamingConvId === c.id
                      return (
                        <div
                          key={c.id}
                          className={`sa-chat-conv-row ${active ? 'is-active' : ''}`}
                          onClick={() => {
                            if (!isRenaming) void openConv(c)
                          }}
                        >
                          {isRenaming ? (
                            <div
                              style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%' }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <Input
                                size="small"
                                autoFocus
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onPressEnter={() => void handleRenameConv(c.id)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') setRenamingConvId(null)
                                }}
                              />
                              <Button size="small" type="text" icon={<Check size={12} />} onClick={() => void handleRenameConv(c.id)} />
                            </div>
                          ) : (
                            <>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div className="truncate" style={{ fontSize: 13, fontWeight: active ? 600 : 400, color: active ? '#1d4ed8' : '#0f172a' }}>
                                  {c.title}
                                </div>
                                {(c.message_count || c.paper_ids?.length) ? (
                                  <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 1 }}>
                                    {c.message_count ? `${Math.ceil(c.message_count / 2)} 轮` : ''}
                                    {c.paper_ids?.length ? `${c.message_count ? ' · ' : ''}限定 ${c.paper_ids.length} 篇` : ''}
                                  </div>
                                ) : null}
                              </div>
                              <div className="sa-chat-conv-actions" onClick={(e) => e.stopPropagation()}>
                                <Tooltip title="重命名">
                                  <button
                                    type="button"
                                    className="sa-icon-mini"
                                    onClick={() => {
                                      setRenamingConvId(c.id)
                                      setRenameDraft(c.title)
                                    }}
                                  >
                                    <Edit3 size={12} />
                                  </button>
                                </Tooltip>
                                <Popconfirm
                                  title="确定永久删除此研究会话？"
                                  okText="删除"
                                  cancelText="取消"
                                  onConfirm={() => void deleteConv(c.id)}
                                >
                                  <button type="button" className="sa-icon-mini is-danger" title="删除">
                                    <Trash2 size={12} />
                                  </button>
                                </Popconfirm>
                              </div>
                            </>
                          )}
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            ),
          },
          {
            key: 'memory',
            label: `记忆 (${memories.length})`,
            children: (
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <Space size={5}>
                    <Switch size="small" checked={useMemory} onChange={setUseMemory} />
                    <Text style={{ fontSize: 11.5, color: '#475569' }}>注入记忆</Text>
                  </Space>
                  <Space size={4}>
                    <Button size="small" type="text" icon={<Plus size={12} />} onClick={() => setAddingMem((v) => !v)}>
                      新增
                    </Button>
                    {memories.length > 0 && (
                      <Popconfirm title="清空全部研究记忆？" okText="清空" cancelText="取消" onConfirm={() => void clearAllMemories()}>
                        <Button size="small" type="text" danger style={{ fontSize: 11.5, padding: '0 5px' }}>
                          清空
                        </Button>
                      </Popconfirm>
                    )}
                  </Space>
                </div>

                {addingMem && (
                  <div
                    style={{
                      padding: 8,
                      borderRadius: 12,
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      flexShrink: 0,
                    }}
                  >
                    <Select
                      size="small"
                      value={newMemKind}
                      onChange={setNewMemKind}
                      options={[
                        { value: 'topic', label: '研究主题' },
                        { value: 'preference', label: '阅读偏好' },
                        { value: 'fact', label: '关键事实' },
                      ]}
                    />
                    <Input.TextArea
                      rows={2}
                      maxLength={240}
                      placeholder="例如：偏好对比显存开销与消融实验结果"
                      value={newMemContent}
                      onChange={(e) => setNewMemContent(e.target.value)}
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <Button size="small" onClick={() => setAddingMem(false)}>
                        取消
                      </Button>
                      <Button size="small" type="primary" onClick={() => void handleAddMemory()}>
                        保存
                      </Button>
                    </div>
                  </div>
                )}

                <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 2 }}>
                  {memories.length === 0 ? (
                    <Empty description="对话自动沉淀研究兴趣，也可点击上方手动添加" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                  ) : (
                    memories.map((m) => {
                      const meta = MEMORY_META[m.kind] || { label: m.kind, color: '#64748b' }
                      const isEditing = editingMemId === m.id
                      return (
                        <div
                          key={m.id}
                          style={{
                            padding: '8px 10px',
                            marginBottom: 7,
                            borderRadius: 12,
                            border: '1px solid #e2e8f0',
                            background: '#f8fafc',
                            fontSize: 12.5,
                            lineHeight: 1.5,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 3 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className="sa-pill-dot" style={{ background: meta.color }} />
                              <Text type="secondary" style={{ fontSize: 11, fontWeight: 500 }}>
                                {meta.label}
                              </Text>
                              {m.weight > 1.2 && (
                                <span style={{ fontSize: 10.5, color: '#94a3b8' }}>权重 {m.weight.toFixed(1)}</span>
                              )}
                            </div>
                            <Space size={4}>
                              <button
                                type="button"
                                className="sa-icon-mini"
                                title="编辑记忆"
                                onClick={() => {
                                  setEditingMemId(m.id)
                                  setEditingMemContent(m.content)
                                }}
                              >
                                <Edit3 size={11} />
                              </button>
                              <Popconfirm title="移除此条记忆？" okText="移除" cancelText="取消" onConfirm={() => void deleteMemory(m.id)}>
                                <button type="button" className="sa-icon-mini is-danger" title="移除">
                                  <Trash2 size={11} />
                                </button>
                              </Popconfirm>
                            </Space>
                          </div>
                          {isEditing ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 4 }}>
                              <Input.TextArea
                                rows={2}
                                value={editingMemContent}
                                onChange={(e) => setEditingMemContent(e.target.value)}
                              />
                              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4 }}>
                                <Button size="small" onClick={() => setEditingMemId(null)}>
                                  取消
                                </Button>
                                <Button size="small" type="primary" onClick={() => void handleSaveEditMemory(m.id)}>
                                  保存
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div style={{ color: '#0f172a' }}>{m.content}</div>
                          )}
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            ),
          },
        ]}
      />
    </>
  )

  const renderEvidenceTab = () => {
    const coveredCount = new Set(inspectedCitations.map((c) => c.paper_id).filter(Boolean)).size
    return inspectedCitations.length === 0 ? (
      <div
        style={{
          padding: '16px 12px',
          background: '#f8fafc',
          borderRadius: 14,
          border: '1px solid #e2e8f0',
          fontSize: 12.5,
          color: '#475569',
          lineHeight: 1.65,
        }}
      >
        <div style={{ fontWeight: 600, color: '#0f172a', marginBottom: 4 }}>原文溯源证据库</div>
        回答生成后，这里会集中展示本轮引用的全部原文片段、章节路径与三级重排评分，支持先核对原文再跳页高亮。
      </div>
    ) : (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
        <div
          style={{
            padding: '7px 10px',
            borderRadius: 11,
            background: 'linear-gradient(135deg, #f0f9ff 0%, #f8fafc 100%)',
            border: '1px solid #dbeafe',
            fontSize: 11,
            color: '#334155',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 4,
          }}
        >
          <span>
            已锚定 <b>{inspectedCitations.length}</b> 段 · 覆盖 <b>{coveredCount}</b> 篇文献
          </span>
          <span style={{ color: '#2563eb', fontWeight: 600 }}>BM25 + Dense + RRF + gte-rerank-v2</span>
        </div>
        {inspectedCitations.map((c) => {
          const hasBbox = Array.isArray(c.bbox) && c.bbox.length === 4
          const hasScores =
            typeof c.bm25_score === 'number' ||
            typeof c.dense_score === 'number' ||
            typeof c.rerank_score === 'number'
          return (
            <div key={c.ref} className="sa-evidence-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 5 }}>
                <Space size={5} wrap>
                  <span className="sa-pill primary" style={{ fontWeight: 700, fontSize: 11 }}>
                    {c.ref}
                  </span>
                  <span style={{ fontSize: 11.5, color: '#64748b', fontVariantNumeric: 'tabular-nums' }}>
                    第 {c.page} 页
                  </span>
                  {hasBbox && (
                    <span className="sa-pill accent" style={{ fontSize: 10, padding: '0 5px' }}>
                      坐标红框
                    </span>
                  )}
                </Space>
                <Button
                  size="small"
                  type="link"
                  style={{ padding: 0, height: 'auto', fontSize: 12 }}
                  icon={<ArrowUpRight size={12} />}
                  onClick={() => onJumpEvidence(c)}
                >
                  跳页高亮
                </Button>
              </div>
              <div className="truncate" style={{ fontWeight: 600, fontSize: 12.5, color: '#0f172a', marginBottom: 2 }} title={c.paper_title}>
                {formatPaperTitle(c.paper_title)}
              </div>
              {c.section_path && (
                <div className="truncate" style={{ fontSize: 11, color: '#64748b', marginBottom: 4 }}>
                  章节：{c.section_path}
                </div>
              )}
              {hasScores && (
                <div className="sa-rag-score-strip">
                  <span>
                    BM25 <b>{typeof c.bm25_score === 'number' ? c.bm25_score.toFixed(2) : '-'}</b>
                  </span>
                  <span>
                    向量 <b>{typeof c.dense_score === 'number' ? c.dense_score.toFixed(2) : '-'}</b>
                  </span>
                  <span style={{ color: '#0f766e' }}>
                    重排 <b>{typeof c.rerank_score === 'number' ? `${Math.round(c.rerank_score * 100)}%` : '-'}</b>
                  </span>
                </div>
              )}
              <div
                style={{
                  fontSize: 12,
                  color: '#334155',
                  lineHeight: 1.58,
                  background: '#f8fafc',
                  padding: '6px 8px',
                  borderRadius: 8,
                  border: '1px solid #f1f5f9',
                  maxHeight: 116,
                  overflowY: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {c.snippet || '（无摘录）'}
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  const renderTraceTab = () =>
    inspectedTrace.length === 0 ? (
      <div
        style={{
          padding: '16px 12px',
          background: '#f8fafc',
          borderRadius: 14,
          border: '1px solid #e2e8f0',
          fontSize: 12.5,
          color: '#475569',
          lineHeight: 1.65,
        }}
      >
        <div style={{ fontWeight: 600, color: '#0f172a', marginBottom: 4 }}>透明推理过程</div>
        提问后这里按时间线展示记忆载入、任务规划、并发工具检索耗时与 Critic 逐句核查步骤；点击任意历史回答可切换查看对应轨迹。
      </div>
    ) : (
      <div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 10 }}>
          <Segmented
            size="small"
            value={traceMode}
            onChange={(v) => setTraceMode(v as 'simple' | 'geek')}
            options={[
              { value: 'simple', label: '简洁' },
              { value: 'geek', label: '极客' },
            ]}
          />
        </div>
        <Timeline
          items={inspectedTrace.map((ev, i) => {
            if (ev.type === 'memory_loaded') {
              return {
                color: '#2563eb',
                children: (
                  <div>
                    <Text strong style={{ fontSize: 12.5 }}>
                      读取研究记忆
                    </Text>
                    <div style={{ fontSize: 12, color: '#64748b' }}>
                      参考近期 {ev.short_turns ?? 0} 轮对话 · {ev.memory_enabled === false ? '已关闭长期记忆' : `${ev.long_items ?? 0} 条长期兴趣`}
                    </div>
                  </div>
                ),
              }
            }
            if (ev.type === 'plan') {
              const intentKey = String(ev.intent || '')
              const intentText = INTENT_LABELS[intentKey] || '智能检索分析'
              return {
                color: '#4f46e5',
                children: (
                  <div>
                    <Space size={4} wrap>
                      <Text strong style={{ fontSize: 12.5 }}>
                        任务规划
                      </Text>
                      <span className="sa-pill primary">{intentText}</span>
                    </Space>
                    {ev.reasoning && <div style={{ fontSize: 12, color: '#475569', margin: '4px 0' }}>{ev.reasoning}</div>}
                    {ev.steps?.map((s) => {
                      const ag = AGENT_META[String(s.agent || 'general')] || AGENT_META.general
                      return (
                        <div key={s.step} style={{ fontSize: 11.5, marginTop: 4, color: '#334155', lineHeight: 1.5 }}>
                          <span>{s.step}. </span>
                          <span
                            className="sa-agent-tag"
                            style={{ color: ag.color, background: ag.bg, borderColor: `${ag.color}33`, marginRight: 5 }}
                          >
                            {ag.label}
                          </span>
                          <span>{s.goal}</span>
                          {s.suggested_tool && (
                            <code style={{ marginLeft: 5, fontSize: 10.5, color: '#475569', background: '#f1f5f9', padding: '0 4px', borderRadius: 4 }}>
                              {s.suggested_tool}
                            </code>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ),
              }
            }
            if (ev.type === 'parallel_dispatch') {
              const dispatchedTools = Array.isArray(ev.tools) ? ev.tools : []
              const dispatchedAgents = Array.isArray(ev.agents) ? ev.agents : []
              const cnt = Number(ev.count || dispatchedTools.length || 2)
              return {
                color: '#0284c7',
                children: (
                  <div>
                    <Space size={5} wrap>
                      <Text strong style={{ fontSize: 12.5, color: '#0369a1' }}>
                        并发调度 {cnt} 个专职工具
                      </Text>
                    </Space>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                      {dispatchedTools.map((tl, idx) => {
                        const ag = AGENT_META[String(dispatchedAgents[idx] || 'general')] || AGENT_META.general
                        return (
                          <span
                            key={`${tl}-${idx}`}
                            className="sa-agent-tag"
                            style={{ color: ag.color, background: ag.bg, borderColor: `${ag.color}33` }}
                          >
                            {ag.label} · {TOOL_LABELS[tl] || tl}
                          </span>
                        )
                      })}
                    </div>
                  </div>
                ),
              }
            }
            if (ev.type === 'guardrail_sanitized') {
              return {
                color: '#0d9488',
                children: (
                  <div>
                    <Text strong style={{ fontSize: 12.5, color: '#0f766e' }}>
                      Guardrails 间接注入隔离
                    </Text>
                    <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                      {(ev.warnings || []).join('；') || '已隔离检索文本中的可疑控制指令'}
                    </div>
                  </div>
                ),
              }
            }
            if (ev.type === 'replan') {
              const sqs = Array.isArray(ev.sub_queries) ? ev.sub_queries : []
              return {
                color: '#d97706',
                children: (
                  <div>
                    <Text strong style={{ fontSize: 12.5, color: '#b45309' }}>
                      动态缺口重规划
                    </Text>
                    <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                      {String(ev.reason || '检索存在缺口，已自动生成补检子查询')}
                    </div>
                    {sqs.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                        {sqs.map((q, qi) => (
                          <span key={qi} className="sa-pill warn" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                            补检：{q}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ),
              }
            }
            if (ev.type === 'guardrail_blocked') {
              return {
                color: '#dc2626',
                children: (
                  <div>
                    <Text strong style={{ fontSize: 12.5, color: '#dc2626' }}>
                      Guardrails 安全拦截
                    </Text>
                    <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>{String(ev.reason || '')}</div>
                  </div>
                ),
              }
            }
            if (ev.type === 'tool_call') {
              const toolLabel = TOOL_LABELS[String(ev.tool || '')] || `执行 ${ev.tool}`
              const ag = AGENT_META[String(ev.agent || 'general')] || AGENT_META.general
              const qArg = ev.args && typeof ev.args.query === 'string' ? ev.args.query : ''
              return {
                color: ag.color,
                children: (
                  <div key={i}>
                    <Space size={5} wrap>
                      <span
                        className="sa-agent-tag"
                        style={{ color: ag.color, background: ag.bg, borderColor: `${ag.color}33` }}
                      >
                        {ag.label}
                      </span>
                      <Text strong style={{ fontSize: 12.5 }}>
                        {toolLabel}
                      </Text>
                    </Space>
                    {qArg && (
                      <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                        检索词：{qArg}
                      </div>
                    )}
                    {traceMode === 'geek' && ev.args && (
                      <pre className="sa-code-block light" style={{ fontSize: 10.5, padding: '4px 7px', marginTop: 4 }}>
                        {JSON.stringify(ev.args)}
                      </pre>
                    )}
                  </div>
                ),
              }
            }
            if (ev.type === 'tool_result') {
              const toolLabel = TOOL_LABELS[String(ev.tool || '')] || String(ev.tool || '工具')
              const ag = AGENT_META[String(ev.agent || 'general')] || AGENT_META.general
              const elapsedTxt = typeof ev.elapsed === 'number' && !Number.isNaN(ev.elapsed) ? `${ev.elapsed}s` : ''
              return {
                color: ev.ok ? '#0d9488' : '#dc2626',
                children: (
                  <div style={{ fontSize: 12 }}>
                    <Space size={5} wrap>
                      <span
                        className="sa-agent-tag"
                        style={{ color: ag.color, background: ag.bg, borderColor: `${ag.color}33` }}
                      >
                        {ag.label}
                      </span>
                      <Text strong>{toolLabel}完成</Text>
                      {elapsedTxt && <Text type="secondary">· {elapsedTxt}</Text>}
                    </Space>
                    <div style={{ color: '#64748b', wordBreak: 'break-word', marginTop: 2 }}>
                      {traceMode === 'geek' && ev.preview ? String(ev.preview).slice(0, 220) : formatTracePreview(ev)}
                    </div>
                  </div>
                ),
              }
            }
            if (ev.type === 'critic_reflexion') {
              const beforePct = Math.round(Number(ev.before_ratio || 0) * 100)
              return {
                color: '#7c3aed',
                children: (
                  <div>
                    <Text strong style={{ fontSize: 12.5, color: '#6d28d9' }}>
                      Critic 自主反思校准（初版 {beforePct}%）
                    </Text>
                    <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                      检测到部分表述/数值需与原文严格对齐，已执行流式自纠与二次校验
                    </div>
                  </div>
                ),
              }
            }
            if (ev.type === 'critic') {
              const ratio = Math.round(Number(ev.grounded_ratio || 0) * 100)
              return {
                color: ratio >= 70 ? '#0d9488' : '#d97706',
                children: (
                  <div>
                    <Text strong style={{ fontSize: 12.5 }}>
                      事实出处核对
                    </Text>
                    <Progress percent={ratio} size="small" strokeColor={ratio >= 70 ? '#0d9488' : '#d97706'} />
                    {(ev.warnings || []).map((w, wi) => (
                      <div key={wi} style={{ fontSize: 11, color: '#b45309' }}>
                        {w}
                      </div>
                    ))}
                  </div>
                ),
              }
            }
            if (ev.type === 'citation') {
              return {
                color: '#2563eb',
                children: (
                  <Text style={{ fontSize: 12 }}>
                    已锚定原文 [{String(ev.ref)}] · 第 {String(ev.page)} 页
                  </Text>
                ),
              }
            }
            return { color: '#94a3b8', children: <Text style={{ fontSize: 12 }}>{ev.type}</Text> }
          })}
        />
      </div>
    )

  const renderInspectorPanelBody = () => (
    <Tabs
      className="sa-fill-tabs"
      size="small"
      activeKey={rightTab}
      onChange={(k) => setRightTab(k as 'evidence' | 'trace')}
      items={[
        {
          key: 'evidence',
          label: (
            <Space size={4}>
              <FileText size={13} />
              <span>溯源证据 ({inspectedCitations.length})</span>
            </Space>
          ),
          children: (
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 2 }}>
              {renderEvidenceTab()}
            </div>
          ),
        },
        {
          key: 'trace',
          label: (
            <Space size={4}>
              <History size={13} />
              <span>推理轨迹 ({inspectedTrace.length})</span>
            </Space>
          ),
          children: (
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 2 }}>
              {renderTraceTab()}
            </div>
          ),
        },
      ]}
    />
  )

  return (
    <div
      ref={rootRef}
      style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, height: '100%', minHeight: 0, overflow: 'hidden' }}
    >
      {/* 左栏：历史会话与研究记忆 */}
      {!isNarrow && (
        <Card
          className="sa-panel"
          size="small"
          style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden' }}
          styles={{ body: { flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, padding: '10px 10px 8px', overflow: 'hidden' } }}
        >
          {renderSidebarBody()}
        </Card>
      )}

      {/* 中栏：主研学对话区 */}
      <Card
        className="sa-panel"
        size="small"
        style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden' }}
        styles={{ body: { flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, padding: '10px 16px 12px', overflow: 'hidden' } }}
      >
        {/* 顶栏：文献范围 + 快速范围胶囊 + 三档模式 + 导出/检视开关 */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            paddingBottom: 10,
            borderBottom: '1px solid #e2e8f0',
            marginBottom: 10,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, flex: '1 1 240px', minWidth: 0 }}>
              {isNarrow && (
                <Button size="small" icon={<MessageSquare size={13} />} style={{ flexShrink: 0 }} onClick={() => setShowHistoryDrawer(true)}>
                  会话 ({convs.length})
                </Button>
              )}
              <Text strong style={{ fontSize: 12.5, whiteSpace: 'nowrap', color: '#475569', flexShrink: 0 }}>
                检索范围
              </Text>
              <Select
                mode="multiple"
                allowClear
                showSearch
                optionFilterProp="label"
                maxTagCount={2}
                maxTagTextLength={24}
                size="small"
                placeholder={
                  activeCollection && !unlockedGlobal
                    ? `当前专题「${activeCollection.name}」${readyPapers.length} 篇（可精挑单篇）`
                    : `全库 ${allReadyPapers.length} 篇已就绪论文（可限定 1~N 篇精查/对比）`
                }
                style={{ flex: 1, minWidth: 160, maxWidth: '100%' }}
                value={selectedPids}
                onChange={handleScopeChange}
                options={(unlockedGlobal ? allReadyPapers : readyPapers).map((p) => ({
                  value: p.id,
                  label: formatPaperTitle(p.title || p.filename),
                }))}
              />
              {activeCollection && !unlockedGlobal && (
                <Tooltip title={`当前检索已默认聚焦专题「${activeCollection.name}」，点击切换全库`}>
                  <button
                    type="button"
                    className="sa-col-chip"
                    onClick={() => {
                      setUnlockedGlobal(true)
                      handleScopeChange([])
                    }}
                  >
                    <span className="sa-ws-dot" style={{ background: activeCollection.color, width: 6, height: 6 }} />
                    <span>切回全库</span>
                  </button>
                </Tooltip>
              )}
              {starredReadyIds.length > 0 && (
                <Tooltip title={`一键限定为文献库中已星标的 ${starredReadyIds.length} 篇核心论文`}>
                  <button
                    type="button"
                    className={`sa-filter-btn ${selectedPids.length === starredReadyIds.length && starredReadyIds.every((id) => selectedPids.includes(id)) ? 'is-active' : ''}`}
                    style={{ fontSize: 11.5, padding: '1px 8px', flexShrink: 0 }}
                    onClick={() => handleScopeChange(starredReadyIds)}
                  >
                    <Star size={11} /> 星标 ({starredReadyIds.length})
                  </button>
                </Tooltip>
              )}
              {selectedPids.length > 0 && (
                <Button size="small" type="text" style={{ flexShrink: 0, fontSize: 12, padding: '0 4px' }} onClick={() => handleScopeChange([])}>
                  全库
                </Button>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
              <Tooltip title="极速：跳过规划秒级直答 · 深度溯源：多步规划+逐句Critic核查 · 多文对比：逐篇检索+Markdown对比矩阵">
                <Segmented
                  size="small"
                  value={chatMode}
                  onChange={(v) => setChatMode(v as ChatMode)}
                  options={[
                    { value: 'fast', label: '极速' },
                    { value: 'deep', label: '深度溯源' },
                    { value: 'compare', label: '多文对比' },
                  ]}
                />
              </Tooltip>
              {convId && messages.length > 0 && (
                <Button
                  size="small"
                  loading={exporting}
                  icon={<Download size={13} />}
                  title="下载带原文出处与 Critic 核验的研学纪要 (.md)"
                  onClick={() => void handleExportMemo()}
                >
                  导出
                </Button>
              )}
              <Button
                size="small"
                type={showInspector ? 'primary' : 'default'}
                ghost={showInspector}
                icon={<FileText size={13} />}
                onClick={() => {
                  userToggledInspectorRef.current = true
                  setShowInspector((v) => !v)
                }}
              >
                证据与推理{inspectedCitations.length > 0 ? ` (${inspectedCitations.length})` : ''}
              </Button>
            </div>
          </div>
        </div>

        {/* 消息滚动列表 */}
        <div ref={msgBoxRef} onScroll={handleMsgScroll} style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 6 }}>
          {messages.length === 0 ? (
            <div style={{ maxWidth: 680, margin: '18px auto 0', textAlign: 'center' }}>
              <img
                src="/art/spot-chat.jpg"
                alt="ScholarAgent"
                style={{
                  width: 124,
                  height: 124,
                  objectFit: 'cover',
                  borderRadius: '50%',
                  margin: '0 auto 6px',
                  display: 'block',
                  mixBlendMode: 'multiply',
                  maskImage: 'radial-gradient(circle at 50% 50%, black 52%, transparent 94%)',
                  WebkitMaskImage: 'radial-gradient(circle at 50% 50%, black 52%, transparent 94%)',
                }}
              />
              <div style={{ fontSize: 18, fontWeight: 600, color: '#0f172a', marginBottom: 4 }}>
                带原文出处锚点的多文献溯源问答
              </div>
              <Text type="secondary" style={{ fontSize: 13 }}>
                回答基于论文原文片段生成并逐句核对出处，点击文内 [E#] 或右侧证据卡片直接跳到 PDF 原文高亮
              </Text>
              {readyPapers.length === 0 ? (
                <div style={{ marginTop: 18 }}>
                  <Space size={10}>
                    <Button type="primary" onClick={() => onNavigate?.('library')}>
                      去文献库上传 PDF
                    </Button>
                    <Button onClick={() => onNavigate?.('search')}>去学术搜索找论文</Button>
                  </Space>
                </div>
              ) : (
                <div style={{ marginTop: 18, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 11 }}>
                  {dynamicPresets.map((item, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="sa-prompt-card"
                      onClick={() => void handleSend(item.text)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className="sa-pill-dot" style={{ background: item.color }} />
                        <span style={{ fontSize: 12, fontWeight: 600, color: item.color }}>{item.tag}</span>
                      </div>
                      <div style={{ fontSize: 13, color: '#334155', lineHeight: 1.55 }}>{item.text}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            messages.map((m, idx) => {
              const isLastAssistant =
                m.role === 'assistant' &&
                !messages.slice(idx + 1).some((x) => x.role === 'assistant')
              const citByRef = new Map((m.citations || []).map((c) => [c.ref, c]))
              return (
                <div
                  key={m.id ? `msg-${m.id}` : `idx-${idx}`}
                  style={{
                    marginBottom: 14,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: m.role === 'user' ? 'flex-end' : 'flex-start',
                  }}
                >
                  <div
                    style={{
                      maxWidth: m.role === 'user' ? '78%' : '94%',
                      padding: m.role === 'user' ? '11px 16px' : '14px 18px',
                      borderRadius: m.role === 'user' ? '20px 20px 6px 20px' : '20px 20px 20px 6px',
                      background: m.role === 'user' ? 'linear-gradient(135deg, #2563eb 0%, #4f46e5 100%)' : '#f8fafd',
                      color: m.role === 'user' ? '#ffffff' : '#0f172a',
                      border:
                        m.role === 'user'
                          ? 'none'
                          : inspectedMsgIdx === idx
                            ? '1px solid #93c5fd'
                            : '1px solid rgba(226, 232, 240, 0.88)',
                      boxShadow:
                        m.role === 'user'
                          ? '0 6px 18px rgba(37, 99, 235, 0.22)'
                          : '0 2px 8px rgba(15, 23, 42, 0.025)',
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11.5,
                        opacity: m.role === 'user' ? 0.88 : 0.85,
                        marginBottom: 6,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 10,
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 500 }}>
                        {m.role === 'user' ? (
                          <>
                            <UserIcon size={12} /> 研究者
                          </>
                        ) : (
                          <>
                            <Bot size={13} style={{ color: '#2563eb' }} /> ScholarAgent
                          </>
                        )}
                      </span>

                      {m.role === 'user' ? (
                        <Space size={6}>
                          <Tooltip title="编辑并重发此问题">
                            <button
                              type="button"
                              disabled={sending}
                              onClick={() => void handleEditAndResend(idx)}
                              style={{
                                border: 'none',
                                background: 'rgba(255,255,255,0.16)',
                                color: '#ffffff',
                                borderRadius: 999,
                                padding: '1px 7px',
                                fontSize: 11,
                                cursor: sending ? 'not-allowed' : 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                              }}
                            >
                              <Edit3 size={10} /> 编辑重发
                            </button>
                          </Tooltip>
                        </Space>
                      ) : (
                        <Space size={5} wrap>
                          {onSendToOutline && (
                            <Tooltip title="作为素材带入「论文大纲」并自动绑定引用论文">
                              <button
                                type="button"
                                className="sa-inline-action"
                                onClick={() => {
                                  const citedPids = Array.from(
                                    new Set([
                                      ...selectedPids,
                                      ...(m.citations || []).map((c) => c.paper_id).filter(Boolean),
                                    ]),
                                  )
                                  onSendToOutline(stripCitationTags(m.content).slice(0, 1400), citedPids)
                                }}
                              >
                                <FilePenLine size={11} /> 写大纲
                              </button>
                            </Tooltip>
                          )}
                          {onSendToPolish && (
                            <Tooltip title="清理引用标记并送去「学术润色」改写为顶会中英文">
                              <button
                                type="button"
                                className="sa-inline-action"
                                onClick={() => {
                                  const citedPids = Array.from(
                                    new Set([
                                      ...selectedPids,
                                      ...(m.citations || []).map((c) => c.paper_id).filter(Boolean),
                                    ]),
                                  )
                                  onSendToPolish(stripCitationTags(m.content), citedPids)
                                }}
                              >
                                <Languages size={11} /> 润色
                              </button>
                            </Tooltip>
                          )}
                          {onSendToIdea && (
                            <Tooltip title="送去「选题灵感」延伸研究方向并自动绑定引用文献">
                              <button
                                type="button"
                                className="sa-inline-action"
                                onClick={() => {
                                  const citedPids = Array.from(
                                    new Set([
                                      ...selectedPids,
                                      ...(m.citations || []).map((c) => c.paper_id).filter(Boolean),
                                    ]),
                                  ).slice(0, 6)
                                  onSendToIdea(stripCitationTags(m.content).slice(0, 600), citedPids)
                                }}
                              >
                                <Lightbulb size={11} /> 灵感
                              </button>
                            </Tooltip>
                          )}
                          <Tooltip title="在右侧栏检视本轮原文证据与推理轨迹">
                            <button
                              type="button"
                              className="sa-inline-action"
                              onClick={() => {
                                setInspectedMsgIdx(idx)
                                setLiveTrace(m.trace || [])
                                setShowInspector(true)
                                userToggledInspectorRef.current = true
                              }}
                            >
                              <History size={11} /> 检视
                            </button>
                          </Tooltip>
                          <Tooltip title="重新生成本轮回答">
                            <button
                              type="button"
                              className="sa-inline-action"
                              disabled={sending}
                              onClick={() => void handleRegenerate(idx)}
                            >
                              <RefreshCw size={11} /> 重算
                            </button>
                          </Tooltip>
                          <Tooltip title="带原文页码出处一起复制">
                            <button
                              type="button"
                              className="sa-inline-action"
                              onClick={() =>
                                void copyTextSafe(formatAnswerWithCitations(m.content, m.citations), '已复制回答（附原文页码出处）')
                              }
                            >
                              <Copy size={11} /> 复制
                            </button>
                          </Tooltip>
                        </Space>
                      )}
                    </div>

                    {m.role === 'user' ? (
                      <div style={{ whiteSpace: 'pre-wrap', fontSize: 13.5, lineHeight: 1.62 }}>{m.content}</div>
                    ) : (
                      <>
                        <MarkdownView
                          content={m.content}
                          citations={m.citations || []}
                          onClickCitation={onJumpEvidence}
                        />

                        {m.citations && m.citations.length > 0 && (
                          <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px dashed #cbd5e1' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
                              <Text type="secondary" style={{ fontSize: 11.5 }}>
                                原文出处（点击跳页并高亮定位）：
                              </Text>
                              <button
                                type="button"
                                className="sa-inline-action"
                                onClick={() => {
                                  setInspectedMsgIdx(idx)
                                  setRightTab('evidence')
                                  setShowInspector(true)
                                  userToggledInspectorRef.current = true
                                }}
                              >
                                <BookOpen size={11} /> 侧栏核对摘录
                              </button>
                            </div>
                            <Space wrap size={[6, 6]}>
                              {m.citations.map((c) => (
                                <span
                                  key={c.ref}
                                  className="sa-cite-chip is-clickable"
                                  style={{ padding: '2px 8px', fontSize: 11.5 }}
                                  title={`${c.paper_title} p.${c.page}\n${c.snippet}`}
                                  onClick={() => onJumpEvidence(c)}
                                >
                                  [{c.ref}] {formatPaperTitle(c.paper_title).slice(0, 22)} · p.{c.page}
                                </span>
                              ))}
                            </Space>
                          </div>
                        )}

                        {m.critic && (
                          <div style={{ marginTop: 9 }}>
                            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                              <button
                                type="button"
                                className={`sa-pill ${m.critic.grounded_ratio >= 0.7 ? 'accent' : 'warn'}`}
                                style={{ cursor: m.critic.claim_checks?.length ? 'pointer' : 'default' }}
                                onClick={() =>
                                  m.critic?.claim_checks?.length &&
                                  setExpandedCriticIdx((prev) => ({ ...prev, [idx]: !prev[idx] }))
                                }
                              >
                                <ShieldCheck size={12} />
                                溯源可信度 {Math.round(m.critic.grounded_ratio * 100)}%
                                {m.critic.claim_checks?.length ? (
                                  <>
                                    <span>· 逐句核查 ({m.critic.claim_checks.length})</span>
                                    {expandedCriticIdx[idx] ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                  </>
                                ) : null}
                              </button>
                              {(() => {
                                const pSum = summarizePipeline(m.trace)
                                if (!pSum) return null
                                return (
                                  <Tooltip title={pSum.detail}>
                                    <button
                                      type="button"
                                      className="sa-pill primary"
                                      style={{ cursor: 'pointer', fontSize: 11.5 }}
                                      onClick={() => {
                                        setInspectedMsgIdx(idx)
                                        setLiveTrace(m.trace || [])
                                        setRightTab('trace')
                                        setShowInspector(true)
                                        userToggledInspectorRef.current = true
                                      }}
                                    >
                                      <History size={11} />
                                      {pSum.label}
                                    </button>
                                  </Tooltip>
                                )
                              })()}
                            </div>

                            {m.critic.warnings?.length > 0 && (
                              <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                                {m.critic.warnings.map((w, wi) => (
                                  <div key={wi} style={{ fontSize: 11.5, color: '#b45309', display: 'flex', alignItems: 'center', gap: 5 }}>
                                    <AlertTriangle size={12} style={{ flexShrink: 0 }} />
                                    <span>{w}</span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {expandedCriticIdx[idx] && m.critic.claim_checks?.length > 0 && (
                              <div
                                style={{
                                  marginTop: 8,
                                  padding: '8px 11px',
                                  borderRadius: 12,
                                  background: '#ffffff',
                                  border: '1px solid #e2e8f0',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 7,
                                  fontSize: 12,
                                }}
                              >
                                {m.critic.claim_checks.map((ck, ci) => {
                                  const st = String(ck.status || 'supported')
                                  const dotColor = st === 'supported' ? '#0d9488' : st === 'weak' ? '#d97706' : '#dc2626'
                                  const stLabel = st === 'supported' ? '已实证' : st === 'weak' ? '弱支撑' : '存疑'
                                  const ckRefs = Array.isArray(ck.refs) ? ck.refs : []
                                  return (
                                    <div key={ci} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, lineHeight: 1.5 }}>
                                      <span className="sa-pill-dot" style={{ background: dotColor, marginTop: 6 }} />
                                      <div style={{ flex: 1 }}>
                                        <Text strong style={{ fontSize: 12, color: dotColor, marginRight: 6 }}>
                                          [{stLabel}]
                                        </Text>
                                        <span style={{ color: '#0f172a' }}>{String(ck.claim || '')}</span>
                                        {ckRefs.length > 0 && (
                                          <Space size={4} style={{ marginLeft: 6 }}>
                                            {ckRefs.map((r) => {
                                              const targetCit = citByRef.get(r)
                                              return targetCit ? (
                                                <button
                                                  key={r}
                                                  type="button"
                                                  className="sa-cite-chip is-clickable"
                                                  style={{ fontSize: 10.5, padding: '0 6px' }}
                                                  onClick={() => onJumpEvidence(targetCit)}
                                                >
                                                  {r}·p{targetCit.page}
                                                </button>
                                              ) : null
                                            })}
                                          </Space>
                                        )}
                                        {ck.note && (
                                          <span style={{ color: '#64748b', marginLeft: 6 }}>— {String(ck.note)}</span>
                                        )}
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* 最新一轮助手回复下方的一键延伸追问建议 */}
                  {isLastAssistant && !sending && m.followups && m.followups.length > 0 && (
                    <div style={{ marginTop: 7, display: 'flex', flexWrap: 'wrap', gap: 6, maxWidth: '94%' }}>
                      {m.followups.map((fq, fi) => (
                        <button
                          key={fi}
                          type="button"
                          className="sa-followup-chip"
                          onClick={() => void handleSend(fq)}
                        >
                          <Sparkles size={11} style={{ color: '#2563eb', flexShrink: 0 }} />
                          <span>{fq}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })
          )}

          {/* 流式生成气泡（与成稿气泡统一水光玻璃样式，杜绝色差/圆角跳变） */}
          {sending && (
            <div style={{ marginBottom: 14, display: 'flex', justifyContent: 'flex-start' }}>
              <div
                style={{
                  maxWidth: '94%',
                  padding: '14px 18px',
                  borderRadius: '20px 20px 20px 6px',
                  background: '#f8fafd',
                  border: '1px solid #93c5fd',
                  boxShadow: '0 4px 16px rgba(37, 99, 235, 0.08)',
                }}
              >
                <div style={{ fontSize: 12, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Bot size={13} style={{ color: '#2563eb' }} /> ScholarAgent
                  <span className="sa-pill primary">
                    <span className="sa-pulse-dot" />
                    {streamPhase}
                  </span>
                </div>
                {streamingAnswer ? (
                  <MarkdownView content={streamingAnswer} />
                ) : (
                  <Text type="secondary" style={{ fontSize: 12.5 }}>
                    正在检索论文原文并核对坐标锚点，可在右侧实时查看推理进度…
                  </Text>
                )}
              </div>
            </div>
          )}

          {/* 失败/断连一键重试恢复条 */}
          {!sending && failedRetryText && (
            <div
              style={{
                marginBottom: 12,
                padding: '8px 12px',
                borderRadius: 12,
                background: '#fffbeb',
                border: '1px solid #fde68a',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 12.5,
              }}
            >
              <span style={{ color: '#92400e' }}>上次提问未能完整返回，可一键重新发送或填回输入框修改。</span>
              <Space size={6}>
                <Button
                  size="small"
                  onClick={() => {
                    setQuery(failedRetryText)
                    setFailedRetryText(null)
                  }}
                >
                  填回编辑
                </Button>
                <Button
                  size="small"
                  type="primary"
                  icon={<RotateCcw size={12} />}
                  onClick={() => {
                    const txt = failedRetryText
                    setFailedRetryText(null)
                    void handleSend(txt)
                  }}
                >
                  重试
                </Button>
              </Space>
            </div>
          )}
        </div>

        {/* 聚焦精读段落提示条 */}
        {activeAnchor && (
          <div
            style={{
              marginTop: 6,
              padding: '6px 11px',
              borderRadius: 12,
              background: '#eff6ff',
              border: '1px solid #bfdbfe',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: 12,
              flexShrink: 0,
            }}
          >
            <div className="truncate" style={{ color: '#1d4ed8' }}>
              已聚焦精读段落（{formatPaperTitle(activeAnchor.paper_title).slice(0, 22)} · p.{activeAnchor.page}）：
              <span style={{ color: '#475569' }}>{activeAnchor.text.slice(0, 76)}</span>
            </div>
            <Button size="small" type="text" icon={<X size={12} />} onClick={() => setActiveAnchor(null)} />
          </div>
        )}

        {/* 底部输入栏（中文输入法 IME 保护 + 模式状态提示） */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            marginTop: 8,
            padding: '8px 10px',
            background: '#f8fafc',
            borderRadius: 15,
            border: '1px solid #e2e8f0',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <Input.TextArea
              variant="borderless"
              autoSize={{ minRows: 1, maxRows: 4 }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                chatMode === 'compare'
                  ? '输入要横向对比的维度（将自动逐篇检索并生成带 [E#] 的对比表格）…'
                  : '输入研究问题（Enter 发送，Shift + Enter 换行）…'
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleSend()
                }
              }}
            />
            {sending ? (
              <Button danger ghost icon={<Square size={13} />} onClick={stopStreaming}>
                停止
              </Button>
            ) : (
              <Button type="primary" icon={<Send size={14} />} disabled={!query.trim()} onClick={() => void handleSend()}>
                发送
              </Button>
            )}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: '#94a3b8', padding: '0 4px' }}>
            <span>
              当前模式：
              <strong style={{ color: '#475569' }}>
                {chatMode === 'fast' ? '极速直答' : chatMode === 'compare' ? '多文对比矩阵' : '深度溯源 + Critic 核验'}
              </strong>
              {' · '}
              {useMemory ? '已启用长期研究记忆' : '本轮已屏蔽长期记忆'}
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Brain size={11} /> 零幻觉坐标级溯源
            </span>
          </div>
        </div>
      </Card>

      {/* 右栏：双标签「溯源证据 | 推理轨迹」检视器 */}
      {!isNarrow && showInspector && (
        <Card
          className="sa-panel"
          size="small"
          style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden' }}
          styles={{ body: { flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, padding: '8px 12px 10px', overflow: 'hidden' } }}
        >
          {renderInspectorPanelBody()}
        </Card>
      )}

      {/* 窄屏抽屉 */}
      {isNarrow && (
        <>
          <Drawer
            title="历史会话与研究记忆"
            placement="left"
            width={290}
            open={showHistoryDrawer}
            onClose={() => setShowHistoryDrawer(false)}
            styles={{ body: { display: 'flex', flexDirection: 'column', height: '100%', padding: 12 } }}
          >
            {renderSidebarBody()}
          </Drawer>
          <Drawer
            title="溯源证据与推理轨迹"
            placement="right"
            width={340}
            open={showInspector}
            onClose={() => setShowInspector(false)}
            styles={{ body: { display: 'flex', flexDirection: 'column', height: '100%', padding: '8px 12px' } }}
          >
            {renderInspectorPanelBody()}
          </Drawer>
        </>
      )}
    </div>
  )
}
