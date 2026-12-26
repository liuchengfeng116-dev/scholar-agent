import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Dropdown,
  Empty,
  Input,
  Popover,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Code2,
  Compass,
  Copy,
  Info,
  Languages,
  Lightbulb,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Wand2,
} from 'lucide-react'
import { api } from '../api/client'
import type { CollectionItem, Paper, User } from '../types'
import { formatAPA, formatBibtex, formatGBT7714, safeHttpUrl } from '../utils/citation'
import { formatPaperTitle } from '../utils/format'
import {
  BatchImportStickyBar,
  ImportReportAlert,
  copyText,
  paperKey,
  useExternalPaperImport,
  type ExternalPaperHit,
} from './ExternalPaperCard'

const { Text, Paragraph } = Typography

interface RefQuality {
  id: number
  idx: number
  title: string
  authors: string
  year: number | null
  raw_text: string
  score: number
  label: 'core' | 'normal' | 'perfunctory'
  reason: string
  citations: number
  arxiv_id?: string
  pdf_url?: string
}

interface MatchedPaperRef {
  id: number
  title: string
  sim: number
}

interface ScoreDetail {
  version?: number
  total?: number
  interest_match?: number
  interest_max?: number
  library_alignment?: number
  library_max?: number
  feedback_adjust?: number
  collaborative_bonus?: number
  code_bonus?: number
  recency_bonus?: number
  matched_papers?: MatchedPaperRef[]
  matched_keywords?: string[]
  rerank_raw?: number
  semantic_sim?: number
  cold_start?: boolean
}

interface RecItem {
  id: number
  arxiv_id: string
  title: string
  authors: string
  abstract: string
  categories: string
  published: string
  github_url: string
  has_code: boolean
  score: number
  score_detail: ScoreDetail
  reason: string
  feedback: number
  in_library?: boolean
  library_paper_id?: number | null
  library_status?: string
}

interface PoolStats {
  total_candidates: number
  matched_category_candidates: number
  latest_published: string
  last_synced_at: string
  categories_used: string[]
  keywords_used: string[]
  fallback_used?: boolean
}

interface FrontierResponse {
  items: RecItem[]
  liked_items: RecItem[]
  disliked_items: RecItem[]
  pool_stats: PoolStats
}

interface Props {
  view: 'recommend' | 'references'
  user?: User | null
  papers: Paper[]
  allPapers?: Paper[]
  activeCollection?: CollectionItem | null
  onCollectionsChanged?: () => void
  targetPaperId?: number | null
  targetSeq?: number
  onLibraryChanged: () => void
  onUserUpdated?: (u: User) => void
  onOpenReader?: (paperId: number, page?: number) => void
  onAskPaper?: (paperId: number) => void
  onSearchKeyword?: (kw: string) => void
  onSendToIdea?: (text: string) => void
  onOpenLibrary?: () => void
}

const ARXIV_CATEGORY_OPTIONS = [
  { value: 'cs.CL', label: 'cs.CL · 计算语言学 / NLP' },
  { value: 'cs.LG', label: 'cs.LG · 机器学习' },
  { value: 'cs.AI', label: 'cs.AI · 人工智能 / Agent' },
  { value: 'cs.CV', label: 'cs.CV · 计算机视觉' },
  { value: 'cs.IR', label: 'cs.IR · 信息检索 / RAG' },
  { value: 'cs.SE', label: 'cs.SE · 软件工程' },
  { value: 'cs.RO', label: 'cs.RO · 机器人与具身' },
  { value: 'cs.CR', label: 'cs.CR · 安全与对抗' },
  { value: 'cs.HC', label: 'cs.HC · 人机交互' },
  { value: 'cs.DC', label: 'cs.DC · 分布式与系统' },
  { value: 'cs.DB', label: 'cs.DB · 数据库' },
  { value: 'stat.ML', label: 'stat.ML · 统计机器学习' },
]

function parseRecYear(r: RecItem): number | null {
  if (r.published && /^\d{4}/.test(r.published)) {
    const y = Number(r.published.slice(0, 4))
    if (y >= 1990 && y <= 2040) return y
  }
  const m = r.arxiv_id.match(/^(\d{2})(\d{2})\./)
  if (m) {
    const yy = Number(m[1])
    if (yy >= 7 && yy <= 40) return 2000 + yy
  }
  return null
}

function recToHit(r: RecItem): ExternalPaperHit {
  const cleanAid = (r.arxiv_id || '').replace(/v\d+$/i, '')
  const primaryCat = (r.categories || '').split(/\s+/).filter(Boolean)[0] || 'arXiv'
  return {
    title: r.title,
    authors: r.authors || '',
    year: parseRecYear(r),
    venue: primaryCat,
    doi: '',
    arxiv_id: cleanAid,
    citations: 0,
    pdf_url: cleanAid ? `https://arxiv.org/pdf/${cleanAid}.pdf` : '',
    has_pdf: Boolean(cleanAid),
    url: cleanAid ? `https://arxiv.org/abs/${cleanAid}` : '',
    github_url: r.github_url || '',
    abstract: r.abstract || '',
    source: 'arXiv',
    in_library: r.in_library,
    library_paper_id: r.library_paper_id,
    library_status: r.library_status,
  }
}

function refToHit(r: RefQuality): ExternalPaperHit {
  const cleanAid = (r.arxiv_id || '').replace(/v\d+$/i, '')
  const bestTitle = (r.title && r.title.trim().length >= 6 ? r.title : r.raw_text || '').trim().slice(0, 220)
  return {
    title: bestTitle,
    authors: r.authors || '',
    year: r.year,
    venue: '',
    doi: '',
    arxiv_id: cleanAid,
    citations: r.citations || 0,
    pdf_url: r.pdf_url || (cleanAid ? `https://arxiv.org/pdf/${cleanAid}.pdf` : ''),
    has_pdf: Boolean(r.pdf_url || cleanAid),
    url: cleanAid ? `https://arxiv.org/abs/${cleanAid}` : '',
    github_url: '',
    abstract: '',
    source: 'Reference',
  }
}

