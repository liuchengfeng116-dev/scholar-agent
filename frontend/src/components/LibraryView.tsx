import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Drawer,
  Dropdown,
  Empty,
  Input,
  InputNumber,
  Modal,
  Pagination,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tooltip,
  Tree,
  Typography,
  message,
} from 'antd'
import type { MenuProps } from 'antd'
import {
  BookOpen,
  CheckCircle2,
  CloudUpload,
  Columns3,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileEdit,
  FolderInput,
  FolderMinus,
  GitFork,
  Github,
  Globe,
  LayoutGrid,
  List as ListIcon,
  MessageSquareText,
  MoreHorizontal,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  StickyNote,
  Tag as TagIcon,
  Trash2,
  XCircle,
} from 'lucide-react'
import { ExclamationCircleOutlined } from '@ant-design/icons'
import { api, withAuthToken } from '../api/client'
import type { NavKey } from '../App'
import type { BlockItem, CollectionItem, Paper, ReferenceItem, ReproducibilityReport, SectionItem } from '../types'
import { formatPaperTitle } from '../utils/format'
import { MarkdownView } from './MarkdownView'

const { Text, Paragraph } = Typography

type FilterKind = 'all' | 'paper' | 'book' | 'scan' | 'starred' | 'failed' | 'dup'
type ReadStatus = 'unread' | 'reading' | 'done'
type SortKey = 'newest' | 'year_desc' | 'year_asc' | 'title_asc' | 'pages_desc' | 'starred'
type ViewMode = 'list' | 'card'

interface Props {
  papers: Paper[]
  allPapers?: Paper[]
  collections?: CollectionItem[]
  activeCollection?: CollectionItem | null
  onCollectionsChanged?: () => void | Promise<void>
  onSelectCollection?: (id: number | null) => void
  papersLoaded?: boolean
  papersError?: string
  onRefresh: () => void | Promise<void>
  onOpenReader: (paperId: number, page?: number) => void
  onAskPaper?: (paperId: number) => void
  onAskPapers?: (paperIds: number[]) => void
  onBuildGraphPapers?: (paperIds: number[]) => void
  onLocateInGraph?: (paperId: number) => void
  onOpenReferences?: (paperId: number) => void
  onSendToOutline?: (idea: string, paperIds?: number[]) => void
  onNavigate?: (key: NavKey) => void
}

interface CompareMatrixRes {
  dimensions: string[]
  rows: Array<{
    paper_id: number
    title: string
    year: number | null
    venue: string
    cells: Record<string, { value: string; page: number }>
  }>
  latex_table: string
  csv_text: string
}

interface StructureRes {
  paper: Paper
  block_counts?: Record<string, number>
  has_more?: boolean
  total_matched?: number
  sections: SectionItem[]
  blocks: BlockItem[]
  references: ReferenceItem[]
}

const READ_STATUS_META: Record<ReadStatus, { label: string; next: ReadStatus; cls: string }> = {
  unread: { label: '未读', next: 'reading', cls: 'is-unread' },
  reading: { label: '在读', next: 'done', cls: 'is-reading' },
  done: { label: '已读', next: 'unread', cls: 'is-done' },
}

const MAX_CLIENT_FILE_BYTES = 100 * 1024 * 1024

function extractAuthorNames(authors: Paper['authors']): string[] {
  return (authors || [])
    .map((a) => (typeof a === 'string' ? a : a?.name || '').trim())
    .filter(Boolean)
}

