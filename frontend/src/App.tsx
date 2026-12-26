import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Avatar,
  Button,
  Card,
  ConfigProvider,
  Form,
  Input,
  Modal,
  Popconfirm,
  Popover,
  Select,
  Space,
  Tabs,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BookOpen,
  ChevronDown,
  Command,
  Compass,
  FilePenLine,
  FileSearch,
  Filter,
  FolderPlus,
  GitFork,
  HelpCircle,
  Keyboard,
  Languages,
  Layers,
  Library,
  Lightbulb,
  LogOut,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Radar,
  Search,
  ShieldCheck,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react'
import zhCN from 'antd/locale/zh_CN'
import { api, getToken, setToken } from './api/client'
import type { CitationAnchor, CollectionItem, Paper, User } from './types'
import { LibraryView } from './components/LibraryView'
import { DiscoverView } from './components/DiscoverView'
import { IdeaStudio, type IdeaJumpPayload } from './components/IdeaStudio'
import { ReaderView } from './components/ReaderView'
import { AgentChatView } from './components/AgentChatView'
import { ScoutView } from './components/ScoutView'
import { GraphView } from './components/GraphView'
import { CopilotView } from './components/CopilotView'
import type { OutlineJumpPayload } from './components/OutlineStudio'
import type { PolishJumpPayload, PolishMode, PolishSection } from './components/PolishStudio'
import { ErrorBoundary } from './components/ErrorBoundary'
import { PromptAuditDrawer } from './components/PromptAuditDrawer'

const { Title, Text } = Typography

export type NavKey =
  | 'library'
  | 'search'
  | 'reader'
  | 'idea'
  | 'chat'
  | 'recommend'
  | 'references'
  | 'graph'
  | 'outline'
  | 'diagram'
  | 'chart'
  | 'translate'

interface NavItemDef {
  key: NavKey
  group: string
  label: string
  shortRole: string
  icon: React.ReactNode
  iconBg: string
  iconColor: string
  title: string
  subtitle: string
  locked?: boolean
}

/**
 * 黄金 4 · 4 · 4 全流程科研信息架构：
 *   1. 文献发现（Own 资产库 / Pull 精准搜索 / Push 前沿雷达 / Snowball 引文深挖）
 *   2. 研读洞察（单篇精读 → 多篇问答 → 领域图谱 → 选题破题）
 *   3. 学术写作（四大独立常驻工作坊：论文大纲 → 架构绘图 → 数据图表 → 学术润色）
 */
const NAV_GROUPS: Array<{ group: string; stageHint: string; items: NavItemDef[] }> = [
  {
    group: '文献发现',
    stageHint: '找文 · 入库',
    items: [
      {
        key: 'library',
        group: '文献发现',
        label: '文献库',
        shortRole: '本地资产管理、查重与多篇对比矩阵',
        icon: <Library size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #dbeafe 0%, #e0f2fe 100%)',
        iconColor: '#0284c7',
        title: '文献库',
        subtitle: '本地 PDF 管理 · 语义查重 · 扫描件 OCR · 多文献横向对比矩阵',
      },
      {
        key: 'search',
        group: '文献发现',
        label: '学术搜索',
        shortRole: '主动精准检索全网论文并勾选入库',
        icon: <Search size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #cffafe 0%, #e0f2fe 100%)',
        iconColor: '#0891b2',
        title: '学术搜索',
        subtitle: '中英关键词 / arXiv / DOI 并发检全网 · AI 中文速览 · 勾选一键入库',
      },
      {
        key: 'recommend',
        group: '文献发现',
        label: '前沿追踪',
        shortRole: 'arXiv 订阅雷达与开源加权个性化推送',
        icon: <Compass size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #d1fae5 0%, #ccfbf1 100%)',
        iconColor: '#059669',
        title: '前沿追踪',
        subtitle: 'arXiv 分区与兴趣词订阅雷达 · 开源代码加权 · 赞踩驯化推送',
      },
      {
        key: 'references',
        group: '文献发现',
        label: '引文深挖',
        shortRole: '按含金量甄别单篇参考文献并批量抓取',
        icon: <Filter size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #ffe4e6 0%, #fce7f3 100%)',
        iconColor: '#e11d48',
        title: '引文深挖',
        subtitle: '自动区分核心引用与背景顺带提及 · 顺藤摸瓜批量抓取高价值源头文献',
      },
    ],
  },
  {
    group: '研读洞察',
    stageHint: '读懂 · 破题',
    items: [
      {
        key: 'reader',
        group: '研读洞察',
        label: '论文精读',
        shortRole: '单篇双语精读、引文互跳与 VLM 读图',
        icon: <BookOpen size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #e0e7ff 0%, #ede9fe 100%)',
        iconColor: '#4f46e5',
        title: '论文精读',
        subtitle: 'PDF 原生渲染 · 章节目录与引文互跳 · 保公式双语对照 · 框选读图与笔记',
        locked: true,
      },
      {
        key: 'chat',
        group: '研读洞察',
        label: '溯源问答',
        shortRole: '多文献混合检索问答与原文坐标溯源',
        icon: <MessageSquareText size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #ede9fe 0%, #f3e8ff 100%)',
        iconColor: '#7c3aed',
        title: '溯源问答',
        subtitle: '多文献混合检索重排 · 流式推理轨迹 · Critic 逐句核查与原文坐标高亮',
        locked: true,
      },
      {
        key: 'graph',
        group: '研读洞察',
        label: '引用图谱',
        shortRole: '领域基石论文挖掘、社区流派与空白综述',
        icon: <GitFork size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #ccfbf1 0%, #cffafe 100%)',
        iconColor: '#0d9488',
        title: '引用图谱',
        subtitle: '图论算法挖掘核心基石论文 · 邻接脉络聚焦 · 自动生成领域综述与未来方向',
        locked: true,
      },
      {
        key: 'idea',
        group: '研读洞察',
        label: '选题灵感',
        shortRole: '四维审稿诊断、实验蓝图、压力测试与四层查文',
        icon: <Lightbulb size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #fef3c7 0%, #ffedd5 100%)',
        iconColor: '#d97706',
        title: '选题灵感',
        subtitle: '四维可行性评估与致命隐患 · 四层真文献单向微调 · 最小可行实验蓝图 · 审稿人压力测试',
      },
    ],
  },
  {
    group: '学术写作',
    stageHint: '成稿 · 表达',
    items: [
      {
        key: 'outline',
        group: '学术写作',
        label: '论文大纲',
        shortRole: '实名校验文献池与分节大纲/LaTeX 骨架',
        icon: <FilePenLine size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #dbeafe 0%, #e0e7ff 100%)',
        iconColor: '#2563eb',
        title: '论文大纲',
        subtitle: '实名校验参考文献池 · 分节在线编辑 · 一键导出 Markdown / BibTeX / LaTeX 骨架',
      },
      {
        key: 'diagram',
        group: '学术写作',
        label: '架构绘图',
        shortRole: 'Mermaid / Matplotlib / TikZ / Graphviz 双栏绘图',
        icon: <Layers size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #f3e8ff 0%, #fae8ff 100%)',
        iconColor: '#9333ea',
        title: '架构绘图',
        subtitle: 'Mermaid / Matplotlib / LaTeX TikZ / Graphviz · 多轮微调与实时画布',
      },
      {
        key: 'chart',
        group: '学术写作',
        label: '数据图表',
        shortRole: 'CSV 直编、7 大顶会图型与 LaTeX 三线表',
        icon: <Radar size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #ffedd5 0%, #fef3c7 100%)',
        iconColor: '#ea580c',
        title: '数据图表',
        subtitle: 'CSV 交互编辑 · 7 大顶会图型 (PNG+SVG) · 误差棒与 LaTeX/TikZ 转译',
      },
      {
        key: 'translate',
        group: '学术写作',
        label: '学术润色',
        shortRole: '中英互译润色、LaTeX 护盾与审稿人挑刺',
        icon: <Languages size={15} strokeWidth={2} />,
        iconBg: 'linear-gradient(135deg, #dcfce7 0%, #d1fae5 100%)',
        iconColor: '#16a34a',
        title: '学术润色',
        subtitle: '中英顶会互译与润色 · LaTeX 公式零破坏护盾 · 逐句对照与审稿人挑刺',
      },
    ],
  },
]

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items)
const NAV_MAP = new Map<NavKey, NavItemDef>(ALL_NAV_ITEMS.map((it) => [it.key, it] as const))