function renderScoreBreakdown(r: RecItem) {
  const det = r.score_detail || {}
  const pct = Math.min(99, Math.max(0, det.total ?? Math.round((r.score || 0) * 100)))
  const isV2 = det.version === 2

  if (!isV2) {
    const sem = Math.round((det.semantic_sim ?? r.score) * 100)
    const code = Math.round((det.code_bonus ?? (r.has_code ? 0.18 : 0)) * 100)
    const cf = Math.round((det.collaborative_bonus ?? 0) * 100)
    return (
      <div className="sa-rec-score-popover">
        <div style={{ fontWeight: 600, color: '#0f172a' }}>推荐匹配度明细（{pct}%）</div>
        <div>· 主题语义相似：{sem}%</div>
        <div>· 开源代码加权：+{code}%</div>
        <div>· 多用户协同加分：+{cf}%</div>
        <Text type="secondary" style={{ fontSize: 11.5 }}>
          点击上方「仅重排推荐」即可升级为 4 维透明匹配明细。
        </Text>
      </div>
    )
  }

  const intScore = det.interest_match ?? 0
  const intMax = det.interest_max ?? 38
  const libScore = det.library_alignment ?? 0
  const libMax = det.library_max ?? 34
  const fbScore = det.feedback_adjust ?? 0
  const codeScore = det.code_bonus ?? 0
  const recScore = det.recency_bonus ?? 0
  const bonusTotal = codeScore + recScore

  return (
    <div className="sa-rec-score-popover">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 600, color: '#0f172a' }}>4 维透明匹配度构成</span>
        <span className="sa-pill primary" style={{ fontWeight: 700, fontSize: 11.5 }}>
          总分 {pct} / 100
        </span>
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>① 订阅方向与兴趣精排</span>
          <b>
            {intScore} / {intMax}
          </b>
        </div>
        <div className="sa-rec-score-bar-track">
          <div
            className="sa-rec-score-bar-fill"
            style={{ width: `${Math.min(100, (intScore / Math.max(1, intMax)) * 100)}%`, background: '#2563eb' }}
          />
        </div>
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>② 本地文献库逐篇对齐</span>
          <b>
            {libScore} / {libMax}
          </b>
        </div>
        <div className="sa-rec-score-bar-track">
          <div
            className="sa-rec-score-bar-fill"
            style={{ width: `${Math.min(100, (libScore / Math.max(1, libMax)) * 100)}%`, background: '#0d9488' }}
          />
        </div>
        {det.cold_start && (
          <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>导入本地文献后自动激活逐篇语义对齐</div>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>③ 赞/踩驯化与学者协同</span>
        <b style={{ color: fbScore > 0 ? '#059669' : fbScore < 0 ? '#dc2626' : '#64748b' }}>
          {fbScore > 0 ? `+${fbScore}` : fbScore} 分
        </b>
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>
            ④ 开源复现 (+{codeScore}) · 新鲜度 (+{recScore})
          </span>
          <b>{bonusTotal} / 16</b>
        </div>
        <div className="sa-rec-score-bar-track">
          <div
            className="sa-rec-score-bar-fill"
            style={{ width: `${Math.min(100, (bonusTotal / 16) * 100)}%`, background: '#7c3aed' }}
          />
        </div>
      </div>

      {det.matched_papers && det.matched_papers.length > 0 && (
        <div style={{ paddingTop: 6, borderTop: '1px dashed #e2e8f0', fontSize: 11.5, color: '#475569' }}>
          <div style={{ fontWeight: 600, color: '#1e293b', marginBottom: 2 }}>最接近的本地库论文：</div>
          {det.matched_papers.map((mp) => (
            <div key={mp.id} className="truncate">
              · 《{mp.title}》({Math.round(mp.sim * 100)}%)
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export const ScoutView: React.FC<Props> = ({
  view,
  user,
  papers,
  allPapers,
  activeCollection = null,
  onCollectionsChanged,
  targetPaperId,
  targetSeq = 0,
  onLibraryChanged,
  onUserUpdated,
  onOpenReader,
  onAskPaper,
  onSearchKeyword,
  onSendToIdea,
  onOpenLibrary,
}) => {
  const readyPapers = useMemo(() => papers.filter((p) => p.status === 'ready'), [papers])
  const activeColId = activeCollection?.id ?? null

  // 复用共享导入与 AI 中文速览 Hook（全库判重 + 自动归入当前专题）
  const imp = useExternalPaperImport(allPapers || papers, onLibraryChanged, {
    collectionId: activeColId,
    collectionName: activeCollection?.name || '',
    onCollectionChanged: onCollectionsChanged,
  })

  // --- 前沿追踪状态 ---
  const [recs, setRecs] = useState<RecItem[]>([])
  const [likedRecs, setLikedRecs] = useState<RecItem[]>([])
  const [dislikedRecs, setDislikedRecs] = useState<RecItem[]>([])
  const [poolStats, setPoolStats] = useState<PoolStats | null>(null)
  const [initialLoading, setInitialLoading] = useState(false)
  const [reranking, setReranking] = useState(false)
  const [tracking, setTracking] = useState(false)
  const [activeTab, setActiveTab] = useState<'feed' | 'liked' | 'disliked'>('feed')
  const [onlyWithCode, setOnlyWithCode] = useState(false)
  const [onlyNotInLib, setOnlyNotInLib] = useState(false)
  const [catFilter, setCatFilter] = useState<string>('all')
  const [sortBy, setSortBy] = useState<'score' | 'published' | 'library' | 'code'>('score')
  const [recFilter, setRecFilter] = useState('')
  const [syncDays, setSyncDays] = useState<number>(7)
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [prefCats, setPrefCats] = useState<string[]>(user?.interests?.categories || ['cs.CL', 'cs.LG', 'cs.AI'])
  const [prefKeywords, setPrefKeywords] = useState<string[]>(
    user?.interests?.keywords || ['Large Language Model', 'AI Agent'],
  )
  const [savingPrefs, setSavingPrefs] = useState(false)
  const [extractingInterests, setExtractingInterests] = useState(false)
  const [extractRationale, setExtractRationale] = useState('')
  const [feedbackPending, setFeedbackPending] = useState<Record<number, boolean>>({})

  // --- 引文深挖状态 ---
  const [selectedPid, setSelectedPid] = useState<number | null>(readyPapers[0]?.id || null)
  const [refQuals, setRefQuals] = useState<RefQuality[]>([])
  const [refEvaluated, setRefEvaluated] = useState(false)
  const [refRawCount, setRefRawCount] = useState(0)
  const [loadingCachedQual, setLoadingCachedQual] = useState(false)
  const [loadingQual, setLoadingQual] = useState(false)
  const [skipPerfunctory, setSkipPerfunctory] = useState(true)
  const [refLabelFilter, setRefLabelFilter] = useState<'all' | 'core' | 'normal' | 'perfunctory'>('all')
  const [selectedRefIds, setSelectedRefIds] = useState<React.Key[]>([])
  const [importingTopCore, setImportingTopCore] = useState(false)

  const lastTargetSeqRef = useRef(0)
  const refReqSeqRef = useRef(0)
  const frontierLoadedRef = useRef(false)

  // 严格同步用户订阅偏好（允许清空关键词，不再忽略空数组）
  useEffect(() => {
    if (user?.interests) {
      if (Array.isArray(user.interests.categories)) {
        setPrefCats(user.interests.categories.length ? user.interests.categories : ['cs.CL', 'cs.LG', 'cs.AI'])
      }
      if (Array.isArray(user.interests.keywords)) {
        setPrefKeywords(user.interests.keywords)
      }
    }
  }, [user?.interests])

  const applyFrontierData = useCallback((data: FrontierResponse) => {
    setRecs(data.items || [])
    setLikedRecs(data.liked_items || [])
    setDislikedRecs(data.disliked_items || [])
    setPoolStats(data.pool_stats || null)
  }, [])

  const loadFrontier = useCallback(
    async (refresh = false) => {
      if (refresh) {
        setReranking(true)
      } else if (!frontierLoadedRef.current) {
        setInitialLoading(true)
      }
      try {
        const qs = new URLSearchParams()
        if (refresh) qs.set('refresh', 'true')
        if (activeColId !== null) qs.set('collection_id', String(activeColId))
        const suffix = qs.toString() ? `?${qs.toString()}` : ''
        const data = await api<FrontierResponse>(`/scout/frontier${suffix}`)
        applyFrontierData(data)
        frontierLoadedRef.current = true
        if (refresh) {
          message.success(
            activeCollection
              ? `已按专题「${activeCollection.name}」重排 ${data.items.length} 篇前沿论文`
              : `已基于最新兴趣与文献库完成 ${data.items.length} 篇前沿重排`,
          )
        }
      } catch (e) {
        message.error((e as Error).message || '加载前沿推荐失败')
      } finally {
        setInitialLoading(false)
        setReranking(false)
      }
    },
    [applyFrontierData, activeColId, activeCollection],
  )

  useEffect(() => {
    if (view === 'recommend') {
      void loadFrontier(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, activeColId])

  // 当选中论文被用户从文献库删除时，自动切换至下一篇可用论文，绝不残留幽灵 ID
  useEffect(() => {
    if (view !== 'references') return
    if (selectedPid && !readyPapers.some((p) => p.id === selectedPid)) {
      const nextId = readyPapers[0]?.id ?? null
      setSelectedPid(nextId)
      setRefQuals([])
      setRefEvaluated(false)
      setRefRawCount(0)
      setSelectedRefIds([])
    }
  }, [view, readyPapers, selectedPid])

  // 加载缓存的引文质量结果（带 reqSeqRef 防竞态，未评估时秒回总数绝不卡死）
  const loadCachedQuals = useCallback(async (pid: number) => {
    const seq = ++refReqSeqRef.current
    setRefQuals([])
    setRefEvaluated(false)
    setRefRawCount(0)
    setSelectedRefIds([])
    setRefLabelFilter('all')
    setLoadingCachedQual(true)
    try {
      const res = await api<{ items: RefQuality[]; evaluated?: boolean; ref_count?: number }>(
        `/scout/references/${pid}/quality`,
      )
      if (seq !== refReqSeqRef.current) return
      setRefEvaluated(Boolean(res.evaluated))
      setRefRawCount(Number(res.ref_count ?? res.items?.length ?? 0))
      if (Array.isArray(res.items) && res.items.length > 0) {
        setRefQuals(res.items)
      }
    } catch {
      if (seq !== refReqSeqRef.current) return
    } finally {
      if (seq === refReqSeqRef.current) {
        setLoadingCachedQual(false)
      }
    }
  }, [])

  useEffect(() => {
    if (view === 'references' && !selectedPid && readyPapers.length > 0) {
      const firstId = readyPapers[0].id
      setSelectedPid(firstId)
      void loadCachedQuals(firstId)
    }
  }, [view, readyPapers, selectedPid, loadCachedQuals])

  useEffect(() => {
    if (view !== 'references' || !targetSeq || targetSeq === lastTargetSeqRef.current) return
    lastTargetSeqRef.current = targetSeq
    if (targetPaperId) {
      setSelectedPid(targetPaperId)
      void loadCachedQuals(targetPaperId)
    }
  }, [view, targetPaperId, targetSeq, loadCachedQuals])

  // 当前标签页对应的原始数据源
  const currentTabSource = useMemo(() => {
    if (activeTab === 'liked') return likedRecs
    if (activeTab === 'disliked') return dislikedRecs
    return recs
  }, [activeTab, recs, likedRecs, dislikedRecs])

  // 当前列表内可选 arXiv 分区芯片
  const availableCategories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of currentTabSource) {
      for (const c of (r.categories || '').split(/\s+/).filter(Boolean)) {
        counts.set(c, (counts.get(c) || 0) + 1)
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 7)
  }, [currentTabSource])

  const visibleRecs = useMemo(() => {
    const q = recFilter.trim().toLowerCase()
    const filtered = currentTabSource.filter((r) => {
      if (onlyWithCode && !r.has_code) return false
      if (onlyNotInLib) {
        const st = imp.resolveLibState(recToHit(r))
        if (st.inLibrary && st.status !== 'failed') return false
      }
      if (catFilter !== 'all') {
        const cats = (r.categories || '').split(/\s+/)
        if (!cats.includes(catFilter)) return false
      }
      if (!q) return true
      const kws = (r.score_detail?.matched_keywords || []).join(' ').toLowerCase()
      return (
        r.title.toLowerCase().includes(q) ||
        r.arxiv_id.toLowerCase().includes(q) ||
        (r.authors || '').toLowerCase().includes(q) ||
        (r.reason || '').toLowerCase().includes(q) ||
        kws.includes(q)
      )
    })

    const sorted = [...filtered]
    if (sortBy === 'published') {
      sorted.sort((a, b) => (b.published || '').localeCompare(a.published || '') || b.arxiv_id.localeCompare(a.arxiv_id))
    } else if (sortBy === 'library') {
      sorted.sort(
        (a, b) => (b.score_detail?.library_alignment ?? 0) - (a.score_detail?.library_alignment ?? 0) || b.score - a.score,
      )
    } else if (sortBy === 'code') {
      sorted.sort((a, b) => Number(b.has_code) - Number(a.has_code) || b.score - a.score)
    } else {
      sorted.sort((a, b) => b.score - a.score)
    }
    return sorted
  }, [currentTabSource, onlyWithCode, onlyNotInLib, catFilter, recFilter, sortBy, imp])

  const unimportedLikedHits = useMemo(() => {
    return likedRecs
      .map(recToHit)
      .filter((h) => {
        const st = imp.resolveLibState(h)
        return !st.inLibrary || st.status === 'failed'
      })
  }, [likedRecs, imp])

  const selectableVisibleHits = useMemo(() => {
    return visibleRecs
      .map(recToHit)
      .filter((h) => {
        const st = imp.resolveLibState(h)
        return !st.inLibrary || st.status === 'failed'
      })
  }, [visibleRecs, imp])

  const allVisibleSelected = useMemo(() => {
    if (!selectableVisibleHits.length) return false
    return selectableVisibleHits.every((h) => Boolean(imp.selectedMap[paperKey(h)]))
  }, [selectableVisibleHits, imp.selectedMap])

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      imp.setSelectedMap((prev) => {
        const next = { ...prev }
        selectableVisibleHits.forEach((h) => delete next[paperKey(h)])
        return next
      })
    } else {
      imp.setSelectedMap((prev) => {
        const next = { ...prev }
        selectableVisibleHits.forEach((h) => {
          next[paperKey(h)] = h
        })
        return next
      })
    }
  }

  const handleTrack = async (overrideCats?: string[]) => {
    setTracking(true)
    try {
      const cats = overrideCats && overrideCats.length ? overrideCats : prefCats
      const res = await api<{
        fetched_new: number
        updated_meta?: number
        recommendations: RecItem[]
        liked_items?: RecItem[]
        disliked_items?: RecItem[]
        pool_stats?: PoolStats
      }>('/scout/track', {
        method: 'POST',
        body: JSON.stringify({
          categories: cats,
          days: syncDays,
          top_n: 15,
          collection_id: activeColId ?? undefined,
        }),
      })
      applyFrontierData({
        items: res.recommendations || [],
        liked_items: res.liked_items || likedRecs,
        disliked_items: res.disliked_items || dislikedRecs,
        pool_stats: res.pool_stats || poolStats || {
          total_candidates: 0,
          matched_category_candidates: 0,
          latest_published: '',
          last_synced_at: '',
          categories_used: cats,
          keywords_used: prefKeywords,
        },
      })
      frontierLoadedRef.current = true
      const fixNote = res.updated_meta ? `，修复 ${res.updated_meta} 篇元数据` : ''
      message.success(`arXiv 最新前沿同步完成：新增 ${res.fetched_new} 篇${fixNote}`)
    } catch (e) {
      message.error((e as Error).message || '同步最新 arXiv 失败')
    } finally {
      setTracking(false)
    }
  }

  const handleSaveInterests = async (mode: 'rerank' | 'sync') => {
    setSavingPrefs(true)
    try {
      const cats = prefCats.length ? prefCats : ['cs.CL', 'cs.LG', 'cs.AI']
      const kws = prefKeywords.map((k) => k.trim()).filter(Boolean)
      const updated = await api<User>('/auth/interests', {
        method: 'PUT',
        body: JSON.stringify({ categories: cats, keywords: kws }),
      })
      onUserUpdated?.(updated)
      setPrefsOpen(false)
      if (mode === 'sync') {
        await handleTrack(cats)
      } else {
        await loadFrontier(true)
      }
    } catch (e) {
      message.error((e as Error).message || '保存订阅方向失败')
    } finally {
      setSavingPrefs(false)
    }
  }

  const handleExtractFromLibrary = async () => {
    setExtractingInterests(true)
    try {
      const res = await api<{ categories: string[]; keywords: string[]; rationale: string; paper_count: number }>(
        `/scout/extract-interests${activeColId !== null ? `?collection_id=${activeColId}` : ''}`,
        { method: 'POST' },
      )
      if (res.categories?.length) setPrefCats(res.categories)
      if (res.keywords?.length) setPrefKeywords(res.keywords)
      setExtractRationale(res.rationale || '')
      message.success(`已从文献库 ${res.paper_count} 篇论文自动提取订阅画像，点击下方保存即可生效`)
    } catch (e) {
      message.error((e as Error).message || '从文献库提取兴趣失败')
    } finally {
      setExtractingInterests(false)
    }
  }

  const handleFeedback = async (item: RecItem, nextFb: number) => {
    if (feedbackPending[item.id]) return
    setFeedbackPending((prev) => ({ ...prev, [item.id]: true }))
    try {
      await api(`/recommend/${item.id}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ feedback: nextFb }),
      })
      const updated: RecItem = { ...item, feedback: nextFb }

      // 原子更新三视图列表（主推荐 / 已赞收藏 / 已踩屏蔽）
      setRecs((prev) => {
        if (nextFb === -1) return prev.filter((r) => r.id !== item.id)
        const exists = prev.some((r) => r.id === item.id)
        if (exists) return prev.map((r) => (r.id === item.id ? updated : r))
        return [updated, ...prev]
      })
      setLikedRecs((prev) => {
        if (nextFb === 1) {
          return prev.some((r) => r.id === item.id)
            ? prev.map((r) => (r.id === item.id ? updated : r))
            : [updated, ...prev]
        }
        return prev.filter((r) => r.id !== item.id)
      })
      setDislikedRecs((prev) => {
        if (nextFb === -1) {
          return prev.some((r) => r.id === item.id)
            ? prev.map((r) => (r.id === item.id ? updated : r))
            : [updated, ...prev]
        }
        return prev.filter((r) => r.id !== item.id)
      })

      message.success(
        nextFb === 1
          ? '已赞并加入「已赞收藏」，后续重排将提升同类方向权重'
          : nextFb === -1
            ? '已屏蔽该论文并移入「已踩屏蔽」（可随时撤销），重排时将降权同类方向'
            : '已撤销偏好标记',
      )
    } catch (e) {
      message.error((e as Error).message || '反馈提交失败')
    } finally {
      setFeedbackPending((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    }
  }

  // --- 引文深挖统计与交互 ---
  const refStats = useMemo(
    () => ({
      core: refQuals.filter((r) => r.label === 'core').length,
      normal: refQuals.filter((r) => r.label === 'normal').length,
      perfunctory: refQuals.filter((r) => r.label === 'perfunctory').length,
    }),
    [refQuals],
  )

  const visibleRefs = useMemo(
    () => (refLabelFilter === 'all' ? refQuals : refQuals.filter((r) => r.label === refLabelFilter)),
    [refQuals, refLabelFilter],
  )

  const handleEvalRefs = async () => {
    if (!selectedPid) return
    const seq = ++refReqSeqRef.current
    setLoadingQual(true)
    setSelectedRefIds([])
    try {
      const res = await api<{ items: RefQuality[]; evaluated?: boolean; ref_count?: number }>(
        `/scout/references/${selectedPid}/quality?refresh=true`,
      )
      if (seq !== refReqSeqRef.current) return
      setRefQuals(res.items || [])
      setRefEvaluated(true)
      setRefRawCount(res.ref_count ?? res.items.length)
      setRefLabelFilter('all')
      message.success(`已完成 ${res.items.length} 条参考文献含金量分级`)
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      if (seq === refReqSeqRef.current) {
        setLoadingQual(false)
      }
    }
  }

  const handleImportSelectedRefs = async () => {
    const chosen = refQuals.filter((r) => selectedRefIds.includes(r.id))
    if (!chosen.length) return
    await imp.handleImportList(chosen.map(refToHit), true)
    setSelectedRefIds([])
  }

  const handleImportCoreRefs = async () => {
    if (!selectedPid) return
    setImportingTopCore(true)
    try {
      const res = await api<{ selected_count: number; filtered_perfunctory_count: number }>(
        '/scout/fetch-references',
        {
          method: 'POST',
          body: JSON.stringify({
            paper_id: selectedPid,
            only_high_quality: skipPerfunctory,
            limit: 5,
            collection_id: activeColId ?? undefined,
          }),
        },
      )
      message.success(
        `已自动跳过 ${res.filtered_perfunctory_count} 条背景顺带引用，开始抓取 ${res.selected_count} 篇核心参考文献入库`,
      )
      onLibraryChanged()
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setImportingTopCore(false)
    }
  }

  /* ==================== 独立页面 1：前沿追踪（arXiv 透明 4 维订阅雷达） ==================== */
  if (view === 'recommend') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingBottom: imp.selectedItems.length ? 68 : 8 }}>
        <div className="sa-visual-hero tone-mint">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <span className="sa-pill accent">
                <Compass size={12} /> arXiv 前沿订阅雷达
              </span>
              <span className="sa-pill primary">4 维透明匹配</span>
              {activeCollection ? (
                <span className="sa-pill" style={{ background: '#ffffff', borderColor: activeCollection.color, color: '#0f172a', fontWeight: 600 }}>
                  <span className="sa-ws-dot" style={{ background: activeCollection.color }} />
                  对齐专题：{activeCollection.name} ({readyPapers.length} 篇)
                </span>
              ) : (
                <span className="sa-pill">对齐范围：全部文献 ({readyPapers.length} 篇)</span>
              )}
            </div>
            <div style={{ fontSize: 18, fontWeight: 600, color: '#0f172a', marginBottom: 5 }}>
              按订阅方向与本地文献库精准推送 arXiv 最新前沿论文
            </div>
            <div style={{ fontSize: 13, color: '#475569', marginBottom: 10, lineHeight: 1.6 }}>
              每篇推荐都透明展示「对齐了您库中哪篇论文」「命中了哪些兴趣词」以及开源复现与新鲜度得分，支持赞/踩实时驯化、中文速览与批量一键入库。
            </div>

            {poolStats && (
              <div className="sa-rec-telemetry">
                <span>
                  候选库 <b>{poolStats.total_candidates}</b> 篇
                </span>
                <span>
                  匹配订阅分区 <b>{poolStats.matched_category_candidates}</b> 篇
                </span>
                {poolStats.latest_published && (
                  <span>
                    最新提交 <b>{poolStats.latest_published}</b>
                  </span>
                )}
                {poolStats.fallback_used && (
                  <span style={{ color: '#b45309' }}>当前订阅分区候选偏少，建议点击右侧「同步最新 arXiv」补充</span>
                )}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <Space size={6} wrap>
                {prefCats.map((c) => (
                  <span key={c} className="sa-pill primary" style={{ fontSize: 11.5 }}>
                    {c}
                  </span>
                ))}
                {prefKeywords.slice(0, 5).map((k) => (
                  <span
                    key={k}
                    className="sa-pill"
                    style={{ fontSize: 11.5, cursor: onSearchKeyword ? 'pointer' : 'default' }}
                    onClick={() => onSearchKeyword?.(k)}
                    title={onSearchKeyword ? `点击去「学术搜索」检索 ${k}` : undefined}
                  >
                    #{k}
                  </span>
                ))}
                {prefKeywords.length > 5 && (
                  <span className="sa-pill" style={{ fontSize: 11.5 }}>
                    +{prefKeywords.length - 5}
                  </span>
                )}
              </Space>

              <Space size={8} wrap>
                <Button
                  size="small"
                  icon={<SlidersHorizontal size={13} />}
                  onClick={() => setPrefsOpen((v) => !v)}
                >
                  {prefsOpen ? '收起订阅设置' : '订阅设置'}
                </Button>
                <Tooltip title="不重新拉取外网，用现有候选池按当前兴趣词与赞/踩记录秒级重排">
                  <Button
                    size="small"
                    icon={<Sparkles size={13} />}
                    loading={reranking}
                    disabled={tracking}
                    onClick={() => void loadFrontier(true)}
                  >
                    仅重排推荐
                  </Button>
                </Tooltip>
                <Button
                  type="primary"
                  size="small"
                  icon={<RefreshCw size={13} />}
                  loading={tracking}
                  onClick={() => void handleTrack()}
                >
                  同步最新 arXiv
                </Button>
              </Space>
            </div>
          </div>
          <img src="/art/hero-banner.jpg" alt="前沿追踪" className="sa-visual-hero-art" />
        </div>

        {prefsOpen && (
          <Card
            className="sa-panel"
            size="small"
            title="配置 arXiv 订阅分区、兴趣关键词与同步时间窗"
            extra={
              <Tooltip title="自动分析您本地文献库中的已读论文，智能推荐最契合的 arXiv 分区与关键词">
                <Button
                  size="small"
                  type="primary"
                  ghost
                  icon={<Wand2 size={13} />}
                  loading={extractingInterests}
                  disabled={readyPapers.length === 0}
                  onClick={() => void handleExtractFromLibrary()}
                >
                  从文献库一键提取兴趣
                </Button>
              </Tooltip>
            }
          >
            <Space direction="vertical" style={{ width: '100%' }} size={11}>
              {extractRationale && (
                <Alert
                  type="info"
                  showIcon
                  closable
                  onClose={() => setExtractRationale('')}
                  message={extractRationale}
                  style={{ borderRadius: 12 }}
                />
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 160px', gap: 12 }}>
                <div>
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                    追踪的 arXiv 学科分区（严格过滤候选池）：
                  </Text>
                  <Select
                    mode="multiple"
                    style={{ width: '100%' }}
                    placeholder="选择关注的 arXiv 学科分区"
                    value={prefCats}
                    onChange={setPrefCats}
                    options={ARXIV_CATEGORY_OPTIONS}
                  />
                </div>
                <div>
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                    同步时间窗：
                  </Text>
                  <Select
                    style={{ width: '100%' }}
                    value={syncDays}
                    onChange={setSyncDays}
                    options={[
                      { value: 3, label: '最近 3 天' },
                      { value: 7, label: '最近 7 天' },
                      { value: 14, label: '最近 14 天' },
                      { value: 30, label: '最近 30 天' },
                    ]}
                  />
                </div>
              </div>
              <div>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                  研究主题关键词（输入后回车添加，直接驱动 Cross-Encoder 精排与命中标记）：
                </Text>
                <Select
                  mode="tags"
                  style={{ width: '100%' }}
                  placeholder="例如：Retrieval-Augmented Generation, Multi-Agent, Hallucination"
                  value={prefKeywords}
                  onChange={setPrefKeywords}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <Button
                  size="small"
                  loading={savingPrefs || reranking}
                  onClick={() => void handleSaveInterests('rerank')}
                >
                  保存并立即重排
                </Button>
                <Button
                  type="primary"
                  size="small"
                  loading={savingPrefs || tracking}
                  onClick={() => void handleSaveInterests('sync')}
                >
                  保存并同步最新 arXiv
                </Button>
              </div>
            </Space>
          </Card>
        )}

        {imp.lastImportReport && (
          <ImportReportAlert
            report={imp.lastImportReport}
            onClose={() => imp.setLastImportReport(null)}
            onOpenLibrary={onOpenLibrary}
          />
        )}

        {/* 视图切换 + 多维筛选排序控制条 */}
        <Card className="sa-panel" size="small" styles={{ body: { padding: '10px 14px' } }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <Segmented
                size="small"
                value={activeTab}
                onChange={(v) => {
                  setActiveTab(v as 'feed' | 'liked' | 'disliked')
                  setCatFilter('all')
                }}
                options={[
                  { label: `前沿推荐 (${recs.length})`, value: 'feed' },
                  { label: `已赞收藏 (${likedRecs.length})`, value: 'liked' },
                  { label: `已踩屏蔽 (${dislikedRecs.length})`, value: 'disliked' },
                ]}
              />

              <Space size={8} wrap>
                {activeTab === 'liked' && unimportedLikedHits.length > 0 && (
                  <Button
                    size="small"
                    type="primary"
                    loading={imp.batchImporting}
                    icon={<CloudDownload size={13} />}
                    onClick={() => void imp.handleImportList(unimportedLikedHits, true)}
                  >
                    一键导入全部已赞论文 ({unimportedLikedHits.length})
                  </Button>
                )}
                {selectableVisibleHits.length > 0 && activeTab !== 'disliked' && (
                  <Checkbox checked={allVisibleSelected} onChange={toggleSelectAllVisible}>
                    <span style={{ fontSize: 12.5 }}>全选未入库 ({selectableVisibleHits.length})</span>
                  </Checkbox>
                )}
                <Select
                  size="small"
                  style={{ width: 142 }}
                  value={sortBy}
                  onChange={setSortBy}
                  options={[
                    { value: 'score', label: '按综合匹配度' },
                    { value: 'published', label: '按最新发布' },
                    { value: 'library', label: '按文献库对齐' },
                    { value: 'code', label: '开源代码优先' },
                  ]}
                />
              </Space>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <Space size={10} wrap>
                <Input
                  allowClear
                  size="small"
                  placeholder="筛选标题 / 作者 / arXiv / 理由 / 关键词…"
                  value={recFilter}
                  onChange={(e) => setRecFilter(e.target.value)}
                  style={{ width: 256 }}
                />
                <Space size={6}>
                  <Switch size="small" checked={onlyWithCode} onChange={setOnlyWithCode} />
                  <Text style={{ fontSize: 12.5 }}>仅看含源码</Text>
                </Space>
                <Space size={6}>
                  <Switch size="small" checked={onlyNotInLib} onChange={setOnlyNotInLib} />
                  <Text style={{ fontSize: 12.5 }}>仅看未入库</Text>
                </Space>
              </Space>

              <Text type="secondary" style={{ fontSize: 12 }}>
                当前显示 {visibleRecs.length} / {currentTabSource.length} 篇
              </Text>
            </div>

            {availableCategories.length > 1 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`sa-filter-btn ${catFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => setCatFilter('all')}
                >
                  全部分区
                </button>
                {availableCategories.map(([cat, cnt]) => (
                  <button
                    key={cat}
                    type="button"
                    className={`sa-filter-btn ${catFilter === cat ? 'is-active' : ''}`}
                    onClick={() => setCatFilter(catFilter === cat ? 'all' : cat)}
                  >
                    <span>{cat}</span>
                    <span style={{ opacity: 0.65 }}>{cnt}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </Card>

        {initialLoading ? (
          <Card className="sa-panel" styles={{ body: { padding: 20 } }}>
            <Skeleton active paragraph={{ rows: 4 }} />
            <Skeleton active paragraph={{ rows: 3 }} style={{ marginTop: 16 }} />
          </Card>
        ) : visibleRecs.length === 0 ? (
          <Card className="sa-panel">
            <Empty
              description={
                activeTab === 'liked'
                  ? '暂无已赞收藏论文，在「前沿推荐」中点「赞」即可收藏并驯化推荐方向'
                  : activeTab === 'disliked'
                    ? '暂无已踩屏蔽论文'
                    : '暂无符合当前筛选条件的推荐，可放宽筛选或点击上方「同步最新 arXiv」'
              }
            />
          </Card>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {visibleRecs.map((r) => {
              const hit = recToHit(r)
              const k = paperKey(hit)
              const libSt = imp.resolveLibState(hit)
              const isSelected = Boolean(imp.selectedMap[k])
              const isImporting = Boolean(imp.importingKeys[k])
              const tldr = imp.tldrMap[k]
              const showTldr = Boolean(imp.tldrOpen[k] && tldr)
              const isTldrLoading = Boolean(imp.tldrLoading[k])
              const pct = Math.min(99, Math.max(0, r.score_detail?.total ?? Math.round((r.score || 0) * 100)))
              const safeCodeUrl = safeHttpUrl(r.github_url)
              const arxivAbsUrl = r.arxiv_id ? `https://arxiv.org/abs/${r.arxiv_id}` : ''
              const matchedPapers = r.score_detail?.matched_papers || []
              const matchedKeywords = r.score_detail?.matched_keywords || []
              const metaParts = [r.authors?.trim(), r.published?.trim(), r.categories?.trim()].filter(Boolean)

              const citeMenu = {
                items: [
                  {
                    key: 'bibtex',
                    label: '复制 BibTeX',
                    onClick: () => copyText(formatBibtex(hit), '已复制 BibTeX 引用'),
                  },
                  {
                    key: 'gbt',
                    label: '复制 GB/T 7714',
                    onClick: () => copyText(formatGBT7714(hit), '已复制 GB/T 7714 引用'),
                  },
                  {
                    key: 'apa',
                    label: '复制 APA 格式',
                    onClick: () => copyText(formatAPA(hit), '已复制 APA 引用'),
                  },
                ],
              }

              return (
                <div key={r.id} className={`sa-rec-card ${isSelected ? 'is-selected' : ''}`}>
                  <div className="sa-rec-card-grid">
                    <div style={{ display: 'flex', gap: 11, flex: 1, minWidth: 0 }}>
                      {activeTab !== 'disliked' && (
                        <Checkbox
                          style={{ marginTop: 3 }}
                          checked={isSelected}
                          disabled={libSt.inLibrary && libSt.status !== 'failed'}
                          onChange={(e) => imp.toggleSelect(hit, e.target.checked)}
                        />
                      )}

                      <div style={{ flex: 1, minWidth: 0 }}>
                        {/* 标题 + arXiv 链接 + 透明匹配度 + 状态标签 */}
                        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 7 }}>
                          <Text strong style={{ fontSize: 15, color: '#0f172a', lineHeight: 1.45 }}>
                            {r.title}
                          </Text>
                          {arxivAbsUrl && (
                            <a
                              href={arxivAbsUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="sa-pill"
                              style={{ textDecoration: 'none', color: '#475569' }}
                              title="在 arXiv 查看原文页"
                            >
                              arXiv:{r.arxiv_id} <ArrowUpRight size={11} />
                            </a>
                          )}

                          <Popover
                            trigger={['hover', 'click']}
                            placement="bottomLeft"
                            content={renderScoreBreakdown(r)}
                          >
                            <span className="sa-pill primary" style={{ fontWeight: 600, cursor: 'pointer' }}>
                              匹配 {pct}%
                              <Info size={11} style={{ opacity: 0.78 }} />
                            </span>
                          </Popover>

                          {safeCodeUrl && (
                            <a
                              href={safeCodeUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="sa-pill accent"
                              style={{ textDecoration: 'none' }}
                            >
                              <Code2 size={12} /> 开源代码 <ArrowUpRight size={11} />
                            </a>
                          )}

                          {libSt.inLibrary && (
                            <span
                              className={`sa-pill ${
                                libSt.status === 'ready'
                                  ? 'accent'
                                  : libSt.status === 'failed'
                                    ? 'rose'
                                    : 'primary'
                              }`}
                            >
                              <CheckCircle2 size={12} />{' '}
                              {libSt.status === 'ready'
                                ? '已在文献库'
                                : libSt.status === 'duplicate_pending'
                                  ? '待查重确认'
                                  : libSt.status === 'failed'
                                    ? '上次解析失败'
                                    : '入库解析中'}
                            </span>
                          )}
                        </div>

                        {/* 作者 · 发布日期 · 学科分区（自动隐藏缺失段，绝不出现孤立分隔符） */}
                        {metaParts.length > 0 && (
                          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4, lineHeight: 1.5 }}>
                            {metaParts.join(' · ')}
                          </div>
                        )}

                        {/* 直白回答“匹配的是啥”：对齐的本地文献 + 命中的兴趣词 */}
                        {(matchedPapers.length > 0 || matchedKeywords.length > 0) && (
                          <div className="sa-rec-match-tags">
                            {matchedPapers.map((mp) => (
                              <Tooltip
                                key={mp.id}
                                title={`与您文献库中《${mp.title}》语义相似度 ${Math.round(mp.sim * 100)}%${onOpenReader ? '，点击直接精读该文' : ''}`}
                              >
                                <button
                                  type="button"
                                  className="sa-rec-paper-chip"
                                  onClick={() => onOpenReader?.(mp.id, 1)}
                                >
                                  <BookOpen size={11} style={{ flexShrink: 0 }} />
                                  <span className="truncate">
                                    对齐库中《{mp.title}》 {Math.round(mp.sim * 100)}%
                                  </span>
                                </button>
                              </Tooltip>
                            ))}
                            {matchedKeywords.map((kw) => (
                              <button
                                key={kw}
                                type="button"
                                className="sa-rec-kw-chip"
                                onClick={() => onSearchKeyword?.(kw)}
                                title={onSearchKeyword ? `去学术搜索查找更多 #${kw}` : undefined}
                              >
                                #{kw}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* AI 个性化推荐理由 */}
                        <div
                          style={{
                            margin: '10px 0 8px',
                            padding: '9px 13px',
                            borderLeft: '3px solid #2563eb',
                            background: 'linear-gradient(135deg, #f8fbff 0%, #f5f3ff 100%)',
                            borderRadius: '0 12px 12px 0',
                            fontSize: 12.5,
                            color: '#334155',
                            lineHeight: 1.6,
                          }}
                        >
                          <Text strong style={{ fontSize: 12.5, color: '#2563eb' }}>
                            推荐理由：
                          </Text>
                          {r.reason}
                        </div>

                        {/* 修复后的 AI 中文速览（译名 + TL;DR + 摘要译文） */}
                        {showTldr && tldr && (
                          <div className="sa-tldr-box" style={{ marginBottom: 8 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                              <span className="sa-pill primary" style={{ fontSize: 11 }}>
                                <Languages size={11} /> AI 中文速览
                              </span>
                              <button
                                type="button"
                                className="sa-icon-mini"
                                onClick={() => imp.hideTldr(k)}
                                style={{ fontSize: 11.5 }}
                              >
                                收起
                              </button>
                            </div>
                            {tldr.title_zh && (
                              <div style={{ fontWeight: 600, color: '#0f172a', marginTop: 5, fontSize: 13 }}>
                                {tldr.title_zh}
                              </div>
                            )}
                            {tldr.tldr_zh && (
                              <div style={{ color: '#0f766e', marginTop: 3, fontSize: 12.5, fontWeight: 500 }}>
                                核心要点：{tldr.tldr_zh}
                              </div>
                            )}
                            {tldr.abstract_zh && (
                              <div style={{ color: '#334155', marginTop: 4, fontSize: 12.5, lineHeight: 1.65 }}>
                                {tldr.abstract_zh}
                              </div>
                            )}
                          </div>
                        )}

                        {/* 英文摘要（支持可控展开/收起） */}
                        {r.abstract && (
                          <div>
                            <Paragraph
                              ellipsis={imp.expandedAbs[k] ? false : { rows: 2 }}
                              style={{ margin: 0, fontSize: 12.8, color: '#475569', lineHeight: 1.62 }}
                            >
                              {r.abstract}
                            </Paragraph>
                            {r.abstract.length > 180 && (
                              <button
                                type="button"
                                onClick={() => imp.toggleExpandAbs(k)}
                                style={{
                                  border: 'none',
                                  background: 'transparent',
                                  padding: '2px 0 0',
                                  fontSize: 12,
                                  color: '#2563eb',
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 2,
                                }}
                              >
                                {imp.expandedAbs[k] ? (
                                  <>
                                    收起摘要 <ChevronUp size={12} />
                                  </>
                                ) : (
                                  <>
                                    展开摘要 <ChevronDown size={12} />
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 右侧动作区 */}
                    <div className="sa-rec-card-actions">
                      <Space size={6}>
                        {activeTab === 'disliked' ? (
                          <Button
                            size="small"
                            icon={<RotateCcw size={13} />}
                            loading={Boolean(feedbackPending[r.id])}
                            onClick={() => void handleFeedback(r, 0)}
                          >
                            撤销屏蔽
                          </Button>
                        ) : (
                          <>
                            <Tooltip title={r.feedback === 1 ? '取消赞' : '赞（收藏并提高同类推荐权重）'}>
                              <Button
                                size="small"
                                type={r.feedback === 1 ? 'primary' : 'default'}
                                loading={Boolean(feedbackPending[r.id])}
                                icon={<ThumbsUp size={13} />}
                                onClick={() => void handleFeedback(r, r.feedback === 1 ? 0 : 1)}
                              >
                                {r.feedback === 1 ? '已赞' : '赞'}
                              </Button>
                            </Tooltip>
                            <Tooltip title="踩（屏蔽此文并降低同类权重，可在「已踩屏蔽」中撤销）">
                              <Button
                                size="small"
                                danger={r.feedback === -1}
                                loading={Boolean(feedbackPending[r.id])}
                                icon={<ThumbsDown size={13} />}
                                onClick={() => void handleFeedback(r, -1)}
                              />
                            </Tooltip>
                          </>
                        )}
                      </Space>

                      {libSt.status === 'ready' && libSt.paperId ? (
                        <Space size={6}>
                          {onOpenReader && (
                            <Button
                              size="small"
                              type="primary"
                              icon={<BookOpen size={13} />}
                              onClick={() => onOpenReader(libSt.paperId!, 1)}
                            >
                              精读
                            </Button>
                          )}
                          {onAskPaper && (
                            <Button
                              size="small"
                              icon={<MessageSquareText size={13} />}
                              onClick={() => onAskPaper(libSt.paperId!)}
                            >
                              提问
                            </Button>
                          )}
                        </Space>
                      ) : libSt.status === 'duplicate_pending' ? (
                        <Button size="small" onClick={() => onOpenLibrary?.()}>
                          处理查重
                        </Button>
                      ) : libSt.inLibrary && libSt.status !== 'failed' ? (
                        <Button size="small" disabled icon={<CloudDownload size={13} />}>
                          解析中…
                        </Button>
                      ) : (
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          loading={isImporting}
                          icon={<CloudDownload size={13} />}
                          onClick={() => void imp.handleImportList([hit], false)}
                        >
                          {libSt.status === 'failed' ? '重试入库' : '一键入库'}
                        </Button>
                      )}

                      <Space size={2} wrap style={{ justifyContent: 'flex-end' }}>
                        <Button
                          size="small"
                          type="text"
                          loading={isTldrLoading}
                          icon={<Languages size={12} />}
                          onClick={() => void imp.handleToggleTldr(hit)}
                        >
                          {showTldr ? '收起速览' : '中文速览'}
                        </Button>
                        <Dropdown menu={citeMenu} trigger={['click']}>
                          <Button size="small" type="text" icon={<Copy size={12} />}>
                            引用
                          </Button>
                        </Dropdown>
                        {onSendToIdea && (
                          <Tooltip title="将这篇前沿论文送去「选题灵感」延伸新研究方向">
                            <Button
                              size="small"
                              type="text"
                              icon={<Lightbulb size={12} />}
                              onClick={() =>
                                onSendToIdea(
                                  `基于前沿论文《${r.title}》（arXiv:${r.arxiv_id}）：${(r.abstract || r.reason).slice(0, 320)}`,
                                )
                              }
                            >
                              延伸选题
                            </Button>
                          </Tooltip>
                        )}
                      </Space>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        <BatchImportStickyBar
          count={imp.selectedItems.length}
          loading={imp.batchImporting}
          onClear={imp.clearSelection}
          onImport={() => void imp.handleImportList(imp.selectedItems, true)}
        />
      </div>
    )
  }

  /* ==================== 独立页面 2：引文深挖（顺藤摸瓜挖核心参考文献） ==================== */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="sa-visual-hero tone-violet">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <span className="sa-pill rose">核心引文识别</span>
            <span className="sa-pill primary">过滤背景凑数引用</span>
            <span className="sa-pill accent">顺藤摸瓜入库</span>
          </div>
          <div style={{ fontSize: 18, fontWeight: 600, color: '#0f172a', marginBottom: 6 }}>
            从库内论文参考文献中筛出真正值得精读的源头文献
          </div>
          <div style={{ fontSize: 13, color: '#475569', marginBottom: 14, lineHeight: 1.6 }}>
            结合正文引用上下文、频次与发表期刊，自动区分「核心引用」「常规引用」与「顺带提及」，智能比对本地库去重，批量抓取高价值上游文献。
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <Space wrap size={10}>
              <Select
                showSearch
                optionFilterProp="label"
                style={{ width: 320 }}
                placeholder="选择一篇已解析的论文"
                value={selectedPid}
                onChange={(pid) => {
                  setSelectedPid(pid)
                  void loadCachedQuals(pid)
                }}
                options={readyPapers.map((p) => ({ value: p.id, label: formatPaperTitle(p.title || p.filename) }))}
              />
              <Button
                type={!refEvaluated ? 'primary' : 'default'}
                onClick={() => void handleEvalRefs()}
                loading={loadingQual}
                disabled={!selectedPid}
              >
                {!refEvaluated ? '分析参考文献价值' : '重新评估'}
              </Button>
            </Space>

            <Space wrap size={10}>
              <Tooltip title="跳过仅在引言背景中被顺带打包罗列的低相关文献">
                <Space size={6}>
                  <Switch checked={skipPerfunctory} onChange={setSkipPerfunctory} size="small" />
                  <Text style={{ fontSize: 12.5 }}>过滤顺带引用</Text>
                </Space>
              </Tooltip>
              {selectedRefIds.length > 0 && (
                <Button
                  type="primary"
                  ghost
                  loading={imp.batchImporting}
                  icon={<CloudDownload size={14} />}
                  onClick={() => void handleImportSelectedRefs()}
                >
                  导入已选 ({selectedRefIds.length})
                </Button>
              )}
              <Button
                type={refEvaluated && refQuals.length > 0 ? 'primary' : 'default'}
                loading={importingTopCore}
                icon={<CloudDownload size={14} />}
                onClick={() => void handleImportCoreRefs()}
                disabled={!selectedPid}
              >
                批量导入核心引文 (Top 5)
              </Button>
            </Space>
          </div>
        </div>
        <img src="/art/spot-copilot.jpg" alt="引文深挖" className="sa-visual-hero-art" />
      </div>

      {imp.lastImportReport && (
        <ImportReportAlert
          report={imp.lastImportReport}
          onClose={() => imp.setLastImportReport(null)}
          onOpenLibrary={onOpenLibrary}
        />
      )}

      <Card className="sa-panel" size="small" styles={{ body: { padding: '14px 16px' } }}>
        {refQuals.length > 0 && (
          <div style={{ marginBottom: 12, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(
              [
                { k: 'all', label: '全部引文', n: refQuals.length },
                { k: 'core', label: '核心引用', n: refStats.core, dot: '#0f766e' },
                { k: 'normal', label: '常规引用', n: refStats.normal, dot: '#2563eb' },
                { k: 'perfunctory', label: '顺带提及', n: refStats.perfunctory, dot: '#94a3b8' },
              ] as const
            ).map((f) => (
              <button
                key={f.k}
                type="button"
                className={`sa-filter-btn ${refLabelFilter === f.k ? 'is-active' : ''}`}
                onClick={() => setRefLabelFilter(f.k)}
              >
                {'dot' in f && <span className="sa-pill-dot" style={{ background: f.dot }} />}
                <span>{f.label}</span>
                <span style={{ opacity: 0.7 }}>{f.n}</span>
              </button>
            ))}
          </div>
        )}

        {loadingCachedQual ? (
          <Skeleton active paragraph={{ rows: 4 }} />
        ) : refQuals.length === 0 ? (
          <div style={{ padding: '32px 18px', textAlign: 'center', maxWidth: 520, margin: '0 auto' }}>
            <div style={{ fontSize: 14.5, fontWeight: 600, color: '#0f172a', marginBottom: 6 }}>
              {readyPapers.length === 0
                ? '文献库暂无已解析论文'
                : refRawCount > 0
                  ? `已提取 ${refRawCount} 条参考文献，待启动价值分级`
                  : '先分析，再精准抓取高价值参考文献'}
            </div>
            <Text type="secondary" style={{ fontSize: 13, lineHeight: 1.7 }}>
              {readyPapers.length === 0
                ? '请先在「文献库」上传 PDF 或去「学术搜索」导入论文，即可一键挖掘其核心源头文献。'
                : '点击上方「分析参考文献价值」，系统会结合正文引用语境与外部被引热度打分，帮您剔除背景凑数引用、直抓值得精读的源头文献。'}
            </Text>
          </div>
        ) : (
          <Table
            size="small"
            dataSource={visibleRefs}
            rowKey="id"
            rowSelection={{
              selectedRowKeys: selectedRefIds,
              onChange: setSelectedRefIds,
              getCheckboxProps: (r) => {
                const st = imp.resolveLibState(refToHit(r))
                return { disabled: st.inLibrary && st.status !== 'failed' }
              },
            }}
            scroll={{ x: 700 }}
            pagination={{ pageSize: 10 }}
            columns={[
              { title: '#', dataIndex: 'idx', width: 48 },
              {
                title: '参考文献',
                render: (_, r) => {
                  const st = imp.resolveLibState(refToHit(r))
                  return (
                    <div>
                      <Text
                        delete={r.label === 'perfunctory'}
                        type={r.label === 'perfunctory' ? 'secondary' : undefined}
                        style={{ fontSize: 13 }}
                      >
                        {r.raw_text}
                      </Text>
                      {st.inLibrary && (
                        <span
                          className={`sa-pill ${st.status === 'ready' ? 'accent' : st.status === 'failed' ? 'rose' : 'primary'}`}
                          style={{ marginLeft: 6, fontSize: 11 }}
                        >
                          {st.status === 'ready'
                            ? '已在文献库'
                            : st.status === 'duplicate_pending'
                              ? '待查重'
                              : st.status === 'failed'
                                ? '上次失败'
                                : '解析中'}
                        </span>
                      )}
                    </div>
                  )
                },
              },
              {
                title: '价值评分',
                width: 88,
                sorter: (a, b) => a.score - b.score,
                render: (_, r) => (
                  <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {r.score}
                  </Text>
                ),
              },
              {
                title: '分类与依据',
                width: 220,
                render: (_, r) => (
                  <div>
                    <span
                      className={`sa-pill ${
                        r.label === 'core' ? 'accent' : r.label === 'normal' ? 'primary' : ''
                      }`}
                    >
                      {r.label === 'core' ? '核心引用' : r.label === 'perfunctory' ? '顺带提及' : '常规引用'}
                    </span>
                    <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 3 }}>{r.reason}</div>
                  </div>
                ),
              },
              {
                title: '操作',
                width: 170,
                align: 'right',
                render: (_, r) => {
                  const hit = refToHit(r)
                  const k = paperKey(hit)
                  const st = imp.resolveLibState(hit)
                  if (st.status === 'ready' && st.paperId) {
                    return (
                      <Space size={4}>
                        {onOpenReader && (
                          <Button
                            size="small"
                            type="primary"
                            ghost
                            icon={<BookOpen size={12} />}
                            onClick={() => onOpenReader(st.paperId!, 1)}
                          >
                            精读
                          </Button>
                        )}
                        {onAskPaper && (
                          <Button
                            size="small"
                            icon={<MessageSquareText size={12} />}
                            onClick={() => onAskPaper(st.paperId!)}
                          >
                            提问
                          </Button>
                        )}
                      </Space>
                    )
                  }
                  if (st.status === 'duplicate_pending') {
                    return (
                      <Button size="small" onClick={() => onOpenLibrary?.()}>
                        去查重
                      </Button>
                    )
                  }
                  return (
                    <Space size={4}>
                      <Button
                        size="small"
                        loading={Boolean(imp.importingKeys[k])}
                        disabled={st.inLibrary && st.status !== 'failed'}
                        icon={<CloudDownload size={12} />}
                        onClick={() => void imp.handleImportList([hit], false)}
                      >
                        {st.inLibrary && st.status !== 'failed'
                          ? '解析中'
                          : st.status === 'failed'
                            ? '重试'
                            : '导入'}
                      </Button>
                      {onSearchKeyword && (
                        <Tooltip title="在学术搜索中换源查找">
                          <Button
                            size="small"
                            type="text"
                            icon={<Search size={12} />}
                            onClick={() => onSearchKeyword((r.title || r.raw_text).slice(0, 120))}
                          />
                        </Tooltip>
                      )}
                    </Space>
                  )
                },
              },
            ]}
          />
        )}
      </Card>
    </div>
  )
}
