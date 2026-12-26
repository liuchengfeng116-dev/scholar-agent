import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  Card,
  Dropdown,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popover,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Tree,
  Typography,
  message,
} from 'antd'
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Languages,
  ListTree,
  Maximize2,
  MessageSquareText,
  Minimize2,
  Palette,
  RefreshCw,
  ScanSearch,
  Search,
  Sparkles,
  Square,
  StickyNote,
  X,
  ZoomIn,
} from 'lucide-react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { api, getToken, withAuthToken } from '../api/client'
import type { Paper, ReferenceItem, SectionItem } from '../types'
import { formatPaperTitle } from '../utils/format'
import { MarkdownView } from './MarkdownView'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker

const { Text } = Typography

interface TransItem {
  block_id: number
  caption_block_id?: number | null
  merged_block_ids?: number[]
  type: string
  page: number
  bbox: number[]
  caption_bbox?: number[]
  section: string
  source: string
  translation: string
  needs_translation?: boolean
  is_visual_table?: boolean
  is_prompt_box?: boolean
  table_markdown?: string
  formula_is_visual?: boolean
  html?: string
  image_url?: string
  vlm_explanation?: string
}

function itemNeedsTranslation(it: TransItem): boolean {
  if (it.needs_translation === true) return true
  if (it.translation) return false
  if (it.needs_translation === false) return false
  if (it.type === 'formula' || it.type === 'reference' || it.type === 'meta') return false
  if (it.type === 'table' && !it.is_visual_table) return false
  return true
}

function itemCanManualTranslate(it: TransItem): boolean {
  const src = (it.source || '').trim()
  if (!src) return false
  if (it.type === 'figure' && !it.caption_block_id && /^Figure\s*\(Page\s*\d+\)$/i.test(src)) {
    return false
  }
  return true
}

const BLOCK_TYPE_META: Record<string, { label: string; cls: string }> = {
  figure: { label: '图示', cls: 'is-figure' },
  table: { label: '表格', cls: 'is-table' },
  formula: { label: '公式', cls: 'is-formula' },
  caption: { label: '图注', cls: '' },
  meta: { label: '作者/元信息', cls: 'is-meta' },
  reference: { label: '参考文献', cls: 'is-reference' },
  text: { label: '正文', cls: '' },
}

type ReadLayoutMode = 'zh' | 'stack' | 'side'

interface QuickSummary {
  one_liner: string
  problem: string
  method: string
  findings: string
  limitations: string
}

interface Props {
  papers: Paper[]
  initialPaperId: number | null
  initialPage: number
  highlightBbox?: number[]
  navSeq?: number
  isActive?: boolean
  siderCollapsed?: boolean
  onToggleSider?: (collapsed: boolean) => void
  onAskExcerpt?: (payload: {
    paperId: number
    paperTitle: string
    page: number
    bbox?: number[]
    excerpt: string
    prompt: string
  }) => void
  onSendToPolish?: (text: string, paperId?: number) => void
  onSendToIdea?: (text: string, paperIds?: number[]) => void
  onSendToOutline?: (text: string, paperId?: number) => void
  onOpenReferences?: (paperId: number) => void
  onNavigate?: (key: 'library' | 'search') => void
  onPaperUpdated?: () => void
}

interface PaperSearchHit {
  block_id: number
  page: number
  bbox: number[]
  section: string
  matched_in: string
  snippet: string
}

function mergeTransItems(prev: TransItem[], incoming: TransItem[]): TransItem[] {
  // 按页替换保留后端修正后的精确阅读顺序（如矢量图自动归位至小节标题下方）
  const incomingPages = new Set(incoming.map((it) => it.page))
  const byPage = new Map<number, TransItem[]>()
  for (const it of prev) {
    if (!incomingPages.has(it.page)) {
      const arr = byPage.get(it.page) || []
      arr.push(it)
      byPage.set(it.page, arr)
    }
  }
  for (const it of incoming) {
    const arr = byPage.get(it.page) || []
    arr.push(it)
    byPage.set(it.page, arr)
  }
  const pages = Array.from(byPage.keys()).sort((a, b) => a - b)
  const merged: TransItem[] = []
  for (const pg of pages) {
    merged.push(...(byPage.get(pg) || []))
  }
  return merged
}