function formatAuthorsBrief(authors: Paper['authors'], maxShow = 3): string {
  const names = extractAuthorNames(authors)
  if (!names.length) return ''
  if (names.length <= maxShow) return names.join(', ')
  return `${names.slice(0, maxShow).join(', ')} 等 ${names.length} 人`
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function paperToBibtex(p: Paper): string {
  const names = extractAuthorNames(p.authors)
  const firstAuthor = (() => {
    const raw = names[0] || 'author'
    const last = raw.trim().split(/\s+/).pop() || 'paper'
    return last.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'paper'
  })()
  const yr = p.year || '2024'
  const key = `${firstAuthor}${yr}_${p.id}`
  const titleClean = formatPaperTitle(p.title || p.filename).replace(/[{}]/g, '')
  const lines = [`@article{${key},`, `  title = {${titleClean}},`]
  if (names.length) lines.push(`  author = {${names.join(' and ')}},`)
  if (p.year) lines.push(`  year = {${p.year}},`)
  if (p.venue) lines.push(`  journal = {${p.venue}},`)
  if (p.arxiv_id) lines.push(`  eprint = {${p.arxiv_id}},`, `  archivePrefix = {arXiv},`)
  if (p.doi) lines.push(`  doi = {${p.doi}},`)
  lines.push('}')
  return lines.join('\n')
}

function paperToGBT7714(p: Paper): string {
  const names = extractAuthorNames(p.authors)
  const authorPart =
    names.length === 0
      ? '佚名'
      : names.length <= 3
        ? names.join(', ')
        : `${names.slice(0, 3).join(', ')}, et al`
  const titleClean = formatPaperTitle(p.title || p.filename)
  const typeMark = p.doc_type === 'book' ? '[M]' : '[J]'
  const venuePart = p.venue || (p.arxiv_id ? `arXiv:${p.arxiv_id}` : '')
  const yr = p.year ? `${p.year}` : ''
  const tail = [venuePart, yr].filter(Boolean).join(', ')
  return `${authorPart}. ${titleClean}${typeMark}${tail ? `. ${tail}` : ''}.`
}

function paperToAPA(p: Paper): string {
  const names = extractAuthorNames(p.authors)
  const authorPart =
    names.length === 0
      ? 'Unknown'
      : names.length <= 3
        ? names.join(', ')
        : `${names[0]}, et al.`
  const titleClean = formatPaperTitle(p.title || p.filename)
  const yr = p.year ? `(${p.year})` : '(n.d.)'
  const venuePart = p.venue ? ` ${p.venue}.` : p.arxiv_id ? ` arXiv preprint arXiv:${p.arxiv_id}.` : ''
  return `${authorPart} ${yr}. ${titleClean}.${venuePart}`
}

function copyText(txt: string, okMsg: string) {
  void navigator.clipboard
    .writeText(txt)
    .then(() => message.success(okMsg))
    .catch(() => message.error('剪贴板写入失败，请手动复制'))
}

export const LibraryView: React.FC<Props> = ({
  papers,
  allPapers,
  collections = [],
  activeCollection = null,
  onCollectionsChanged,
  onSelectCollection,
  papersLoaded = true,
  papersError = '',
  onRefresh,
  onOpenReader,
  onAskPaper,
  onAskPapers,
  onBuildGraphPapers,
  onLocateInGraph,
  onOpenReferences,
  onSendToOutline,
  onNavigate,
}) => {
  // 检索、多维筛选、排序、视图与分页
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [filterKind, setFilterKind] = useState<FilterKind>('all')
  const [readFilter, setReadFilter] = useState<'all' | ReadStatus>('all')
  const [activeTag, setActiveTag] = useState<string>('')
  const [showAllTags, setShowAllTags] = useState(false)
  const [sortKey, setSortKey] = useState<SortKey>('newest')
  const [viewMode, setViewMode] = useState<ViewMode>('list')
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(12)

  // 勾选与批量操作
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [batchTagOpen, setBatchTagOpen] = useState(false)
  const [batchTagMode, setBatchTagMode] = useState<'add_tags' | 'remove_tags'>('add_tags')
  const [batchTagInput, setBatchTagInput] = useState<string[]>([])
  const [batchBusy, setBatchBusy] = useState(false)

  // 乐观星标 / 阅读状态缓存（点击即响应，接口完成后与服务端同步）
  const [optimisticMap, setOptimisticMap] = useState<
    Record<number, { starred?: boolean; read_status?: ReadStatus }>
  >({})

  // 多论文横向对比矩阵
  const [matrixOpen, setMatrixOpen] = useState(false)
  const [matrixDims, setMatrixDims] = useState<string[]>([
    '核心研究问题',
    '核心方法与架构',
    '数据集与实验指标',
    '主要局限性',
  ])
  const [matrixLoading, setMatrixLoading] = useState(false)
  const [matrixRes, setMatrixRes] = useState<CompareMatrixRes | null>(null)

  // 上传与全屏拖拽
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [uploading, setUploading] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const dragDepthRef = useRef(0)

  // 去重弹窗
  const [dupPaper, setDupPaper] = useState<Paper | null>(null)
  const [dedupBusy, setDedupBusy] = useState(false)

  // 全量元数据与阅读笔记编辑弹窗
  const [editPaper, setEditPaper] = useState<Paper | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editAuthorsStr, setEditAuthorsStr] = useState('')
  const [editYear, setEditYear] = useState<number | null>(null)
  const [editVenue, setEditVenue] = useState('')
  const [editArxivId, setEditArxivId] = useState('')
  const [editDoi, setEditDoi] = useState('')
  const [editGithubUrl, setEditGithubUrl] = useState('')
  const [editReadStatus, setEditReadStatus] = useState<ReadStatus>('unread')
  const [editTags, setEditTags] = useState<string[]>([])
  const [editColIds, setEditColIds] = useState<number[]>([])
  const [editNote, setEditNote] = useState('')
  const [editAbstract, setEditAbstract] = useState('')
  const [savingMeta, setSavingMeta] = useState(false)
  const [enrichingId, setEnrichingId] = useState<number | null>(null)
  const [reproLoadingId, setReproLoadingId] = useState<number | null>(null)
  const [pickIntoColOpen, setPickIntoColOpen] = useState(false)
  const [pickIntoColPids, setPickIntoColPids] = useState<number[]>([])
  const [pickIntoColBusy, setPickIntoColBusy] = useState(false)

  const collectionMap = useMemo(
    () => new Map<number, CollectionItem>(collections.map((c) => [c.id, c])),
    [collections],
  )
  const activeColId = activeCollection?.id ?? null

  useEffect(() => {
    setSelectedIds([])
    setCurrentPage(1)
  }, [activeColId])

  const runBatchCollection = async (action: 'add_to_collection' | 'remove_from_collection', targetColId: number, colName: string) => {
    if (!selectedIds.length) return
    setBatchBusy(true)
    try {
      await api('/papers/batch', {
        method: 'POST',
        body: JSON.stringify({
          action,
          paper_ids: selectedIds,
          collection_id: targetColId,
        }),
      })
      message.success(
        action === 'add_to_collection'
          ? `已将 ${selectedIds.length} 篇文献归入专题「${colName}」`
          : `已将 ${selectedIds.length} 篇文献移出专题「${colName}」（原论文完整保留）`,
      )
      if (action === 'remove_from_collection') setSelectedIds([])
      await (onCollectionsChanged ? onCollectionsChanged() : onRefresh())
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setBatchBusy(false)
    }
  }

  const handleConfirmPickIntoCol = async () => {
    if (!activeCollection || !pickIntoColPids.length) return
    setPickIntoColBusy(true)
    try {
      await api(`/collections/${activeCollection.id}/papers`, {
        method: 'POST',
        body: JSON.stringify({ paper_ids: pickIntoColPids, mode: 'add' }),
      })
      message.success(`已将 ${pickIntoColPids.length} 篇文献归入「${activeCollection.name}」`)
      setPickIntoColOpen(false)
      setPickIntoColPids([])
      await (onCollectionsChanged ? onCollectionsChanged() : onRefresh())
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setPickIntoColBusy(false)
    }
  }

  const handleEvaluateRepro = async (paperId: number, force = false) => {
    setReproLoadingId(paperId)
    try {
      const res = await api<{
        paper_id: number
        github_url: string
        reproducibility: ReproducibilityReport
      }>(`/papers/${paperId}/reproducibility${force ? '?force=true' : ''}`, { method: 'POST' })
      setStructure((prev) =>
        prev && prev.paper.id === paperId
          ? {
              ...prev,
              paper: {
                ...prev.paper,
                github_url: res.github_url || prev.paper.github_url,
                stats: {
                  ...prev.paper.stats,
                  reproducibility: res.reproducibility,
                  repro_score: res.reproducibility.score,
                  repro_grade: res.reproducibility.grade,
                },
              },
            }
          : prev,
      )
      message.success(`复现性评估完成：${res.reproducibility.score} 分（${res.reproducibility.grade}）`)
      void onRefresh()
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setReproLoadingId(null)
    }
  }

  // 细粒度结构化解析详情抽屉（支持 500+ 页教材按 Tab 懒加载）
  const [detailPaperId, setDetailPaperId] = useState<number | null>(null)
  const [detailTab, setDetailTab] = useState('meta')
  const [structure, setStructure] = useState<StructureRes | null>(null)
  const [loadingStruct, setLoadingStruct] = useState(false)
  const [typedBlocks, setTypedBlocks] = useState<
    Record<string, { items: BlockItem[]; hasMore: boolean; loading: boolean; loaded: boolean }>
  >({})
  const structReqRef = useRef(0)

  // 搜索输入 150ms 防抖
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(searchInput), 150)
    return () => window.clearTimeout(t)
  }, [searchInput])

  // 当文献集合变化时：剔除已删除 ID 的勾选，并清理已被服务端同步的乐观覆盖
  useEffect(() => {
    const valid = new Set(papers.map((p) => p.id))
    setSelectedIds((prev) => {
      const next = prev.filter((id) => valid.has(id))
      return next.length === prev.length ? prev : next
    })
    setOptimisticMap({})
  }, [papers])

  // 筛选/排序变化时自动回到第 1 页
  useEffect(() => {
    setCurrentPage(1)
  }, [search, filterKind, readFilter, activeTag, sortKey])

  const getStarred = useCallback(
    (p: Paper) => optimisticMap[p.id]?.starred ?? Boolean(p.starred ?? p.stats?.starred),
    [optimisticMap],
  )

  const getReadStatus = useCallback(
    (p: Paper): ReadStatus => {
      const v = optimisticMap[p.id]?.read_status ?? p.read_status ?? (p.stats?.read_status as ReadStatus | undefined)
      return v === 'reading' || v === 'done' ? v : 'unread'
    },
    [optimisticMap],
  )

  const counts = useMemo(
    () => ({
      all: papers.length,
      ready: papers.filter((p) => p.status === 'ready').length,
      book: papers.filter((p) => p.doc_type === 'book').length,
      scan: papers.filter((p) => !p.has_text_layer).length,
      paper: papers.filter((p) => p.doc_type !== 'book').length,
      starred: papers.filter((p) => getStarred(p)).length,
      translated: papers.filter((p) => (p.translated_count || 0) > 0).length,
      failed: papers.filter((p) => p.status === 'failed').length,
      dup: papers.filter((p) => p.status === 'duplicate_pending').length,
    }),
    [papers, getStarred],
  )

  const pendingDups = useMemo(
    () => papers.filter((p) => p.status === 'duplicate_pending' && p.duplicate),
    [papers],
  )

  const tagCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of papers) {
      for (const t of p.tags || []) {
        m.set(t, (m.get(t) || 0) + 1)
      }
    }
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1])
  }, [papers])

  const allExistingTags = useMemo(() => {
    const s = new Set<string>(['核心基石', '必读', 'Transformer', '推理与Agent', 'RAG检索', '方法参考', '待精读'])
    for (const p of papers) {
      for (const t of p.tags || []) s.add(t)
    }
    return Array.from(s)
  }, [papers])

  const filteredAndSorted = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = papers.filter((p) => {
      if (filterKind === 'book' && p.doc_type !== 'book') return false
      if (filterKind === 'paper' && p.doc_type === 'book') return false
      if (filterKind === 'scan' && p.has_text_layer) return false
      if (filterKind === 'starred' && !getStarred(p)) return false
      if (filterKind === 'failed' && p.status !== 'failed') return false
      if (filterKind === 'dup' && p.status !== 'duplicate_pending') return false
      if (readFilter !== 'all' && getReadStatus(p) !== readFilter) return false
      if (activeTag && !(p.tags || []).includes(activeTag)) return false
      if (!q) return true
      const authorHay = extractAuthorNames(p.authors).join(' ').toLowerCase()
      return (
        (p.title || '').toLowerCase().includes(q) ||
        authorHay.includes(q) ||
        (p.venue || '').toLowerCase().includes(q) ||
        String(p.year || '').includes(q) ||
        (p.arxiv_id || '').toLowerCase().includes(q) ||
        (p.doi || '').toLowerCase().includes(q) ||
        (p.filename || '').toLowerCase().includes(q) ||
        (p.abstract || '').toLowerCase().includes(q) ||
        (p.keywords || []).some((k) => k.toLowerCase().includes(q)) ||
        (p.tags || []).some((t) => t.toLowerCase().includes(q)) ||
        (p.note || '').toLowerCase().includes(q)
      )
    })

    const sorted = [...list]
    sorted.sort((a, b) => {
      // 待去重条目在默认排序下优先置顶，方便及时处理
      if (sortKey === 'newest') {
        const aDup = a.status === 'duplicate_pending' ? 1 : 0
        const bDup = b.status === 'duplicate_pending' ? 1 : 0
        if (aDup !== bDup) return bDup - aDup
        return b.id - a.id
      }
      if (sortKey === 'year_desc') return (b.year || 0) - (a.year || 0) || b.id - a.id
      if (sortKey === 'year_asc') return (a.year || 9999) - (b.year || 9999) || a.id - b.id
      if (sortKey === 'title_asc') {
        return formatPaperTitle(a.title || a.filename).localeCompare(formatPaperTitle(b.title || b.filename))
      }
      if (sortKey === 'pages_desc') return (b.page_count || 0) - (a.page_count || 0) || b.id - a.id
      if (sortKey === 'starred') {
        const sa = getStarred(a) ? 1 : 0
        const sb = getStarred(b) ? 1 : 0
        return sb - sa || b.id - a.id
      }
      return b.id - a.id
    })
    return sorted
  }, [papers, search, filterKind, readFilter, activeTag, sortKey, getStarred, getReadStatus])

  const pagedPapers = useMemo(() => {
    const start = (currentPage - 1) * pageSize
    return filteredAndSorted.slice(start, start + pageSize)
  }, [filteredAndSorted, currentPage, pageSize])

  const selectedReadyIds = useMemo(
    () =>
      papers
        .filter((p) => selectedIds.includes(p.id) && p.status === 'ready')
        .map((p) => p.id),
    [papers, selectedIds],
  )

  const pageIds = useMemo(() => pagedPapers.map((p) => p.id), [pagedPapers])
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id))
  const somePageSelected = pageIds.some((id) => selectedIds.includes(id)) && !allPageSelected

  const toggleSelectOne = (pid: number) => {
    setSelectedIds((prev) => (prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid]))
  }

  const toggleSelectPage = (checked: boolean) => {
    if (checked) {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])))
    } else {
      const rm = new Set(pageIds)
      setSelectedIds((prev) => prev.filter((id) => !rm.has(id)))
    }
  }

  // 快速星标与阅读状态切换
  const handleToggleStar = async (p: Paper) => {
    const next = !getStarred(p)
    setOptimisticMap((prev) => ({ ...prev, [p.id]: { ...prev[p.id], starred: next } }))
    try {
      await api(`/papers/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ starred: next }),
      })
      void onRefresh()
    } catch (e) {
      setOptimisticMap((prev) => ({ ...prev, [p.id]: { ...prev[p.id], starred: !next } }))
      message.error((e as Error).message)
    }
  }

  const handleCycleReadStatus = async (p: Paper) => {
    const cur = getReadStatus(p)
    const next = READ_STATUS_META[cur].next
    setOptimisticMap((prev) => ({ ...prev, [p.id]: { ...prev[p.id], read_status: next } }))
    try {
      await api(`/papers/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ read_status: next }),
      })
      void onRefresh()
    } catch (e) {
      setOptimisticMap((prev) => ({ ...prev, [p.id]: { ...prev[p.id], read_status: cur } }))
      message.error((e as Error).message)
    }
  }

  // 上传与全屏拖拽处理
  const handleUpload = async (files: File[]) => {
    if (!files.length || uploading) return
    const valid: File[] = []
    const rejected: string[] = []
    for (const f of files) {
      if (!f.name.toLowerCase().endsWith('.pdf')) {
        rejected.push(`${f.name}（仅支持 PDF）`)
      } else if (f.size > MAX_CLIENT_FILE_BYTES) {
        rejected.push(`${f.name}（超过 100 MB）`)
      } else {
        valid.push(f)
      }
    }
    if (rejected.length) {
      message.warning(`已跳过 ${rejected.length} 个不合规文件：${rejected.slice(0, 2).join('、')}`)
    }
    if (!valid.length) return
    if (valid.length > 20) {
      message.warning('单次最多上传 20 篇 PDF，已取前 20 篇')
    }
    const batch = valid.slice(0, 20)
    setUploading(true)
    try {
      const fd = new FormData()
      for (const f of batch) fd.append('files', f)
      const uploadUrl = activeCollection
        ? `/papers/upload?collection_id=${activeCollection.id}`
        : '/papers/upload'
      const res = await api<{
        items: Array<{ paper: Paper; task_id: number | null }>
        failed?: Array<{ filename: string; reason: string }>
      }>(uploadUrl, {
        method: 'POST',
        body: fd,
      })
      const dupItems = res.items.filter((it) => it.paper.status === 'duplicate_pending')
      const okCount = res.items.length - dupItems.length
      if (dupItems.length > 0) {
        setDupPaper(dupItems[0].paper)
        message.warning(
          `检测到 ${dupItems.length} 篇与库内高度重合的论文，请确认版本处理策略` +
            (okCount > 0 ? `（另有 ${okCount} 篇已启动解析）` : ''),
        )
      } else if (okCount > 0) {
        message.success(`已上传 ${okCount} 篇文献并启动后台解析`)
      }
      if (res.failed && res.failed.length > 0) {
        message.error(
          `${res.failed.length} 篇上传失败：${res.failed
            .slice(0, 2)
            .map((x) => `${x.filename} (${x.reason})`)
            .join('；')}`,
        )
      }
      void onRefresh()
    } catch (e) {
      message.error((e as Error).message)
      void onRefresh()
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleDedupDecision = async (paperId: number, decision: 'keep_existing' | 'overwrite' | 'keep_both') => {
    if (dedupBusy) return
    setDedupBusy(true)
    try {
      await api(`/papers/${paperId}/dedup-decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      })
      message.success(
        decision === 'keep_existing'
          ? '已保留库中现有版本并清理重复文件'
          : decision === 'overwrite'
            ? '已覆盖为新版本并启动重新解析'
            : '已保留双版本并开始后台解析',
      )
      setDupPaper(null)
      void onRefresh()
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setDedupBusy(false)
    }
  }

  // 打开编辑全量元数据与笔记弹窗
  const openEditMeta = (p: Paper) => {
    setEditPaper(p)
    setEditTitle(formatPaperTitle(p.title || p.filename))
    setEditAuthorsStr(extractAuthorNames(p.authors).join(', '))
    setEditYear(p.year ?? null)
    setEditVenue(p.venue || '')
    setEditArxivId(p.arxiv_id || '')
    setEditDoi(p.doi || '')
    setEditGithubUrl(p.github_url || '')
    setEditReadStatus(getReadStatus(p))
    setEditTags(p.tags || [])
    setEditColIds(p.collection_ids || [])
    setEditNote(p.note || '')
    setEditAbstract(p.abstract || '')
  }

  const saveEditMeta = async () => {
    if (!editPaper) return
    setSavingMeta(true)
    try {
      const authorsArr = editAuthorsStr
        .split(/[,，;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ name, affiliations: [] }))
      await api(`/papers/${editPaper.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim() || editPaper.title,
          authors: authorsArr,
          year: editYear,
          venue: editVenue.trim(),
          arxiv_id: editArxivId.trim(),
          doi: editDoi.trim(),
          github_url: editGithubUrl.trim(),
          read_status: editReadStatus,
          tags: editTags,
          note: editNote,
          abstract: editAbstract.trim(),
        }),
      })
      // 同步更新论文所属研究专题（一文可归多组）
      const prevSet = new Set(editPaper.collection_ids || [])
      const nextSet = new Set(editColIds)
      const colOps: Promise<unknown>[] = []
      for (const c of collections) {
        const had = prevSet.has(c.id)
        const want = nextSet.has(c.id)
        if (!had && want) {
          colOps.push(
            api(`/collections/${c.id}/papers`, {
              method: 'POST',
              body: JSON.stringify({ paper_ids: [editPaper.id], mode: 'add' }),
            }),
          )
        } else if (had && !want) {
          colOps.push(
            api(`/collections/${c.id}/papers`, {
              method: 'POST',
              body: JSON.stringify({ paper_ids: [editPaper.id], mode: 'remove' }),
            }),
          )
        }
      }
      if (colOps.length) await Promise.all(colOps)
      message.success('已保存文献元数据与阅读笔记（同步更新检索索引）')
      setEditPaper(null)
      await (onCollectionsChanged ? onCollectionsChanged() : onRefresh())
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setSavingMeta(false)
    }
  }

  const handleEnrichMetadata = async (paper: Paper, fillEditor = false) => {
    if (enrichingId !== null) return
    setEnrichingId(paper.id)
    try {
      const res = await api<{ paper: Paper; updated_fields: string[]; source: string }>(
        `/papers/${paper.id}/enrich-metadata`,
        { method: 'POST' },
      )
      if (res.updated_fields.length > 0) {
        message.success(`已联网补全：${res.updated_fields.join('、')}`)
        if (fillEditor && editPaper?.id === paper.id) {
          const p = res.paper
          setEditTitle(formatPaperTitle(p.title || p.filename))
          setEditAuthorsStr(extractAuthorNames(p.authors).join(', '))
          setEditYear(p.year ?? null)
          setEditVenue(p.venue || '')
          setEditArxivId(p.arxiv_id || '')
          setEditDoi(p.doi || '')
          setEditGithubUrl(p.github_url || '')
          if (p.abstract) setEditAbstract(p.abstract)
        }
        if (structure?.paper.id === paper.id) {
          setStructure((prev) => (prev ? { ...prev, paper: { ...prev.paper, ...res.paper } } : prev))
        }
        void onRefresh()
      } else {
        message.info('当前文献核心元数据已较完整，无需额外补全')
      }
    } catch (e) {
      message.warning((e as Error).message)
    } finally {
      setEnrichingId(null)
    }
  }

  // 详情抽屉与大书按类型懒加载
  const openStructure = async (paperId: number) => {
    const seq = ++structReqRef.current
    setDetailPaperId(paperId)
    setDetailTab('meta')
    setStructure(null)
    setTypedBlocks({})
    setLoadingStruct(true)
    try {
      const data = await api<StructureRes>(`/papers/${paperId}/structure`)
      if (seq !== structReqRef.current) return
      setStructure(data)
    } catch (e) {
      if (seq === structReqRef.current) {
        message.error((e as Error).message)
      }
    } finally {
      if (seq === structReqRef.current) {
        setLoadingStruct(false)
      }
    }
  }

  const loadTypedBlocks = async (paperId: number, blockType: 'table' | 'formula' | 'figure', append = false) => {
    const existing = typedBlocks[blockType]
    if (existing?.loading) return
    const offset = append ? existing?.items.length || 0 : 0
    setTypedBlocks((prev) => ({
      ...prev,
      [blockType]: {
        items: append ? prev[blockType]?.items || [] : [],
        hasMore: prev[blockType]?.hasMore || false,
        loading: true,
        loaded: Boolean(prev[blockType]?.loaded),
      },
    }))
    try {
      const res = await api<StructureRes>(
        `/papers/${paperId}/structure?block_type=${blockType}&limit=60&offset=${offset}`,
      )
      setTypedBlocks((prev) => {
        const merged = append ? [...(prev[blockType]?.items || []), ...res.blocks] : res.blocks
        return {
          ...prev,
          [blockType]: {
            items: merged,
            hasMore: Boolean(res.has_more),
            loading: false,
            loaded: true,
          },
        }
      })
    } catch (e) {
      message.error((e as Error).message)
      setTypedBlocks((prev) => ({
        ...prev,
        [blockType]: {
          items: prev[blockType]?.items || [],
          hasMore: false,
          loading: false,
          loaded: true,
        },
      }))
    }
  }

  const handleDetailTabChange = (key: string) => {
    setDetailTab(key)
    if (!structure) return
    const mapKey: Record<string, 'table' | 'formula' | 'figure'> = {
      tables: 'table',
      formulas: 'formula',
      figures: 'figure',
    }
    const btype = mapKey[key]
    if (!btype) return
    const totalCount = structure.block_counts?.[btype] ?? 0
    const initialOfType = structure.blocks.filter((b) => b.type === btype)
    if (totalCount > initialOfType.length && !typedBlocks[btype]?.loaded) {
      void loadTypedBlocks(structure.paper.id, btype, false)
    }
  }

  // 删除、重解析与批量动作
  const handleDelete = (paper: Paper) => {
    Modal.confirm({
      title: '确认删除该文献？',
      icon: <ExclamationCircleOutlined />,
      content: `将永久删除「${formatPaperTitle(paper.title || paper.filename)}」及其 PDF、解析结构与向量索引。`,
      okText: '确认删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await api(`/papers/${paper.id}`, { method: 'DELETE' })
          setSelectedIds((prev) => prev.filter((id) => id !== paper.id))
          if (detailPaperId === paper.id) setDetailPaperId(null)
          message.success('已删除该文献')
          void onRefresh()
        } catch (e) {
          message.error((e as Error).message)
        }
      },
    })
  }

  const handleReparse = async (paperId: number) => {
    try {
      await api(`/papers/${paperId}/reparse`, { method: 'POST' })
      message.info('已重新排队解析任务')
      void onRefresh()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const runBatchTags = async () => {
    if (!batchTagInput.length || !selectedIds.length) return
    setBatchBusy(true)
    try {
      await api('/papers/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: batchTagMode,
          paper_ids: selectedIds,
          tags: batchTagInput,
        }),
      })
      message.success(
        batchTagMode === 'add_tags'
          ? `已为 ${selectedIds.length} 篇文献批量添加标签`
          : `已从 ${selectedIds.length} 篇文献批量移除所选标签`,
      )
      setBatchTagOpen(false)
      setBatchTagInput([])
      void onRefresh()
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setBatchBusy(false)
    }
  }

  const runBatchStatus = async (action: 'set_read_status' | 'set_starred' | 'reparse', extra?: { read_status?: ReadStatus; starred?: boolean }) => {
    if (!selectedIds.length) return
    setBatchBusy(true)
    try {
      const res = await api<{ affected: number }>('/papers/batch', {
        method: 'POST',
        body: JSON.stringify({ action, paper_ids: selectedIds, ...extra }),
      })
      const label =
        action === 'reparse'
          ? `已为 ${res.affected} 篇文献提交重新解析`
          : action === 'set_starred'
            ? extra?.starred
              ? `已星标 ${res.affected} 篇文献`
              : `已取消 ${res.affected} 篇文献星标`
            : `已将 ${res.affected} 篇文献标记为「${READ_STATUS_META[extra?.read_status || 'unread'].label}」`
      message.success(label)
      void onRefresh()
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setBatchBusy(false)
    }
  }

  const handleBatchDelete = () => {
    if (!selectedIds.length) return
    Modal.confirm({
      title: `确认批量删除已选的 ${selectedIds.length} 篇文献？`,
      icon: <ExclamationCircleOutlined />,
      content: '删除后不可恢复，将同步清理 PDF 原文件、解析结构与向量索引。',
      okText: '确认批量删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setBatchBusy(true)
        try {
          const res = await api<{ affected: number }>('/papers/batch', {
            method: 'POST',
            body: JSON.stringify({ action: 'delete', paper_ids: selectedIds }),
          })
          setSelectedIds([])
          message.success(`已批量删除 ${res.affected} 篇文献`)
          void onRefresh()
        } catch (e) {
          message.error((e as Error).message)
        } finally {
          setBatchBusy(false)
        }
      },
    })
  }

  const runCompareMatrix = async (dimsOverride?: string[]) => {
    const targetIds = selectedReadyIds.slice(0, 8)
    if (targetIds.length < 2) {
      message.warning('请勾选至少 2 篇已就绪文献以生成对比矩阵')
      return
    }
    setMatrixOpen(true)
    setMatrixLoading(true)
    try {
      const res = await api<CompareMatrixRes>('/papers/compare-matrix', {
        method: 'POST',
        body: JSON.stringify({
          paper_ids: targetIds,
          dimensions: dimsOverride || matrixDims,
        }),
      })
      setMatrixRes(res)
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setMatrixLoading(false)
    }
  }

  const exportBibtexFile = (ids?: number[]) => {
    const base = ids?.length ? papers.filter((p) => ids.includes(p.id)) : filteredAndSorted
    const target = base.filter((p) => p.status === 'ready')
    if (!target.length) {
      message.info('当前范围内暂无已就绪文献可导出')
      return
    }
    const skipped = base.length - target.length
    const content = target.map(paperToBibtex).join('\n\n')
    const blob = new Blob([content], { type: 'application/x-bibtex;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `scholar_library_${target.length}papers.bib`
    a.click()
    URL.revokeObjectURL(url)
    message.success(
      skipped > 0
        ? `已导出 ${target.length} 篇已就绪文献的 BibTeX（已自动跳过 ${skipped} 篇未就绪/待去重条目）`
        : `已导出 ${target.length} 篇文献的 BibTeX 文件`,
    )
  }

  const buildTreeData = (secs: SectionItem[]) => {
    type Node = { key: number; title: string; children: Node[] }
    const map = new Map<number, Node>()
    const roots: Node[] = []
    for (const s of secs) {
      map.set(s.id, { key: s.id, title: `${s.title}  (p.${s.page})`, children: [] })
    }
    for (const s of secs) {
      const node = map.get(s.id)!
      if (s.parent_id && map.has(s.parent_id)) {
        map.get(s.parent_id)!.children.push(node)
      } else {
        roots.push(node)
      }
    }
    return roots
  }

  // 详情抽屉各类型块：优先使用按类型懒加载的全量结果，否则回退初次加载结果
  const rawTableBlocks = typedBlocks.table?.loaded
    ? typedBlocks.table.items
    : structure?.blocks.filter((b) => b.type === 'table') || []

  const rawFormulaBlocks = useMemo(
    () =>
      typedBlocks.formula?.loaded
        ? typedBlocks.formula.items
        : structure?.blocks.filter((b) => b.type === 'formula') || [],
    [typedBlocks.formula, structure],
  )

  const formulaBlocks = useMemo(() => {
    const seen = new Set<string>()
    return rawFormulaBlocks.filter((b) => {
      const key = `${b.page}:${(b.latex || b.content || '').replace(/\s+/g, '')}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [rawFormulaBlocks])

  const rawFigureBlocks = typedBlocks.figure?.loaded
    ? typedBlocks.figure.items
    : structure?.blocks.filter((b) => b.type === 'figure') || []

  const totalTableCount = structure?.block_counts?.table ?? rawTableBlocks.length
  const totalFormulaCount = structure?.block_counts?.formula ?? formulaBlocks.length
  const totalFigureCount = structure?.block_counts?.figure ?? rawFigureBlocks.length

  const buildRowMoreMenu = (p: Paper): MenuProps['items'] => [
    {
      key: 'edit',
      icon: <FileEdit size={13} />,
      label: '编辑元数据与笔记',
      onClick: () => openEditMeta(p),
    },
    {
      key: 'enrich',
      icon: <Sparkles size={13} />,
      label: enrichingId === p.id ? '正在联网补全…' : '联网自动补全元数据',
      disabled: enrichingId === p.id,
      onClick: () => void handleEnrichMetadata(p),
    },
    { type: 'divider' },
    {
      key: 'cite-bib',
      icon: <Copy size={13} />,
      label: '复制 BibTeX 引用',
      onClick: () => copyText(paperToBibtex(p), '已复制 BibTeX 引用'),
    },
    {
      key: 'cite-gbt',
      icon: <Copy size={13} />,
      label: '复制 GB/T 7714 引用',
      onClick: () => copyText(paperToGBT7714(p), '已复制 GB/T 7714 国标引用'),
    },
    {
      key: 'cite-apa',
      icon: <Copy size={13} />,
      label: '复制 APA 引用',
      onClick: () => copyText(paperToAPA(p), '已复制 APA 引用'),
    },
    { type: 'divider' },
    ...(onLocateInGraph && p.status === 'ready'
      ? [
          {
            key: 'graph',
            icon: <GitFork size={13} />,
            label: '在引用图谱中定位',
            onClick: () => onLocateInGraph(p.id),
          },
        ]
      : []),
    ...(onOpenReferences && p.status === 'ready'
      ? [
          {
            key: 'refs-mine',
            icon: <Sparkles size={13} />,
            label: 'AI 筛选核心参考文献',
            onClick: () => onOpenReferences(p.id),
          },
        ]
      : []),
    {
      key: 'open-pdf',
      icon: <ExternalLink size={13} />,
      label: '新标签打开原 PDF',
      onClick: () => window.open(withAuthToken(`/api/papers/${p.id}/file`), '_blank', 'noopener'),
    },
    {
      key: 'reparse',
      icon: <RefreshCw size={13} />,
      label: '重新解析全文',
      disabled: p.status === 'parsing' || p.status === 'indexing',
      onClick: () => void handleReparse(p.id),
    },
    { type: 'divider' },
    {
      key: 'delete',
      icon: <Trash2 size={13} />,
      label: '删除文献',
      danger: true,
      onClick: () => handleDelete(p),
    },
  ]

  const filterChips: Array<{ key: FilterKind; label: string; count: number; warn?: boolean }> = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'paper', label: '论文', count: counts.paper },
    { key: 'book', label: '教材/书籍', count: counts.book },
    { key: 'scan', label: '扫描件', count: counts.scan },
    { key: 'starred', label: '★ 星标', count: counts.starred },
    ...(counts.failed > 0 ? [{ key: 'failed' as FilterKind, label: '解析失败', count: counts.failed, warn: true }] : []),
    ...(counts.dup > 0 ? [{ key: 'dup' as FilterKind, label: '待去重', count: counts.dup, warn: true }] : []),
  ]

  const visibleTags = showAllTags ? tagCounts : tagCounts.slice(0, 10)

  const renderStatusAndActions = (p: Paper) => {
    const isReady = p.status === 'ready'
    const isDup = p.status === 'duplicate_pending'
    const isFailed = p.status === 'failed'
    const isBusy = p.status === 'uploaded' || p.status === 'parsing' || p.status === 'indexing'
    const rStatus = getReadStatus(p)
    const rMeta = READ_STATUS_META[rStatus]

    return (
      <div className="sa-lib-row-actions">
        {isReady && (
          <Tooltip title="点击切换阅读进度（未读 → 在读 → 已读）">
            <button
              type="button"
              className={`sa-read-pill ${rMeta.cls}`}
              onClick={() => void handleCycleReadStatus(p)}
            >
              {rStatus === 'done' && <CheckCircle2 size={11} />}
              {rMeta.label}
            </button>
          </Tooltip>
        )}
        {isDup && (
          <button
            type="button"
            className="sa-row-btn is-danger"
            onClick={() => setDupPaper(p)}
          >
            比对并决策
          </button>
        )}
        {isFailed && (
          <Tooltip title={p.status_msg || '解析失败'}>
            <Space size={4}>
              <Badge status="error" text="解析失败" />
              <button type="button" className="sa-row-btn" onClick={() => void handleReparse(p.id)}>
                重试
              </button>
            </Space>
          </Tooltip>
        )}
        {isBusy && (
          <div style={{ width: 112 }}>
            <Progress percent={Math.round(p.progress || 5)} size="small" />
            <div className="truncate" style={{ fontSize: 11, color: '#64748b' }}>
              {p.status_msg || '解析中'}
            </div>
          </div>
        )}

        {!isDup && (
          <>
            <button
              type="button"
              className="sa-row-btn is-primary"
              disabled={!isReady}
              title="打开论文精读与双语对照"
              onClick={() => onOpenReader(p.id, 1)}
            >
              <BookOpen size={13} />
              <span>精读</span>
            </button>
            <button
              type="button"
              className="sa-row-btn"
              disabled={!isReady}
              title="查看目录树、公式、表格与引文结构"
              onClick={() => void openStructure(p.id)}
            >
              <Eye size={13} />
              <span>详情</span>
            </button>
            {onAskPaper && (
              <button
                type="button"
                className="sa-row-btn"
                aria-label="向这篇文献发起问答"
                title="向这篇文献发起溯源问答"
                disabled={!isReady}
                onClick={() => onAskPaper(p.id)}
              >
                <MessageSquareText size={13} />
                <span>问答</span>
              </button>
            )}
          </>
        )}

        <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: buildRowMoreMenu(p) }}>
          <button
            type="button"
            className="sa-row-btn"
            aria-label="更多操作"
            title="更多操作（编辑元数据 / 联网补全 / 复制引用 / 图谱定位 / 删除）"
            style={{ padding: '0 8px' }}
          >
            <MoreHorizontal size={14} />
          </button>
        </Dropdown>
      </div>
    )
  }

  const renderPaperMetaBlock = (p: Paper, showAbstract = false) => {
    const authorsBrief = formatAuthorsBrief(p.authors)
    const isReady = p.status === 'ready'
    const isDup = p.status === 'duplicate_pending'
    const statsTip = p.stats?.sections
      ? `${p.stats.sections} 章节 · ${p.stats.tables || 0} 表格 · ${p.stats.formulas || 0} 公式 · ${p.stats.references || 0} 参考文献`
      : ''

    return (
      <div className="sa-lib-row-main">
        {/* 标题行 + 关键身份徽章 */}
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 7px', lineHeight: 1.45 }}>
          <span
            className="sa-title-link"
            style={{ cursor: isReady ? 'pointer' : 'default' }}
            onClick={() => {
              if (isReady) onOpenReader(p.id, 1)
              else if (isDup) setDupPaper(p)
            }}
            title={p.title || p.filename}
          >
            {formatPaperTitle(p.title || p.filename)}
          </span>
          {isDup && p.duplicate && (
            <span className="sa-pill warn" style={{ fontSize: 11, padding: '0 8px' }}>
              疑似重复 · 对应《{formatPaperTitle(p.duplicate.existing_title || p.duplicate.existing_filename).slice(0, 28)}》
            </span>
          )}
          {p.venue && (
            <span className="sa-pill primary" style={{ fontSize: 11, padding: '0 8px' }}>
              {p.venue}
            </span>
          )}
          {p.doc_type === 'book' && (
            <span className="sa-pill violet" style={{ fontSize: 11, padding: '0 8px' }}>
              长篇教材
            </span>
          )}
          {!p.has_text_layer && (
            <span className="sa-pill warn" style={{ fontSize: 11, padding: '0 8px' }}>
              扫描件 OCR
            </span>
          )}
          {(p.translated_count || 0) > 0 && (
            <span className="sa-pill accent" style={{ fontSize: 11, padding: '0 8px' }}>
              已译
            </span>
          )}
        </div>

        {/* 作者 + 年份 + 页数 + arXiv / GitHub 次级学术元数据 */}
        <div
          style={{
            fontSize: 12.2,
            color: '#64748b',
            marginTop: 4,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '3px 10px',
          }}
        >
          {authorsBrief && (
            <span style={{ color: '#475569', fontWeight: 500 }} title={extractAuthorNames(p.authors).join(', ')}>
              {authorsBrief}
            </span>
          )}
          {p.year && <span style={{ fontVariantNumeric: 'tabular-nums' }}>{p.year}</span>}
          <Tooltip title={statsTip || p.filename}>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              {p.page_count} 页
              {Number(p.stats?.references || 0) > 0 ? ` · ${p.stats.references} 引文` : ''}
            </span>
          </Tooltip>
          {p.arxiv_id && (
            <span style={{ color: '#2563eb', fontSize: 11.5, fontFamily: 'ui-monospace, Consolas, monospace' }}>
              arXiv:{p.arxiv_id}
              {p.version}
            </span>
          )}
          {p.github_url && (
            <a
              href={p.github_url}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                color: '#0f766e',
                fontSize: 11.5,
                textDecoration: 'none',
                fontWeight: 500,
              }}
              title={p.github_url}
            >
              <Github size={12} />
              <span>开源代码</span>
            </a>
          )}
          {typeof p.stats?.repro_score === 'number' && (
            <Tooltip title="点击「详情」查看 GitHub 代码可复现性四维评估报告">
              <span
                className={`sa-pill ${Number(p.stats.repro_score) >= 72 ? 'accent' : Number(p.stats.repro_score) >= 55 ? 'primary' : 'warn'}`}
                style={{ fontSize: 10.5, padding: '0 6px', fontVariantNumeric: 'tabular-nums' }}
              >
                <ShieldCheck size={10} /> 复现 {Number(p.stats.repro_score)}分
                {p.stats.repro_grade ? ` (${String(p.stats.repro_grade)})` : ''}
              </span>
            </Tooltip>
          )}
        </div>

        {/* 卡片视图显示 2 行摘要预览 */}
        {showAbstract && p.abstract && (
          <div
            style={{
              marginTop: 7,
              fontSize: 12.2,
              lineHeight: 1.6,
              color: '#475569',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {p.abstract}
          </div>
        )}

        {/* 所属研究专题、标签与个人阅读笔记预览 */}
        {((p.collection_ids && p.collection_ids.length > 0) || (p.tags && p.tags.length > 0) || p.note) && (
          <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {(p.collection_ids || [])
              .map((cid) => collectionMap.get(cid))
              .filter((c): c is CollectionItem => Boolean(c))
              .slice(0, 3)
              .map((c) => (
                <button
                  key={`col-${c.id}`}
                  type="button"
                  className="sa-col-chip"
                  title={`点击切换至研究专题「${c.name}」`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelectCollection?.(c.id)
                  }}
                >
                  <span className="sa-ws-dot" style={{ background: c.color, width: 6, height: 6 }} />
                  <span>{c.name}</span>
                </button>
              ))}
            {(p.tags || []).map((t) => (
              <button
                key={t}
                type="button"
                className={`sa-pill ${activeTag === t ? 'primary' : 'accent'}`}
                title={`点击按标签 #${t} 筛选`}
                style={{ fontSize: 11, padding: '0 8px', cursor: 'pointer', lineHeight: '19px' }}
                onClick={(e) => {
                  e.stopPropagation()
                  setActiveTag((cur) => (cur === t ? '' : t))
                }}
              >
                # {t}
              </button>
            ))}
            {p.note && (
              <span
                onClick={() => openEditMeta(p)}
                style={{
                  fontSize: 11.5,
                  color: '#64748b',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  maxWidth: 340,
                  overflow: 'hidden',
                  cursor: 'pointer',
                }}
                title={`点击编辑笔记：${p.note}`}
              >
                <StickyNote size={11} style={{ flexShrink: 0, color: '#d97706' }} />
                <span className="truncate">{p.note.replace(/\s+/g, ' ')}</span>
              </span>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          dragDepthRef.current += 1
          setDragActive(true)
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
        }
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setDragActive(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragDepthRef.current = 0
        setDragActive(false)
        const dropped = Array.from(e.dataTransfer.files || [])
        if (dropped.length) void handleUpload(dropped)
      }}
    >
      {/* 全页拖拽上传浮层 */}
      {dragActive && (
        <div className="sa-drop-overlay">
          <CloudUpload size={42} color="#2563eb" />
          <div style={{ fontSize: 17, fontWeight: 600, color: '#1e3a8a' }}>松开鼠标即可上传 PDF 到文献库</div>
          <div style={{ fontSize: 13, color: '#3b82f6' }}>支持批量导入（最多 20 篇 · 单篇 ≤ 100 MB），自动语义查重与建索</div>
        </div>
      )}

      {/* 隐藏的原生文件选择器（零 AntD Dragger 多文件回调竞态） */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const picked = Array.from(e.target.files || [])
          if (picked.length) void handleUpload(picked)
        }}
      />

      {/* 紧凑呼吸感顶部工作条（释放 75% 首屏空间给真实文献列表） */}
      <div className="sa-lib-top-strip">
        <img src="/art/library-banner.jpg" alt="" className="sa-lib-top-strip-bg" />
        <div style={{ position: 'relative', zIndex: 2, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 16.5, fontWeight: 700, color: '#16181d', letterSpacing: -0.2 }}>
              个人学术文献库
            </span>
            <span className="sa-pill primary">
              {papersLoaded ? `已就绪 ${counts.ready} 篇` : '加载中…'}
            </span>
            {counts.starred > 0 && <span className="sa-pill warn">★ 星标 {counts.starred}</span>}
            {counts.translated > 0 && <span className="sa-pill accent">已译 {counts.translated}</span>}
            {counts.book > 0 && <span className="sa-pill violet">含 {counts.book} 部教材</span>}
          </div>
          <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 4 }}>
            支持全页拖拽本地 PDF 批量入库、自动语义查重与 OCR 解析，或直接从全网学术搜索一键导入。
          </div>
        </div>

        <div className="sa-lib-upload-inline">
          <div
            role="button"
            tabIndex={0}
            className="sa-lib-drop-pill"
            onClick={() => !uploading && fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                if (!uploading) fileInputRef.current?.click()
              }
            }}
          >
            <span
              style={{
                width: 28,
                height: 28,
                borderRadius: 999,
                background: 'linear-gradient(135deg, #dbeafe 0%, #e0f2fe 100%)',
                color: '#2563eb',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <CloudUpload size={15} />
            </span>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: '#1e293b' }}>
              {uploading ? '正在上传与查重…' : '上传 / 拖拽 PDF'}
            </span>
          </div>

          {onNavigate && (
            <Button
              type="primary"
              icon={<Globe size={14} />}
              onClick={() => onNavigate('search')}
            >
              在线找论文入库
            </Button>
          )}
        </div>
      </div>

      {/* 后端加载异常提醒（避免静默伪装为空库） */}
      {papersError && (
        <Alert
          type="error"
          showIcon
          style={{ borderRadius: 14 }}
          message={`文献库加载失败：${papersError}`}
          action={
            <Button size="small" onClick={() => void onRefresh()}>
              重试加载
            </Button>
          }
        />
      )}

      {/* 语义去重待审提示横幅 */}
      {pendingDups.length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ borderRadius: 14 }}
          message={`有 ${pendingDups.length} 篇上传文献与库内现有文献高度重合（如《${formatPaperTitle(
            pendingDups[0].duplicate?.existing_title || pendingDups[0].title,
          )}》）`}
          action={
            <Button size="small" type="primary" onClick={() => setDupPaper(pendingDups[0])}>
              立即比对并决策
            </Button>
          }
        />
      )}

      {/* 文献列表主面板 */}
      <Card className="sa-panel" styles={{ body: { padding: 0 } }}>
        {/* 顶层筛选、排序、检索与导出工具栏 */}
        <div
          style={{
            padding: '12px 16px',
            borderBottom: '1px solid rgba(226, 232, 240, 0.8)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {/* 第一行：类型胶囊 + 进度筛选 + 排序 + 视图切换 */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              {filterChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className={`sa-filter-btn ${filterKind === chip.key ? 'is-active' : ''}`}
                  style={{ padding: '2px 11px', fontSize: 12 }}
                  onClick={() => setFilterKind(chip.key)}
                >
                  {chip.warn && <span className="sa-pill-dot" style={{ background: '#d97706' }} />}
                  <span>{chip.label}</span>
                  <span style={{ opacity: 0.72, fontVariantNumeric: 'tabular-nums' }}>{chip.count}</span>
                </button>
              ))}
            </div>

            <Space size={8} wrap>
              <Select
                size="small"
                value={readFilter}
                onChange={setReadFilter}
                style={{ width: 104 }}
                options={[
                  { value: 'all', label: '全部进度' },
                  { value: 'unread', label: '仅看未读' },
                  { value: 'reading', label: '仅看在读' },
                  { value: 'done', label: '仅看已读' },
                ]}
              />
              <Select
                size="small"
                value={sortKey}
                onChange={setSortKey}
                style={{ width: 132 }}
                options={[
                  { value: 'newest', label: '按最近入库' },
                  { value: 'year_desc', label: '年份：新 → 旧' },
                  { value: 'year_asc', label: '年份：旧 → 新' },
                  { value: 'title_asc', label: '标题：A → Z' },
                  { value: 'pages_desc', label: '页数：多 → 少' },
                  { value: 'starred', label: '星标优先' },
                ]}
              />
              <Segmented
                size="small"
                value={viewMode}
                onChange={(v) => setViewMode(v as ViewMode)}
                options={[
                  { value: 'list', icon: <ListIcon size={13} />, label: '列表' },
                  { value: 'card', icon: <LayoutGrid size={13} />, label: '卡片' },
                ]}
              />
            </Space>
          </div>

          {/* 第二行：全字段搜索 + 导出 + 刷新 */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Input
              prefix={<Search size={14} style={{ color: '#94a3b8' }} />}
              placeholder="搜索标题 / 作者 / 会议 / 年份 / 标签 / 笔记 / 摘要 / arXiv / DOI"
              allowClear
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              style={{ flex: '1 1 300px', maxWidth: 460 }}
            />
            <Space size={8} wrap>
              {(searchInput || filterKind !== 'all' || readFilter !== 'all' || activeTag) && (
                <Button
                  size="small"
                  type="text"
                  onClick={() => {
                    setSearchInput('')
                    setSearch('')
                    setFilterKind('all')
                    setReadFilter('all')
                    setActiveTag('')
                  }}
                >
                  重置筛选
                </Button>
              )}
              <Tooltip title="导出当前筛选结果中已就绪文献的 BibTeX (.bib)">
                <Button size="small" icon={<Download size={13} />} onClick={() => exportBibtexFile()}>
                  导出 BibTeX
                </Button>
              </Tooltip>
              <Tooltip title="刷新文献库">
                <Button size="small" icon={<RefreshCw size={13} />} onClick={() => void onRefresh()} />
              </Tooltip>
            </Space>
          </div>
        </div>

        {/* 主题 #标签 快捷筛选条 */}
        {tagCounts.length > 0 && (
          <div
            style={{
              padding: '7px 16px',
              borderBottom: '1px solid #f1f5f9',
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 6,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12, marginRight: 2 }}>
              标签：
            </Text>
            {activeTag && (
              <button
                type="button"
                className="sa-filter-btn"
                style={{ padding: '1px 9px', fontSize: 11.5 }}
                onClick={() => setActiveTag('')}
              >
                全部标签
              </button>
            )}
            {visibleTags.map(([tag, cnt]) => (
              <button
                key={tag}
                type="button"
                className={`sa-filter-btn ${activeTag === tag ? 'is-active' : ''}`}
                style={{ padding: '1px 9px', fontSize: 11.5 }}
                onClick={() => setActiveTag((cur) => (cur === tag ? '' : tag))}
              >
                <span># {tag}</span>
                <span style={{ opacity: 0.7 }}>{cnt}</span>
              </button>
            ))}
            {tagCounts.length > 10 && (
              <Button size="small" type="link" style={{ fontSize: 11.5, padding: '0 4px' }} onClick={() => setShowAllTags((v) => !v)}>
                {showAllTags ? '收起' : `展开全部 (${tagCounts.length})`}
              </Button>
            )}
          </div>
        )}

        {/* 多选批量科研工作流浮动条 */}
        {selectedIds.length > 0 && (
          <div style={{ padding: '10px 16px 2px' }}>
            <div className="sa-batch-bar">
              <Space size={6} wrap>
                <span className="sa-pill primary" style={{ fontWeight: 600 }}>
                  已选 {selectedIds.length} 篇{selectedReadyIds.length < selectedIds.length ? `（${selectedReadyIds.length} 篇已就绪）` : ''}
                </span>
                <Tooltip title={selectedReadyIds.length < 2 ? '需要至少勾选 2 篇「已就绪」文献' : '对已选文献生成多维横向对比矩阵'}>
                  <span>
                    <Button
                      size="small"
                      type="primary"
                      icon={<Columns3 size={13} />}
                      disabled={selectedReadyIds.length < 2}
                      onClick={() => void runCompareMatrix()}
                    >
                      生成对比矩阵
                    </Button>
                  </span>
                </Tooltip>
                {onAskPapers && (
                  <Tooltip title={selectedReadyIds.length < 1 ? '需要至少勾选 1 篇「已就绪」文献' : '基于已选文献发起多篇联合问答'}>
                    <span>
                      <Button
                        size="small"
                        icon={<MessageSquareText size={13} />}
                        disabled={selectedReadyIds.length < 1}
                        onClick={() => onAskPapers(selectedReadyIds)}
                      >
                        多篇问答
                      </Button>
                    </span>
                  </Tooltip>
                )}
                {onBuildGraphPapers && (
                  <Tooltip title={selectedReadyIds.length < 2 ? '需要至少勾选 2 篇「已就绪」文献' : '自动为已选文献构建局部引用图谱'}>
                    <span>
                      <Button
                        size="small"
                        icon={<GitFork size={13} />}
                        disabled={selectedReadyIds.length < 2}
                        onClick={() => onBuildGraphPapers(selectedReadyIds)}
                      >
                        构建图谱
                      </Button>
                    </span>
                  </Tooltip>
                )}
                {onSendToOutline && (
                  <Tooltip title={selectedReadyIds.length < 1 ? '需要至少勾选 1 篇「已就绪」文献' : '将已选文献带入「论文大纲」作为优先引用池'}>
                    <span>
                      <Button
                        size="small"
                        icon={<Sparkles size={13} />}
                        disabled={selectedReadyIds.length < 1}
                        onClick={() => onSendToOutline('', selectedReadyIds)}
                      >
                        写大纲
                      </Button>
                    </span>
                  </Tooltip>
                )}
                <Button
                  size="small"
                  icon={<TagIcon size={13} />}
                  onClick={() => {
                    setBatchTagMode('add_tags')
                    setBatchTagOpen(true)
                  }}
                >
                  批量标签
                </Button>
                {collections.length > 0 && (
                  <Dropdown
                    trigger={['click']}
                    menu={{
                      items: collections
                        .filter((c) => !c.archived)
                        .map((c) => ({
                          key: String(c.id),
                          label: (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <span className="sa-ws-dot" style={{ background: c.color }} />
                              {c.name}
                            </span>
                          ),
                          onClick: () => void runBatchCollection('add_to_collection', c.id, c.name),
                        })),
                    }}
                  >
                    <Button size="small" icon={<FolderInput size={13} />} loading={batchBusy}>
                      归入专题 ▾
                    </Button>
                  </Dropdown>
                )}
                {activeCollection && (
                  <Tooltip title="仅从当前专题移除关联，绝不会删除原 PDF 与笔记">
                    <Button
                      size="small"
                      icon={<FolderMinus size={13} />}
                      loading={batchBusy}
                      onClick={() =>
                        void runBatchCollection('remove_from_collection', activeCollection.id, activeCollection.name)
                      }
                    >
                      移出本专题
                    </Button>
                  </Tooltip>
                )}
                <Dropdown
                  trigger={['click']}
                  menu={{
                    items: [
                      { key: 'unread', label: '标记为未读', onClick: () => void runBatchStatus('set_read_status', { read_status: 'unread' }) },
                      { key: 'reading', label: '标记为在读', onClick: () => void runBatchStatus('set_read_status', { read_status: 'reading' }) },
                      { key: 'done', label: '标记为已读', onClick: () => void runBatchStatus('set_read_status', { read_status: 'done' }) },
                      { type: 'divider' },
                      { key: 'star', label: '批量加星标 ★', onClick: () => void runBatchStatus('set_starred', { starred: true }) },
                      { key: 'unstar', label: '批量取消星标', onClick: () => void runBatchStatus('set_starred', { starred: false }) },
                      { type: 'divider' },
                      { key: 'reparse', label: '批量重新解析', onClick: () => void runBatchStatus('reparse') },
                    ],
                  }}
                >
                  <Button size="small" loading={batchBusy}>
                    状态/星标 ▾
                  </Button>
                </Dropdown>
                <Button size="small" icon={<Download size={13} />} onClick={() => exportBibtexFile(selectedReadyIds)}>
                  导出 BibTeX
                </Button>
                <Button size="small" danger icon={<Trash2 size={13} />} onClick={handleBatchDelete}>
                  批量删除
                </Button>
              </Space>
              <Button size="small" type="text" onClick={() => setSelectedIds([])}>
                清空勾选
              </Button>
            </div>
          </div>
        )}

        {/* 主体区域：加载态 / 空态 / 零溢出列表视图 / 摘要卡片视图 */}
        {!papersLoaded ? (
          <div style={{ padding: 56, textAlign: 'center' }}>
            <Spin tip="正在加载文献库…" />
          </div>
        ) : filteredAndSorted.length === 0 ? (
          <div style={{ padding: '44px 16px' }}>
            <Empty
              description={
                search || filterKind !== 'all' || readFilter !== 'all' || activeTag
                  ? '没有符合当前筛选条件的文献'
                  : activeCollection
                    ? `专题「${activeCollection.name}」暂时为空，可上传 PDF（自动归入）或从全库挑选文献挂入`
                    : '文献库为空，拖拽 PDF 到此处或点击「在线找论文入库」即可开始'
              }
            >
              {(search || filterKind !== 'all' || readFilter !== 'all' || activeTag) ? (
                <Button
                  size="small"
                  onClick={() => {
                    setSearchInput('')
                    setSearch('')
                    setFilterKind('all')
                    setReadFilter('all')
                    setActiveTag('')
                  }}
                >
                  清空全部筛选
                </Button>
              ) : activeCollection && (allPapers || []).length > 0 ? (
                <Space size={8}>
                  <Button
                    size="small"
                    type="primary"
                    icon={<FolderInput size={13} />}
                    onClick={() => {
                      setPickIntoColPids([])
                      setPickIntoColOpen(true)
                    }}
                  >
                    从全库挑选文献归入
                  </Button>
                  {onSelectCollection && (
                    <Button size="small" onClick={() => onSelectCollection(null)}>
                      查看全部文献
                    </Button>
                  )}
                </Space>
              ) : null}
            </Empty>
          </div>
        ) : (
          <>
            {/* 全选表头 */}
            <div className="sa-lib-list-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Checkbox
                  checked={allPageSelected}
                  indeterminate={somePageSelected}
                  onChange={(e) => toggleSelectPage(e.target.checked)}
                />
                <span>
                  文献标题与学术元数据（显示 {(currentPage - 1) * pageSize + 1}–
                  {Math.min(currentPage * pageSize, filteredAndSorted.length)} / 共 {filteredAndSorted.length} 篇）
                </span>
              </div>
              <span>进度与快捷操作</span>
            </div>

            {viewMode === 'list' ? (
              <div>
                {pagedPapers.map((p) => {
                  const selected = selectedIds.includes(p.id)
                  const starred = getStarred(p)
                  const isDup = p.status === 'duplicate_pending'
                  return (
                    <div
                      key={p.id}
                      data-paper-id={p.id}
                      className={`sa-lib-row ${selected ? 'is-selected' : ''} ${isDup ? 'is-dup' : ''}`}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingTop: 2, flexShrink: 0 }}>
                        <Checkbox checked={selected} onChange={() => toggleSelectOne(p.id)} />
                        <button
                          type="button"
                          className={`sa-star-btn ${starred ? 'is-starred' : ''}`}
                          aria-label={starred ? '取消星标' : '加星标'}
                          title={starred ? '取消星标' : '设为星标文献'}
                          onClick={() => void handleToggleStar(p)}
                        >
                          <Star size={14} fill={starred ? '#f59e0b' : 'none'} />
                        </button>
                      </div>
                      {renderPaperMetaBlock(p, false)}
                      {renderStatusAndActions(p)}
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="sa-lib-card-grid">
                {pagedPapers.map((p) => {
                  const selected = selectedIds.includes(p.id)
                  const starred = getStarred(p)
                  return (
                    <div
                      key={p.id}
                      data-paper-id={p.id}
                      className={`sa-lib-card ${selected ? 'is-selected' : ''}`}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, paddingTop: 2 }}>
                          <Checkbox checked={selected} onChange={() => toggleSelectOne(p.id)} />
                          <button
                            type="button"
                            className={`sa-star-btn ${starred ? 'is-starred' : ''}`}
                            aria-label={starred ? '取消星标' : '加星标'}
                            onClick={() => void handleToggleStar(p)}
                          >
                            <Star size={14} fill={starred ? '#f59e0b' : 'none'} />
                          </button>
                        </div>
                        {renderPaperMetaBlock(p, true)}
                      </div>
                      <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: 8 }}>
                        {renderStatusAndActions(p)}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            {/* 底部分页条（支持 12 / 24 / 50 条每页切换） */}
            <div
              style={{
                padding: '12px 16px',
                borderTop: '1px solid #f1f5f9',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <Text type="secondary" style={{ fontSize: 12.5 }}>
                共 {filteredAndSorted.length} 篇匹配文献（库内总计 {papers.length} 篇）
              </Text>
              <Pagination
                size="small"
                current={currentPage}
                pageSize={pageSize}
                total={filteredAndSorted.length}
                showSizeChanger
                pageSizeOptions={['12', '24', '50']}
                onChange={(pg, ps) => {
                  setCurrentPage(pg)
                  if (ps !== pageSize) setPageSize(ps)
                }}
              />
            </div>
          </>
        )}
      </Card>

      {/* 批量添加/移除标签弹窗 */}
      <Modal
        open={pickIntoColOpen}
        title={activeCollection ? `从全库挑选文献归入「${activeCollection.name}」` : '挑选文献'}
        onCancel={() => setPickIntoColOpen(false)}
        onOk={() => void handleConfirmPickIntoCol()}
        confirmLoading={pickIntoColBusy}
        okText="确认归入"
        cancelText="取消"
        width={520}
      >
        <Select
          mode="multiple"
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ width: '100%' }}
          placeholder="搜索并勾选要归入本专题的已有论文（不会复制文件）"
          value={pickIntoColPids}
          onChange={setPickIntoColPids}
          options={(allPapers || [])
            .filter((p) => !(activeCollection?.paper_ids || []).includes(p.id))
            .map((p) => ({
              value: p.id,
              label: `${p.year ? `[${p.year}] ` : ''}${formatPaperTitle(p.title || p.filename)}`,
            }))}
        />
      </Modal>

      <Modal
        open={batchTagOpen}
        title={`批量管理标签（已选 ${selectedIds.length} 篇）`}
        onCancel={() => setBatchTagOpen(false)}
        onOk={() => void runBatchTags()}
        confirmLoading={batchBusy}
        okText={batchTagMode === 'add_tags' ? '应用添加' : '确认移除'}
        okButtonProps={{ danger: batchTagMode === 'remove_tags' }}
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <Segmented
            block
            value={batchTagMode}
            onChange={(v) => setBatchTagMode(v as 'add_tags' | 'remove_tags')}
            options={[
              { value: 'add_tags', label: '批量添加标签' },
              { value: 'remove_tags', label: '批量移除标签' },
            ]}
          />
          <Select
            mode="tags"
            style={{ width: '100%' }}
            placeholder={
              batchTagMode === 'add_tags'
                ? '输入或选择要批量添加的标签，回车确认'
                : '选择要从已选文献中移除的标签'
            }
            value={batchTagInput}
            onChange={setBatchTagInput}
            options={allExistingTags.map((t) => ({ value: t, label: t }))}
          />
        </Space>
      </Modal>

      {/* 多论文结构化横向对比矩阵弹窗（支持自定义维度 + 页码直跳 + LaTeX/带BOM CSV 导出） */}
      <Modal
        open={matrixOpen}
        title="多论文结构化横向对比矩阵（Literature Matrix）"
        width="min(1060px, 94vw)"
        onCancel={() => setMatrixOpen(false)}
        footer={null}
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Space size={8} wrap style={{ flex: 1, minWidth: 260 }}>
              <Text strong style={{ fontSize: 12.5 }}>对比维度：</Text>
              <Select
                mode="tags"
                size="small"
                style={{ flex: 1, minWidth: 260 }}
                value={matrixDims}
                onChange={setMatrixDims}
                options={[
                  '核心研究问题',
                  '核心方法与架构',
                  '数据集与实验指标',
                  '主要局限性',
                  '训练硬件与成本',
                  '开源与复现性',
                ].map((d) => ({ value: d, label: d }))}
              />
              <Button size="small" type="primary" loading={matrixLoading} onClick={() => void runCompareMatrix(matrixDims)}>
                重新提取
              </Button>
            </Space>
            {matrixRes && (
              <Space size={6}>
                {onSendToOutline && (
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    icon={<Sparkles size={13} />}
                    onClick={() => {
                      const summaryLines = matrixRes.rows
                        .map((row) => `- 《${row.title}》(${row.year || '?'}): ${matrixRes.dimensions.slice(0, 3).map((d) => `${d}=${row.cells[d]?.value || '-'}`).join('；')}`)
                        .join('\n')
                      setMatrixOpen(false)
                      onSendToOutline(
                        `基于以下多篇文献横向对比矩阵撰写综述与方法框架：\n${summaryLines}`,
                        matrixRes.rows.map((r) => r.paper_id),
                      )
                    }}
                  >
                    带入论文大纲
                  </Button>
                )}
                <Button
                  size="small"
                  icon={<Copy size={13} />}
                  onClick={() => copyText(matrixRes.latex_table, '已复制 LaTeX 三线对比表源码')}
                >
                  复制 LaTeX 表
                </Button>
                <Button
                  size="small"
                  icon={<Download size={13} />}
                  onClick={() => {
                    // 添加 UTF-8 BOM 防止 Windows Excel 打开中文 CSV 乱码
                    const blob = new Blob(['\uFEFF' + matrixRes.csv_text], { type: 'text/csv;charset=utf-8' })
                    const url = URL.createObjectURL(blob)
                    const a = document.createElement('a')
                    a.href = url
                    a.download = 'literature_comparison_matrix.csv'
                    a.click()
                    URL.revokeObjectURL(url)
                    message.success('已导出对比矩阵 CSV（兼容 Excel 中文）')
                  }}
                >
                  导出 CSV
                </Button>
              </Space>
            )}
          </div>

          <Table
            size="small"
            bordered
            loading={matrixLoading}
            dataSource={matrixRes?.rows || []}
            rowKey="paper_id"
            pagination={false}
            scroll={{ x: 760 }}
            columns={[
              {
                title: '论文',
                width: 190,
                fixed: 'left',
                render: (_, r) => (
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 12.5, lineHeight: 1.45 }}>
                      {formatPaperTitle(r.title)}
                    </div>
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      {r.year || '?'} {r.venue ? `· ${r.venue.slice(0, 22)}` : ''}
                    </Text>
                  </div>
                ),
              },
              ...(matrixRes?.dimensions || matrixDims).map((dim) => ({
                title: dim,
                key: dim,
                width: 210,
                render: (_: unknown, r: CompareMatrixRes['rows'][number]) => {
                  const cell = r.cells?.[dim]
                  if (!cell) return '-'
                  return (
                    <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                      <span>{cell.value}</span>
                      <button
                        type="button"
                        className="sa-cite-chip is-clickable"
                        style={{ marginLeft: 4 }}
                        title={`跳转到该论文第 ${cell.page} 页核验`}
                        onClick={() => {
                          setMatrixOpen(false)
                          onOpenReader(r.paper_id, cell.page)
                        }}
                      >
                        p.{cell.page}
                      </button>
                    </div>
                  )
                },
              })),
            ]}
          />
        </Space>
      </Modal>

      {/* 全量元数据与阅读笔记编辑弹窗 */}
      <Modal
        open={Boolean(editPaper)}
        width="min(680px, 94vw)"
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 28 }}>
            <span>编辑文献元数据与笔记</span>
            {editPaper && (
              <Button
                size="small"
                icon={<Sparkles size={13} />}
                loading={enrichingId === editPaper.id}
                onClick={() => void handleEnrichMetadata(editPaper, true)}
              >
                联网自动补全
              </Button>
            )}
          </div>
        }
        onCancel={() => setEditPaper(null)}
        onOk={() => void saveEditMeta()}
        confirmLoading={savingMeta}
        okText="保存并同步索引"
        cancelText="取消"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
          <div>
            <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>论文标题</Text>
            <Input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="完整英文或中文标题" />
          </div>
          <div>
            <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>作者（多名作者用英文逗号分隔）</Text>
            <Input
              value={editAuthorsStr}
              onChange={(e) => setEditAuthorsStr(e.target.value)}
              placeholder="如：Ashish Vaswani, Noam Shazeer, Niki Parmar"
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr 120px', gap: 10 }}>
            <div>
              <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>发表年份</Text>
              <InputNumber
                style={{ width: '100%' }}
                min={1950}
                max={2030}
                value={editYear}
                onChange={(v) => setEditYear(v)}
                placeholder="2023"
              />
            </div>
            <div>
              <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>期刊 / 会议</Text>
              <Input value={editVenue} onChange={(e) => setEditVenue(e.target.value)} placeholder="如：NeurIPS 2017 / ICLR 2023" />
            </div>
            <div>
              <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>阅读进度</Text>
              <Select
                style={{ width: '100%' }}
                value={editReadStatus}
                onChange={setEditReadStatus}
                options={[
                  { value: 'unread', label: '未读' },
                  { value: 'reading', label: '在读' },
                  { value: 'done', label: '已读' },
                ]}
              />
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.2fr', gap: 10 }}>
            <div>
              <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>arXiv ID</Text>
              <Input value={editArxivId} onChange={(e) => setEditArxivId(e.target.value)} placeholder="如：1706.03762" />
            </div>
            <div>
              <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>DOI</Text>
              <Input value={editDoi} onChange={(e) => setEditDoi(e.target.value)} placeholder="如：10.48550/arXiv..." />
            </div>
            <div>
              <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>开源代码链接（GitHub）</Text>
              <Input value={editGithubUrl} onChange={(e) => setEditGithubUrl(e.target.value)} placeholder="https://github.com/..." />
            </div>
          </div>
          <div>
            <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>自定义主题标签（回车可新建）</Text>
            <Select
              mode="tags"
              style={{ width: '100%' }}
              placeholder="如：核心基石、抗幻觉、待精读"
              value={editTags}
              onChange={setEditTags}
              options={allExistingTags.map((t) => ({ value: t, label: t }))}
            />
          </div>
          {collections.length > 0 && (
            <div>
              <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>
                所属研究专题（可多选，一文可归多组）
              </Text>
              <Select
                mode="multiple"
                allowClear
                style={{ width: '100%' }}
                placeholder="选择该论文归属的研究专题"
                value={editColIds}
                onChange={setEditColIds}
                options={collections.map((c) => ({
                  value: c.id,
                  label: c.archived ? `${c.name}（已归档）` : c.name,
                }))}
              />
            </div>
          )}
          <div>
            <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>个人阅读笔记</Text>
            <Input.TextArea
              rows={3}
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="记录核心思路、实验结论或可借鉴的创新点…"
            />
          </div>
          <div>
            <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>摘要（Abstract）</Text>
            <Input.TextArea
              rows={3}
              value={editAbstract}
              onChange={(e) => setEditAbstract(e.target.value)}
              placeholder="论文摘要内容"
            />
          </div>
        </div>
      </Modal>

      {/* 语义去重与版本修订对比弹窗（纯白不透明底色 + 口径自洽指标 + 按钮防连点） */}
      <Modal
        open={Boolean(dupPaper && dupPaper.duplicate)}
        title="检测到重复或不同版本的论文"
        width="min(760px, 94vw)"
        onCancel={() => !dedupBusy && setDupPaper(null)}
        footer={
          dupPaper ? (
            <Space wrap>
              <Button
                type={dupPaper.duplicate?.suggestion === 'keep_existing' ? 'primary' : 'default'}
                loading={dedupBusy}
                onClick={() => void handleDedupDecision(dupPaper.id, 'keep_existing')}
              >
                保留库中现有版本{dupPaper.duplicate?.suggestion === 'keep_existing' ? '（推荐）' : ''}
              </Button>
              <Button
                type={dupPaper.duplicate?.suggestion === 'overwrite' ? 'primary' : 'default'}
                loading={dedupBusy}
                onClick={() => void handleDedupDecision(dupPaper.id, 'overwrite')}
              >
                用新版本覆盖替换{dupPaper.duplicate?.suggestion === 'overwrite' ? '（推荐）' : ''}
              </Button>
              <Button loading={dedupBusy} onClick={() => void handleDedupDecision(dupPaper.id, 'keep_both')}>
                两者都保留
              </Button>
            </Space>
          ) : null
        }
      >
        {dupPaper?.duplicate && (() => {
          const dup = dupPaper.duplicate
          const isExact = Boolean(dup.same_file_hash || (dup.text_similarity >= 0.995 && dup.semantic_similarity >= 0.995))
          const sameVersion = Boolean(
            dup.existing_version && dupPaper.version && dup.existing_version === dupPaper.version,
          )
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <Alert
                type={isExact ? 'warning' : 'info'}
                showIcon
                message={isExact ? '检测到完全相同的 PDF 文件' : '版本处理建议'}
                description={dup.suggestion_reason}
              />
              <Descriptions bordered size="small" column={2} className="sa-detail-desc">
                <Descriptions.Item label="库中已有版本">
                  <div style={{ overflowWrap: 'anywhere' }}>
                    <div style={{ fontWeight: 600 }}>{formatPaperTitle(dup.existing_title || dup.existing_filename)}</div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {dup.existing_filename}
                      {dup.existing_version ? ` · ${dup.existing_version}` : ''}
                      {dup.existing_pub_date ? ` (${dup.existing_pub_date})` : ''}
                      {dup.existing_page_count ? ` · ${dup.existing_page_count} 页` : ''}
                      {dup.existing_file_size ? ` · ${formatFileSize(dup.existing_file_size)}` : ''}
                    </Text>
                    {dup.existing_github_url && (
                      <div style={{ marginTop: 3, fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <a href={dup.existing_github_url} target="_blank" rel="noreferrer" style={{ color: '#0f766e', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          <Github size={11} /> 关联开源代码
                        </a>
                        {typeof dup.existing_repro_score === 'number' && (
                          <span className="sa-pill accent" style={{ fontSize: 10.5, padding: '0 6px' }}>
                            复现 {dup.existing_repro_score}分
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </Descriptions.Item>
                <Descriptions.Item label="本次上传版本">
                  <div style={{ overflowWrap: 'anywhere' }}>
                    <div style={{ fontWeight: 600 }}>{formatPaperTitle(dupPaper.title || dupPaper.filename)}</div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {dupPaper.filename}
                      {dupPaper.version ? ` · ${dupPaper.version}` : ''}
                      {dupPaper.pub_date ? ` (${dupPaper.pub_date})` : ''}
                      {dupPaper.page_count ? ` · ${dupPaper.page_count} 页` : ''}
                      {dupPaper.file_size ? ` · ${formatFileSize(dupPaper.file_size)}` : ''}
                    </Text>
                  </div>
                </Descriptions.Item>
                <Descriptions.Item label="文本内容重合度">
                  <b>{(dup.text_similarity * 100).toFixed(1)}%</b>
                  <Text type="secondary" style={{ fontSize: 11.5, marginLeft: 6 }}>
                    {isExact ? '（二进制/全文完全一致）' : '（反映修订改动幅度）'}
                  </Text>
                </Descriptions.Item>
                <Descriptions.Item label="主题语义相似度">
                  <b>{(dup.semantic_similarity * 100).toFixed(1)}%</b>
                  <Text type="secondary" style={{ fontSize: 11.5, marginLeft: 6 }}>
                    {isExact || sameVersion ? '（同一论文相同版本）' : '（同一论文不同修订版本）'}
                  </Text>
                </Descriptions.Item>
              </Descriptions>
              <Card size="small" title="两版本主要修订差异总结（LLM）" className="sa-panel">
                <MarkdownView content={dup.diff_summary} />
              </Card>
              {dup.diff_detail && !dup.diff_detail.exact_match && (dup.diff_detail.metric_changes?.length > 0 || dup.diff_detail.removed_samples?.length > 0 || dup.diff_detail.added_samples?.length > 0) && (
                <Card
                  size="small"
                  className="sa-panel"
                  title={
                    <Space size={8} wrap>
                      <span>结构化版本差异对照（红旧 / 绿新）</span>
                      <span className="sa-pill warn" style={{ fontSize: 10.5, padding: '0 6px' }}>
                        删改 {dup.diff_detail.removed_count} 行
                      </span>
                      <span className="sa-pill accent" style={{ fontSize: 10.5, padding: '0 6px' }}>
                        新增 {dup.diff_detail.added_count} 行
                      </span>
                    </Space>
                  }
                >
                  <div className="sa-diff-box">
                    {(dup.diff_detail.metric_changes || []).map((mc, idx) => (
                      <div key={`mc-${idx}`} className="sa-diff-pair">
                        <div>
                          <span className="sa-pill primary" style={{ fontSize: 10, padding: '0 6px' }}>
                            {mc.tag}
                          </span>
                        </div>
                        {mc.before && <div className="sa-diff-line is-del">- {mc.before}</div>}
                        {mc.after && <div className="sa-diff-line is-add">+ {mc.after}</div>}
                      </div>
                    ))}
                    {(!dup.diff_detail.metric_changes || dup.diff_detail.metric_changes.length === 0) && (
                      <>
                        {(dup.diff_detail.removed_samples || []).map((ln, idx) => (
                          <div key={`rem-${idx}`} className="sa-diff-line is-del">- {ln}</div>
                        ))}
                        {(dup.diff_detail.added_samples || []).map((ln, idx) => (
                          <div key={`add-${idx}`} className="sa-diff-line is-add">+ {ln}</div>
                        ))}
                      </>
                    )}
                  </div>
                </Card>
              )}
            </div>
          )
        })()}
      </Modal>

      {/* 细粒度结构化解析详情抽屉（舒适宽屏 + 固定字段标签宽 + 500+ 页大书 Tab 按需加载） */}
      <Drawer
        open={detailPaperId !== null}
        onClose={() => setDetailPaperId(null)}
        width="min(860px, 92vw)"
        title={structure ? formatPaperTitle(structure.paper.title || structure.paper.filename) : '细粒度结构化解析结果'}
        extra={
          structure && (
            <Space size={6} wrap>
              <Button
                size="small"
                icon={<FileEdit size={13} />}
                onClick={() => openEditMeta(structure.paper)}
              >
                编辑元数据
              </Button>
              <Button
                size="small"
                icon={<Copy size={13} />}
                onClick={() => copyText(paperToBibtex(structure.paper), '已复制 BibTeX 引用')}
              >
                复制 BibTeX
              </Button>
              {onAskPaper && (
                <Button
                  size="small"
                  icon={<MessageSquareText size={13} />}
                  onClick={() => {
                    const pid = structure.paper.id
                    setDetailPaperId(null)
                    onAskPaper(pid)
                  }}
                >
                  问这篇文献
                </Button>
              )}
              <Button
                size="small"
                type="primary"
                icon={<BookOpen size={13} />}
                onClick={() => {
                  const pid = structure.paper.id
                  setDetailPaperId(null)
                  onOpenReader(pid, 1)
                }}
              >
                打开精读
              </Button>
            </Space>
          )
        }
      >
        {loadingStruct || !structure ? (
          <div style={{ padding: 56, textAlign: 'center' }}>
            <Spin tip="正在加载结构化解析结果…" />
          </div>
        ) : (
          <Tabs
            activeKey={detailTab}
            onChange={handleDetailTabChange}
            items={[
              {
                key: 'meta',
                label: '元数据与标题树',
                children: (
                  <Space direction="vertical" style={{ width: '100%' }} size={14}>
                    {(() => {
                      const st = structure.paper.stats || {}
                      const mode = String(st.parse_mode || '')
                      const modeMeta =
                        !structure.paper.has_text_layer || mode === 'scanned_ocr'
                          ? { label: '多模态 VLM OCR 扫描解析', cls: 'warn' }
                          : structure.paper.doc_type === 'book' || structure.paper.page_count >= 100 || mode === 'long_book_stream'
                            ? { label: '超长书分批流式 + GC 内存控制', cls: 'violet' }
                            : Number(st.layout_columns) === 2 || mode === 'vector_double_col'
                              ? { label: '矢量双栏细粒度解析', cls: 'primary' }
                              : { label: '矢量细粒度解析', cls: 'primary' }
                      const dur = typeof st.parse_duration_s === 'number' ? st.parse_duration_s : null
                      const totalBlks = Number(st.blocks || structure.blocks.length || 0)
                      return (
                        <div className="sa-parse-kpi-strip">
                          <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                            <Space size={6} wrap>
                              <span className={`sa-pill ${modeMeta.cls}`} style={{ fontWeight: 600 }}>
                                {modeMeta.label}
                              </span>
                              {dur !== null && (
                                <span style={{ fontSize: 11, color: '#64748b', fontVariantNumeric: 'tabular-nums' }}>
                                  解析耗时 {dur.toFixed(1)}s
                                </span>
                              )}
                            </Space>
                            <span style={{ fontSize: 11, color: '#94a3b8' }}>点击下方指标快速直达对应结构页签</span>
                          </div>
                          <button type="button" className="sa-parse-kpi-btn" onClick={() => void handleDetailTabChange('meta')}>
                            <b>{structure.sections.length}</b>
                            <span>章节树</span>
                          </button>
                          <button type="button" className="sa-parse-kpi-btn" onClick={() => void handleDetailTabChange('tables')}>
                            <b>{totalTableCount}</b>
                            <span>表格</span>
                          </button>
                          <button type="button" className="sa-parse-kpi-btn" onClick={() => void handleDetailTabChange('formulas')}>
                            <b>{totalFormulaCount}</b>
                            <span>公式</span>
                          </button>
                          <button type="button" className="sa-parse-kpi-btn" onClick={() => void handleDetailTabChange('figures')}>
                            <b>{totalFigureCount}</b>
                            <span>图表</span>
                          </button>
                          <button type="button" className="sa-parse-kpi-btn" onClick={() => void handleDetailTabChange('refs')}>
                            <b>{structure.references.length}</b>
                            <span>参考文献</span>
                          </button>
                          <div className="sa-parse-kpi-btn is-static">
                            <b>{totalBlks}</b>
                            <span>总内容块</span>
                          </div>
                        </div>
                      )
                    })()}
                    <Descriptions bordered size="small" column={2} className="sa-detail-desc">
                      <Descriptions.Item label="论文标题" span={2}>
                        <Text strong>{formatPaperTitle(structure.paper.title || structure.paper.filename)}</Text>
                      </Descriptions.Item>
                      <Descriptions.Item label="作者与机构" span={2}>
                        {structure.paper.authors.length > 0 ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {structure.paper.authors.map((a, i) => (
                              <span key={i} className="sa-pill">
                                {typeof a === 'string'
                                  ? a
                                  : `${a.name}${a.affiliations?.length ? ` (${a.affiliations.join(', ')})` : ''}`}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <Text type="secondary">未提取到作者信息，可点击右上角「编辑元数据」补充</Text>
                        )}
                      </Descriptions.Item>
                      <Descriptions.Item label="年份与出处">
                        {[structure.paper.year, structure.paper.venue].filter(Boolean).join(' · ') || '未标注'}
                      </Descriptions.Item>
                      <Descriptions.Item label="页数与文件">
                        {structure.paper.page_count} 页
                        {structure.paper.file_size ? ` · ${formatFileSize(structure.paper.file_size)}` : ''}
                        {!structure.paper.has_text_layer ? ' · 扫描件 OCR' : ''}
                      </Descriptions.Item>
                      <Descriptions.Item label="外部标识" span={2}>
                        <Space size={8} wrap>
                          {structure.paper.arxiv_id && (
                            <a
                              href={`https://arxiv.org/abs/${structure.paper.arxiv_id}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              arXiv:{structure.paper.arxiv_id}{structure.paper.version}
                            </a>
                          )}
                          {structure.paper.doi && <span>DOI: {structure.paper.doi}</span>}
                          {structure.paper.github_url && (
                            <a href={structure.paper.github_url} target="_blank" rel="noreferrer">
                              GitHub: {structure.paper.github_url}
                            </a>
                          )}
                          {!structure.paper.arxiv_id && !structure.paper.doi && !structure.paper.github_url && (
                            <Text type="secondary">暂无（可点击「编辑元数据」→「联网自动补全」）</Text>
                          )}
                        </Space>
                      </Descriptions.Item>
                      <Descriptions.Item label="摘要" span={2}>
                        <Paragraph style={{ margin: 0, fontSize: 13 }}>{structure.paper.abstract || '（无）'}</Paragraph>
                      </Descriptions.Item>
                      {structure.paper.note && (
                        <Descriptions.Item label="个人笔记" span={2}>
                          <Paragraph style={{ margin: 0, fontSize: 13, whiteSpace: 'pre-wrap' }}>
                            {structure.paper.note}
                          </Paragraph>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                    {(() => {
                      const repro = structure.paper.stats?.reproducibility as ReproducibilityReport | undefined
                      const isEvaluating = reproLoadingId === structure.paper.id
                      return (
                        <Card
                          size="small"
                          className="sa-panel"
                          title={
                            <Space size={6}>
                              <Github size={14} />
                              <span>GitHub 代码可复现性评估</span>
                              {repro && (
                                <span
                                  className={`sa-pill ${repro.score >= 72 ? 'accent' : repro.score >= 55 ? 'primary' : 'warn'}`}
                                  style={{ fontWeight: 700 }}
                                >
                                  {repro.score} 分 · 评级 {repro.grade}
                                </span>
                              )}
                            </Space>
                          }
                          extra={
                            <Button
                              size="small"
                              type={repro ? 'default' : 'primary'}
                              loading={isEvaluating}
                              icon={<RefreshCw size={12} />}
                              onClick={() => void handleEvaluateRepro(structure.paper.id, Boolean(repro))}
                            >
                              {repro ? '重新探测' : '一键评估复现性'}
                            </Button>
                          }
                        >
                          {!repro ? (
                            <Text type="secondary" style={{ fontSize: 12.5 }}>
                              自动探测论文关联的 GitHub 仓库（Stars / Forks / 语言 / 协议 / 依赖文件与训练脚本），并结合正文超参、硬件与基准披露度给出 0–100 量化评分。
                            </Text>
                          ) : (
                            <div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                <Text style={{ fontSize: 12.5, color: '#334155' }}>{repro.summary}</Text>
                                <Space size={6} wrap>
                                  {repro.reachable && (
                                    <>
                                      <span className="sa-pill">★ {repro.stars.toLocaleString()}</span>
                                      <span className="sa-pill">Fork {repro.forks.toLocaleString()}</span>
                                      {repro.language && <span className="sa-pill primary">{repro.language}</span>}
                                      {repro.license && <span className="sa-pill accent">{repro.license}</span>}
                                      {repro.archived && <span className="sa-pill warn">已归档</span>}
                                    </>
                                  )}
                                </Space>
                              </div>
                              <div className="sa-repro-grid">
                                <div className="sa-repro-dim">
                                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                                    <span>工程完备度</span>
                                    <b>{repro.breakdown.code_artifacts}/35</b>
                                  </div>
                                  <Progress percent={Math.round((repro.breakdown.code_artifacts / 35) * 100)} showInfo={false} size="small" strokeColor="#2563eb" />
                                </div>
                                <div className="sa-repro-dim">
                                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                                    <span>社区验证度</span>
                                    <b>{repro.breakdown.community_proof}/30</b>
                                  </div>
                                  <Progress percent={Math.round((repro.breakdown.community_proof / 30) * 100)} showInfo={false} size="small" strokeColor="#0d9488" />
                                </div>
                                <div className="sa-repro-dim">
                                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                                    <span>维护活跃度</span>
                                    <b>{repro.breakdown.maintenance}/15</b>
                                  </div>
                                  <Progress percent={Math.round((repro.breakdown.maintenance / 15) * 100)} showInfo={false} size="small" strokeColor="#7c3aed" />
                                </div>
                                <div className="sa-repro-dim">
                                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                                    <span>论文披露度</span>
                                    <b>{repro.breakdown.paper_disclosure}/20</b>
                                  </div>
                                  <Progress percent={Math.round((repro.breakdown.paper_disclosure / 20) * 100)} showInfo={false} size="small" strokeColor="#d97706" />
                                </div>
                              </div>
                              <div className="sa-repro-check-grid">
                                {(repro.checklist || []).map((ck, idx) => (
                                  <div key={idx} className="sa-repro-check-item">
                                    {ck.passed ? (
                                      <CheckCircle2 size={13} color="#0d9488" style={{ flexShrink: 0 }} />
                                    ) : (
                                      <XCircle size={13} color="#94a3b8" style={{ flexShrink: 0 }} />
                                    )}
                                    <span style={{ fontWeight: 500, color: ck.passed ? '#0f172a' : '#64748b' }}>
                                      {ck.label}
                                    </span>
                                    <span className="truncate" style={{ marginLeft: 'auto', fontSize: 11, color: '#64748b' }}>
                                      {ck.detail}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </Card>
                      )
                    })()}
                    <Card size="small" className="sa-panel" title={`1-3 级章节目录树 (${structure.sections.length})`}>
                      {structure.sections.length > 0 ? (
                        <Tree
                          treeData={buildTreeData(structure.sections)}
                          defaultExpandAll={structure.sections.length <= 45}
                          onSelect={(keys) => {
                            const sec = structure.sections.find((s) => s.id === Number(keys[0]))
                            if (sec) {
                              setDetailPaperId(null)
                              onOpenReader(structure.paper.id, sec.page)
                            }
                          }}
                        />
                      ) : (
                        <Empty description="未识别到章节目录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                      )}
                    </Card>
                  </Space>
                ),
              },
              {
                key: 'tables',
                label: `表格 (${totalTableCount})`,
                children: typedBlocks.table?.loading && rawTableBlocks.length === 0 ? (
                  <div style={{ padding: 40, textAlign: 'center' }}><Spin tip="正在加载表格…" /></div>
                ) : rawTableBlocks.length === 0 ? (
                  <Empty description="本文献未提取到结构化表格" />
                ) : (
                  <Space direction="vertical" style={{ width: '100%' }} size={12}>
                    {rawTableBlocks.map((b) => {
                      const isScanned = !structure.paper.has_text_layer
                      const hasBbox = Array.isArray(b.bbox) && b.bbox.length === 4
                      const cropUrl = hasBbox
                        ? withAuthToken(
                            `/api/papers/${structure.paper.id}/page-crop?page=${b.page}&x0=${b.bbox[0]}&y0=${b.bbox[1]}&x1=${b.bbox[2]}&y1=${b.bbox[3]}&dpi=200`,
                          )
                        : ''
                      return (
                        <Card
                          key={b.id}
                          size="small"
                          className="sa-panel"
                          title={
                            <Space size={6}>
                              <span>表格 · 第 {b.page} 页</span>
                              {isScanned && (
                                <span className="sa-pill warn" style={{ fontSize: 10.5, padding: '0 6px' }}>
                                  OCR 重建表格
                                </span>
                              )}
                            </Space>
                          }
                          extra={
                            <Space size={6}>
                              {b.content && (
                                <Button
                                  size="small"
                                  type="text"
                                  icon={<Copy size={12} />}
                                  onClick={() => copyText(b.content, '已复制表格 Markdown')}
                                >
                                  复制 MD
                                </Button>
                              )}
                              <Button
                                size="small"
                                type="link"
                                onClick={() => {
                                  setDetailPaperId(null)
                                  onOpenReader(structure.paper.id, b.page)
                                }}
                              >
                                跳至第 {b.page} 页
                              </Button>
                            </Space>
                          }
                        >
                          {isScanned || !cropUrl ? (
                            <Space direction="vertical" style={{ width: '100%' }} size={8}>
                              <MarkdownView content={b.content} />
                              {isScanned && b.image_url && (
                                <a
                                  href={withAuthToken(b.image_url)}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{ fontSize: 11.5, color: '#2563eb' }}
                                >
                                  新标签查看第 {b.page} 页扫描原图
                                </a>
                              )}
                            </Space>
                          ) : (
                            <img
                              src={cropUrl}
                              alt={`Table p.${b.page}`}
                              style={{ maxWidth: '100%', maxHeight: 340, display: 'block', borderRadius: 8, background: '#fff' }}
                            />
                          )}
                        </Card>
                      )
                    })}
                    {typedBlocks.table?.hasMore && (
                      <div style={{ textAlign: 'center' }}>
                        <Button
                          loading={typedBlocks.table.loading}
                          onClick={() => void loadTypedBlocks(structure.paper.id, 'table', true)}
                        >
                          加载更多表格（已载入 {rawTableBlocks.length} / {totalTableCount}）
                        </Button>
                      </div>
                    )}
                  </Space>
                ),
              },
              {
                key: 'formulas',
                label: `公式 (${totalFormulaCount})`,
                children: typedBlocks.formula?.loading && formulaBlocks.length === 0 ? (
                  <div style={{ padding: 40, textAlign: 'center' }}><Spin tip="正在按页加载全书公式…" /></div>
                ) : formulaBlocks.length === 0 ? (
                  <Empty description="本文献未提取到独立公式块" />
                ) : (
                  <Space direction="vertical" style={{ width: '100%' }} size={12}>
                    {totalFormulaCount > formulaBlocks.length && (
                      <Alert
                        type="info"
                        showIcon
                        message={`全书共识别 ${totalFormulaCount} 个公式块，当前已加载前 ${formulaBlocks.length} 个（支持按需继续加载或直接跳至原页精读）`}
                      />
                    )}
                    {formulaBlocks.map((b) => {
                      const expr = (b.latex || b.content || '').trim()
                      const hasLatexSyntax = expr.includes('$') || /\\[a-zA-Z]+/.test(expr)
                      return (
                        <Card
                          key={b.id}
                          size="small"
                          className="sa-panel"
                          title={`公式 · 第 ${b.page} 页`}
                          extra={
                            <Space size={6}>
                              <Button
                                size="small"
                                type="text"
                                icon={<Copy size={12} />}
                                onClick={() => copyText(expr, '已复制公式 LaTeX')}
                              >
                                复制 LaTeX
                              </Button>
                              <Button
                                size="small"
                                type="link"
                                onClick={() => {
                                  setDetailPaperId(null)
                                  onOpenReader(structure.paper.id, b.page)
                                }}
                              >
                                跳至第 {b.page} 页
                              </Button>
                            </Space>
                          }
                        >
                          <MarkdownView content={expr} />
                          {hasLatexSyntax && (
                            <pre className="sa-code-block light" style={{ marginTop: 8, fontSize: 11.5 }}>
                              {expr}
                            </pre>
                          )}
                        </Card>
                      )
                    })}
                    {typedBlocks.formula?.hasMore && (
                      <div style={{ textAlign: 'center' }}>
                        <Button
                          loading={typedBlocks.formula.loading}
                          onClick={() => void loadTypedBlocks(structure.paper.id, 'formula', true)}
                        >
                          继续加载更多公式（已载入 {rawFormulaBlocks.length} / {totalFormulaCount}）
                        </Button>
                      </div>
                    )}
                  </Space>
                ),
              },
              {
                key: 'figures',
                label: `图表 (${totalFigureCount})`,
                children: typedBlocks.figure?.loading && rawFigureBlocks.length === 0 ? (
                  <div style={{ padding: 40, textAlign: 'center' }}><Spin tip="正在加载图表…" /></div>
                ) : rawFigureBlocks.length === 0 ? (
                  <Empty description="本文献未提取到裁剪插图" />
                ) : (
                  <Space direction="vertical" style={{ width: '100%' }} size={12}>
                    {rawFigureBlocks.map((b) => (
                      <Card
                        key={b.id}
                        size="small"
                        className="sa-panel"
                        title={`图表 · 第 ${b.page} 页`}
                        extra={
                          <Button
                            size="small"
                            type="link"
                            onClick={() => {
                              setDetailPaperId(null)
                              onOpenReader(structure.paper.id, b.page)
                            }}
                          >
                            跳至第 {b.page} 页
                          </Button>
                        }
                      >
                        {b.image_url && (
                          <img
                            src={withAuthToken(b.image_url)}
                            alt={b.content}
                            style={{ maxWidth: '100%', maxHeight: 340, display: 'block', marginBottom: 8, borderRadius: 8 }}
                          />
                        )}
                        <Text style={{ fontSize: 13 }}>{b.content}</Text>
                      </Card>
                    ))}
                    {typedBlocks.figure?.hasMore && (
                      <div style={{ textAlign: 'center' }}>
                        <Button
                          loading={typedBlocks.figure.loading}
                          onClick={() => void loadTypedBlocks(structure.paper.id, 'figure', true)}
                        >
                          加载更多图表（已载入 {rawFigureBlocks.length} / {totalFigureCount}）
                        </Button>
                      </div>
                    )}
                  </Space>
                ),
              },
              {
                key: 'refs',
                label: `参考文献 (${structure.references.length})`,
                children:
                  structure.references.length === 0 ? (
                    <Empty description="本文献未提取到参考文献条目" />
                  ) : (
                    <Table
                      size="small"
                      dataSource={structure.references}
                      rowKey="id"
                      pagination={{ pageSize: 15 }}
                      columns={[
                        { title: '#', dataIndex: 'idx', width: 52 },
                        {
                          title: '文献条目',
                          render: (_, r) => (
                            <div>
                              <Text style={{ fontSize: 13 }}>{r.raw_text}</Text>
                              {r.cite_contexts.length > 0 && (
                                <div style={{ marginTop: 5, display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                                  {r.cite_contexts.map((c, idx) => (
                                    <span
                                      key={idx}
                                      className="sa-cite-chip is-clickable"
                                      onClick={() => {
                                        setDetailPaperId(null)
                                        onOpenReader(structure.paper.id, c.page)
                                      }}
                                    >
                                      正文 p.{c.page}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          ),
                        },
                      ]}
                    />
                  ),
              },
            ]}
          />
        )}
      </Drawer>
    </div>
  )
}