const THEME_CONFIG = {
  token: {
    colorPrimary: '#2563eb',
    colorInfo: '#2563eb',
    colorSuccess: '#0d9488',
    colorWarning: '#d97706',
    borderRadius: 14,
    colorBgLayout: '#f3f6fb',
    colorBorderSecondary: '#e2e8f0',
    colorText: '#16181d',
    colorTextSecondary: '#4b5563',
    fontFamily:
      "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'OPPO Sans', 'Segoe UI', 'Microsoft YaHei', sans-serif",
  },
  components: {
    Button: { fontWeight: 500, borderRadius: 999 },
    Card: { borderRadiusLG: 22 },
    Tabs: { horizontalItemGutter: 22 },
    Segmented: { trackBg: 'rgba(226, 232, 240, 0.55)', itemSelectedBg: '#ffffff' },
  },
}

interface CmdAction {
  id: string
  category: string
  title: string
  subtitle?: string
  badge?: string
  onRun: () => void
}

const COLLECTION_COLORS = [
  '#2563eb',
  '#7c3aed',
  '#0d9488',
  '#d97706',
  '#e11d48',
  '#059669',
]

export const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(null)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [authLoading, setAuthLoading] = useState(false)

  // 导航与历史栈（单原子状态，支持跨模块一键返回上一页 & Alt+←/→，无 StrictMode 副作用）
  const [navState, setNavState] = useState<{ stack: NavKey[]; idx: number }>({
    stack: ['library'],
    idx: 0,
  })
  const nav: NavKey = navState.stack[navState.idx] || 'library'
  const [visitedNavs, setVisitedNavs] = useState<Set<NavKey>>(() => new Set<NavKey>(['library']))

  const navigateTo = useCallback((target: NavKey) => {
    setVisitedNavs((prev) => (prev.has(target) ? prev : new Set(prev).add(target)))
    setNavState((prev) => {
      if (prev.stack[prev.idx] === target) return prev
      const nextStack = [...prev.stack.slice(0, prev.idx + 1), target].slice(-25)
      return { stack: nextStack, idx: nextStack.length - 1 }
    })
  }, [])

  const canGoBack = navState.idx > 0
  const prevNavKey = canGoBack ? navState.stack[navState.idx - 1] : null

  const goBack = useCallback(() => {
    setNavState((prev) => (prev.idx > 0 ? { ...prev, idx: prev.idx - 1 } : prev))
  }, [])

  const goForward = useCallback(() => {
    setNavState((prev) =>
      prev.idx < prev.stack.length - 1 ? { ...prev, idx: prev.idx + 1 } : prev,
    )
  }, [])

  const [collapsed, setCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1180 : false,
  )
  const [auditOpen, setAuditOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [cmdOpen, setCmdOpen] = useState(false)
  const [cmdQuery, setCmdQuery] = useState('')
  const [cmdActiveIdx, setCmdActiveIdx] = useState(0)

  const [papers, setPapers] = useState<Paper[]>([])
  const [papersLoaded, setPapersLoaded] = useState(false)
  const [papersError, setPapersError] = useState('')
  const loadingPapersRef = useRef(false)

  // 研究专题（多课题隔离）全局状态
  const [collections, setCollections] = useState<CollectionItem[]>([])
  const [activeCollectionId, setActiveCollectionId] = useState<number | null>(null)
  const [wsPopoverOpen, setWsPopoverOpen] = useState(false)
  const [showArchivedCols, setShowArchivedCols] = useState(false)
  const [colModalOpen, setColModalOpen] = useState(false)
  const [editingCol, setEditingCol] = useState<CollectionItem | null>(null)
  const [colFormName, setColFormName] = useState('')
  const [colFormDesc, setColFormDesc] = useState('')
  const [colFormColor, setColFormColor] = useState('#2563eb')
  const [colFormPids, setColFormPids] = useState<number[]>([])
  const [colSaving, setColSaving] = useState(false)

  // 跨模块跳转状态（全部带单调递增 seq 防止同文案二次跳转失效）
  const [chatScope, setChatScope] = useState<{ paperIds: number[]; seq: number }>({ paperIds: [], seq: 0 })
  const [graphLaunch, setGraphLaunch] = useState<{
    paperIds: number[]
    focusPaperId: number | null
    focusSeq: number
    autoBuildSeq: number
  }>({ paperIds: [], focusPaperId: null, focusSeq: 0, autoBuildSeq: 0 })
  const [ideaJump, setIdeaJump] = useState<IdeaJumpPayload>({ idea: '', paperIds: [], seq: 0 })
  const [pendingAsk, setPendingAsk] = useState<{
    paperId: number
    paperTitle: string
    page: number
    bbox?: number[]
    excerpt: string
    prompt: string
    seq: number
  } | null>(null)
  const [outlineJump, setOutlineJump] = useState<OutlineJumpPayload>({ idea: '', paperIds: [], seq: 0 })
  const [diagramJump, setDiagramJump] = useState<{ idea: string; paperIds?: number[]; seq: number }>({
    idea: '',
    paperIds: [],
    seq: 0,
  })
  const [polishJump, setPolishJump] = useState<PolishJumpPayload>({ text: '', seq: 0 })
  const [searchJump, setSearchJump] = useState<{ q: string; seq: number }>({ q: '', seq: 0 })
  const [refJump, setRefJump] = useState<{ paperId: number | null; seq: number }>({ paperId: null, seq: 0 })
  const [readerState, setReaderState] = useState<{
    paperId: number | null
    page: number
    bbox?: number[]
    seq: number
  }>({ paperId: null, page: 1, seq: 0 })

  // 全局快捷键体系：Ctrl+K 快速直达 / Alt+←→ 前进后退 / Ctrl+\ 收放侧栏 / ? 快捷键与工作流卡
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdQuery('')
        setCmdActiveIdx(0)
        setCmdOpen((v) => !v)
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault()
        setCollapsed((c) => !c)
        return
      }
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        goBack()
        return
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault()
        goForward()
        return
      }
      const tag = (e.target as HTMLElement | null)?.tagName
      const isEditable =
        tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable
      if (!isEditable && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '?') {
        e.preventDefault()
        setGuideOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goBack, goForward])

  // 全局 401 自动退回登录页
  useEffect(() => {
    const onUnauth = () => {
      setUser(null)
      setPapers([])
      setPapersLoaded(false)
      setCollections([])
      setActiveCollectionId(null)
      setChatScope({ paperIds: [], seq: 0 })
      message.warning('登录状态已过期，请重新登录')
    }
    window.addEventListener('scholar:unauthorized', onUnauth)
    return () => window.removeEventListener('scholar:unauthorized', onUnauth)
  }, [])

  const loadCollections = useCallback(async () => {
    try {
      const list = await api<CollectionItem[]>('/collections')
      setCollections(list)
      setActiveCollectionId((prev) => (prev !== null && !list.some((c) => c.id === prev) ? null : prev))
    } catch {
      /* ignore transient collection fetch failure */
    }
  }, [])

  const selectCollection = useCallback(
    (cid: number | null) => {
      setActiveCollectionId(cid)
      if (user) {
        try {
          const key = `scholar_active_collection_${user.id}`
          if (cid === null) localStorage.removeItem(key)
          else localStorage.setItem(key, String(cid))
        } catch {
          /* ignore */
        }
      }
    },
    [user],
  )

  const openCreateCollection = () => {
    setWsPopoverOpen(false)
    setEditingCol(null)
    setColFormName('')
    setColFormDesc('')
    setColFormColor('#2563eb')
    setColFormPids([])
    setColModalOpen(true)
  }

  const openEditCollection = (col: CollectionItem) => {
    setWsPopoverOpen(false)
    setEditingCol(col)
    setColFormName(col.name)
    setColFormDesc(col.description || '')
    setColFormColor(col.color || '#2563eb')
    setColFormPids(col.paper_ids || [])
    setColModalOpen(true)
  }

  const handleSaveCollection = async () => {
    const cleanName = colFormName.trim()
    if (!cleanName) {
      message.warning('请输入专题名称')
      return
    }
    setColSaving(true)
    try {
      if (editingCol) {
        await api(`/collections/${editingCol.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: cleanName,
            description: colFormDesc.trim(),
            color: colFormColor,
          }),
        })
        await api(`/collections/${editingCol.id}/papers`, {
          method: 'POST',
          body: JSON.stringify({ paper_ids: colFormPids, mode: 'replace' }),
        })
        message.success(`已更新专题「${cleanName}」`)
      } else {
        const created = await api<CollectionItem>('/collections', {
          method: 'POST',
          body: JSON.stringify({
            name: cleanName,
            description: colFormDesc.trim(),
            color: colFormColor,
            paper_ids: colFormPids,
          }),
        })
        selectCollection(created.id)
        message.success(`已创建并切换至专题「${created.name}」`)
      }
      setColModalOpen(false)
      await Promise.all([loadCollections(), loadPapers()])
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setColSaving(false)
    }
  }

  const handleArchiveCollection = async (col: CollectionItem, archived: boolean) => {
    try {
      await api(`/collections/${col.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ archived }),
      })
      if (archived && activeCollectionId === col.id) {
        selectCollection(null)
      }
      await loadCollections()
      message.success(
        archived ? `已归档专题「${col.name}」（原论文完整保留）` : `已恢复活跃专题「${col.name}」`,
      )
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const handleDeleteCollection = async (col: CollectionItem) => {
    try {
      const res = await api<{ ok: boolean; unlinked_papers: number }>(`/collections/${col.id}`, {
        method: 'DELETE',
      })
      if (activeCollectionId === col.id) {
        selectCollection(null)
      }
      await Promise.all([loadCollections(), loadPapers()])
      message.success(`已删除专题「${col.name}」，解绑 ${res.unlinked_papers} 篇关联（原论文与笔记毫发无损）`)
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const loadPapers = useCallback(async () => {
    if (loadingPapersRef.current) return
    loadingPapersRef.current = true
    try {
      const list = await api<Paper[]>('/papers')
      setPapers(list)
      setPapersError('')
    } catch (e) {
      setPapersError((e as Error).message || '文献库加载失败')
    } finally {
      loadingPapersRef.current = false
      setPapersLoaded(true)
    }
  }, [])

  const activeCollection = useMemo(
    () => (activeCollectionId !== null ? collections.find((c) => c.id === activeCollectionId) || null : null),
    [collections, activeCollectionId],
  )

  const scopedPapers = useMemo(() => {
    if (!activeCollection) return papers
    const idSet = new Set(activeCollection.paper_ids)
    return papers.filter((p) => idSet.has(p.id))
  }, [papers, activeCollection])

  // 论文精读在跨专题引用跳转时临时包容目标论文，防止白屏
  const readerPapers = useMemo(() => {
    if (!activeCollection || !readerState.paperId) return scopedPapers
    if (scopedPapers.some((p) => p.id === readerState.paperId)) return scopedPapers
    const target = papers.find((p) => p.id === readerState.paperId)
    return target ? [target, ...scopedPapers] : scopedPapers
  }, [activeCollection, readerState.paperId, scopedPapers, papers])

  const activeCollectionsList = useMemo(
    () => collections.filter((c) => !c.archived),
    [collections],
  )
  const archivedCollectionsList = useMemo(
    () => collections.filter((c) => c.archived),
    [collections],
  )

  const parsingCount = papers.filter(
    (p) => p.status === 'uploaded' || p.status === 'parsing' || p.status === 'indexing',
  ).length
  const hasParsingPapers = parsingCount > 0

  useEffect(() => {
    if (!user || !hasParsingPapers) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadPapers()
      }
    }, 2500)
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void loadPapers()
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [user, hasParsingPapers, loadPapers])

  useEffect(() => {
    const tok = getToken()
    if (!tok) return
    api<User>('/auth/me')
      .then((u) => {
        setUser(u)
        try {
          const saved = localStorage.getItem(`scholar_active_collection_${u.id}`)
          if (saved && /^\d+$/.test(saved)) setActiveCollectionId(Number(saved))
        } catch {
          /* ignore */
        }
        void Promise.all([loadPapers(), loadCollections()])
      })
      .catch(() => setToken(''))
  }, [loadPapers, loadCollections])

  const handleAuth = async (values: { username: string; password: string }) => {
    setAuthLoading(true)
    try {
      const res = await api<{ access_token: string; user: User }>(`/auth/${authMode}`, {
        method: 'POST',
        body: JSON.stringify(values),
      })
      setToken(res.access_token)
      setUser(res.user)
      try {
        const saved = localStorage.getItem(`scholar_active_collection_${res.user.id}`)
        setActiveCollectionId(saved && /^\d+$/.test(saved) ? Number(saved) : null)
      } catch {
        setActiveCollectionId(null)
      }
      await Promise.all([loadPapers(), loadCollections()])
      message.success(`欢迎，${res.user.username}`)
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setAuthLoading(false)
    }
  }

  const handleLogout = () => {
    setToken('')
    setUser(null)
    setPapers([])
    setPapersLoaded(false)
    setPapersError('')
    setCollections([])
    setActiveCollectionId(null)
    setChatScope({ paperIds: [], seq: 0 })
    setNavState({ stack: ['library'], idx: 0 })
    setVisitedNavs(new Set(['library']))
  }

  // --- 统一跨模块调度器 ---
  const openReaderAt = useCallback(
    (paperId: number, page = 1, bbox?: number[]) => {
      setReaderState((prev) => ({ paperId, page, bbox, seq: prev.seq + 1 }))
      navigateTo('reader')
    },
    [navigateTo],
  )

  const openChatWithPaper = useCallback(
    (paperId: number) => {
      setChatScope((prev) => ({ paperIds: [paperId], seq: prev.seq + 1 }))
      navigateTo('chat')
    },
    [navigateTo],
  )

  const openChatWithPapers = useCallback(
    (paperIds: number[]) => {
      setChatScope((prev) => ({ paperIds, seq: prev.seq + 1 }))
      navigateTo('chat')
    },
    [navigateTo],
  )

  const openGraphWithPapers = useCallback(
    (paperIds: number[]) => {
      setGraphLaunch((prev) => ({
        ...prev,
        paperIds,
        focusPaperId: null,
        autoBuildSeq: prev.autoBuildSeq + 1,
      }))
      navigateTo('graph')
    },
    [navigateTo],
  )

  const openGraphLocatePaper = useCallback(
    (paperId: number) => {
      setGraphLaunch((prev) => ({
        ...prev,
        focusPaperId: paperId,
        focusSeq: prev.focusSeq + 1,
      }))
      navigateTo('graph')
    },
    [navigateTo],
  )

  const openReferencesWithPaper = useCallback(
    (paperId: number) => {
      setRefJump((prev) => ({ paperId, seq: prev.seq + 1 }))
      navigateTo('references')
    },
    [navigateTo],
  )

  const openSearchWithQuery = useCallback(
    (kw: string) => {
      setSearchJump((prev) => ({ q: kw, seq: prev.seq + 1 }))
      navigateTo('search')
    },
    [navigateTo],
  )

  const openIdeaWithText = useCallback(
    (txt: string, paperIds?: number[]) => {
      setIdeaJump((prev) => ({ idea: txt, paperIds: paperIds || [], seq: prev.seq + 1 }))
      navigateTo('idea')
    },
    [navigateTo],
  )

  const openOutlineWith = useCallback(
    (ideaText: string, paperIds?: number[]) => {
      setOutlineJump((prev) => ({ idea: ideaText, paperIds: paperIds || [], seq: prev.seq + 1 }))
      navigateTo('outline')
    },
    [navigateTo],
  )

  const openDiagramWith = useCallback(
    (ideaText: string, paperIds?: number[]) => {
      setDiagramJump((prev) => ({ idea: ideaText, paperIds: paperIds || [], seq: prev.seq + 1 }))
      navigateTo('diagram')
    },
    [navigateTo],
  )

  const openPolishWith = useCallback(
    (text: string, opts?: { mode?: PolishMode; sectionType?: PolishSection; paperIds?: number[] }) => {
      const hasZh = /[\u4e00-\u9fff]/.test(text)
      const inferredMode: PolishMode = opts?.mode || (hasZh ? 'zh2en' : 'en2en')
      setPolishJump((prev) => ({
        text,
        mode: inferredMode,
        sectionType: opts?.sectionType || 'general',
        paperIds: opts?.paperIds || [],
        seq: prev.seq + 1,
      }))
      navigateTo('translate')
    },
    [navigateTo],
  )

  const askFromReaderExcerpt = useCallback(
    (payload: {
      paperId: number
      paperTitle: string
      page: number
      bbox?: number[]
      excerpt: string
      prompt: string
    }) => {
      setChatScope((prev) => ({ paperIds: [payload.paperId], seq: prev.seq + 1 }))
      setPendingAsk({ ...payload, seq: Date.now() })
      navigateTo('chat')
    },
    [navigateTo],
  )

  const jumpFromCitation = useCallback(
    (cit: CitationAnchor) => {
      let pid = cit.paper_id
      if (!pid && cit.paper_title) {
        const key = cit.paper_title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
        const found = papers.find((p) => {
          const pt = (p.title || p.filename || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
          return pt && key && (pt.includes(key.slice(0, 16)) || key.includes(pt.slice(0, 16)))
        })
        if (found) pid = found.id
      }
      if (pid) {
        openReaderAt(pid, cit.page || 1, cit.bbox)
      }
    },
    [papers, openReaderAt],
  )

  // --- Ctrl+K Spotlight 统一键盘导航动作列表 ---
  const cmdActions = useMemo<CmdAction[]>(() => {
    const q = cmdQuery.trim().toLowerCase()
    const list: CmdAction[] = []

    if (cmdQuery.trim().length >= 2) {
      const kw = cmdQuery.trim()
      list.push({
        id: 'web_search',
        category: '全网检索',
        title: `去「学术搜索」全网检索：${kw}`,
        subtitle: '并发查询 arXiv / OpenAlex / Semantic Scholar 并勾选入库',
        badge: 'Enter',
        onRun: () => {
          setCmdOpen(false)
          openSearchWithQuery(kw)
        },
      })
      if (kw.length >= 6) {
        list.push({
          id: 'idea_analyze',
          category: '选题剖析',
          title: `去「选题灵感」剖析研究想法：${kw.slice(0, 32)}${kw.length > 32 ? '…' : ''}`,
          subtitle: '生成四维审稿评估、实验蓝图与四层定向真文献',
          badge: '灵感',
          onRun: () => {
            setCmdOpen(false)
            openIdeaWithText(kw)
          },
        })
      }
    }

    if (!q && readerState.paperId) {
      const curP = papers.find((p) => p.id === readerState.paperId)
      if (curP) {
        list.push({
          id: 'resume_reader',
          category: '继续阅读',
          title: `继续精读：${(curP.title || curP.filename).slice(0, 42)}`,
          subtitle: `上次停在第 ${readerState.page} 页`,
          badge: '精读',
          onRun: () => {
            setCmdOpen(false)
            navigateTo('reader')
          },
        })
      }
    }

    const quickCmds: Array<{ id: string; title: string; subtitle: string; kw: string; run: () => void }> = [
      {
        id: 'cmd_audit',
        title: '打开 Prompt 与 Token 调用审计台账',
        subtitle: '查看底层多智能体模型调用记录与耗时',
        kw: 'audit prompt token 审计 台账',
        run: () => {
          setCmdOpen(false)
          setAuditOpen(true)
        },
      },
      {
        id: 'cmd_sider',
        title: collapsed ? '展开左侧导航栏' : '收起左侧导航栏',
        subtitle: '快捷键 Ctrl+\\',
        kw: 'sidebar 侧栏 收起 展开 导航',
        run: () => {
          setCmdOpen(false)
          setCollapsed((c) => !c)
        },
      },
      {
        id: 'cmd_guide',
        title: '查看 3 阶段工作流与快捷键速查',
        subtitle: '快捷键 ?',
        kw: 'help shortcut 帮助 快捷键 新手 指引',
        run: () => {
          setCmdOpen(false)
          setGuideOpen(true)
        },
      },
    ]
    for (const qc of quickCmds) {
      if (!q || qc.title.toLowerCase().includes(q) || qc.kw.includes(q)) {
        list.push({
          id: qc.id,
          category: '快捷指令',
          title: qc.title,
          subtitle: qc.subtitle,
          onRun: qc.run,
        })
      }
    }

    for (const it of ALL_NAV_ITEMS) {
      if (
        !q ||
        it.label.toLowerCase().includes(q) ||
        it.group.toLowerCase().includes(q) ||
        it.shortRole.toLowerCase().includes(q) ||
        it.subtitle.toLowerCase().includes(q)
      ) {
        list.push({
          id: `nav_${it.key}`,
          category: '功能模块',
          title: it.label,
          subtitle: it.shortRole,
          badge: it.group,
          onRun: () => {
            setCmdOpen(false)
            navigateTo(it.key)
          },
        })
      }
    }

    const matchedPapers = papers
      .filter((p) => p.status === 'ready')
      .filter(
        (p) =>
          !q ||
          (p.title || p.filename).toLowerCase().includes(q) ||
          (p.tags || []).some((t) => t.toLowerCase().includes(q)),
      )
      .slice(0, 6)

    for (const p of matchedPapers) {
      list.push({
        id: `paper_${p.id}`,
        category: '文献库直达',
        title: p.title || p.filename,
        subtitle: (p.tags || []).length ? (p.tags || []).map((t) => `#${t}`).join('  ') : '点击立即精读',
        badge: '精读',
        onRun: () => {
          setCmdOpen(false)
          openReaderAt(p.id, 1)
        },
      })
    }

    return list
  }, [cmdQuery, papers, readerState.paperId, readerState.page, collapsed, navigateTo, openReaderAt, openSearchWithQuery, openIdeaWithText])

  useEffect(() => {
    setCmdActiveIdx(0)
  }, [cmdQuery, cmdOpen])

  const readyCount = scopedPapers.filter((p) => p.status === 'ready').length
  const totalReadyCount = papers.filter((p) => p.status === 'ready').length
  const dupCount = papers.filter((p) => p.status === 'duplicate_pending').length

  if (!user) {
    return (
      <ConfigProvider locale={zhCN} theme={THEME_CONFIG}>
        <div className="sa-auth-shell">
          <div className="sa-auth-hero">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="sa-brand-mark">S</span>
              <div>
                <div style={{ fontWeight: 700, fontSize: 16, color: '#16181d', lineHeight: 1.2 }}>ScholarAgent</div>
                <div style={{ fontSize: 12, color: '#64748b' }}>智研全流程科研工作台</div>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 22, margin: '24px 0' }}>
              <img src="/art/auth-hero.jpg" alt="ScholarAgent Research Studio" className="sa-auth-art" />
              <div style={{ maxWidth: 460 }}>
                <Title level={2} style={{ margin: '0 0 8px', fontSize: 28, color: '#16181d', letterSpacing: -0.4 }}>
                  让每一条学术结论都有原文可依
                </Title>
                <Text style={{ color: '#4b5563', fontSize: 14.5, lineHeight: 1.7 }}>
                  融合多模态 PDF 解析、语义查重、三级重排溯源问答、20+ 论文引用拓扑挖掘与零幻觉写作工具，专为严肃科研而设计。
                </Text>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <span className="sa-pill primary">坐标级原文溯源</span>
              <span className="sa-pill violet">多智能体协同</span>
              <span className="sa-pill accent">全链路调用可审计</span>
              <span className="sa-pill warn">保公式双语精读</span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 36 }}>
            <Card
              className="sa-panel"
              style={{ width: '100%', maxWidth: 400, boxShadow: '0 14px 40px rgba(15, 23, 42, 0.06)' }}
              styles={{ body: { padding: '30px 30px 24px' } }}
            >
              <div style={{ marginBottom: 20 }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#2563eb', fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>
                  <ShieldCheck size={15} /> Multi-Agent 科研空间
                </div>
                <Title level={4} style={{ margin: '0 0 4px' }}>
                  {authMode === 'login' ? '登录智研工作台' : '创建研究者账号'}
                </Title>
                <Text type="secondary" style={{ fontSize: 13 }}>
                  {authMode === 'login' ? '继续管理您的文献库、笔记与研究图谱' : '注册后即可上传 PDF 并开启全流程科研助手'}
                </Text>
              </div>
              <Tabs
                activeKey={authMode}
                onChange={(k) => setAuthMode(k as 'login' | 'register')}
                style={{ marginBottom: 8 }}
                items={[
                  { key: 'login', label: '账号登录' },
                  { key: 'register', label: '注册账号' },
                ]}
              />
              <Form layout="vertical" onFinish={handleAuth} requiredMark={false}>
                <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请输入用户名' }]}>
                  <Input size="large" prefix={<UserIcon size={15} style={{ color: '#94a3b8' }} />} placeholder="请输入用户名" />
                </Form.Item>
                <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
                  <Input.Password size="large" placeholder="请输入密码" />
                </Form.Item>
                <Button type="primary" htmlType="submit" block size="large" loading={authLoading} style={{ marginTop: 4 }}>
                  {authMode === 'login' ? '登录进入工作台' : '注册并登录'}
                </Button>
              </Form>
              <div style={{ marginTop: 18, fontSize: 12, color: '#64748b', display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldCheck size={14} style={{ color: '#0d9488', flexShrink: 0 }} />
                <span>多账号数据严格隔离，敏感密钥仅驻留服务端环境</span>
              </div>
            </Card>
          </div>
        </div>
      </ConfigProvider>
    )
  }

  const currentMeta = NAV_MAP.get(nav)!
  const prevMeta = prevNavKey ? NAV_MAP.get(prevNavKey) : null

  const copilotTool: 'outline' | 'diagram' | 'chart' | 'translate' =
    nav === 'diagram'
      ? 'diagram'
      : nav === 'chart'
        ? 'chart'
        : nav === 'translate'
          ? 'translate'
          : 'outline'

  return (
    <ConfigProvider locale={zhCN} theme={THEME_CONFIG}>
      <div className="sa-shell">
        {/* 永久固定左侧边栏：黄金 4 · 4 · 4 三阶段科研全链路架构 */}
        <aside className={`sa-sider ${collapsed ? 'is-collapsed' : ''}`}>
          <div className="sa-sider-brand">
            <span className="sa-brand-mark">S</span>
            {!collapsed && (
              <div style={{ overflow: 'hidden' }}>
                <div style={{ fontWeight: 700, fontSize: 14.5, color: '#16181d', lineHeight: 1.2 }}>ScholarAgent</div>
                <div style={{ fontSize: 11.5, color: '#64748b', lineHeight: 1.3 }}>智研全流程科研助手</div>
              </div>
            )}
          </div>

          {/* 全局研究专题切换器：多课题并行隔离，删组/归档绝不删原论文 */}
          <div className="sa-ws-wrap">
            <Popover
              open={wsPopoverOpen}
              onOpenChange={setWsPopoverOpen}
              trigger="click"
              placement={collapsed ? 'rightTop' : 'bottomLeft'}
              overlayInnerStyle={{ padding: 10, borderRadius: 18, width: 286 }}
              content={
                <div className="sa-ws-popover">
                  <div className="sa-ws-pop-head">
                    <span>研究专题分组</span>
                    <span style={{ fontSize: 11, color: '#94a3b8', fontWeight: 500 }}>一文可归多组</span>
                  </div>

                  <button
                    type="button"
                    className={`sa-ws-item ${activeCollectionId === null ? 'is-active' : ''}`}
                    onClick={() => {
                      selectCollection(null)
                      setWsPopoverOpen(false)
                    }}
                  >
                    <span className="sa-ws-icon-all">
                      <Layers size={13} />
                    </span>
                    <span className="sa-ws-name">全部文献</span>
                    <span className="sa-ws-count">{totalReadyCount}</span>
                  </button>

                  <div className="sa-ws-divider" />

                  <div className="sa-ws-list">
                    {activeCollectionsList.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#94a3b8', textAlign: 'center', padding: '10px 6px' }}>
                        暂无专题分组，点击下方新建
                      </div>
                    ) : (
                      activeCollectionsList.map((col) => (
                        <div
                          key={col.id}
                          className={`sa-ws-item-row ${activeCollectionId === col.id ? 'is-active' : ''}`}
                        >
                          <button
                            type="button"
                            className="sa-ws-item-main"
                            onClick={() => {
                              selectCollection(col.id)
                              setWsPopoverOpen(false)
                            }}
                            title={col.description || col.name}
                          >
                            <span className="sa-ws-dot" style={{ background: col.color }} />
                            <span className="sa-ws-name">{col.name}</span>
                            <span className="sa-ws-count">{col.paper_count}</span>
                          </button>
                          <span className="sa-ws-row-actions">
                            <Tooltip title="编辑专题">
                              <button
                                type="button"
                                className="sa-ws-mini-btn"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  openEditCollection(col)
                                }}
                              >
                                <Pencil size={12} />
                              </button>
                            </Tooltip>
                            <Tooltip title="归档课题（不删论文）">
                              <button
                                type="button"
                                className="sa-ws-mini-btn"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleArchiveCollection(col, true)
                                }}
                              >
                                <Archive size={12} />
                              </button>
                            </Tooltip>
                            <Popconfirm
                              title={`删除专题「${col.name}」？`}
                              description="仅移除该分组与关联，不会删除任何原论文与笔记。"
                              okText="仅删分组"
                              cancelText="取消"
                              okButtonProps={{ danger: true }}
                              onConfirm={(e) => {
                                e?.stopPropagation()
                                void handleDeleteCollection(col)
                              }}
                            >
                              <button
                                type="button"
                                className="sa-ws-mini-btn is-danger"
                                title="删除专题（仅解绑不删文）"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <Trash2 size={12} />
                              </button>
                            </Popconfirm>
                          </span>
                        </div>
                      ))
                    )}
                  </div>

                  {archivedCollectionsList.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="sa-ws-archive-toggle"
                        onClick={() => setShowArchivedCols((v) => !v)}
                      >
                        <span>已归档课题 ({archivedCollectionsList.length})</span>
                        <ChevronDown
                          size={13}
                          style={{
                            transform: showArchivedCols ? 'rotate(180deg)' : 'rotate(0deg)',
                            transition: 'transform 0.18s ease',
                          }}
                        />
                      </button>
                      {showArchivedCols && (
                        <div className="sa-ws-list">
                          {archivedCollectionsList.map((col) => (
                            <div key={col.id} className="sa-ws-item-row is-archived">
                              <button
                                type="button"
                                className="sa-ws-item-main"
                                onClick={() => {
                                  selectCollection(col.id)
                                  setWsPopoverOpen(false)
                                }}
                              >
                                <span className="sa-ws-dot" style={{ background: col.color, opacity: 0.55 }} />
                                <span className="sa-ws-name">{col.name}</span>
                                <span className="sa-ws-count">{col.paper_count}</span>
                              </button>
                              <span className="sa-ws-row-actions" style={{ opacity: 1 }}>
                                <Tooltip title="恢复为活跃课题">
                                  <button
                                    type="button"
                                    className="sa-ws-mini-btn"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      void handleArchiveCollection(col, false)
                                    }}
                                  >
                                    <ArchiveRestore size={12} />
                                  </button>
                                </Tooltip>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  <div className="sa-ws-divider" />
                  <button type="button" className="sa-ws-create-btn" onClick={openCreateCollection}>
                    <FolderPlus size={14} />
                    <span>新建研究专题</span>
                  </button>
                </div>
              }
            >
              {collapsed ? (
                <Tooltip
                  title={
                    activeCollection
                      ? `当前专题：${activeCollection.name}（${scopedPapers.length} 篇）`
                      : `当前视野：全部文献（${totalReadyCount} 篇就绪）`
                  }
                  placement="right"
                >
                  <button type="button" className="sa-workspace-switcher is-collapsed" aria-label="切换研究专题">
                    {activeCollection ? (
                      <span
                        className="sa-ws-dot"
                        style={{ width: 12, height: 12, background: activeCollection.color }}
                      />
                    ) : (
                      <Layers size={15} style={{ color: '#2563eb' }} />
                    )}
                  </button>
                </Tooltip>
              ) : (
                <button type="button" className="sa-workspace-switcher" aria-label="切换研究专题">
                  {activeCollection ? (
                    <span className="sa-ws-dot" style={{ background: activeCollection.color }} />
                  ) : (
                    <span className="sa-ws-icon-all">
                      <Layers size={12} />
                    </span>
                  )}
                  <span className="sa-ws-switcher-text">
                    {activeCollection ? activeCollection.name : '全部文献'}
                  </span>
                  <span className="sa-ws-switcher-cnt">
                    {activeCollection ? scopedPapers.length : totalReadyCount}
                  </span>
                  <ChevronDown size={13} style={{ color: '#64748b', flexShrink: 0 }} />
                </button>
              )}
            </Popover>
          </div>

          <nav className="sa-sider-nav" aria-label="主导航">
            {NAV_GROUPS.map((group) => (
              <div key={group.group} className="sa-nav-group">
                <div className="sa-nav-group-label" style={{ display: collapsed ? 'none' : 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>{group.group}</span>
                  <span style={{ opacity: 0.65, fontWeight: 500, fontSize: 10 }}>{group.stageHint}</span>
                </div>
                {group.items.map((item) => {
                  const active = nav === item.key
                  const btn = (
                    <button
                      key={item.key}
                      type="button"
                      className={`sa-nav-item ${active ? 'is-active' : ''}`}
                      onClick={() => navigateTo(item.key)}
                    >
                      <span
                        className="sa-nav-icon-tile"
                        style={{ background: item.iconBg, color: item.iconColor }}
                      >
                        {item.icon}
                      </span>
                      {!collapsed && <span className="truncate">{item.label}</span>}
                      {!collapsed && item.key === 'library' && (dupCount > 0 || parsingCount > 0 || readyCount > 0) && (
                        <span className={`sa-nav-badge ${dupCount > 0 ? 'is-warn' : ''}`}>
                          {dupCount > 0 ? `${dupCount} 待审` : parsingCount > 0 ? `${parsingCount} 解析` : readyCount}
                        </span>
                      )}
                    </button>
                  )
                  return collapsed ? (
                    <Tooltip key={item.key} title={`${item.label} · ${item.shortRole}`} placement="right">
                      {btn}
                    </Tooltip>
                  ) : (
                    btn
                  )
                })}
              </div>
            ))}
          </nav>

          {/* 底部固定用户区（折叠态点击头像可展开快捷菜单） */}
          <div className="sa-sider-footer">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: collapsed ? 'center' : 'space-between',
                padding: collapsed ? '2px 0' : '2px 4px',
                gap: 8,
              }}
            >
              {collapsed ? (
                <Popover
                  placement="rightBottom"
                  trigger="click"
                  content={
                    <div style={{ width: 176, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ paddingBottom: 6, borderBottom: '1px solid #f1f5f9' }}>
                        <div style={{ fontWeight: 600, fontSize: 13, color: '#16181d' }}>{user.username}</div>
                        <div style={{ fontSize: 11.5, color: '#64748b' }}>
                          {user.role === 'reviewer' ? '评审体验账号' : '研究者'}
                        </div>
                      </div>
                      <Button size="small" type="text" icon={<FileSearch size={13} />} style={{ textAlign: 'left' }} onClick={() => setAuditOpen(true)}>
                        Prompt 审计台账
                      </Button>
                      <Button size="small" type="text" danger icon={<LogOut size={13} />} style={{ textAlign: 'left' }} onClick={handleLogout}>
                        退出登录
                      </Button>
                    </div>
                  }
                >
                  <Avatar
                    size={30}
                    style={{
                      background: user.role === 'reviewer' ? '#d97706' : '#2563eb',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {(user.username[0] || 'U').toUpperCase()}
                  </Avatar>
                </Popover>
              ) : (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <Avatar
                      size={28}
                      style={{
                        background: user.role === 'reviewer' ? '#d97706' : '#2563eb',
                        fontSize: 13,
                        fontWeight: 600,
                        flexShrink: 0,
                      }}
                    >
                      {(user.username[0] || 'U').toUpperCase()}
                    </Avatar>
                    <div style={{ minWidth: 0 }}>
                      <div className="truncate" style={{ fontSize: 12.5, fontWeight: 600, color: '#16181d', lineHeight: 1.25 }}>
                        {user.username}
                      </div>
                      <div style={{ fontSize: 11, color: '#64748b', lineHeight: 1.2 }}>
                        {user.role === 'reviewer' ? '评审体验账号' : '研究者'}
                      </div>
                    </div>
                  </div>
                  <Space size={2}>
                    <Button
                      type="text"
                      size="small"
                      aria-label="调用审计"
                      title="查看开发者 Prompt 与 Token 审计台账"
                      icon={<FileSearch size={13} />}
                      style={{ fontSize: 11.5, color: '#64748b', padding: '0 6px' }}
                      onClick={() => setAuditOpen(true)}
                    >
                      审计
                    </Button>
                    <Button
                      type="text"
                      size="small"
                      aria-label="退出登录"
                      title="退出登录"
                      icon={<LogOut size={14} />}
                      onClick={handleLogout}
                    />
                  </Space>
                </>
              )}
            </div>
          </div>
        </aside>

        {/* 右侧主区：顶部磨砂顶栏 + 全员懒挂载保活内容区 */}
        <div className="sa-main">
          <header className="sa-header">
            <Space size={8} style={{ minWidth: 0 }}>
              <button
                type="button"
                className="sa-icon-btn"
                aria-label={collapsed ? '展开导航栏' : '收起导航栏'}
                title={collapsed ? '展开导航栏 (Ctrl+\\)' : '收起导航栏 (Ctrl+\\)'}
                onClick={() => setCollapsed((c) => !c)}
              >
                {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
              </button>

              {canGoBack && prevMeta && (
                <Tooltip title={`返回「${prevMeta.label}」(Alt+←)`}>
                  <Button size="small" type="text" icon={<ArrowLeft size={13} />} onClick={goBack} style={{ color: '#475569', padding: '0 7px' }}>
                    {prevMeta.label}
                  </Button>
                </Tooltip>
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                <span
                  className="sa-nav-icon-tile"
                  style={{ background: currentMeta.iconBg, color: currentMeta.iconColor, width: 30, height: 30, borderRadius: 11 }}
                >
                  {currentMeta.icon}
                </span>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, minWidth: 0 }}>
                  <Text strong style={{ fontSize: 16, color: '#16181d', whiteSpace: 'nowrap', letterSpacing: -0.2 }}>
                    {currentMeta.title}
                  </Text>
                  <span className="sa-header-sub">{currentMeta.subtitle}</span>
                </div>
              </div>
            </Space>

            <Space size={8}>
              {activeCollection && (
                <span
                  className="sa-ws-header-pill"
                  title={`当前处于研究专题「${activeCollection.name}」，点击右侧 × 一键切回全部文献`}
                >
                  <span className="sa-ws-dot" style={{ background: activeCollection.color }} />
                  <span className="sa-ws-header-name">专题：{activeCollection.name}</span>
                  <span className="sa-ws-header-cnt">{scopedPapers.length} 篇</span>
                  <button
                    type="button"
                    className="sa-ws-header-clear"
                    aria-label="切回全部文献"
                    onClick={() => selectCollection(null)}
                  >
                    <X size={12} />
                  </button>
                </span>
              )}
              {nav !== 'library' && parsingCount > 0 && (
                <button
                  type="button"
                  className="sa-ambient-pill"
                  onClick={() => navigateTo('library')}
                  title="点击查看文献库后台解析进度"
                >
                  <span className="sa-pulse-dot" />
                  <span>解析中 {parsingCount} 篇</span>
                </button>
              )}
              {nav !== 'library' && dupCount > 0 && (
                <button
                  type="button"
                  className="sa-ambient-pill is-warn"
                  onClick={() => navigateTo('library')}
                  title="点击前往文献库确认语义重复文献"
                >
                  <span>{dupCount} 篇待查重</span>
                </button>
              )}

              <Button
                size="small"
                icon={<Command size={13} />}
                title="快速检索文献、切换模块或执行快捷指令 (Ctrl+K)"
                onClick={() => {
                  setCmdQuery('')
                  setCmdActiveIdx(0)
                  setCmdOpen(true)
                }}
              >
                快速直达
                <span className="sa-kbd">Ctrl K</span>
              </Button>

              <Popover
                open={guideOpen}
                onOpenChange={setGuideOpen}
                trigger="click"
                placement="bottomRight"
                title="3 阶段科研闭环 & 快捷键"
                content={
                  <div style={{ width: 310, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
                    {[
                      {
                        key: 'search' as NavKey,
                        step: '1. 文献发现（找文 · 入库）',
                        desc: '文献库上传管理 · 学术搜索查全网 · 前沿追踪订 arXiv · 引文深挖抓源头',
                      },
                      {
                        key: 'reader' as NavKey,
                        step: '2. 研读洞察（读懂 · 破题）',
                        desc: '论文精读双语笔记 · 溯源问答跳页锚定 · 引用图谱看脉络 · 选题灵感定方向',
                      },
                      {
                        key: 'outline' as NavKey,
                        step: '3. 学术写作（成稿 · 表达）',
                        desc: '实名参考文献大纲 · 架构绘图 · CSV 出版图表 · LaTeX 护盾学术润色',
                      },
                    ].map((g) => (
                      <button
                        key={g.key}
                        type="button"
                        onClick={() => {
                          setGuideOpen(false)
                          navigateTo(g.key)
                        }}
                        style={{
                          textAlign: 'left',
                          padding: '8px 10px',
                          borderRadius: 12,
                          border: '1px solid #e2e8f0',
                          background: '#f8fafc',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ fontWeight: 600, color: '#16181d', marginBottom: 2 }}>{g.step}</div>
                        <div style={{ color: '#64748b', fontSize: 12, lineHeight: 1.5 }}>{g.desc}</div>
                      </button>
                    ))}
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 10,
                        background: '#f8fafc',
                        border: '1px solid #e2e8f0',
                        fontSize: 11.5,
                        color: '#475569',
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: '4px 10px',
                      }}
                    >
                      <div><Keyboard size={11} style={{ marginRight: 4 }} /><b>Ctrl+K</b> 快速直达</div>
                      <div><b>Alt+←/→</b> 返回/前进</div>
                      <div><b>Ctrl+\</b> 收放侧栏</div>
                      <div><b>←/→/F</b> 精读翻页/专注</div>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 2 }}>
                      <Text type="secondary" style={{ fontSize: 11.5 }}>
                        查看底层模型与 Prompt 审计
                      </Text>
                      <Button
                        size="small"
                        type="link"
                        icon={<FileSearch size={12} />}
                        onClick={() => {
                          setGuideOpen(false)
                          setAuditOpen(true)
                        }}
                      >
                        调用审计
                      </Button>
                    </div>
                  </div>
                }
              >
                <Button size="small" icon={<HelpCircle size={14} />}>
                  工作流
                </Button>
              </Popover>
            </Space>
          </header>

          <main className={`sa-content ${currentMeta.locked ? 'is-locked' : ''}`}>
            <ErrorBoundary resetKey={nav}>
              {/* 文献发现阶段：文献库 / 学术搜索 / 前沿追踪 / 引文深挖（全部懒挂载保活） */}
              <div style={{ display: nav === 'library' ? 'block' : 'none' }}>
                <LibraryView
                  papers={scopedPapers}
                  allPapers={papers}
                  collections={collections}
                  activeCollection={activeCollection}
                  onCollectionsChanged={async () => {
                    await Promise.all([loadCollections(), loadPapers()])
                  }}
                  onSelectCollection={selectCollection}
                  papersLoaded={papersLoaded}
                  papersError={papersError}
                  onRefresh={async () => {
                    await Promise.all([loadPapers(), loadCollections()])
                  }}
                  onOpenReader={(pid, pg) => openReaderAt(pid, pg)}
                  onAskPaper={openChatWithPaper}
                  onAskPapers={openChatWithPapers}
                  onBuildGraphPapers={openGraphWithPapers}
                  onLocateInGraph={openGraphLocatePaper}
                  onOpenReferences={openReferencesWithPaper}
                  onSendToOutline={openOutlineWith}
                  onNavigate={navigateTo}
                />
              </div>

              {visitedNavs.has('search') && (
                <div style={{ display: nav === 'search' ? 'block' : 'none' }}>
                  <DiscoverView
                    userId={user.id}
                    papers={papers}
                    activeCollection={activeCollection}
                    onCollectionsChanged={loadCollections}
                    initialQuery={searchJump.q}
                    searchTrigger={searchJump.seq}
                    onLibraryChanged={async () => {
                      await Promise.all([loadPapers(), loadCollections()])
                    }}
                    onOpenReader={(pid, pg) => openReaderAt(pid, pg)}
                    onAskPaper={openChatWithPaper}
                    onOpenLibrary={() => navigateTo('library')}
                  />
                </div>
              )}

              {visitedNavs.has('recommend') && (
                <div style={{ display: nav === 'recommend' ? 'block' : 'none' }}>
                  <ScoutView
                    view="recommend"
                    user={user}
                    papers={scopedPapers}
                    allPapers={papers}
                    activeCollection={activeCollection}
                    onCollectionsChanged={loadCollections}
                    onLibraryChanged={async () => {
                      await Promise.all([loadPapers(), loadCollections()])
                    }}
                    onUserUpdated={setUser}
                    onOpenReader={(pid, pg) => openReaderAt(pid, pg)}
                    onAskPaper={openChatWithPaper}
                    onSearchKeyword={openSearchWithQuery}
                    onSendToIdea={openIdeaWithText}
                    onOpenLibrary={() => navigateTo('library')}
                  />
                </div>
              )}

              {visitedNavs.has('references') && (
                <div style={{ display: nav === 'references' ? 'block' : 'none' }}>
                  <ScoutView
                    view="references"
                    user={user}
                    papers={scopedPapers}
                    allPapers={papers}
                    activeCollection={activeCollection}
                    onCollectionsChanged={loadCollections}
                    targetPaperId={refJump.paperId}
                    targetSeq={refJump.seq}
                    onLibraryChanged={async () => {
                      await Promise.all([loadPapers(), loadCollections()])
                    }}
                    onOpenReader={(pid, pg) => openReaderAt(pid, pg)}
                    onAskPaper={openChatWithPaper}
                    onSearchKeyword={openSearchWithQuery}
                    onOpenLibrary={() => navigateTo('library')}
                  />
                </div>
              )}

              {/* 研读洞察阶段：论文精读 / 溯源问答 / 引用图谱 / 选题灵感（全员懒挂载保活，[E#] 跳精读再返回问答 100% 保留轨迹！） */}
              {visitedNavs.has('reader') && (
                <div
                  style={{
                    display: nav === 'reader' ? 'flex' : 'none',
                    flexDirection: 'column',
                    height: '100%',
                    minHeight: 0,
                  }}
                >
                  <ReaderView
                    papers={readerPapers}
                    initialPaperId={readerState.paperId}
                    initialPage={readerState.page}
                    highlightBbox={readerState.bbox}
                    navSeq={readerState.seq}
                    isActive={nav === 'reader'}
                    siderCollapsed={collapsed}
                    onToggleSider={setCollapsed}
                    onAskExcerpt={askFromReaderExcerpt}
                    onSendToPolish={(txt, pid) => openPolishWith(txt, { paperIds: pid ? [pid] : [] })}
                    onSendToIdea={openIdeaWithText}
                    onSendToOutline={(txt, pid) => openOutlineWith(txt, pid ? [pid] : [])}
                    onOpenReferences={openReferencesWithPaper}
                    onNavigate={(k) => navigateTo(k)}
                    onPaperUpdated={loadPapers}
                  />
                </div>
              )}

              {visitedNavs.has('chat') && (
                <div
                  style={{
                    display: nav === 'chat' ? 'flex' : 'none',
                    flexDirection: 'column',
                    height: '100%',
                    minHeight: 0,
                  }}
                >
                  <AgentChatView
                    papers={scopedPapers}
                    allPapers={papers}
                    activeCollection={activeCollection}
                    initialPaperIds={chatScope.paperIds}
                    scopeSeq={chatScope.seq}
                    pendingAsk={pendingAsk}
                    onJumpEvidence={jumpFromCitation}
                    onSendToOutline={openOutlineWith}
                    onSendToPolish={(txt, pids) => openPolishWith(txt, { paperIds: pids })}
                    onSendToIdea={openIdeaWithText}
                    onNavigate={(k) => navigateTo(k)}
                  />
                </div>
              )}

              {visitedNavs.has('graph') && (
                <div
                  style={{
                    display: nav === 'graph' ? 'flex' : 'none',
                    flexDirection: 'column',
                    height: '100%',
                    minHeight: 0,
                  }}
                >
                  <GraphView
                    papers={scopedPapers}
                    activeCollection={activeCollection}
                    isActive={nav === 'graph'}
                    initialPaperIds={graphLaunch.paperIds}
                    autoBuildSeq={graphLaunch.autoBuildSeq}
                    focusPaperId={graphLaunch.focusPaperId}
                    focusSeq={graphLaunch.focusSeq}
                    onOpenReader={(pid, pg, bbox) => openReaderAt(pid, pg, bbox)}
                    onAskPaper={openChatWithPaper}
                    onAskPapers={openChatWithPapers}
                    onSendToOutline={(txt, pids) => openOutlineWith(txt, pids)}
                    onSendToIdea={openIdeaWithText}
                  />
                </div>
              )}

              {visitedNavs.has('idea') && (
                <div style={{ display: nav === 'idea' ? 'block' : 'none' }}>
                  <IdeaStudio
                    userId={user.id}
                    papers={scopedPapers}
                    allPapers={papers}
                    activeCollection={activeCollection}
                    onCollectionsChanged={loadCollections}
                    ideaJump={ideaJump}
                    onLibraryChanged={async () => {
                      await Promise.all([loadPapers(), loadCollections()])
                    }}
                    onOpenReader={(pid, pg) => openReaderAt(pid, pg)}
                    onOpenLibrary={() => navigateTo('library')}
                    onSearchKeyword={openSearchWithQuery}
                    onAskPaper={openChatWithPaper}
                    onAskPapers={openChatWithPapers}
                    onBuildGraphPapers={openGraphWithPapers}
                    onSendIdeaToOutline={openOutlineWith}
                    onSendIdeaToDiagram={openDiagramWith}
                    onSendIdeaToPolish={(txt, pids) => openPolishWith(txt, { paperIds: pids })}
                  />
                </div>
              )}

              {/* 学术写作阶段：四大独立工作坊常驻挂载 */}
              <div
                style={{
                  display:
                    nav === 'outline' || nav === 'diagram' || nav === 'chart' || nav === 'translate'
                      ? 'block'
                      : 'none',
                }}
              >
                <CopilotView
                  userId={user.id}
                  papers={scopedPapers}
                  activeTab={copilotTool}
                  outlineJump={outlineJump}
                  diagramJump={diagramJump}
                  polishJump={polishJump}
                  onSendMethodToDiagram={openDiagramWith}
                  onSwitchTab={(tab) => navigateTo(tab)}
                  onOpenReader={(pid, pg, bbox) => openReaderAt(pid, pg, bbox)}
                  onSearchKeyword={openSearchWithQuery}
                />
              </div>
            </ErrorBoundary>
          </main>

          <PromptAuditDrawer open={auditOpen} onClose={() => setAuditOpen(false)} />

          {/* 新建 / 编辑研究专题弹窗 */}
          <Modal
            open={colModalOpen}
            title={editingCol ? `编辑专题「${editingCol.name}」` : '新建研究专题'}
            onCancel={() => setColModalOpen(false)}
            onOk={() => void handleSaveCollection()}
            confirmLoading={colSaving}
            okText={editingCol ? '保存更改' : '创建并切换'}
            cancelText="取消"
            width={500}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 6 }}>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                  专题名称 *
                </div>
                <Input
                  maxLength={60}
                  placeholder="例如：多模态医学影像、LLM 推理优化"
                  value={colFormName}
                  onChange={(e) => setColFormName(e.target.value)}
                />
              </div>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                  研究说明（可选）
                </div>
                <Input.TextArea
                  rows={2}
                  maxLength={240}
                  placeholder="简要描述本专题的研究目标或核心问题，方便以后切换回顾"
                  value={colFormDesc}
                  onChange={(e) => setColFormDesc(e.target.value)}
                />
              </div>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                  标识色
                </div>
                <Space size={10}>
                  {COLLECTION_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`选择颜色 ${hex}`}
                      onClick={() => setColFormColor(hex)}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: '50%',
                        background: hex,
                        border: colFormColor === hex ? '2.5px solid #0f172a' : '2px solid #ffffff',
                        boxShadow:
                          colFormColor === hex
                            ? `0 0 0 2px ${hex}44`
                            : '0 1px 4px rgba(15,23,42,0.18)',
                        cursor: 'pointer',
                      }}
                    />
                  ))}
                </Space>
              </div>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                  {editingCol ? '包含文献（可多选，一文可归多组）' : '初始归入文献（可选）'}
                </div>
                <Select
                  mode="multiple"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="从文献库勾选要归入本专题的论文（不选也可稍后上传或批量归入）"
                  style={{ width: '100%' }}
                  maxTagCount="responsive"
                  value={colFormPids}
                  onChange={(vals) => setColFormPids(vals)}
                  options={papers.map((p) => ({
                    value: p.id,
                    label: `${p.year ? `[${p.year}] ` : ''}${p.title || p.filename}`,
                  }))}
                />
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b', lineHeight: 1.5 }}>
                提示：删除或归档专题只会解绑分组关系，不会删除任何原 PDF、翻译或精读笔记；切换专题后，文献库、精读、问答、引用图谱与前沿追踪都会自动联动聚焦。
              </div>
            </div>
          </Modal>

          {/* Apple Spotlight 风格 Ctrl+K 全局快速指令与文献直达面板（完整 ↑/↓/Enter/Esc 键盘控制） */}
          <Modal
            open={cmdOpen}
            onCancel={() => setCmdOpen(false)}
            footer={null}
            width={580}
            closable={false}
            styles={{ body: { padding: '14px 16px' } }}
          >
            <Input
              autoFocus
              allowClear
              size="large"
              prefix={<Search size={16} style={{ color: '#64748b' }} />}
              placeholder="输入模块名、文献标题、标签或快捷指令（↑/↓ 选择，Enter 执行）…"
              value={cmdQuery}
              onChange={(e) => setCmdQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setCmdActiveIdx((i) => (cmdActions.length ? (i + 1) % cmdActions.length : 0))
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setCmdActiveIdx((i) => (cmdActions.length ? (i - 1 + cmdActions.length) % cmdActions.length : 0))
                } else if (e.key === 'Enter' && cmdActions[cmdActiveIdx]) {
                  e.preventDefault()
                  cmdActions[cmdActiveIdx].onRun()
                }
              }}
            />
            <div style={{ marginTop: 12, maxHeight: 390, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
              {cmdActions.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '24px 0', color: '#94a3b8', fontSize: 13 }}>
                  未找到匹配模块或文献，继续输入至少 2 个字可直接全网搜索
                </div>
              ) : (
                cmdActions.map((act, idx) => {
                  const prevCat = idx > 0 ? cmdActions[idx - 1].category : ''
                  return (
                    <React.Fragment key={act.id}>
                      {act.category !== prevCat && (
                        <div style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, marginTop: idx === 0 ? 0 : 6, paddingLeft: 4 }}>
                          {act.category}
                        </div>
                      )}
                      <button
                        type="button"
                        className={`sa-cmd-row ${idx === cmdActiveIdx ? 'is-selected' : ''}`}
                        onMouseEnter={() => setCmdActiveIdx(idx)}
                        onClick={act.onRun}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="truncate" style={{ fontSize: 13, fontWeight: 600, color: '#16181d' }}>
                            {act.title}
                          </div>
                          {act.subtitle && (
                            <div className="truncate" style={{ fontSize: 11.5, color: '#64748b' }}>
                              {act.subtitle}
                            </div>
                          )}
                        </div>
                        {act.badge && (
                          <span className="sa-pill" style={{ fontSize: 11, flexShrink: 0 }}>
                            {act.badge}
                          </span>
                        )}
                      </button>
                    </React.Fragment>
                  )
                })
              )}
            </div>
          </Modal>
        </div>
      </div>
    </ConfigProvider>
  )
}

export default App