export const ReaderView: React.FC<Props> = ({
  papers,
  initialPaperId,
  initialPage,
  highlightBbox,
  navSeq = 0,
  isActive = true,
  siderCollapsed,
  onToggleSider,
  onAskExcerpt,
  onSendToPolish,
  onSendToIdea,
  onSendToOutline,
  onOpenReferences,
  onNavigate,
  onPaperUpdated,
}) => {
  const readyPapers = papers.filter((p) => p.status === 'ready')
  const [paperId, setPaperId] = useState<number | null>(initialPaperId || readyPapers[0]?.id || null)
  const [page, setPage] = useState<number>(initialPage || 1)
  const [numPages, setNumPages] = useState<number>(1)
  const [scaleMode, setScaleMode] = useState<'fit' | number>('fit')
  const [pdfContainerW, setPdfContainerW] = useState<number>(560)
  const [pdfNativeW, setPdfNativeW] = useState<number>(612)
  const [showToc, setShowToc] = useState<boolean>(() => (typeof window !== 'undefined' ? window.innerWidth >= 1320 : true))
  const [leftTab, setLeftTab] = useState<'toc' | 'search'>('toc')
  const [bookQuery, setBookQuery] = useState<string>('')
  const [bookHits, setBookHits] = useState<PaperSearchHit[]>([])
  const [bookSearching, setBookSearching] = useState<boolean>(false)

  // 护眼纸张主题与字号 + 无框杂志排版
  const [paperTheme, setPaperTheme] = useState<'light' | 'sepia' | 'soft'>('light')
  const [fontSize, setFontSize] = useState<number>(14.5)
  const [expandedRefIds, setExpandedRefIds] = useState<Record<number, boolean>>({})

  // 默认：只看当前页 + 宽幅「纯译文」阅读（中间已有原版 PDF，右侧不再挤成 180px 双窄列）
  const [onlyCurrentPage, setOnlyCurrentPage] = useState<boolean>(true)
  const [readMode, setReadMode] = useState<ReadLayoutMode>('zh')
  const [syncScroll, setSyncScroll] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('sa_reader_sync_scroll')
      return saved === null ? true : saved === '1'
    } catch {
      return true
    }
  })
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const v = Number(window.localStorage.getItem('sa_reader_split_ratio'))
      return Number.isFinite(v) && v >= 0.32 && v <= 0.7 ? v : 0.51
    } catch {
      return 0.51
    }
  })
  const [isDraggingSplit, setIsDraggingSplit] = useState<boolean>(false)
  const [jumpBackStack, setJumpBackStack] = useState<
    Array<{ page: number; bbox?: number[]; scrollTop: number; label: string }>
  >([])
  const [autoTranslatePage, setAutoTranslatePage] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('sa_reader_auto_translate') === '1'
    } catch {
      return false
    }
  })
  const [textFilter, setTextFilter] = useState<string>('')

  useEffect(() => {
    try {
      window.localStorage.setItem('sa_reader_auto_translate', autoTranslatePage ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [autoTranslatePage])

  const effectiveScale = useMemo(() => {
    if (scaleMode !== 'fit') return scaleMode
    const avail = Math.max(200, pdfContainerW - 42)
    return Math.max(0.38, Math.min(1.6, Number((avail / Math.max(200, pdfNativeW)).toFixed(3))))
  }, [scaleMode, pdfContainerW, pdfNativeW])

  const [refFilter, setRefFilter] = useState<string>('')
  const [sections, setSections] = useState<SectionItem[]>([])
  const [references, setReferences] = useState<ReferenceItem[]>([])
  const [transItems, setTransItems] = useState<TransItem[]>([])
  const [loadedPages, setLoadedPages] = useState<Set<number>>(new Set())
  const [pageLoading, setPageLoading] = useState<boolean>(false)

  // 按页同步翻译 / 单段点译 / 后台批量翻译（带实时进度、失败重试与停止）
  const [pageTranslating, setPageTranslating] = useState<number | null>(null)
  const [pageTranslateError, setPageTranslateError] = useState<{ page: number; message: string } | null>(null)
  const [blockTranslatingId, setBlockTranslatingId] = useState<number | null>(null)
  const [bgTask, setBgTask] = useState<{ id: number; progress: number; message: string } | null>(null)

  const [activeRightTab, setActiveRightTab] = useState<'bilingual' | 'citations' | 'notes'>('bilingual')
  const [activeRefIdx, setActiveRefIdx] = useState<number | null>(null)
  const [activeBbox, setActiveBbox] = useState<number[] | undefined>(highlightBbox)
  const [activeCaptionBbox, setActiveCaptionBbox] = useState<number[] | undefined>(undefined)
  const [focusedBlockId, setFocusedBlockId] = useState<number | null>(null)
  const [showTableCropIds, setShowTableCropIds] = useState<Record<number, boolean>>({})
  const [showPins, setShowPins] = useState<boolean>(true)
  const [vlmLoadingId, setVlmLoadingId] = useState<number | null>(null)

  // 自由「框选高清看图 / AI 读图」模式 & 高清精看弹窗
  const [regionSelectMode, setRegionSelectMode] = useState<boolean>(false)
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null)
  const [dragCur, setDragCur] = useState<{ x: number; y: number } | null>(null)
  const [regionModal, setRegionModal] = useState<{
    title: string
    page: number
    bbox: number[]
    blockId?: number
    imgUrl: string
    zoom: number
    question: string
    explanation: string
    loading: boolean
  } | null>(null)

  // AI 一分钟速读卡
  const [summaryMap, setSummaryMap] = useState<Record<number, QuickSummary>>({})
  const [summaryOpen, setSummaryOpen] = useState<boolean>(false)
  const [summaryLoading, setSummaryLoading] = useState<boolean>(false)

  // 当前论文的个人标签与笔记
  const currentPaper = useMemo(() => readyPapers.find((p) => p.id === paperId) || null, [readyPapers, paperId])
  const [noteTags, setNoteTags] = useState<string[]>([])
  const [noteText, setNoteText] = useState<string>('')
  const [savingNote, setSavingNote] = useState<boolean>(false)

  useEffect(() => {
    setNoteTags(currentPaper?.tags || [])
    setNoteText(currentPaper?.note || '')
  }, [currentPaper?.id, currentPaper?.tags, currentPaper?.note])

  const [selectedText, setSelectedText] = useState('')
  const [snippetLoading, setSnippetLoading] = useState(false)
  const [snippetResult, setSnippetResult] = useState<{
    translation: string
    terms: Array<{ en: string; zh: string }>
  } | null>(null)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const textLayerRef = useRef<HTMLDivElement | null>(null)
  const pdfWrapRef = useRef<HTMLDivElement | null>(null)
  const pdfScrollRef = useRef<HTMLDivElement | null>(null)
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null)
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null)
  const transScrollRef = useRef<HTMLDivElement | null>(null)
  const splitGridRef = useRef<HTMLDivElement | null>(null)
  const scrollLockRef = useRef<{ source: 'pdf' | 'trans' | null; until: number }>({ source: null, until: 0 })
  const scrollRafRef = useRef<number | null>(null)
  const pendingScrollTopRef = useRef<number | null>(null)

  useEffect(() => {
    try {
      window.localStorage.setItem('sa_reader_sync_scroll', syncScroll ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [syncScroll])

  useEffect(() => {
    try {
      window.localStorage.setItem('sa_reader_split_ratio', splitRatio.toFixed(3))
    } catch {
      /* ignore */
    }
  }, [splitRatio])

  useEffect(() => {
    setJumpBackStack([])
  }, [paperId])

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current)
    },
    [],
  )

  useEffect(() => {
    const el = pdfWrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width
      if (w && w > 180) setPdfContainerW(Math.round(w))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const pollTimerRef = useRef<number | null>(null)
  const inflightPagesRef = useRef<Set<string>>(new Set())
  const loadingPagesRef = useRef<Set<string>>(new Set())
  const autoAttemptedRef = useRef<Set<string>>(new Set())
  const activePaperIdRef = useRef<number | null>(paperId)
  const pageRef = useRef<number>(page)
  const numPagesRef = useRef<number>(numPages)

  activePaperIdRef.current = paperId
  pageRef.current = page
  numPagesRef.current = numPages

  const [viewportDims, setViewportDims] = useState<{ width: number; height: number; pdfW: number; pdfH: number }>({
    width: 600,
    height: 800,
    pdfW: 612,
    pdfH: 792,
  })

  const clearPoll = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  useEffect(() => clearPoll, [clearPoll])

  useEffect(() => {
    if (initialPaperId) {
      setPaperId((prev) => {
        if (prev !== initialPaperId) {
          setPage(initialPage || 1)
        }
        return initialPaperId
      })
    }
  }, [initialPaperId, initialPage, navSeq])

  useEffect(() => {
    if (initialPage) setPage(initialPage)
  }, [initialPage, navSeq])

  useEffect(() => {
    if (highlightBbox?.length === 4) setActiveBbox([...highlightBbox])
  }, [highlightBbox, navSeq])

  useEffect(() => {
    if (!isActive) return
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.altKey && e.key === 'Backspace' && jumpBackStack.length > 0) {
        e.preventDefault()
        setJumpBackStack((prev) => {
          if (!prev.length) return prev
          const last = prev[prev.length - 1]
          pendingScrollTopRef.current = last.scrollTop
          setPage(last.page)
          setActiveBbox(last.bbox?.length === 4 ? last.bbox : undefined)
          setActiveCaptionBbox(undefined)
          if (last.page === pageRef.current && pdfScrollRef.current) {
            const topVal = last.scrollTop
            pendingScrollTopRef.current = null
            window.requestAnimationFrame(() => pdfScrollRef.current?.scrollTo({ top: topVal, behavior: 'smooth' }))
          }
          return prev.slice(0, -1)
        })
        return
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return
      if (e.key === 'ArrowLeft') setPage((p) => Math.max(1, p - 1))
      if (e.key === 'ArrowRight') setPage((p) => Math.min(numPages, p + 1))
      if (e.key.toLowerCase() === 'f') {
        const nextImmersive = !siderCollapsed || showToc
        onToggleSider?.(nextImmersive)
        setShowToc(!nextImmersive)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isActive, numPages, siderCollapsed, showToc, onToggleSider, jumpBackStack.length])

  const runBookSearch = async () => {
    if (!paperId || !bookQuery.trim()) return
    setBookSearching(true)
    try {
      const res = await api<{ hits: PaperSearchHit[] }>(
        `/papers/${paperId}/search?q=${encodeURIComponent(bookQuery.trim())}&limit=40`,
      )
      setBookHits(res.hits || [])
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setBookSearching(false)
    }
  }

  // 切换论文时重置状态并加载前 15 页对齐块与 PDF（加锁去重防止与翻页窗口拉取竞态）
  useEffect(() => {
    if (!paperId) return
    let cancelled = false
    const reqPaperId = paperId
    activePaperIdRef.current = reqPaperId
    clearPoll()
    setBgTask(null)
    setPageTranslating(null)
    setPageTranslateError(null)
    setBlockTranslatingId(null)
    setTransItems([])
    setLoadedPages(new Set())
    setPageLoading(true)
    inflightPagesRef.current.clear()
    loadingPagesRef.current.clear()
    autoAttemptedRef.current.clear()

    const initEnd = Math.max(15, pageRef.current + 4)
    for (let i = 1; i <= initEnd; i += 1) {
      loadingPagesRef.current.add(`${reqPaperId}:${i}`)
    }

    const loadAll = async () => {
      try {
        const [cmap, st, tr] = await Promise.all([
          api<{ references: ReferenceItem[] }>(`/papers/${reqPaperId}/citations-map`),
          api<{ sections: SectionItem[]; paper: Paper }>(`/papers/${reqPaperId}/structure?page_from=1&page_to=2`),
          api<{ items: TransItem[] }>(`/papers/${reqPaperId}/translation?page_from=1&page_to=${initEnd}`),
        ])
        if (cancelled || activePaperIdRef.current !== reqPaperId) return
        setReferences(cmap.references)
        setSections(st.sections)
        setTransItems(tr.items)
        const initSet = new Set<number>()
        for (let i = 1; i <= initEnd; i += 1) initSet.add(i)
        setLoadedPages(initSet)
        setPageLoading(false)

        const task = pdfjsLib.getDocument({
          url: `/api/papers/${reqPaperId}/file`,
          httpHeaders: { Authorization: `Bearer ${getToken()}` },
        })
        const doc = await task.promise
        if (cancelled || activePaperIdRef.current !== reqPaperId) return
        pdfDocRef.current = doc
        setNumPages(doc.numPages)
        if (pageRef.current > doc.numPages) {
          setPage(1)
        }
      } catch (e) {
        if (!cancelled && activePaperIdRef.current === reqPaperId) {
          setPageLoading(false)
          message.error((e as Error).message)
        }
      } finally {
        for (let i = 1; i <= initEnd; i += 1) {
          loadingPagesRef.current.delete(`${reqPaperId}:${i}`)
        }
      }
    }
    void loadAll()
    return () => {
      cancelled = true
    }
  }, [paperId, clearPoll])

  // 翻到未加载的页码时（如第 16 页、第 32 页或百页长书）自动按窗口拉取该页块，去重防竞态
  useEffect(() => {
    if (!paperId || loadedPages.has(page)) return
    const reqPaperId = paperId
    const pageKey = `${reqPaperId}:${page}`
    if (loadingPagesRef.current.has(pageKey)) return
    let cancelled = false
    const fromP = Math.max(1, page)
    const toP = Math.min(Math.max(numPages, page + 9), page + 9)
    for (let i = fromP; i <= toP; i += 1) {
      loadingPagesRef.current.add(`${reqPaperId}:${i}`)
    }
    setPageLoading(true)
    api<{ items: TransItem[] }>(`/papers/${reqPaperId}/translation?page_from=${fromP}&page_to=${toP}`)
      .then((tr) => {
        if (cancelled || activePaperIdRef.current !== reqPaperId) return
        setTransItems((prev) => mergeTransItems(prev, tr.items))
        setLoadedPages((prev) => {
          const next = new Set(prev)
          for (let i = fromP; i <= toP; i += 1) next.add(i)
          return next
        })
      })
      .catch((e) => {
        if (!cancelled && activePaperIdRef.current === reqPaperId) {
          message.error(`加载第 ${fromP} 页内容失败：${(e as Error).message}`)
        }
      })
      .finally(() => {
        for (let i = fromP; i <= toP; i += 1) {
          loadingPagesRef.current.delete(`${reqPaperId}:${i}`)
        }
        if (!cancelled && activePaperIdRef.current === reqPaperId) {
          setPageLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [paperId, page, numPages, loadedPages])

  // 翻页时将译文区滚回顶部（当前页模式下阅读更顺滑）
  useEffect(() => {
    if (onlyCurrentPage && transScrollRef.current) {
      transScrollRef.current.scrollTop = 0
    }
  }, [page, onlyCurrentPage])

  // 渲染 PDF 当前页
  useEffect(() => {
    const doc = pdfDocRef.current
    const canvas = canvasRef.current
    const textLayer = textLayerRef.current
    if (!doc || !canvas || !textLayer) return
    let cancelled = false

    const renderPage = async () => {
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel()
        } catch {
          /* ignore */
        }
        renderTaskRef.current = null
      }
      try {
        const pno = Math.max(1, Math.min(page, doc.numPages))
        const pg = await doc.getPage(pno)
        if (cancelled) return
        const unscaled = pg.getViewport({ scale: 1.0 })
        if (Math.abs(unscaled.width - pdfNativeW) > 4) {
          setPdfNativeW(unscaled.width)
        }
        const vp = pg.getViewport({ scale: effectiveScale })
        // 2.25x~3x Retina 高清超采样渲染，彻底消除缩小时插图/表格/公式小字模糊
        const dpr = Math.min(3, Math.max(2.25, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 2))
        canvas.width = Math.floor(vp.width * dpr)
        canvas.height = Math.floor(vp.height * dpr)
        canvas.style.width = `${vp.width}px`
        canvas.style.height = `${vp.height}px`
        setViewportDims({ width: vp.width, height: vp.height, pdfW: unscaled.width, pdfH: unscaled.height })

        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        const task = pg.render({
          canvasContext: ctx,
          viewport: vp,
          transform: [dpr, 0, 0, dpr, 0, 0],
        })
        renderTaskRef.current = task
        await task.promise
        if (cancelled) return
        renderTaskRef.current = null

        textLayer.innerHTML = ''
        textLayer.style.width = `${vp.width}px`
        textLayer.style.height = `${vp.height}px`
        const textContent = await pg.getTextContent()
        if (cancelled) return
        const tl = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textLayer,
          viewport: vp,
        })
        await tl.render()
        if (!cancelled && pendingScrollTopRef.current !== null && pdfScrollRef.current) {
          const restoreTop = pendingScrollTopRef.current
          pendingScrollTopRef.current = null
          window.requestAnimationFrame(() => {
            pdfScrollRef.current?.scrollTo({ top: restoreTop, behavior: 'smooth' })
          })
        }
      } catch (err) {
        const name = (err as { name?: string })?.name || ''
        if (name !== 'RenderingCancelledException' && !cancelled) {
          console.warn('PDF page render skipped:', err)
        }
      }
    }
    void renderPage()
    return () => {
      cancelled = true
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel()
        } catch {
          /* ignore */
        }
        renderTaskRef.current = null
      }
    }
  }, [paperId, page, effectiveScale, numPages, pdfNativeW])

  // 核心能力 1：按需极速翻译当前页（支持 force 强制译参考文献/表格/公式 与 retranslate 重译，防跨文献串页且不吞错）
  const translatePageNow = useCallback(
    async (
      targetPage: number,
      opts: { silent?: boolean; force?: boolean; retranslate?: boolean } = {},
    ) => {
      const reqPaperId = activePaperIdRef.current
      if (!reqPaperId) return
      const { silent = false, force = false, retranslate = false } = opts
      const key = `${reqPaperId}:${targetPage}:${force ? 'f' : 'a'}:${retranslate ? 'r' : 'n'}`
      if (inflightPagesRef.current.has(key)) return
      inflightPagesRef.current.add(key)
      setPageTranslating(targetPage)
      setPageTranslateError((cur) => (cur && cur.page === targetPage ? null : cur))
      try {
        const res = await api<{
          page: number
          attempted?: number
          translated_now: number
          failed_count?: number
          items: TransItem[]
        }>(`/papers/${reqPaperId}/translate-page`, {
          method: 'POST',
          body: JSON.stringify({ page: targetPage, force, retranslate }),
        })
        if (activePaperIdRef.current !== reqPaperId) return
        setTransItems((prev) => mergeTransItems(prev, res.items))
        setLoadedPages((prev) => new Set(prev).add(targetPage))
        const failedCnt = res.failed_count || 0
        const attemptedCnt = res.attempted ?? res.translated_now
        if (failedCnt > 0 && res.translated_now === 0) {
          setPageTranslateError({
            page: targetPage,
            message: `第 ${targetPage} 页有 ${failedCnt} 段翻译请求失败，请点击重试`,
          })
          if (!silent) message.warning(`第 ${targetPage} 页翻译未返回译文，请重试`)
        } else if (!silent) {
          if (res.translated_now > 0) {
            message.success(
              `第 ${targetPage} 页翻译完成（更新 ${res.translated_now} 段${failedCnt > 0 ? `，另有 ${failedCnt} 段待重试` : ''}）`,
            )
          } else if (attemptedCnt === 0) {
            message.info(`第 ${targetPage} 页暂无新增可译段落；如需译参考文献/表格/公式，请点击「强译第 ${targetPage} 页」`)
          } else {
            setPageTranslateError({ page: targetPage, message: `第 ${targetPage} 页未返回有效译文，请点击重试` })
            message.warning(`第 ${targetPage} 页未返回有效译文，请点击重试`)
          }
        }
      } catch (e) {
        if (activePaperIdRef.current !== reqPaperId) return
        const errMsg = (e as Error).message || '翻译请求超时或失败'
        setPageTranslateError({ page: targetPage, message: errMsg })
        if (!silent) message.error(`第 ${targetPage} 页翻译失败：${errMsg}`)
      } finally {
        inflightPagesRef.current.delete(key)
        setPageTranslating((cur) => (cur === targetPage ? null : cur))
      }
    },
    [],
  )

  // 核心能力 2：单段即时点译（任何正文/参考文献/元信息/表格/公式均可随时手动点译或重译）
  const translateOneBlock = async (
    item: TransItem,
    opts: { force?: boolean; retranslate?: boolean } = {},
  ) => {
    const reqPaperId = activePaperIdRef.current
    if (!reqPaperId) return
    const { force = true, retranslate = false } = opts
    setBlockTranslatingId(item.block_id)
    try {
      const res = await api<{ translated_now?: number; failed_count?: number; items: TransItem[] }>(
        `/papers/${reqPaperId}/translate-page`,
        {
          method: 'POST',
          body: JSON.stringify({
            page: item.page,
            block_ids:
              item.merged_block_ids && item.merged_block_ids.length > 0 ? item.merged_block_ids : [item.block_id],
            force,
            retranslate,
          }),
        },
      )
      if (activePaperIdRef.current !== reqPaperId) return
      setTransItems((prev) => mergeTransItems(prev, res.items))
      if ((res.translated_now || 0) > 0) {
        message.success(retranslate ? '本段已重新翻译' : '本段翻译完成')
      } else if ((res.failed_count || 0) > 0) {
        message.warning('本段翻译请求失败，请点击重试')
      } else {
        message.info('本段无新增可译文字（若为图片/复杂原表请点击「AI 读图译解」）')
      }
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setBlockTranslatingId((cur) => (cur === item.block_id ? null : cur))
    }
  }

  // 核心能力 3：开启「翻页自动译」后，翻到未译页或切换新文献时自动翻译当前页（防死循环，失败显示重试条）
  const currentPageItems = useMemo(() => transItems.filter((it) => it.page === page), [transItems, page])
  const currentPageUntranslated = useMemo(
    () => currentPageItems.filter((it) => itemNeedsTranslation(it)).length,
    [currentPageItems],
  )
  const currentPageManualUntranslated = useMemo(
    () => currentPageItems.filter((it) => !it.translation && itemCanManualTranslate(it)).length,
    [currentPageItems],
  )

  useEffect(() => {
    if (!autoTranslatePage || !paperId || !loadedPages.has(page) || bgTask) return
    if (currentPageUntranslated <= 0) return
    const attemptKey = `${paperId}:${page}`
    if (autoAttemptedRef.current.has(attemptKey)) return
    autoAttemptedRef.current.add(attemptKey)
    void translatePageNow(page, { silent: true, force: false })
  }, [autoTranslatePage, paperId, page, loadedPages, currentPageUntranslated, bgTask, translatePageNow])

  // 核心能力 4：后台分批范围/全文翻译（动态刷新当前浏览页区间，彻底修复 >25 页不刷新 Bug）
  const startBackgroundTranslate = async (
    pageFrom: number,
    pageTo?: number,
    label = '后台翻译',
    includeAll = false,
  ) => {
    const activePid = activePaperIdRef.current
    if (!activePid) return
    clearPoll()
    try {
      const res = await api<{ task_id: number }>(`/papers/${activePid}/translate`, {
        method: 'POST',
        body: JSON.stringify({ page_from: pageFrom, page_to: pageTo ?? null, include_all: includeAll }),
      })
      setBgTask({ id: res.task_id, progress: 5, message: `已启动${label}，译文将逐批实时显示…` })
      let lastProgress = -1

      const refreshRange = async () => {
        if (activePaperIdRef.current !== activePid) return
        const curPg = pageRef.current
        const maxPg = Math.max(numPagesRef.current, curPg, pageTo || pageFrom)
        const winFrom = Math.max(1, curPg - 2)
        const winTo = Math.min(maxPg, curPg + 4)
        const reqs: Promise<{ items: TransItem[] }>[] = [
          api<{ items: TransItem[] }>(`/papers/${activePid}/translation?page_from=${winFrom}&page_to=${winTo}`),
        ]
        // 若当前窗口未覆盖起始范围，再额外同步目标页码区间（避免大书一次拉全库）
        const rangeTo = Math.min(maxPg, pageTo || Math.min(maxPg, pageFrom + 29))
        if (pageFrom < winFrom || rangeTo > winTo) {
          const syncTo = Math.min(rangeTo, pageFrom + 24)
          reqs.push(
            api<{ items: TransItem[] }>(`/papers/${activePid}/translation?page_from=${pageFrom}&page_to=${syncTo}`),
          )
        }
        const results = await Promise.all(reqs)
        if (activePaperIdRef.current !== activePid) return
        for (const tr of results) {
          if (tr.items.length > 0) {
            setTransItems((prev) => mergeTransItems(prev, tr.items))
          }
        }
      }

      pollTimerRef.current = window.setInterval(async () => {
        if (activePaperIdRef.current !== activePid) {
          clearPoll()
          return
        }
        try {
          const t = await api<{ status: string; progress: number; message: string }>(`/tasks/${res.task_id}`)
          if (activePaperIdRef.current !== activePid) {
            clearPoll()
            return
          }
          setBgTask({
            id: res.task_id,
            progress: Math.round(t.progress || 0),
            message: t.message || '正在逐页翻译…',
          })

          if (t.progress !== lastProgress || t.status === 'done' || t.status === 'failed') {
            lastProgress = t.progress
            await refreshRange()
          }

          if (t.status === 'done' || t.status === 'failed') {
            clearPoll()
            setBgTask(null)
            if (t.status === 'done') {
              message.success(t.message || '翻译已完成并实时更新')
            } else {
              message.error(t.message || '翻译任务异常中断')
            }
          }
        } catch {
          /* 单次轮询网络抖动忽略，下个周期重试 */
        }
      }, 1500)
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const downloadExport = async (fmt: 'md' | 'html') => {
    if (!paperId) return
    try {
      const resp = await fetch(`/api/papers/${paperId}/translation/export?fmt=${fmt}`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      })
      if (!resp.ok) throw new Error(`导出失败 (HTTP ${resp.status})`)
      const blob = await resp.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const safeName = (currentPaper?.title || `paper_${paperId}`).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
      a.download = `${safeName}.${fmt}`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      message.success(`已导出 ${fmt.toUpperCase()} 双语译文`)
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const stopBackgroundTranslate = async () => {
    if (!paperId || !bgTask) return
    try {
      await api(`/papers/${paperId}/translate/cancel?task_id=${bgTask.id}`, { method: 'POST' })
      message.info('正在停止翻译，已译出的页面已自动保存')
    } catch {
      /* ignore */
    }
  }

  const handleTextSelect = () => {
    const sel = window.getSelection()?.toString().trim() || ''
    if (sel.length >= 2 && sel.length <= 1500) {
      setSelectedText(sel)
      setSnippetResult(null)
    }
  }

  const runSnippetTranslate = async () => {
    if (!selectedText) return
    setSnippetLoading(true)
    try {
      const res = await api<{ translation: string; terms: Array<{ en: string; zh: string }> }>('/translate/snippet', {
        method: 'POST',
        body: JSON.stringify({ text: selectedText }),
      })
      setSnippetResult(res)
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setSnippetLoading(false)
    }
  }

  const toggleQuickSummary = async () => {
    if (!paperId) return
    if (summaryOpen && summaryMap[paperId]) {
      setSummaryOpen(false)
      return
    }
    setSummaryOpen(true)
    setActiveRightTab('bilingual')
    if (summaryMap[paperId]) return
    setSummaryLoading(true)
    try {
      const res = await api<QuickSummary & { summary?: QuickSummary }>(`/papers/${paperId}/quick-summary`, {
        method: 'POST',
      })
      const parsed: QuickSummary = res.summary || {
        one_liner: res.one_liner || '',
        problem: res.problem || '',
        method: res.method || '',
        findings: res.findings || '',
        limitations: res.limitations || '',
      }
      setSummaryMap((prev) => ({ ...prev, [paperId]: parsed }))
    } catch (e) {
      message.error((e as Error).message)
      setSummaryOpen(false)
    } finally {
      setSummaryLoading(false)
    }
  }

  const savePaperNote = async (overrideNote?: string, overrideTags?: string[]) => {
    if (!paperId) return
    setSavingNote(true)
    try {
      await api(`/papers/${paperId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          tags: overrideTags ?? noteTags,
          note: overrideNote ?? noteText,
        }),
      })
      message.success('已保存本文标签与笔记')
      onPaperUpdated?.()
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setSavingNote(false)
    }
  }

  const appendSelectionToNote = () => {
    if (!selectedText) return
    const next = `${noteText ? `${noteText.trim()}\n\n` : ''}> [p.${page}] ${selectedText}`
    setNoteText(next)
    setActiveRightTab('notes')
    setSelectedText('')
    setSnippetResult(null)
    void savePaperNote(next, noteTags)
  }

  const scrollPdfToBbox = useCallback(
    (bbox?: number[]) => {
      const boxEl = pdfScrollRef.current
      if (!boxEl || !bbox || bbox.length !== 4) return
      const sy = viewportDims.height / Math.max(1, viewportDims.pdfH)
      const targetTop = bbox[1] * sy + 16
      const targetBottom = bbox[3] * sy + 16
      const viewTop = boxEl.scrollTop
      const viewBottom = viewTop + boxEl.clientHeight
      if (targetTop < viewTop + 24 || targetBottom > viewBottom - 24) {
        boxEl.scrollTo({
          top: Math.max(0, targetTop - Math.max(40, (boxEl.clientHeight - (targetBottom - targetTop)) * 0.35)),
          behavior: 'smooth',
        })
      }
    },
    [viewportDims.height, viewportDims.pdfH],
  )

  const jumpToPage = (targetPage: number, bbox?: number[], blockId?: number, captionBbox?: number[]) => {
    const samePage = targetPage === page
    setPage(targetPage)
    setActiveBbox(bbox && bbox.length === 4 ? bbox : undefined)
    setActiveCaptionBbox(captionBbox && captionBbox.length === 4 ? captionBbox : undefined)
    if (blockId !== undefined) setFocusedBlockId(blockId)
    if (samePage && bbox && bbox.length === 4) {
      scrollPdfToBbox(bbox)
    }
  }

  const jumpWithHistory = useCallback(
    (targetPage: number, bbox?: number[], label = '引用跳转', blockId?: number, captionBbox?: number[]) => {
      const curScroll = pdfScrollRef.current?.scrollTop || 0
      if (targetPage !== page || Math.abs(curScroll) > 10) {
        setJumpBackStack((prev) => [
          ...prev.slice(-11),
          {
            page,
            bbox: activeBbox ? [...activeBbox] : undefined,
            scrollTop: curScroll,
            label,
          },
        ])
      }
      const samePage = targetPage === page
      setPage(targetPage)
      setActiveBbox(bbox && bbox.length === 4 ? bbox : undefined)
      setActiveCaptionBbox(captionBbox && captionBbox.length === 4 ? captionBbox : undefined)
      if (blockId !== undefined) setFocusedBlockId(blockId)
      if (samePage && bbox && bbox.length === 4) {
        scrollPdfToBbox(bbox)
      }
    },
    [page, activeBbox, scrollPdfToBbox],
  )

  const handleJumpBack = useCallback(() => {
    setJumpBackStack((prev) => {
      if (!prev.length) return prev
      const last = prev[prev.length - 1]
      const samePage = last.page === page
      setPage(last.page)
      setActiveBbox(last.bbox?.length === 4 ? last.bbox : undefined)
      setActiveCaptionBbox(undefined)
      if (samePage && pdfScrollRef.current) {
        pdfScrollRef.current.scrollTo({ top: last.scrollTop, behavior: 'smooth' })
      } else {
        pendingScrollTopRef.current = last.scrollTop
      }
      return prev.slice(0, -1)
    })
  }, [page])

  const handleSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      const gridEl = splitGridRef.current
      if (!gridEl) return
      const gridRect = gridEl.getBoundingClientRect()
      const tocReserve = showToc ? 222 : 0
      const availW = Math.max(420, gridRect.width - tocReserve - 10)
      setIsDraggingSplit(true)
      const prevCursor = document.body.style.cursor
      const prevSelect = document.body.style.userSelect
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'

      const onMove = (ev: PointerEvent) => {
        const x = ev.clientX - gridRect.left - tocReserve
        const next = Math.max(0.32, Math.min(0.7, x / availW))
        setSplitRatio(Number(next.toFixed(3)))
      }
      const onUp = () => {
        setIsDraggingSplit(false)
        document.body.style.cursor = prevCursor
        document.body.style.userSelect = prevSelect
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [showToc],
  )

  const handlePdfScrollSync = useCallback(() => {
    if (!syncScroll || !onlyCurrentPage || activeRightTab !== 'bilingual') return
    const now = Date.now()
    if (scrollLockRef.current.source === 'trans' && now < scrollLockRef.current.until) return
    const pdfEl = pdfScrollRef.current
    const trEl = transScrollRef.current
    if (!pdfEl || !trEl) return
    const maxPdf = Math.max(1, pdfEl.scrollHeight - pdfEl.clientHeight)
    const maxTr = Math.max(0, trEl.scrollHeight - trEl.clientHeight)
    if (maxTr <= 4) return

    if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current)
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollLockRef.current = { source: 'pdf', until: Date.now() + 140 }
      const ratio = Math.max(0, Math.min(1, pdfEl.scrollTop / maxPdf))
      const syLocal = viewportDims.height / Math.max(1, viewportDims.pdfH)
      const anchorY = (pdfEl.scrollTop + pdfEl.clientHeight * 0.25) / Math.max(0.01, syLocal)
      const pageBlks = currentPageItems.filter((it) => it.bbox && it.bbox.length === 4)
      let targetTrTop = ratio * maxTr
      if (ratio > 0.03 && ratio < 0.96 && pageBlks.length > 0) {
        let nearest = pageBlks[0]
        let bestDist = Infinity
        for (const it of pageBlks) {
          const d = Math.abs(it.bbox[1] - anchorY)
          if (d < bestDist) {
            bestDist = d
            nearest = it
          }
        }
        const domEl = trEl.querySelector(`[data-block-id="${nearest.block_id}"]`)
        if (domEl instanceof HTMLElement) {
          const elTop = domEl.offsetTop - trEl.offsetTop
          targetTrTop = Math.max(0, Math.min(maxTr, elTop - 18))
        }
      }
      trEl.scrollTop = targetTrTop
    })
  }, [syncScroll, onlyCurrentPage, activeRightTab, viewportDims.height, viewportDims.pdfH, currentPageItems])

  const handleTransScrollSync = useCallback(() => {
    if (!syncScroll || activeRightTab !== 'bilingual') return
    const now = Date.now()
    if (scrollLockRef.current.source === 'pdf' && now < scrollLockRef.current.until) return
    const pdfEl = pdfScrollRef.current
    const trEl = transScrollRef.current
    if (!pdfEl || !trEl) return

    if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current)
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollLockRef.current = { source: 'trans', until: Date.now() + 140 }
      const nodes = trEl.querySelectorAll<HTMLElement>('[data-block-id]')
      let topBlock: TransItem | null = null
      const trRect = trEl.getBoundingClientRect()
      for (const el of Array.from(nodes)) {
        const r = el.getBoundingClientRect()
        if (r.bottom >= trRect.top + 12) {
          const bid = Number(el.getAttribute('data-block-id'))
          topBlock = (onlyCurrentPage ? currentPageItems : transItems).find((x) => x.block_id === bid) || null
          break
        }
      }

      if (!onlyCurrentPage) {
        if (topBlock && topBlock.page !== page) {
          setPage(topBlock.page)
        }
        return
      }

      const maxPdf = Math.max(0, pdfEl.scrollHeight - pdfEl.clientHeight)
      const maxTr = Math.max(1, trEl.scrollHeight - trEl.clientHeight)
      if (maxPdf <= 4) return
      const ratio = Math.max(0, Math.min(1, trEl.scrollTop / maxTr))
      let targetPdfTop = ratio * maxPdf
      if (ratio > 0.03 && ratio < 0.96 && topBlock?.bbox?.length === 4) {
        const syLocal = viewportDims.height / Math.max(1, viewportDims.pdfH)
        targetPdfTop = Math.max(0, Math.min(maxPdf, topBlock.bbox[1] * syLocal - 24))
      }
      pdfEl.scrollTop = targetPdfTop
    })
  }, [syncScroll, activeRightTab, onlyCurrentPage, currentPageItems, transItems, page, viewportDims.height, viewportDims.pdfH])

  const focusFromPdfPin = (it: TransItem) => {
    setActiveBbox(it.bbox?.length === 4 ? it.bbox : undefined)
    setActiveCaptionBbox(it.caption_bbox?.length === 4 ? it.caption_bbox : undefined)
    setFocusedBlockId(it.block_id)
    setActiveRightTab('bilingual')
    window.setTimeout(() => {
      const targetEl = transScrollRef.current?.querySelector(`[data-block-id="${it.block_id}"]`)
      if (targetEl instanceof HTMLElement) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }, 40)
  }

  const buildCropUrl = (pg: number, bbox: number[], dpi = 260) => {
    if (!paperId || bbox.length !== 4) return ''
    return withAuthToken(
      `/api/papers/${paperId}/page-crop?page=${pg}&x0=${bbox[0]}&y0=${bbox[1]}&x1=${bbox[2]}&y1=${bbox[3]}&dpi=${dpi}`,
    )
  }

  const explainBlockInline = async (it: TransItem, force = false) => {
    if (!paperId || !it.bbox || it.bbox.length !== 4) return
    setVlmLoadingId(it.block_id)
    try {
      const res = await api<{ explanation: string }>(`/papers/${paperId}/explain-region`, {
        method: 'POST',
        body: JSON.stringify({
          page: it.page,
          bbox: it.bbox,
          block_id: it.block_id,
          force,
        }),
      })
      setTransItems((prev) =>
        prev.map((x) => (x.block_id === it.block_id ? { ...x, vlm_explanation: res.explanation } : x)),
      )
      message.success('多模态 AI 读图译解完成')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setVlmLoadingId(null)
    }
  }

  const openRegionInspector = (opts: {
    title: string
    page: number
    bbox: number[]
    blockId?: number
    initialExplanation?: string
    autoExplain?: boolean
  }) => {
    const imgUrl = buildCropUrl(opts.page, opts.bbox, 260)
    setRegionModal({
      title: opts.title,
      page: opts.page,
      bbox: opts.bbox,
      blockId: opts.blockId,
      imgUrl,
      zoom: 1,
      question: '',
      explanation: opts.initialExplanation || '',
      loading: Boolean(opts.autoExplain && !opts.initialExplanation),
    })
    if (opts.autoExplain && !opts.initialExplanation && paperId) {
      api<{ explanation: string }>(`/papers/${paperId}/explain-region`, {
        method: 'POST',
        body: JSON.stringify({
          page: opts.page,
          bbox: opts.bbox,
          block_id: opts.blockId,
        }),
      })
        .then((res) => {
          setRegionModal((cur) => (cur ? { ...cur, explanation: res.explanation, loading: false } : null))
          if (opts.blockId) {
            setTransItems((prev) =>
              prev.map((x) => (x.block_id === opts.blockId ? { ...x, vlm_explanation: res.explanation } : x)),
            )
          }
        })
        .catch((e) => {
          message.error((e as Error).message)
          setRegionModal((cur) => (cur ? { ...cur, loading: false } : null))
        })
    }
  }

  const runModalExplain = async () => {
    if (!paperId || !regionModal) return
    setRegionModal((cur) => (cur ? { ...cur, loading: true } : null))
    try {
      const res = await api<{ explanation: string }>(`/papers/${paperId}/explain-region`, {
        method: 'POST',
        body: JSON.stringify({
          page: regionModal.page,
          bbox: regionModal.bbox,
          block_id: regionModal.blockId,
          question: regionModal.question,
          force: Boolean(regionModal.question.trim()),
        }),
      })
      setRegionModal((cur) => (cur ? { ...cur, explanation: res.explanation, loading: false } : null))
      if (regionModal.blockId && !regionModal.question.trim()) {
        setTransItems((prev) =>
          prev.map((x) => (x.block_id === regionModal.blockId ? { ...x, vlm_explanation: res.explanation } : x)),
        )
      }
    } catch (e) {
      message.error((e as Error).message)
      setRegionModal((cur) => (cur ? { ...cur, loading: false } : null))
    }
  }

  const renderCiteChipInline = (part: string, refIdx: number, keyVal: React.Key) => {
    const targetRef = references.find((r) => r.idx === refIdx)
    const chip = (
      <span
        key={keyVal}
        className={`sa-cite-chip ${targetRef ? 'is-clickable' : 'is-missing'}`}
        onClick={(e) => {
          e.stopPropagation()
          if (targetRef) {
            setActiveRightTab('citations')
            setActiveRefIdx(refIdx)
            if (targetRef.page) {
              jumpWithHistory(targetRef.page, targetRef.bbox, `跳转 [${refIdx}]`)
            }
          }
        }}
      >
        {part}
      </span>
    )
    if (!targetRef) return chip
    return (
      <Popover
        key={keyVal}
        title={`参考文献 [${refIdx}]`}
        content={
          <div style={{ maxWidth: 340, fontSize: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{targetRef.title || targetRef.raw_text}</div>
            {targetRef.authors && (
              <div style={{ color: '#57534e' }}>
                {targetRef.authors} ({targetRef.year || '?'})
              </div>
            )}
            <div style={{ marginTop: 6, color: '#2563eb' }}>
              正文引用 {(targetRef.cite_contexts || []).length} 次 · 点击跳转文末（可一键返回原处）
            </div>
          </div>
        }
      >
        {chip}
      </Popover>
    )
  }

  const renderSourceWithCiteJumps = (text: string) => {
    const parts = text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g)
    if (parts.length === 1) return <MarkdownView content={text} />
    return (
      <div style={{ lineHeight: 1.68, fontSize: 13 }}>
        {parts.map((part, idx) => {
          const m = part.match(/^\[(\d+)(?:\s*,.*)?\]$/)
          if (!m) return <span key={idx}>{part}</span>
          return renderCiteChipInline(part, Number(m[1]), idx)
        })}
      </div>
    )
  }

  const extractMatchedRefIds = (text: string): number[] => {
    const found: number[] = []
    const seen = new Set<number>()
    const rx = /\[(\d+(?:\s*,\s*\d+)*)\]/g
    let m: RegExpExecArray | null
    while ((m = rx.exec(text)) !== null) {
      for (const s of m[1].split(',')) {
        const n = Number(s.trim())
        if (n > 0 && !seen.has(n) && references.some((r) => r.idx === n)) {
          seen.add(n)
          found.push(n)
        }
      }
    }
    return found.slice(0, 6)
  }

  const renderTranslationWithCiteJumps = (text: string) => {
    const hasFormulaOrMd = /(\$|```|^#{1,4}\s|\*\*|`|\|.+\|)/m.test(text)
    const refIds = extractMatchedRefIds(text)
    if (!hasFormulaOrMd && refIds.length > 0) {
      const parts = text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g)
      return (
        <div style={{ lineHeight: 1.78 }}>
          {parts.map((part, idx) => {
            const m = part.match(/^\[(\d+)(?:\s*,.*)?\]$/)
            if (!m) return <span key={idx}>{part}</span>
            return renderCiteChipInline(part, Number(m[1]), idx)
          })}
        </div>
      )
    }
    return (
      <>
        <MarkdownView content={text} />
        {refIds.length > 0 && (
          <div className="sa-trans-cite-bar">
            <span style={{ fontSize: 11, color: '#64748b' }}>引文直达：</span>
            {refIds.map((rid) => {
              const r = references.find((x) => x.idx === rid)
              const shortTag = r ? `${r.authors ? r.authors.split(/[,，]/)[0].trim().slice(0, 12) : ''} ${r.year || ''}`.trim() : ''
              return renderCiteChipInline(`[${rid}]${shortTag ? ` ${shortTag}` : ''} ↗`, rid, `tr-ref-${rid}`)
            })}
          </div>
        )}
      </>
    )
  }

  const treeData = useMemo(() => {
    type N = { key: string; title: string; page: number; children: N[] }
    const map = new Map<number, N>()
    const roots: N[] = []
    for (const s of sections) {
      map.set(s.id, { key: `${s.id}:${s.page}`, title: s.title, page: s.page, children: [] })
    }
    for (const s of sections) {
      const node = map.get(s.id)!
      if (s.parent_id && map.has(s.parent_id)) map.get(s.parent_id)!.children.push(node)
      else roots.push(node)
    }
    return roots
  }, [sections])

  const visibleTrans = useMemo(() => {
    const base = onlyCurrentPage ? currentPageItems : transItems
    const q = textFilter.trim().toLowerCase()
    if (!q) return base
    return base.filter(
      (it) =>
        (it.source || '').toLowerCase().includes(q) ||
        (it.translation || '').toLowerCase().includes(q) ||
        (it.section || '').toLowerCase().includes(q),
    )
  }, [transItems, currentPageItems, onlyCurrentPage, textFilter])

  const filteredRefs = useMemo(() => {
    const q = refFilter.trim().toLowerCase()
    if (!q) return references
    return references.filter((r) => r.raw_text.toLowerCase().includes(q) || String(r.idx) === q)
  }, [references, refFilter])

  const sx = viewportDims.width / Math.max(1, viewportDims.pdfW)
  const sy = viewportDims.height / Math.max(1, viewportDims.pdfH)

  const pageOrderMap = useMemo(() => {
    const m = new Map<number, number>()
    let seq = 0
    currentPageItems.forEach((it) => {
      if (it.type === 'reference' || it.type === 'meta') return
      seq += 1
      m.set(it.block_id, seq)
    })
    return m
  }, [currentPageItems])

  const currentPageRefCount = useMemo(
    () => currentPageItems.filter((it) => it.type === 'reference').length,
    [currentPageItems],
  )
  const isCurrentPageRefOnly = currentPageItems.length > 0 && currentPageRefCount >= Math.ceil(currentPageItems.length * 0.6)

  const toOverlayRect = (bb?: number[]) => {
    if (!bb || bb.length !== 4) return null
    return {
      left: bb[0] * sx,
      top: bb[1] * sy,
      width: Math.max(20, (bb[2] - bb[0]) * sx),
      height: Math.max(14, (bb[3] - bb[1]) * sy),
    }
  }

  const highlightStyle = toOverlayRect(activeBbox)
  const captionHighlightStyle = toOverlayRect(activeCaptionBbox)
  const activeFocusedNum = focusedBlockId ? pageOrderMap.get(focusedBlockId) : undefined

  const dragRectCss =
    dragStart && dragCur
      ? {
          left: Math.min(dragStart.x, dragCur.x),
          top: Math.min(dragStart.y, dragCur.y),
          width: Math.abs(dragCur.x - dragStart.x),
          height: Math.abs(dragCur.y - dragStart.y),
        }
      : null

  if (!readyPapers.length) {
    return (
      <Card className="sa-panel" style={{ margin: 'auto', maxWidth: 480, textAlign: 'center', padding: '24px 16px' }}>
        <Empty description="文献库暂无已解析论文，上传或导入一篇 PDF 即可开启双语对照精读" />
        <Space size={10} style={{ marginTop: 14 }}>
          <Button type="primary" onClick={() => onNavigate?.('library')}>
            去文献库上传 PDF
          </Button>
          <Button onClick={() => onNavigate?.('search')}>
            去学术搜索找论文
          </Button>
        </Space>
      </Card>
    )
  }

  const pageAllTranslated = currentPageItems.length > 0 && currentPageUntranslated === 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%', minHeight: 0, overflow: 'hidden' }}>
      {/* 精简顶部阅读工具栏（固定不随内容滚动） */}
      <Card className="sa-panel" size="small" style={{ flexShrink: 0 }} styles={{ body: { padding: '8px 14px' } }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <Space size={6} wrap>
            <button
              type="button"
              className={`sa-icon-btn ${showToc ? 'is-active' : ''}`}
              aria-label={showToc ? '收起目录与全文搜索' : '展开目录与全文搜索'}
              title={showToc ? '收起目录与全文搜索' : '展开目录与全文搜索'}
              onClick={() => setShowToc((v) => !v)}
            >
              <ListTree size={15} />
            </button>
            <Select
              showSearch
              optionFilterProp="label"
              size="small"
              style={{ width: 218 }}
              value={paperId}
              onChange={(v) => {
                setPaperId(v)
                setPage(1)
                setActiveBbox(undefined)
                setFocusedBlockId(null)
                setBookHits([])
              }}
              options={readyPapers.map((p) => ({ value: p.id, label: formatPaperTitle(p.title || p.filename) }))}
            />
            <Space size={4}>
              <button
                type="button"
                className="sa-icon-btn is-sm"
                aria-label="上一页"
                title="上一页"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, Number(p) - 1))}
              >
                <ChevronLeft size={14} />
              </button>
              <InputNumber
                min={1}
                max={Math.max(1, numPages)}
                value={page}
                controls={false}
                onChange={(v) => {
                  const n = Number(v)
                  if (Number.isFinite(n) && n >= 1 && n <= Math.max(1, numPages)) {
                    setPage(n)
                  }
                }}
                size="small"
                style={{ width: 46, textAlign: 'center' }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                / {numPages}
              </Text>
              <button
                type="button"
                className="sa-icon-btn is-sm"
                aria-label="下一页"
                title="下一页"
                disabled={page >= numPages}
                onClick={() => setPage((p) => Math.min(numPages, Number(p) + 1))}
              >
                <ChevronRight size={14} />
              </button>
            </Space>
            <Segmented
              size="small"
              value={String(scaleMode)}
              onChange={(v) => setScaleMode(v === 'fit' ? 'fit' : Number(v))}
              options={[
                { value: 'fit', label: '适应' },
                { value: '1', label: '100%' },
                { value: '1.4', label: '140%' },
                { value: '1.8', label: '180%' },
              ]}
            />
          </Space>

          <Space size={6} wrap>
            <Tooltip title="在左侧 PDF 任意拖框，即可 260 DPI 高清放大并用 AI 翻译解读图内小字、复杂表格或公式">
              <Button
                size="small"
                type={regionSelectMode ? 'primary' : 'default'}
                icon={<ScanSearch size={13} />}
                onClick={() => {
                  setRegionSelectMode((v) => !v)
                  setDragStart(null)
                  setDragCur(null)
                }}
              >
                {regionSelectMode ? '退出框选' : '框选读图'}
              </Button>
            </Tooltip>
            <Popover
              trigger="click"
              placement="bottomRight"
              title="阅读视觉偏好"
              content={
                <div style={{ width: 224, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 12, color: '#64748b', marginBottom: 5 }}>纸张护眼色调</div>
                    <Segmented
                      block
                      size="small"
                      value={paperTheme}
                      onChange={(v) => setPaperTheme(v as 'light' | 'sepia' | 'soft')}
                      options={[
                        { value: 'light', label: '明亮白' },
                        { value: 'sepia', label: '暖纸色' },
                        { value: 'soft', label: '柔雾灰' },
                      ]}
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: 12, color: '#64748b', marginBottom: 5 }}>译文字号</div>
                    <Segmented
                      block
                      size="small"
                      value={fontSize}
                      onChange={(v) => setFontSize(Number(v))}
                      options={[
                        { value: 13.5, label: '紧凑' },
                        { value: 14.5, label: '舒适' },
                        { value: 16, label: '大字' },
                      ]}
                    />
                  </div>
                </div>
              }
            >
              <Button size="small" icon={<Palette size={13} />} title="切换护眼纸张色调与字号">
                护眼
              </Button>
            </Popover>

            {onToggleSider && (
              <Button
                size="small"
                icon={siderCollapsed ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                title="切换沉浸双栏阅读 (快捷键 F)"
                onClick={() => {
                  const enter = !siderCollapsed
                  onToggleSider(enter)
                  if (enter) setShowToc(false)
                }}
              >
                {siderCollapsed ? '还原' : '沉浸'}
              </Button>
            )}

            <Button
              size="small"
              type={summaryOpen ? 'primary' : 'default'}
              ghost={summaryOpen}
              loading={summaryLoading}
              icon={<Sparkles size={13} />}
              onClick={() => void toggleQuickSummary()}
            >
              AI 速读卡
            </Button>

            {/* 主按钮：任何页面永不锁死！未译正文直接译，参考文献/表格/公式页一键强译，已译页可重译 */}
            <Space size={4}>
              {currentPageUntranslated > 0 ? (
                <Button
                  key="page-translate"
                  size="small"
                  type="primary"
                  icon={<Languages size={14} />}
                  loading={pageTranslating === page}
                  onClick={() => void translatePageNow(page, { force: false })}
                >
                  翻译第 {page} 页 ({currentPageUntranslated})
                </Button>
              ) : currentPageManualUntranslated > 0 ? (
                <Tooltip title={`第 ${page} 页有 ${currentPageManualUntranslated} 处参考文献/表格/公式/元信息默认保留原文，点击强制译为中文`}>
                  <Button
                    key="page-force-translate"
                    size="small"
                    type="primary"
                    ghost
                    icon={<Languages size={14} />}
                    loading={pageTranslating === page}
                    onClick={() => void translatePageNow(page, { force: true, retranslate: false })}
                  >
                    强译第 {page} 页 ({currentPageManualUntranslated})
                  </Button>
                </Tooltip>
              ) : pageAllTranslated ? (
                <Tooltip title={`第 ${page} 页已全部译完，点击可重新翻译本页`}>
                  <Button
                    key="page-translated"
                    size="small"
                    type="default"
                    loading={pageTranslating === page}
                    icon={<CheckCircle2 size={14} style={{ color: '#059669' }} />}
                    style={{
                      background: '#ecfdf5',
                      borderColor: '#a7f3d0',
                      color: '#047857',
                      fontWeight: 500,
                    }}
                    onClick={() => void translatePageNow(page, { force: true, retranslate: true })}
                  >
                    第 {page} 页已译 · 重译
                  </Button>
                </Tooltip>
              ) : (
                <Button
                  key="page-translate-fallback"
                  size="small"
                  type="primary"
                  icon={<Languages size={14} />}
                  loading={pageTranslating === page || pageLoading}
                  onClick={() => void translatePageNow(page, { force: true })}
                >
                  翻译第 {page} 页
                </Button>
              )}
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [
                    {
                      key: 'cur',
                      label: `极速翻译第 ${page} 页未译正文（约 2 秒）`,
                      onClick: () => void translatePageNow(page, { force: false }),
                    },
                    {
                      key: 'cur_force',
                      label: `强制翻译第 ${page} 页全部未译项（含参考文献/表格/公式）`,
                      onClick: () => void translatePageNow(page, { force: true, retranslate: false }),
                    },
                    {
                      key: 'cur_re',
                      label: `重新翻译第 ${page} 页（覆盖已有译文）`,
                      onClick: () => void translatePageNow(page, { force: true, retranslate: true }),
                    },
                    { type: 'divider' },
                    {
                      key: 'next3',
                      label: `预译当前及后 2 页（p.${page} ~ p.${Math.min(numPages, page + 2)}）`,
                      onClick: () =>
                        void startBackgroundTranslate(
                          page,
                          Math.min(numPages, page + 2),
                          `第 ${page}~${Math.min(numPages, page + 2)} 页翻译`,
                        ),
                    },
                    {
                      key: 'from_cur',
                      label: `从第 ${page} 页起后台连续翻译至文末`,
                      onClick: () => void startBackgroundTranslate(page, undefined, `第 ${page} 页起连续翻译`),
                    },
                    {
                      key: 'full',
                      label: `后台逐页翻译全文（边译边实时显示，随时可停）`,
                      onClick: () => void startBackgroundTranslate(1, undefined, '全文后台翻译'),
                    },
                  ],
                }}
              >
                <Tooltip title="更多翻译范围与强制翻译选项">
                  <Button size="small" icon={<ChevronDown size={14} />} />
                </Tooltip>
              </Dropdown>
            </Space>

            {paperId && (
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [
                    {
                      key: 'md',
                      icon: <Download size={14} />,
                      label: '导出译文 Markdown',
                      onClick: () => void downloadExport('md'),
                    },
                    {
                      key: 'html',
                      icon: <Download size={14} />,
                      label: '导出双语 HTML（含 KaTeX）',
                      onClick: () => void downloadExport('html'),
                    },
                  ],
                }}
              >
                <Button size="small" icon={<Download size={14} />}>
                  导出
                </Button>
              </Dropdown>
            )}
          </Space>
        </div>
      </Card>

      {/* 三栏主阅读区：支持中英双栏无级拖拽分栏（双击复位 51:49） */}
      <div
        ref={splitGridRef}
        style={{
          display: 'grid',
          gridTemplateColumns: showToc
            ? `210px minmax(280px, ${splitRatio}fr) 10px minmax(280px, ${Number((1 - splitRatio).toFixed(3))}fr)`
            : `minmax(280px, ${splitRatio}fr) 10px minmax(280px, ${Number((1 - splitRatio).toFixed(3))}fr)`,
          columnGap: 6,
          rowGap: 12,
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {showToc && (
          <Card
            className="sa-panel"
            size="small"
            style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden' }}
            styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: '4px 10px 8px', overflow: 'hidden' } }}
          >
            <Tabs
              className="sa-fill-tabs"
              size="small"
              activeKey={leftTab}
              onChange={(k) => setLeftTab(k as 'toc' | 'search')}
              items={[
                {
                  key: 'toc',
                  label: '目录',
                  children: (
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
                      {treeData.length > 0 ? (
                        <Tree
                          treeData={treeData}
                          defaultExpandAll
                          onSelect={(keys) => {
                            const k = String(keys[0] || '')
                            const pg = Number(k.split(':')[1])
                            if (pg) jumpWithHistory(pg, undefined, `目录跳转 p.${pg}`)
                          }}
                        />
                      ) : (
                        <Empty description="无目录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                      )}
                    </div>
                  ),
                },
                {
                  key: 'search',
                  label: '搜全文',
                  children: (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
                      <Input.Search
                        size="small"
                        allowClear
                        placeholder="跨全书搜词/公式…"
                        value={bookQuery}
                        loading={bookSearching}
                        onChange={(e) => setBookQuery(e.target.value)}
                        onSearch={() => void runBookSearch()}
                      />
                      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {bookHits.length === 0 ? (
                          <Empty description={bookQuery ? '无命中，换词试试' : '支持 500 页长书全本秒搜'} image={Empty.PRESENTED_IMAGE_SIMPLE} />
                        ) : (
                          bookHits.map((h) => (
                            <button
                              key={`${h.block_id}-${h.page}`}
                              type="button"
                              onClick={() => jumpWithHistory(h.page, h.bbox, `搜全文 p.${h.page}`, h.block_id)}
                              style={{
                                textAlign: 'left',
                                padding: '7px 9px',
                                borderRadius: 10,
                                border: '1px solid #e2e8f0',
                                background: '#f8fafc',
                                cursor: 'pointer',
                              }}
                            >
                              <div style={{ fontSize: 11, color: '#2563eb', fontWeight: 600, marginBottom: 2 }}>
                                第 {h.page} 页 {h.section ? `· ${h.section.slice(0, 16)}` : ''}
                              </div>
                              <div style={{ fontSize: 12, color: '#334155', lineHeight: 1.5 }}>{h.snippet}</div>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  ),
                },
              ]}
            />
          </Card>
        )}

        {/* 中：PDF 原生画布（适应宽度永不裁切 + 柔和珍珠灰蓝纸托背景） */}
        <div
          ref={pdfWrapRef}
          style={{
            position: 'relative',
            height: '100%',
            minHeight: 0,
            overflow: 'hidden',
            background: '#e8eef7',
            borderRadius: 22,
            border: '1px solid rgba(255, 255, 255, 0.9)',
            boxShadow: 'inset 0 2px 10px rgba(15, 23, 42, 0.04)',
            display: 'flex',
          }}
        >
          {regionSelectMode && (
            <div
              style={{
                position: 'absolute',
                top: 10,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 9,
                padding: '5px 12px',
                borderRadius: 999,
                background: 'rgba(109, 40, 217, 0.94)',
                color: '#ffffff',
                fontSize: 12,
                fontWeight: 500,
                boxShadow: '0 6px 18px rgba(109, 40, 217, 0.28)',
                whiteSpace: 'nowrap',
              }}
            >
              在下方 PDF 拖动框选任意图片/表格/小字区域，释放即可高清放大 + AI 译解
            </div>
          )}
          {!regionSelectMode && (
            <div style={{ position: 'absolute', top: 10, left: 12, zIndex: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className={`sa-filter-btn ${showPins ? 'is-active' : ''}`}
                style={{ padding: '1px 9px', fontSize: 11.5, lineHeight: '20px', backdropFilter: 'blur(8px)' }}
                title="切换显示/隐藏 PDF 页边配对序号"
                onClick={() => setShowPins((v) => !v)}
              >
                {showPins ? '编号: 开' : '编号: 关'}
              </button>
              {jumpBackStack.length > 0 && (() => {
                const last = jumpBackStack[jumpBackStack.length - 1]
                return (
                  <span className="sa-jump-back-pill" title={`点击或按 Alt+Backspace 返回跳转前位置（来源：${last.label}）`}>
                    <button
                      type="button"
                      className="sa-jump-back-btn"
                      onClick={handleJumpBack}
                    >
                      <ArrowLeft size={12} />
                      <span>返回原处 (p.{last.page})</span>
                    </button>
                    <button
                      type="button"
                      className="sa-jump-back-x"
                      aria-label="清空返回历史"
                      onClick={() => setJumpBackStack([])}
                    >
                      <X size={11} />
                    </button>
                  </span>
                )
              })()}
            </div>
          )}
          {!regionSelectMode && activeBbox && activeBbox.length === 4 && (
            <div style={{ position: 'absolute', top: 10, right: 12, zIndex: 5 }}>
              <Tag
                color="warning"
                closable
                closeIcon={<X size={12} />}
                onClose={() => {
                  setActiveBbox(undefined)
                  setActiveCaptionBbox(undefined)
                }}
                style={{
                  borderRadius: 999,
                  boxShadow: '0 4px 12px rgba(15, 23, 42, 0.1)',
                  margin: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                {activeFocusedNum ? `已配对 #${activeFocusedNum}` : '已定位原文高亮'}
              </Tag>
            </div>
          )}
          <div
            ref={pdfScrollRef}
            style={{
              flex: 1,
              minHeight: 0,
              overflow: 'auto',
              padding: 16,
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'flex-start',
            }}
            onScroll={handlePdfScrollSync}
            onWheel={(e) => {
              if (!e.ctrlKey && !e.metaKey) return
              e.preventDefault()
              const base = scaleMode === 'fit' ? effectiveScale : scaleMode
              const next = Math.max(0.5, Math.min(2.4, Number((base + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2))))
              setScaleMode(next)
            }}
            onMouseUp={regionSelectMode ? undefined : handleTextSelect}
          >
            <div
              style={{
                position: 'relative',
                boxShadow: '0 10px 30px rgba(15, 23, 42, 0.14)',
                borderRadius: 6,
                overflow: 'visible',
                background: '#fff',
                cursor: regionSelectMode ? 'crosshair' : 'default',
                userSelect: regionSelectMode ? 'none' : 'auto',
              }}
              onClick={(e) => {
                if (regionSelectMode) return
                const sel = window.getSelection()?.toString().trim() || ''
                if (sel.length >= 2) return
                // 支持直接点击 PDF textLayer 内的 [11] 引文标签跳往文末对应参考文献
                const targetEl = e.target as HTMLElement | null
                if (targetEl && targetEl.closest('.textLayer')) {
                  const spanTxt = (targetEl.textContent || '').trim()
                  const citeMatch = spanTxt.match(/^\[(\d+)(?:\s*,.*)?\]$/)
                  if (citeMatch) {
                    const refIdx = Number(citeMatch[1])
                    const foundRef = references.find((r) => r.idx === refIdx)
                    if (foundRef?.page) {
                      setActiveRightTab('citations')
                      setActiveRefIdx(refIdx)
                      jumpWithHistory(foundRef.page, foundRef.bbox, `原文 [${refIdx}]`)
                      return
                    }
                  }
                }
                const rect = e.currentTarget.getBoundingClientRect()
                const px = (e.clientX - rect.left) / Math.max(0.01, sx)
                const py = (e.clientY - rect.top) / Math.max(0.01, sy)
                let best: TransItem | null = null
                let bestArea = Infinity
                for (const it of currentPageItems) {
                  const boxes = [it.bbox, it.caption_bbox].filter((b): b is number[] => Boolean(b && b.length === 4))
                  for (const bb of boxes) {
                    if (px >= bb[0] - 6 && px <= bb[2] + 6 && py >= bb[1] - 6 && py <= bb[3] + 6) {
                      const area = Math.max(1, (bb[2] - bb[0]) * (bb[3] - bb[1]))
                      if (area < bestArea) {
                        bestArea = area
                        best = it
                      }
                    }
                  }
                }
                if (best) focusFromPdfPin(best)
              }}
              onMouseDown={(e) => {
                if (!regionSelectMode) return
                const rect = e.currentTarget.getBoundingClientRect()
                const pt = {
                  x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
                  y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
                }
                setDragStart(pt)
                setDragCur(pt)
              }}
              onMouseMove={(e) => {
                if (!regionSelectMode || !dragStart) return
                const rect = e.currentTarget.getBoundingClientRect()
                setDragCur({
                  x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
                  y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
                })
              }}
              onMouseUp={(e) => {
                if (!regionSelectMode || !dragStart) return
                const rect = e.currentTarget.getBoundingClientRect()
                const endPt = {
                  x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
                  y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
                }
                const x0Css = Math.min(dragStart.x, endPt.x)
                const y0Css = Math.min(dragStart.y, endPt.y)
                const x1Css = Math.max(dragStart.x, endPt.x)
                const y1Css = Math.max(dragStart.y, endPt.y)
                setDragStart(null)
                setDragCur(null)
                if (x1Css - x0Css < 18 || y1Css - y0Css < 18) return
                const pdfBox = [
                  Number((x0Css / Math.max(0.01, sx)).toFixed(1)),
                  Number((y0Css / Math.max(0.01, sy)).toFixed(1)),
                  Number((x1Css / Math.max(0.01, sx)).toFixed(1)),
                  Number((y1Css / Math.max(0.01, sy)).toFixed(1)),
                ]
                setRegionSelectMode(false)
                setActiveBbox(pdfBox)
                openRegionInspector({
                  title: `第 ${page} 页自定义框选区域 · 高清精看与 AI 译解`,
                  page,
                  bbox: pdfBox,
                  autoExplain: true,
                })
              }}
            >
              <canvas ref={canvasRef} style={{ display: 'block', borderRadius: 6 }} />
              <div
                ref={textLayerRef}
                className="textLayer"
                style={{ pointerEvents: regionSelectMode ? 'none' : 'auto' }}
              />

              {/* 左侧 PDF 页边双向序号锚点 #1 #2 #3...（自动跳过参考文献与元信息避免扎堆，并支持直接点击 PDF 任意段落同步定位） */}
              {!regionSelectMode &&
                showPins &&
                (() => {
                  const placed: Array<{ left: number; top: number }> = []
                  return currentPageItems.map((it) => {
                    const num = pageOrderMap.get(it.block_id)
                    if (!num || !it.bbox || it.bbox.length !== 4) return null
                    // 左栏/通栏块放左页边，双栏右栏块或并排右图放右页边空白区，绝不压中缝文字也不溢出画布
                    const isRightCol = it.bbox[0] >= viewportDims.pdfW * 0.45
                    const leftPx = isRightCol
                      ? Math.min(viewportDims.width - 20, it.bbox[2] * sx + 5)
                      : Math.max(2, it.bbox[0] * sx - 22)
                    let topPx = Math.max(2, it.bbox[1] * sy)
                    for (const prev of placed) {
                      if (Math.abs(prev.left - leftPx) < 24 && Math.abs(prev.top - topPx) < 19) {
                        topPx = prev.top + 19
                      }
                    }
                    placed.push({ left: leftPx, top: topPx })
                    const isAct = focusedBlockId === it.block_id
                    const typeMeta = BLOCK_TYPE_META[it.type] || BLOCK_TYPE_META.text
                    return (
                      <Tooltip
                        key={`pin-${it.block_id}`}
                        title={`#${num} ${typeMeta.label} · 点击在右侧定位对应内容`}
                        placement="right"
                      >
                        <button
                          type="button"
                          className={`sa-pdf-anchor-badge ${typeMeta.cls} ${isAct ? 'is-active' : ''}`}
                          style={{ left: leftPx, top: topPx }}
                          onClick={(ev) => {
                            ev.stopPropagation()
                            focusFromPdfPin(it)
                          }}
                        >
                          {num}
                        </button>
                      </Tooltip>
                    )
                  })
                })()}

              {highlightStyle && (
                <div
                  style={{
                    position: 'absolute',
                    ...highlightStyle,
                    background: 'rgba(217, 119, 6, 0.16)',
                    border: '2px solid #d97706',
                    borderRadius: 5,
                    pointerEvents: 'none',
                    zIndex: 3,
                  }}
                >
                  {activeFocusedNum && (
                    <span
                      style={{
                        position: 'absolute',
                        top: -10,
                        right: -2,
                        background: '#d97706',
                        color: '#fff',
                        fontSize: 10,
                        fontWeight: 700,
                        padding: '0 6px',
                        lineHeight: '16px',
                        borderRadius: 999,
                      }}
                    >
                      #{activeFocusedNum}
                    </span>
                  )}
                </div>
              )}
              {captionHighlightStyle && (
                <div
                  style={{
                    position: 'absolute',
                    ...captionHighlightStyle,
                    background: 'rgba(124, 58, 237, 0.08)',
                    border: '1.5px dashed #7c3aed',
                    borderRadius: 5,
                    pointerEvents: 'none',
                    zIndex: 3,
                  }}
                />
              )}
              {dragRectCss && (
                <div
                  style={{
                    position: 'absolute',
                    ...dragRectCss,
                    background: 'rgba(124, 58, 237, 0.16)',
                    border: '2px dashed #7c3aed',
                    borderRadius: 4,
                    pointerEvents: 'none',
                    zIndex: 10,
                  }}
                />
              )}
            </div>
          </div>

          {/* 划选文字后立即浮现的悬浮操作条（支持划词翻译与摘录进笔记） */}
          {selectedText && (
            <div className="sa-floating-sel">
              <Text ellipsis style={{ maxWidth: 180, fontSize: 12, color: '#334155' }} title={selectedText}>
                已选：{selectedText}
              </Text>
              <Popover
                open={Boolean(snippetResult)}
                onOpenChange={(o) => !o && setSnippetResult(null)}
                placement="top"
                title="划词学术翻译"
                content={
                  snippetResult && (
                    <div style={{ maxWidth: 360 }}>
                      <p style={{ margin: '0 0 8px', fontSize: 13.5, lineHeight: 1.7 }}>{snippetResult.translation}</p>
                      {snippetResult.terms.length > 0 && (
                        <Space wrap size={[4, 4]}>
                          {snippetResult.terms.map((t, i) => (
                            <span key={i} className="sa-pill primary">
                              {t.en} → {t.zh}
                            </span>
                          ))}
                        </Space>
                      )}
                    </div>
                  )
                }
              >
                <Button
                  size="small"
                  type="primary"
                  loading={snippetLoading}
                  icon={<Languages size={13} />}
                  onClick={() => void runSnippetTranslate()}
                >
                  划词翻译
                </Button>
              </Popover>
              <Button size="small" icon={<StickyNote size={13} />} onClick={appendSelectionToNote}>
                记入笔记
              </Button>
              {onAskExcerpt && paperId && (
                <Button
                  size="small"
                  icon={<MessageSquareText size={13} />}
                  onClick={() => {
                    onAskExcerpt({
                      paperId,
                      paperTitle: currentPaper?.title || currentPaper?.filename || '',
                      page,
                      bbox: activeBbox,
                      excerpt: selectedText,
                      prompt: `请结合本文上下文，通俗解释下面这段话（或公式）的含义及在整体方法中的作用：\n> ${selectedText}`,
                    })
                    setSelectedText('')
                    setSnippetResult(null)
                  }}
                >
                  问这一段
                </Button>
              )}
              {onSendToPolish && (
                <Button
                  size="small"
                  icon={<Sparkles size={13} />}
                  onClick={() => {
                    onSendToPolish(selectedText, paperId || undefined)
                    setSelectedText('')
                    setSnippetResult(null)
                  }}
                >
                  送去润色
                </Button>
              )}
              <Button
                size="small"
                type="text"
                icon={<X size={13} />}
                onClick={() => {
                  setSelectedText('')
                  setSnippetResult(null)
                }}
              />
            </div>
          )}
        </div>

        {/* 可拖拽中英双栏分栏把手（双击恢复 51% : 49%） */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整原文与译文宽度比例"
          title="左右拖动调整中英双栏宽度比例（双击恢复默认 51:49）"
          className={`sa-reader-splitter ${isDraggingSplit ? 'is-dragging' : ''}`}
          onPointerDown={handleSplitterPointerDown}
          onDoubleClick={() => setSplitRatio(0.51)}
        >
          <span className="sa-splitter-handle" />
          {isDraggingSplit && (
            <span className="sa-splitter-badge">
              {Math.round(splitRatio * 100)}% : {Math.round((1 - splitRatio) * 100)}%
            </span>
          )}
        </div>

        {/* 右：清晰杂志级译文阅读区 + 双向引用区 */}
        <Card
          className="sa-panel"
          size="small"
          style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden' }}
          styles={{
            body: {
              flex: 1,
              minHeight: 0,
              padding: '4px 14px 12px',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            },
          }}
        >
          <Tabs
            className="sa-fill-tabs"
            size="small"
            tabBarGutter={14}
            activeKey={activeRightTab}
            onChange={(k) => setActiveRightTab(k as 'bilingual' | 'citations' | 'notes')}
            tabBarExtraContent={
              activeRightTab === 'bilingual' ? (
                <Space size={10}>
                  <Tooltip title="开启后，上下滚动左栏 PDF 或右栏译文时另一栏平滑双向同步跟随">
                    <Space size={4}>
                      <Text type="secondary" style={{ fontSize: 11.5 }}>
                        联动
                      </Text>
                      <Switch size="small" checked={syncScroll} onChange={setSyncScroll} />
                    </Space>
                  </Tooltip>
                  <Tooltip title="开启后，每翻到未翻译的新页或切换论文时自动即时翻译该页正文/图注/提示框（参考文献页可点按钮手动强译）">
                    <Space size={4}>
                      <Text type="secondary" style={{ fontSize: 11.5 }}>
                        自动译
                      </Text>
                      <Switch
                        size="small"
                        checked={autoTranslatePage}
                        onChange={(checked) => {
                          setAutoTranslatePage(checked)
                          if (checked && paperId) {
                            autoAttemptedRef.current.delete(`${paperId}:${page}`)
                            setPageTranslateError(null)
                          }
                        }}
                      />
                    </Space>
                  </Tooltip>
                </Space>
              ) : null
            }
            items={[
              {
                key: 'bilingual',
                label: '译文',
                children: (
                  <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden', gap: 8 }}>
                    {/* 顶部轻量控制条：当前页/全文范围 + 页内找词 + 纯译文/上下/左右排版切换 */}
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 6,
                        flexShrink: 0,
                      }}
                    >
                      <Space size={6} wrap>
                        <button
                          type="button"
                          className={`sa-filter-btn ${onlyCurrentPage ? 'is-active' : ''}`}
                          style={{ padding: '1px 10px', fontSize: 12 }}
                          onClick={() => setOnlyCurrentPage(true)}
                        >
                          第 {page} 页 ({currentPageItems.length} 段)
                        </button>
                        <button
                          type="button"
                          className={`sa-filter-btn ${!onlyCurrentPage ? 'is-active' : ''}`}
                          style={{ padding: '1px 10px', fontSize: 12 }}
                          onClick={() => setOnlyCurrentPage(false)}
                        >
                          已加载全文
                        </button>
                        <Input
                          size="small"
                          allowClear
                          prefix={<Search size={12} style={{ color: '#94a3b8' }} />}
                          placeholder="找词…"
                          value={textFilter}
                          onChange={(e) => setTextFilter(e.target.value)}
                          style={{ width: 112 }}
                        />
                      </Space>
                      <Segmented
                        size="small"
                        value={readMode}
                        onChange={(v) => setReadMode(v as ReadLayoutMode)}
                        options={[
                          { value: 'zh', label: '纯译文' },
                          { value: 'stack', label: '上下' },
                          { value: 'side', label: '左右' },
                        ]}
                      />
                    </div>

                    {/* AI 一分钟速读卡（可随时展开/收起） */}
                    {summaryOpen && (
                      <div
                        style={{
                          padding: '12px 14px',
                          borderRadius: 16,
                          background: 'linear-gradient(135deg, #fffbeb 0%, #f5f3ff 100%)',
                          border: '1px solid #fde68a',
                          flexShrink: 0,
                          maxHeight: 240,
                          overflowY: 'auto',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                          <span className="sa-pill warn" style={{ fontWeight: 600 }}>
                            <Sparkles size={12} /> AI 一分钟速读卡
                          </span>
                          <Button size="small" type="text" icon={<X size={13} />} onClick={() => setSummaryOpen(false)} />
                        </div>
                        {summaryLoading || !paperId || !summaryMap[paperId] ? (
                          <Text type="secondary" style={{ fontSize: 12.5 }}>
                            正在基于全文结构提炼核心研究问题、方法与实验结论…
                          </Text>
                        ) : (
                          <div style={{ fontSize: 12.5, lineHeight: 1.65, color: '#334155', display: 'flex', flexDirection: 'column', gap: 5 }}>
                            <div>
                              <Text strong style={{ color: '#1d4ed8' }}>一句话看懂：</Text>
                              {summaryMap[paperId].one_liner}
                            </div>
                            <div>
                              <Text strong>研究问题：</Text>
                              {summaryMap[paperId].problem}
                            </div>
                            <div>
                              <Text strong>核心方法：</Text>
                              {summaryMap[paperId].method}
                            </div>
                            <div>
                              <Text strong>主要结论：</Text>
                              {summaryMap[paperId].findings}
                            </div>
                            {summaryMap[paperId].limitations && (
                              <div>
                                <Text strong>局限与边界：</Text>
                                {summaryMap[paperId].limitations}
                                {onSendToIdea && (
                                  <Button
                                    size="small"
                                    type="link"
                                    style={{ padding: '0 0 0 8px', height: 'auto', fontSize: 12 }}
                                    onClick={() =>
                                      onSendToIdea(
                                        `基于论文《${formatPaperTitle(currentPaper?.title || '')}》的局限切入改进：${summaryMap[paperId].limitations}`,
                                        paperId ? [paperId] : [],
                                      )
                                    }
                                  >
                                    基于局限发散灵感 →
                                  </Button>
                                )}
                              </div>
                            )}
                            <div style={{ display: 'flex', gap: 8, paddingTop: 4, flexWrap: 'wrap' }}>
                              <Button
                                size="small"
                                icon={<StickyNote size={12} />}
                                loading={savingNote}
                                onClick={() => {
                                  const s = summaryMap[paperId]
                                  const snippet = [
                                    `### AI 速读提炼`,
                                    `- **一句话**：${s.one_liner}`,
                                    `- **研究问题**：${s.problem}`,
                                    `- **核心方法**：${s.method}`,
                                    `- **主要结论**：${s.findings}`,
                                    s.limitations ? `- **局限边界**：${s.limitations}` : '',
                                  ]
                                    .filter(Boolean)
                                    .join('\n')
                                  const next = `${noteText ? `${noteText.trim()}\n\n` : ''}${snippet}`
                                  setNoteText(next)
                                  setActiveRightTab('notes')
                                  void savePaperNote(next, noteTags)
                                }}
                              >
                                一键存入笔记
                              </Button>
                              {onSendToOutline && (
                                <Button
                                  size="small"
                                  type="primary"
                                  ghost
                                  onClick={() => {
                                    const s = summaryMap[paperId]
                                    onSendToOutline(
                                      `《${formatPaperTitle(currentPaper?.title || '')}》核心要点：\n问题：${s.problem}\n方法：${s.method}\n结论：${s.findings}`,
                                      paperId || undefined,
                                    )
                                  }}
                                >
                                  带入论文大纲
                                </Button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 后台翻译实时进度条（带停止按钮，边译边刷出中文） */}
                    {bgTask && (
                      <div
                        style={{
                          padding: '8px 12px',
                          borderRadius: 14,
                          background: 'linear-gradient(135deg, #eff6ff 0%, #f5f3ff 100%)',
                          border: '1px solid #bfdbfe',
                          flexShrink: 0,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                          <Text style={{ fontSize: 12, color: '#1d4ed8', fontWeight: 500 }}>
                            <Sparkles size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                            {bgTask.message}
                          </Text>
                          <Button
                            size="small"
                            danger
                            type="text"
                            icon={<Square size={11} />}
                            onClick={() => void stopBackgroundTranslate()}
                            style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                          >
                            停止
                          </Button>
                        </div>
                        <Progress percent={bgTask.progress} size="small" showInfo={false} strokeColor="#2563eb" />
                      </div>
                    )}

                    {/* 当前页实时翻译进行中提示（自动译/手动译均即时可见，告别无反馈干等） */}
                    {pageTranslating === page && !bgTask && (
                      <div
                        style={{
                          padding: '9px 14px',
                          borderRadius: 14,
                          background: 'linear-gradient(135deg, #eff6ff 0%, #f0f9ff 100%)',
                          border: '1px solid #93c5fd',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          flexShrink: 0,
                        }}
                      >
                        <Spin size="small" />
                        <span style={{ fontSize: 12.5, color: '#1d4ed8', fontWeight: 500 }}>
                          正在实时翻译第 {page} 页（约 2~5 秒，译完即原位显示中文）…
                        </span>
                      </div>
                    )}

                    {/* 翻译失败/超时显性报错与一键重试条（彻底告别静默吞错） */}
                    {pageTranslateError && pageTranslateError.page === page && pageTranslating !== page && !bgTask && (
                      <div
                        style={{
                          padding: '9px 14px',
                          borderRadius: 14,
                          background: '#fef2f2',
                          border: '1px solid #fecaca',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 8,
                          flexShrink: 0,
                        }}
                      >
                        <span style={{ fontSize: 12.5, color: '#b91c1c' }}>
                          {pageTranslateError.message}
                        </span>
                        <Button
                          size="small"
                          danger
                          type="primary"
                          icon={<RefreshCw size={12} />}
                          onClick={() => {
                            if (paperId) autoAttemptedRef.current.delete(`${paperId}:${page}`)
                            void translatePageNow(page, { force: currentPageUntranslated === 0 })
                          }}
                        >
                          重试翻译第 {page} 页
                        </Button>
                      </div>
                    )}

                    {/* 当本页存在未翻译正文/提示框/图注时，给出清晰的一键动作卡（当前页与全文模式均可见） */}
                    {currentPageUntranslated > 0 && pageTranslating !== page && !bgTask && (
                      <div
                        style={{
                          padding: '10px 14px',
                          borderRadius: 16,
                          background: 'linear-gradient(135deg, #f8fbff 0%, #eef4ff 100%)',
                          border: '1px solid #bfdbfe',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 8,
                          flexShrink: 0,
                        }}
                      >
                        <div style={{ fontSize: 12.5, color: '#334155' }}>
                          第 <b>{page}</b> 页还有 <b>{currentPageUntranslated}</b> 段未译（按页翻译约 2 秒，不浪费额度）
                        </div>
                        <Button
                          size="small"
                          type="primary"
                          icon={<Languages size={13} />}
                          onClick={() => void translatePageNow(page, { force: false })}
                        >
                          立即翻译第 {page} 页
                        </Button>
                      </div>
                    )}

                    {/* 当本页为参考文献/元信息/表格/公式页（默认保留英文原目）时，依然提供显眼的一键手动强译入口，永不封死用户 */}
                    {onlyCurrentPage &&
                      currentPageUntranslated === 0 &&
                      currentPageManualUntranslated > 0 &&
                      pageTranslating !== page &&
                      !bgTask && (
                        <div
                          style={{
                            padding: '8px 14px',
                            borderRadius: 14,
                            background: '#f8fafc',
                            border: '1px solid #e2e8f0',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: 8,
                            flexShrink: 0,
                          }}
                        >
                          <div style={{ fontSize: 12, color: '#475569' }}>
                            {isCurrentPageRefOnly
                              ? `第 ${page} 页有 ${currentPageManualUntranslated} 条参考文献默认保留英文原目，也可一键译为中文`
                              : `第 ${page} 页有 ${currentPageManualUntranslated} 处表格/公式/元信息默认保留原文，也可一键译为中文`}
                          </div>
                          <Button
                            size="small"
                            type="primary"
                            ghost
                            icon={<Languages size={12} />}
                            onClick={() => void translatePageNow(page, { force: true, retranslate: false })}
                          >
                            强制翻译第 {page} 页
                          </Button>
                        </div>
                      )}

                    {/* 主译文滚动阅读流：无框杂志连贯排版 + 护眼纸张 + 悬浮同步 PDF 高亮与一键「问这一段」 */}
                    <div
                      ref={transScrollRef}
                      className={`sa-reader-paper-${paperTheme}`}
                      style={{
                        flex: 1,
                        minHeight: 0,
                        overflowY: 'auto',
                        padding: '8px 10px 14px',
                        borderRadius: 16,
                        fontSize,
                      }}
                      onScroll={handleTransScrollSync}
                      onMouseUp={handleTextSelect}
                    >
                      {pageLoading && visibleTrans.length === 0 ? (
                        <div style={{ textAlign: 'center', padding: '48px 16px' }}>
                          <Spin />
                          <div style={{ marginTop: 10, color: '#64748b', fontSize: 12.5 }}>
                            正在加载第 {page} 页原文与双语对齐块…
                          </div>
                        </div>
                      ) : visibleTrans.length === 0 ? (
                        <Empty
                          description={
                            onlyCurrentPage
                              ? `第 ${page} 页为纯图表/空白页，暂无可提取正文（可用顶栏「框选读图」AI 翻译整页）`
                              : '暂无可展示的正文段落'
                          }
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                        />
                      ) : (
                        <>
                          {onlyCurrentPage && (
                            <div className="sa-page-divider">
                              {isCurrentPageRefOnly
                                ? `第 ${page} 页 · 参考文献（共 ${visibleTrans.length} 条 · 可点单条「手动译」或上方「强制翻译」）`
                                : `第 ${page} 页 · 共 ${visibleTrans.length} 处阅读块 · 点击左侧 PDF 任意位置同步定位`}
                            </div>
                          )}
                          {visibleTrans.map((it, idx) => {
                            const prevPage = idx > 0 ? visibleTrans[idx - 1].page : it.page
                            const showPageBreak = !onlyCurrentPage && idx > 0 && it.page !== prevPage
                            const prevSec = idx > 0 ? visibleTrans[idx - 1].section : ''
                            const showSecHeader = it.section && it.section !== prevSec
                            const isFocused = focusedBlockId === it.block_id
                            const isUntranslated = itemNeedsTranslation(it)
                            const canManualTrans = itemCanManualTranslate(it)
                            const pairNum = it.page === page ? pageOrderMap.get(it.block_id) : undefined
                            const typeMeta = it.is_prompt_box
                              ? { label: '示例/提示框', cls: 'is-table' }
                              : BLOCK_TYPE_META[it.type] || BLOCK_TYPE_META.text
                            const hasVisualCrop = Boolean(it.image_url && it.bbox?.length === 4)
                            const isVisualRich = it.type === 'figure' || it.type === 'table' || it.type === 'formula'
                            const showInlineVisualCard =
                              hasVisualCrop && (it.type === 'figure' || (it.type === 'table' && Boolean(it.is_visual_table)))
                            const showVisualFormulaCrop =
                              hasVisualCrop && it.type === 'formula' && Boolean(it.formula_is_visual)
                            const isOriginalKept = !it.translation && !isUntranslated
                            const keptReasonLabel =
                              it.type === 'formula'
                                ? '公式原样保留'
                                : it.type === 'reference'
                                  ? '英文原目保留'
                                  : it.type === 'meta'
                                    ? '元信息原文保留'
                                    : it.type === 'table'
                                      ? '原表数据保留'
                                      : '原文直读'

                            return (
                              <React.Fragment key={it.block_id}>
                                {showPageBreak && <div className="sa-page-divider">第 {it.page} 页</div>}
                                {showSecHeader && (
                                  <div className="sa-trans-section-divider">
                                    <span>{it.section}</span>
                                    <span style={{ fontWeight: 400, color: '#94a3b8' }}>p.{it.page}</span>
                                  </div>
                                )}

                                {readMode === 'side' ? (
                                  <div
                                    data-block-id={it.block_id}
                                    className={`sa-bilingual-row ${isFocused ? 'is-active' : ''}`}
                                    onClick={() => jumpToPage(it.page, it.bbox, it.block_id, it.caption_bbox)}
                                    style={{ cursor: 'pointer' }}
                                  >
                                    <div className="sa-bilingual-cell">
                                      <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 4 }}>
                                        {pairNum ? `#${pairNum} · ` : ''}p.{it.page} · {typeMeta.label}原文
                                      </div>
                                      {(it.type === 'figure' || (it.type === 'table' && Boolean(it.is_visual_table))) && hasVisualCrop && (
                                        <div
                                          className="sa-figure-img-wrap"
                                          style={{ marginBottom: 8, borderRadius: 8, border: '1px solid #e2e8f0' }}
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            openRegionInspector({
                                              title: `#${pairNum ?? ''} ${typeMeta.label}高清精看（第 ${it.page} 页）`,
                                              page: it.page,
                                              bbox: it.bbox,
                                              blockId: it.block_id,
                                              initialExplanation: it.vlm_explanation,
                                            })
                                          }}
                                        >
                                          <img src={withAuthToken(it.image_url!)} alt="原图裁剪" />
                                        </div>
                                      )}
                                      {showVisualFormulaCrop ? (
                                        <div
                                          className="sa-formula-img-card"
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            openRegionInspector({
                                              title: `#${pairNum ?? ''} 公式高清精看（第 ${it.page} 页）`,
                                              page: it.page,
                                              bbox: it.bbox,
                                              blockId: it.block_id,
                                              initialExplanation: it.vlm_explanation,
                                            })
                                          }}
                                        >
                                          <img src={withAuthToken(it.image_url!)} alt="公式原图裁剪" />
                                        </div>
                                      ) : it.type === 'formula' ? (
                                        <MarkdownView content={it.source} />
                                      ) : (
                                        renderSourceWithCiteJumps(it.source)
                                      )}
                                    </div>
                                    <div className="sa-bilingual-cell zh">
                                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 6, flexWrap: 'wrap' }}>
                                        <span style={{ fontSize: 11, color: isOriginalKept ? '#64748b' : '#0d9488', fontWeight: 600 }}>
                                          {isOriginalKept ? keptReasonLabel : '中文译文'}
                                        </span>
                                        <Space size={4}>
                                          {isVisualRich && it.bbox?.length === 4 && (
                                            <Button
                                              size="small"
                                              type="link"
                                              loading={vlmLoadingId === it.block_id}
                                              style={{ padding: 0, height: 18, fontSize: 11.5, color: '#7c3aed' }}
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                void explainBlockInline(it)
                                              }}
                                            >
                                              AI 读图译解
                                            </Button>
                                          )}
                                          {canManualTrans && (
                                            <Button
                                              size="small"
                                              type="link"
                                              loading={blockTranslatingId === it.block_id}
                                              style={{
                                                padding: 0,
                                                height: 18,
                                                fontSize: 11.5,
                                                color: isUntranslated ? '#2563eb' : !it.translation ? '#0284c7' : '#64748b',
                                              }}
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                void translateOneBlock(it, {
                                                  force: true,
                                                  retranslate: Boolean(it.translation && !isUntranslated),
                                                })
                                              }}
                                            >
                                              {isUntranslated ? '译本段' : !it.translation ? '手动译' : '重译'}
                                            </Button>
                                          )}
                                        </Space>
                                      </div>
                                      {it.translation ? (
                                        <div className="sa-trans-zh" style={{ fontSize }}>
                                          {renderTranslationWithCiteJumps(it.translation)}
                                        </div>
                                      ) : isOriginalKept ? (
                                        <Text type="secondary" style={{ fontSize: 12 }}>
                                          {keptReasonLabel}（无需翻译）
                                        </Text>
                                      ) : (
                                        <Text type="secondary" style={{ fontSize: 12 }}>
                                          尚未翻译
                                        </Text>
                                      )}
                                      {it.vlm_explanation && (
                                        <div className="sa-vlm-box">
                                          <MarkdownView content={it.vlm_explanation} />
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                ) : (
                                  <div
                                    data-block-id={it.block_id}
                                    className={`sa-editorial-block ${typeMeta.cls} ${isFocused ? 'is-focused' : ''}`}
                                    onClick={() => jumpToPage(it.page, it.bbox, it.block_id, it.caption_bbox)}
                                    onMouseEnter={() => {
                                      if (it.page === page && it.bbox?.length === 4) {
                                        setActiveBbox(it.bbox)
                                        setActiveCaptionBbox(it.caption_bbox?.length === 4 ? it.caption_bbox : undefined)
                                        setFocusedBlockId(it.block_id)
                                      }
                                    }}
                                  >
                                    {/* 顶部编号配对与动作微栏：左侧 #N 与 PDF 页边编号一一对应，右侧按钮永不遮挡正文 */}
                                    <div
                                      style={{
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        gap: 6,
                                        marginBottom: 5,
                                        flexWrap: 'wrap',
                                      }}
                                    >
                                      <Space size={6} align="center">
                                        <span className={`sa-block-idx-chip ${typeMeta.cls}`}>
                                          {pairNum ? `#${pairNum} · ` : ''}
                                          {typeMeta.label}
                                        </span>
                                        {isOriginalKept && (
                                          <span style={{ fontSize: 11, color: '#94a3b8' }}>
                                            {keptReasonLabel}
                                          </span>
                                        )}
                                      </Space>
                                      <div className="sa-block-actions" style={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
                                        {hasVisualCrop && (
                                          <Button
                                            size="small"
                                            type="text"
                                            icon={<ZoomIn size={12} />}
                                            style={{ height: 22, padding: '0 6px', fontSize: 11, color: '#0284c7' }}
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              openRegionInspector({
                                                title: `#${pairNum ?? ''} ${typeMeta.label}高清精看（第 ${it.page} 页）`,
                                                page: it.page,
                                                bbox: it.bbox,
                                                blockId: it.block_id,
                                                initialExplanation: it.vlm_explanation,
                                              })
                                            }}
                                          >
                                            高清原图
                                          </Button>
                                        )}
                                        {isVisualRich && it.bbox?.length === 4 && (
                                          <Button
                                            size="small"
                                            type="text"
                                            loading={vlmLoadingId === it.block_id}
                                            icon={<Eye size={12} />}
                                            style={{ height: 22, padding: '0 6px', fontSize: 11, color: '#6d28d9' }}
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              void explainBlockInline(it)
                                            }}
                                          >
                                            {it.vlm_explanation ? '重新读图' : 'AI 读图译解'}
                                          </Button>
                                        )}
                                        {it.type === 'table' && Boolean(it.table_markdown) && (
                                          <Button
                                            size="small"
                                            type="text"
                                            style={{ height: 22, padding: '0 6px', fontSize: 11, color: '#0d9488' }}
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              setShowTableCropIds((prev) => ({ ...prev, [it.block_id]: !prev[it.block_id] }))
                                            }}
                                          >
                                            {showTableCropIds[it.block_id] ? '收起文本表格' : '查看文本表格'}
                                          </Button>
                                        )}
                                        {canManualTrans && (
                                          <Button
                                            size="small"
                                            type="text"
                                            loading={blockTranslatingId === it.block_id}
                                            icon={it.translation && !isUntranslated ? <RefreshCw size={11} /> : <Languages size={12} />}
                                            style={{
                                              height: 22,
                                              padding: '0 6px',
                                              fontSize: 11,
                                              color: isUntranslated ? '#2563eb' : !it.translation ? '#0284c7' : '#64748b',
                                            }}
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              void translateOneBlock(it, {
                                                force: true,
                                                retranslate: Boolean(it.translation && !isUntranslated),
                                              })
                                            }}
                                          >
                                            {isUntranslated ? '译本段' : !it.translation ? '手动译' : '重译'}
                                          </Button>
                                        )}
                                        {onAskExcerpt && paperId && it.type !== 'meta' && (
                                          <Button
                                            size="small"
                                            type="text"
                                            icon={<MessageSquareText size={12} />}
                                            style={{ height: 22, padding: '0 6px', fontSize: 11, color: '#7c3aed' }}
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              onAskExcerpt({
                                                paperId,
                                                paperTitle: currentPaper?.title || currentPaper?.filename || '',
                                                page: it.page,
                                                bbox: it.bbox,
                                                excerpt: it.source,
                                                prompt: `请结合论文全文通俗解析第 ${it.page} 页这一段（或图表/公式）的核心含义、设计动机与实验意义：\n> ${it.source.slice(0, 320)}`,
                                              })
                                            }}
                                          >
                                            问这一段
                                          </Button>
                                        )}
                                      </div>
                                    </div>

                                    {/* 图示 / 原表可视化卡片：原位嵌入 240-DPI 高清裁剪图，点击直接 260-DPI 放大精看 */}
                                    {showInlineVisualCard && (
                                      <div className="sa-figure-card">
                                        <div
                                          className="sa-figure-img-wrap"
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            openRegionInspector({
                                              title: `#${pairNum ?? ''} ${typeMeta.label}高清精看（第 ${it.page} 页）`,
                                              page: it.page,
                                              bbox: it.bbox,
                                              blockId: it.block_id,
                                              initialExplanation: it.vlm_explanation,
                                            })
                                          }}
                                        >
                                          <img src={withAuthToken(it.image_url!)} alt="论文原图/原表高清裁剪" loading="lazy" />
                                        </div>
                                        <div className="sa-figure-bar">
                                          <span>点击{it.type === 'table' ? '表格' : '图片'} 260 DPI 高清放大看清小字</span>
                                          <Button
                                            size="small"
                                            type="primary"
                                            ghost
                                            loading={vlmLoadingId === it.block_id}
                                            icon={<Sparkles size={12} />}
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              void explainBlockInline(it)
                                            }}
                                          >
                                            {it.type === 'table' ? 'AI 读表解读与对比分析' : 'AI 翻译图中全部小字与流程'}
                                          </Button>
                                        </div>
                                      </div>
                                    )}

                                    {/* 复杂多行/矩阵公式原图卡片：避免 PyMuPDF 碎裂分式/下标乱排，原位展示 240-DPI 印刷级公式 */}
                                    {showVisualFormulaCrop && (
                                      <div
                                        className="sa-formula-img-card"
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          openRegionInspector({
                                            title: `#${pairNum ?? ''} 公式高清精看（第 ${it.page} 页）`,
                                            page: it.page,
                                            bbox: it.bbox,
                                            blockId: it.block_id,
                                            initialExplanation: it.vlm_explanation,
                                          })
                                        }}
                                      >
                                        <img src={withAuthToken(it.image_url!)} alt="数学公式高清原图" loading="lazy" />
                                      </div>
                                    )}

                                    {/* 可选展开干净提取的 Markdown 文本表格（方便复制单元格数据） */}
                                    {it.type === 'table' && Boolean(it.table_markdown) && showTableCropIds[it.block_id] && (
                                      <div style={{ margin: '6px 0 8px', overflowX: 'auto' }}>
                                        <MarkdownView content={it.table_markdown!} />
                                      </div>
                                    )}

                                    {(showVisualFormulaCrop && !it.translation) ||
                                    (it.type === 'table' &&
                                      it.is_visual_table &&
                                      !it.is_prompt_box &&
                                      !it.translation &&
                                      /^表格（第\s*\d+\s*页）$/.test(it.source)) ? null : readMode === 'stack' ? (
                                      <>
                                        <div className="sa-trans-en-sub" style={isOriginalKept ? { borderBottom: 'none', paddingBottom: 0, marginBottom: 0 } : undefined}>
                                          {it.type === 'formula' ? (
                                            <MarkdownView content={it.source} />
                                          ) : (
                                            renderSourceWithCiteJumps(it.source)
                                          )}
                                        </div>
                                        {it.translation ? (
                                          <div className="sa-trans-zh" style={{ fontSize }}>
                                            {renderTranslationWithCiteJumps(it.translation)}
                                          </div>
                                        ) : isUntranslated ? (
                                          <Text type="secondary" style={{ fontSize: 12.5 }}>
                                            点击上方「译本段」或「翻译第 {it.page} 页」查看中文
                                          </Text>
                                        ) : null}
                                      </>
                                    ) : it.translation ? (
                                      <div className="sa-trans-zh" style={{ fontSize }}>
                                        {renderTranslationWithCiteJumps(it.translation)}
                                      </div>
                                    ) : (
                                      <div
                                        style={{
                                          color: it.type === 'meta' ? '#64748b' : '#475569',
                                          fontSize: it.type === 'meta' || it.type === 'reference' ? 12.5 : Math.max(13, fontSize - 0.8),
                                          lineHeight: it.type === 'meta' || it.type === 'reference' ? 1.58 : 1.72,
                                          whiteSpace: it.type === 'meta' ? 'pre-line' : undefined,
                                        }}
                                      >
                                        {it.type === 'formula' || it.type === 'table' ? (
                                          <MarkdownView content={it.source} />
                                        ) : (
                                          renderSourceWithCiteJumps(it.source)
                                        )}
                                      </div>
                                    )}

                                    {/* 多模态 VLM 读图翻译与精讲卡片 */}
                                    {it.vlm_explanation && (
                                      <div className="sa-vlm-box" onClick={(e) => e.stopPropagation()}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                                          <span className="sa-pill violet" style={{ fontWeight: 600 }}>
                                            <Sparkles size={11} /> AI 多模态读图译解
                                          </span>
                                          <Button
                                            size="small"
                                            type="link"
                                            loading={vlmLoadingId === it.block_id}
                                            style={{ fontSize: 11.5, padding: 0, height: 20 }}
                                            onClick={() => void explainBlockInline(it, true)}
                                          >
                                            重新解读
                                          </Button>
                                        </div>
                                        <MarkdownView content={it.vlm_explanation} />
                                      </div>
                                    )}
                                  </div>
                                )}
                              </React.Fragment>
                            )
                          })}

                          {/* 底部顺滑翻页条：读完本页译文直接切下一页 */}
                          {onlyCurrentPage && numPages > 1 && (
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '8px 2px 4px',
                              }}
                            >
                              <Button
                                size="small"
                                disabled={page <= 1}
                                icon={<ChevronLeft size={13} />}
                                onClick={() => setPage((p) => Math.max(1, p - 1))}
                              >
                                上一页
                              </Button>
                              <Text type="secondary" style={{ fontSize: 12 }}>
                                第 {page} / {numPages} 页
                              </Text>
                              <Button
                                size="small"
                                type="primary"
                                ghost
                                disabled={page >= numPages}
                                onClick={() => setPage((p) => Math.min(numPages, p + 1))}
                              >
                                下一页 <ChevronRight size={13} style={{ verticalAlign: -2 }} />
                              </Button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ),
              },
              {
                key: 'citations',
                label: `引用 (${references.length})`,
                children: (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0, overflow: 'hidden' }}>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      <Input
                        allowClear
                        size="small"
                        placeholder="按编号或作者标题筛选参考文献…"
                        value={refFilter}
                        onChange={(e) => setRefFilter(e.target.value)}
                        style={{ flex: 1 }}
                      />
                      {onOpenReferences && paperId && references.length > 0 && (
                        <Button size="small" type="primary" ghost onClick={() => onOpenReferences(paperId)}>
                          AI 筛核心引文 →
                        </Button>
                      )}
                    </div>
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 4 }}>
                      {filteredRefs.length === 0 ? (
                        <Empty description="无匹配参考文献" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                      ) : (
                        filteredRefs.map((r) => {
                          const isLong = r.raw_text.length > 220
                          const expanded = Boolean(expandedRefIds[r.id])
                          const shownText = isLong && !expanded ? `${r.raw_text.slice(0, 210)}…` : r.raw_text
                          return (
                            <div
                              key={r.id}
                              style={{
                                padding: '10px 12px',
                                marginBottom: 8,
                                borderRadius: 14,
                                border: `1px solid ${activeRefIdx === r.idx ? '#93c5fd' : 'rgba(226, 232, 240, 0.85)'}`,
                                background: activeRefIdx === r.idx ? '#eff6ff' : '#fff',
                                fontSize: 12.5,
                                lineHeight: 1.6,
                              }}
                            >
                              <div>
                                <Text strong>[{r.idx}]</Text> {shownText}
                                {isLong && (
                                  <button
                                    type="button"
                                    onClick={() => setExpandedRefIds((prev) => ({ ...prev, [r.id]: !prev[r.id] }))}
                                    style={{
                                      border: 'none',
                                      background: 'transparent',
                                      color: '#2563eb',
                                      fontSize: 11.5,
                                      cursor: 'pointer',
                                      marginLeft: 6,
                                      padding: 0,
                                    }}
                                  >
                                    {expanded ? '收起' : '展开全部'}
                                  </button>
                                )}
                              </div>
                              <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                {r.page > 0 && (
                                  <span
                                    className="sa-cite-chip is-clickable"
                                    onClick={() => jumpWithHistory(r.page, r.bbox, `条目 [${r.idx}]`)}
                                  >
                                    条目 p.{r.page}
                                  </span>
                                )}
                                {r.cite_contexts.map((ctx, i) => (
                                  <span
                                    key={i}
                                    className="sa-cite-chip is-clickable"
                                    style={{ background: '#f0fdfa', color: '#0f766e', borderColor: '#99f6e4' }}
                                    title={ctx.snippet}
                                    onClick={() => jumpWithHistory(ctx.page, ctx.bbox, `正文引用 [${r.idx}]`)}
                                  >
                                    ↑ 正文引用 p.{ctx.page}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )
                        })
                      )}
                    </div>
                  </div>
                ),
              },
              {
                key: 'notes',
                label: '笔记',
                children: (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 4 }}>
                    <div>
                      <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 6 }}>
                        本文标签（回车新建，自动同步至文献库）
                      </Text>
                      <Select
                        mode="tags"
                        size="small"
                        style={{ width: '100%' }}
                        placeholder="如：必读、抗幻觉、基石论文"
                        value={noteTags}
                        onChange={setNoteTags}
                        options={['必读', '核心基石', '方法参考', '实验对比', '待精读'].map((t) => ({ value: t, label: t }))}
                      />
                    </div>
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 160 }}>
                      <Text strong style={{ fontSize: 12.5, display: 'block', marginBottom: 6 }}>
                        阅读笔记与摘录（划选 PDF 文字点「记入笔记」可自动追加）
                      </Text>
                      <Input.TextArea
                        rows={10}
                        value={noteText}
                        onChange={(e) => setNoteText(e.target.value)}
                        placeholder="随时记录读后感、复现要点、核心公式理解或灵感…"
                        style={{ flex: 1 }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <Space size={6}>
                        {onSendToOutline && noteText.trim() && (
                          <Button
                            size="small"
                            onClick={() => onSendToOutline(noteText.trim(), paperId || undefined)}
                          >
                            带入大纲
                          </Button>
                        )}
                        {onSendToPolish && noteText.trim() && (
                          <Button
                            size="small"
                            onClick={() => onSendToPolish(noteText.trim(), paperId || undefined)}
                          >
                            润色笔记
                          </Button>
                        )}
                      </Space>
                      <Button type="primary" size="small" loading={savingNote} onClick={() => void savePaperNote()}>
                        保存标签与笔记
                      </Button>
                    </div>
                  </div>
                ),
              },
            ]}
          />
        </Card>
      </div>

      {/* 260-DPI 高清放大精看 & 多模态 AI 读图译解弹窗 */}
      <Modal
        open={Boolean(regionModal)}
        title={regionModal?.title || '高清精看与 AI 读图'}
        onCancel={() => setRegionModal(null)}
        footer={null}
        width="min(1040px, 94vw)"
        centered
        styles={{ body: { maxHeight: '80vh', overflowY: 'auto', padding: '14px 18px' } }}
      >
        {regionModal && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <Space size={8} wrap>
                <span className="sa-pill primary">260 DPI 矢量高清重渲染</span>
                <Segmented
                  size="small"
                  value={regionModal.zoom}
                  onChange={(v) => setRegionModal((cur) => (cur ? { ...cur, zoom: Number(v) } : null))}
                  options={[
                    { value: 1, label: '适应宽度' },
                    { value: 1.5, label: '150%' },
                    { value: 2, label: '200%' },
                    { value: 2.5, label: '250%' },
                  ]}
                />
              </Space>
              <Button
                size="small"
                type="primary"
                loading={regionModal.loading}
                icon={<Sparkles size={13} />}
                onClick={() => void runModalExplain()}
              >
                {regionModal.explanation ? '重新 AI 读图译解' : 'AI 翻译图内全部文字并讲解'}
              </Button>
            </div>

            <div
              style={{
                borderRadius: 16,
                border: '1px solid #e2e8f0',
                background: '#f8fafc',
                padding: 12,
                maxHeight: '46vh',
                overflow: 'auto',
                textAlign: 'center',
              }}
            >
              <img
                src={regionModal.imgUrl}
                alt="高清裁剪区域"
                style={{
                  width: regionModal.zoom === 1 ? '100%' : `${Math.round(regionModal.zoom * 100)}%`,
                  maxWidth: regionModal.zoom === 1 ? '100%' : 'none',
                  height: 'auto',
                  borderRadius: 8,
                  background: '#ffffff',
                  boxShadow: '0 4px 18px rgba(15, 23, 42, 0.08)',
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <Input
                size="small"
                placeholder="可选：针对这张图定向提问（如：把图中 (1d) ReAct 的每一步翻译成中文并说明为何击败 CoT）"
                value={regionModal.question}
                onChange={(e) => setRegionModal((cur) => (cur ? { ...cur, question: e.target.value } : null))}
                onPressEnter={() => void runModalExplain()}
              />
              <Button
                size="small"
                type="primary"
                ghost
                loading={regionModal.loading}
                onClick={() => void runModalExplain()}
              >
                定向读图
              </Button>
            </div>

            {regionModal.loading ? (
              <div className="sa-vlm-box" style={{ textAlign: 'center', padding: '22px 16px' }}>
                <Spin />
                <div style={{ marginTop: 10, color: '#6d28d9', fontWeight: 500 }}>
                  多模态视觉大模型正在识读 260 DPI 高清原图并逐块翻译图中文字…
                </div>
              </div>
            ) : regionModal.explanation ? (
              <div className="sa-vlm-box">
                <div style={{ marginBottom: 6 }}>
                  <span className="sa-pill violet" style={{ fontWeight: 600 }}>
                    <Sparkles size={11} /> AI 多模态读图翻译与精讲
                  </span>
                </div>
                <MarkdownView content={regionModal.explanation} />
              </div>
            ) : (
              <Text type="secondary" style={{ fontSize: 12.5 }}>
                点击上方「AI 翻译图内全部文字并讲解」或在输入框输入针对性问题，即可把复杂插图、轨迹框图、表格与公式逐项译成中文。
              </Text>
            )}
          </div>
        )}
      </Modal>
    </div>
  )
}
