import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Dropdown,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Popover,
  Segmented,
  Select,
  Space,
  Table,
  Tabs,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  Compass,
  Copy,
  Crosshair,
  Download,
  Edit3,
  FileCode2,
  FilePenLine,
  FileText,
  Focus,
  GitFork,
  Layers,
  Lightbulb,
  Maximize2,
  MessageSquareText,
  Minimize2,
  Plus,
  Route,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Waypoints,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import * as echarts from 'echarts'
import { api, getToken } from '../api/client'
import type { CollectionItem, Paper } from '../types'
import { formatPaperTitle, shortNodeLabel } from '../utils/format'
import {
  COMMUNITY_PALETTE,
  GAP_TYPE_META,
  INTENT_META,
  ROLE_STYLE,
  computeConcentricLayout,
  computeConstellationLayout,
  computeExactGraphViewBox,
  computeGalaxyLayout,
  computeTimelineCartesian,
  edgeKey,
  findEvolutionPath,
  nodeSymbolSize,
  yearGradientStyle,
  type ColorMode,
  type GraphEdge,
  type GraphNode,
  type GraphObj,
  type LabelDensity,
  type LayoutMode,
} from '../utils/graphLayout'
import { MarkdownView } from './MarkdownView'

const { Text } = Typography

interface Props {
  papers: Paper[]
  activeCollection?: CollectionItem | null
  isActive?: boolean
  initialPaperIds?: number[]
  autoBuildSeq?: number
  focusPaperId?: number | null
  focusSeq?: number
  activeRightTab?: 'metrics' | 'insights' | 'survey' | 'fw'
  onRightTabChange?: (tab: 'metrics' | 'insights' | 'survey' | 'fw') => void
  onOpenReader?: (paperId: number, page?: number, bbox?: number[]) => void
  onAskPaper?: (paperId: number) => void
  onAskPapers?: (paperIds: number[]) => void
  onSendToOutline?: (idea: string, paperIds?: number[]) => void
  onSendToIdea?: (idea: string, paperIds?: number[]) => void
}

function cleanTextForOutline(raw: string, nodeMap: Map<number, GraphNode>, maxLen = 2400): string {
  return (raw || '')
    .replace(/\[P(\d+)(?:\s*\|\s*\d{4})?\]/gi, (_m, idStr) => {
      const n = nodeMap.get(Number(idStr))
      return n ? `《${shortNodeLabel(n.title, n.year)}》` : ''
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLen)
}

function makeSatinGradient(light: string, solid: string) {
  return new echarts.graphic.RadialGradient(0.35, 0.28, 0.92, [
    { offset: 0, color: light },
    { offset: 0.72, color: solid },
    { offset: 1, color: solid },
  ])
}

function renderScoreDots(score: number | undefined, tone: 'blue' | 'teal' | 'amber' = 'blue') {
  const val = Math.max(0, Math.min(5, Math.round(score || 0)))
  const cls = tone === 'teal' ? 'is-teal' : tone === 'amber' ? 'is-amber' : ''
  return (
    <span className="sa-fw-dots">
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={`sa-fw-dot ${cls} ${i <= val ? 'is-on' : ''}`} />
      ))}
    </span>
  )
}

export const GraphView: React.FC<Props> = ({
  papers,
  activeCollection = null,
  isActive = true,
  initialPaperIds,
  autoBuildSeq = 0,
  focusPaperId = null,
  focusSeq = 0,
  activeRightTab = 'metrics',
  onRightTabChange,
  onOpenReader,
  onAskPaper,
  onAskPapers,
  onSendToOutline,
  onSendToIdea,
}) => {
  const readyPapers = useMemo(() => papers.filter((p) => p.status === 'ready'), [papers])
  const lastGraphColIdRef = useRef<number | null>(activeCollection?.id ?? null)

  // 历史图谱列表 & 当前图谱
  const [savedGraphs, setSavedGraphs] = useState<GraphObj[]>([])
  const [loadingGraphs, setLoadingGraphs] = useState(true)
  const [graph, setGraph] = useState<GraphObj | null>(null)

  // 建图器 & 重命名弹窗
  const [builderOpen, setBuilderOpen] = useState(false)
  const [selectedPids, setSelectedPids] = useState<number[]>(initialPaperIds || [])
  const [graphName, setGraphName] = useState('局域文献引用图谱')
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameVal, setRenameVal] = useState('')
  const [renaming, setRenaming] = useState(false)

  // 视图、布局、边层、主干与路径追踪状态
  const [roleFilter, setRoleFilter] = useState<string>('all')
  const [communityFilter, setCommunityFilter] = useState<number | null>(null)
  const [nodeSearch, setNodeSearch] = useState('')
  const [colorMode, setColorMode] = useState<ColorMode>('role')
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('galaxy')
  const [labelDensity, setLabelDensity] = useState<LabelDensity>('smart')
  const [showCoupling, setShowCoupling] = useState<boolean>(true)
  const [showSemantic, setShowSemantic] = useState<boolean>(true)
  const [egoOnly, setEgoOnly] = useState<boolean>(false)
  const [highlightMainPath, setHighlightMainPath] = useState<boolean>(false)
  const [fullscreen, setFullscreen] = useState<boolean>(false)
  const [zoomPct, setZoomPct] = useState<number>(100)

  // 双篇演进路径追踪器
  const [pathMode, setPathMode] = useState<boolean>(false)
  const [pathStartId, setPathStartId] = useState<number | null>(null)
  const [pathEndId, setPathEndId] = useState<number | null>(null)

  // 选中节点或边（二选一互斥展示，点击边弹出 PDF 原文引证抽屉）
  const [activeNode, setActiveNode] = useState<GraphNode | null>(null)
  const [activeEdge, setActiveEdge] = useState<GraphEdge | null>(null)
  const [missingFocusPaper, setMissingFocusPaper] = useState<Paper | null>(null)

  // 当切换研究专题时：若已有高度重合的历史图谱则自动切换，并预设建图器名称与论文范围
  useEffect(() => {
    const curColId = activeCollection?.id ?? null
    if (lastGraphColIdRef.current === curColId) return
    lastGraphColIdRef.current = curColId
    if (!activeCollection) {
      setGraphName('局域文献引用图谱')
      setSelectedPids([])
      return
    }
    const targetPids = readyPapers.map((p) => p.id)
    setGraphName(`${activeCollection.name} · 引用图谱`)
    setSelectedPids(targetPids)
    if (targetPids.length >= 2 && savedGraphs.length > 0) {
      const targetSet = new Set(targetPids)
      let best: { g: GraphObj; j: number } | null = null
      for (const g of savedGraphs) {
        const gids = (g.paper_ids || []).filter((id) => id > 0)
        if (!gids.length) continue
        const inter = gids.filter((id) => targetSet.has(id)).length
        const union = new Set([...targetPids, ...gids]).size
        const j = union > 0 ? inter / union : 0
        if (j >= 0.8 && (!best || j > best.j)) {
          best = { g, j }
        }
      }
      if (best) {
        setGraph(best.g)
        setActiveNode(null)
        setActiveEdge(null)
        setHighlightMainPath(false)
        setPathMode(false)
      }
    }
  }, [activeCollection, readyPapers, savedGraphs])

  const graphMatchesActiveCol = useMemo(() => {
    if (!activeCollection || !graph) return true
    const targetPids = readyPapers.map((p) => p.id)
    if (!targetPids.length) return true
    const targetSet = new Set(targetPids)
    const gids = graph.paper_ids || []
    const inter = gids.filter((id) => targetSet.has(id)).length
    const union = new Set([...targetPids, ...gids]).size
    return union > 0 && inter / union >= 0.8
  }, [activeCollection, graph, readyPapers])

  const [rightTab, setRightTab] = useState<'metrics' | 'insights' | 'survey' | 'fw'>(activeRightTab)
  const [building, setBuilding] = useState(false)
  const [surveying, setSurveying] = useState(false)
  const [exploring, setExploring] = useState(false)
  const [exporting, setExporting] = useState(false)

  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [chartReadySeq, setChartReadySeq] = useState<number>(0)
  const [isNarrow, setIsNarrow] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1140 : false,
  )

  const chartRef = useRef<HTMLDivElement | null>(null)
  const chartInstanceRef = useRef<echarts.ECharts | null>(null)
  const zoomRef = useRef<number>(1)
  const roamRef = useRef<{ x: number; y: number; scale: number }>({ x: 0, y: 0, scale: 1 })
  const canvasSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 })
  const lastRenderedSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 })
  const lastLayoutModeRef = useRef<LayoutMode | null>(null)
  const lastGraphIdRef = useRef<number | null>(null)
  const lastNodeSigRef = useRef<string>('')
  const layoutModeRef = useRef<LayoutMode>('galaxy')
  const handledAutoSeqRef = useRef<number>(0)
  const handledFocusSeqRef = useRef<number>(0)
  const graphIdRef = useRef<number | null>(null)

  // 防闭包陈旧 Ref：点击/双击/缩放监听永不读取旧状态
  const nodeMapRef = useRef<Map<number, GraphNode>>(new Map())
  const edgeMapRef = useRef<Map<string, GraphEdge>>(new Map())
  const pathModeRef = useRef<boolean>(false)
  const pathStartRef = useRef<number | null>(null)
  const livePaperIdsRef = useRef<Set<number>>(new Set())
  const onOpenReaderRef = useRef<Props['onOpenReader']>(onOpenReader)

  useEffect(() => {
    graphIdRef.current = graph?.id ?? null
  }, [graph])

  useEffect(() => {
    layoutModeRef.current = layoutMode
  }, [layoutMode])

  useEffect(() => {
    onOpenReaderRef.current = onOpenReader
  }, [onOpenReader])

  useEffect(() => {
    canvasSizeRef.current = canvasSize
  }, [canvasSize])

  useEffect(() => {
    pathModeRef.current = pathMode
    pathStartRef.current = pathStartId
  }, [pathMode, pathStartId])

  const loadSavedGraphs = useCallback(async (preferId?: number) => {
    setLoadingGraphs(true)
    try {
      const list = await api<GraphObj[]>('/graph')
      setSavedGraphs(list)
      if (list.length) {
        const picked = preferId ? list.find((x) => x.id === preferId) || list[0] : list[0]
        setGraph(picked)
      } else {
        setGraph(null)
      }
    } catch {
      /* ignore */
    } finally {
      setLoadingGraphs(false)
    }
  }, [])

  useEffect(() => {
    void loadSavedGraphs()
  }, [loadSavedGraphs])

  useEffect(() => {
    setRightTab(activeRightTab)
  }, [activeRightTab])

  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth < 1140)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 切回图谱页或切换全屏时同步校准真实画布尺寸（0 陈旧尺寸、0 拉伸）
  useLayoutEffect(() => {
    if (!isActive) return
    const syncMeasure = () => {
      const el = chartRef.current
      if (!el) return
      const nw = Math.round(el.clientWidth)
      const nh = Math.round(el.clientHeight)
      if (nw >= 120 && nh >= 120) {
        chartInstanceRef.current?.resize({ width: nw, height: nh })
        setCanvasSize((prev) => (Math.abs(prev.w - nw) > 2 || Math.abs(prev.h - nh) > 2 ? { w: nw, h: nh } : prev))
      }
    }
    syncMeasure()
    const rafId = window.requestAnimationFrame(syncMeasure)
    const timer = window.setTimeout(syncMeasure, 90)
    return () => {
      window.cancelAnimationFrame(rafId)
      window.clearTimeout(timer)
    }
  }, [isActive, fullscreen, graph?.id])

  // 响应从文献库发起的「基于选中文献建图」
  useEffect(() => {
    if (!autoBuildSeq || autoBuildSeq === handledAutoSeqRef.current) return
    if (!initialPaperIds || initialPaperIds.length < 2) return
    handledAutoSeqRef.current = autoBuildSeq
    setSelectedPids(initialPaperIds)
    const runAuto = async () => {
      setBuilding(true)
      try {
        const g = await api<GraphObj>('/graph/build', {
          method: 'POST',
          body: JSON.stringify({
            name: `精选 ${initialPaperIds.length} 篇引用图谱`,
            paper_ids: initialPaperIds,
          }),
        })
        setGraph(g)
        setSavedGraphs((prev) => [g, ...prev.filter((x) => x.id !== g.id)])
        setActiveNode(null)
        setActiveEdge(null)
        setEgoOnly(false)
        setRoleFilter('all')
        setCommunityFilter(null)
        setHighlightMainPath(false)
        setPathMode(false)
        setMissingFocusPaper(null)
        message.success(`已为选中的 ${initialPaperIds.length} 篇文献构建引用图谱`)
      } catch (e) {
        message.error((e as Error).message)
      } finally {
        setBuilding(false)
      }
    }
    void runAuto()
  }, [autoBuildSeq, initialPaperIds])

  // 响应「在引用图谱中定位」
  useEffect(() => {
    if (!focusPaperId || !focusSeq || focusSeq === handledFocusSeqRef.current || loadingGraphs) return
    handledFocusSeqRef.current = focusSeq
    const findIn = (g: GraphObj | null) => (g?.data.nodes || []).find((n) => n.id === focusPaperId)
    const inCurrent = findIn(graph)
    if (inCurrent) {
      setRoleFilter('all')
      setCommunityFilter(null)
      setNodeSearch('')
      setEgoOnly(false)
      setActiveEdge(null)
      setActiveNode(inCurrent)
      setRightTab('metrics')
      setMissingFocusPaper(null)
      return
    }
    const containing = savedGraphs.find((g) => (g.data.nodes || []).some((n) => n.id === focusPaperId))
    if (containing) {
      const target = findIn(containing) || null
      setGraph(containing)
      setRoleFilter('all')
      setCommunityFilter(null)
      setNodeSearch('')
      setEgoOnly(false)
      setActiveEdge(null)
      setActiveNode(target)
      setRightTab('metrics')
      setMissingFocusPaper(null)
      message.info(`已自动切换至包含该文献的图谱「${containing.name}」`)
      return
    }
    const paperObj = papers.find((p) => p.id === focusPaperId) || null
    setMissingFocusPaper(paperObj)
  }, [focusPaperId, focusSeq, graph, savedGraphs, loadingGraphs, papers])

  const livePaperIds = useMemo(() => {
    const s = new Set(papers.map((p) => p.id))
    livePaperIdsRef.current = s
    return s
  }, [papers])

  const yearRange = useMemo(() => {
    const yrs = (graph?.data.nodes || [])
      .map((n) => n.year)
      .filter((y): y is number => Boolean(y && y > 1900))
    if (!yrs.length) return { minYear: 2016, maxYear: 2025 }
    return { minYear: Math.min(...yrs), maxYear: Math.max(...yrs) }
  }, [graph])

  const nodeMap = useMemo(() => {
    const m = new Map<number, GraphNode>()
    for (const n of graph?.data.nodes || []) m.set(n.id, n)
    nodeMapRef.current = m
    return m
  }, [graph])

  const edgeLookupMap = useMemo(() => {
    const m = new Map<string, GraphEdge>()
    for (const e of graph?.data.edges || []) {
      m.set(edgeKey(e.source, e.target, e.kind), e)
    }
    edgeMapRef.current = m
    return m
  }, [graph])

  // 上下游直接引用索引
  const lineageByNode = useMemo(() => {
    const upstream = new Map<number, GraphNode[]>()
    const downstream = new Map<number, GraphNode[]>()
    for (const e of graph?.data.edges || []) {
      if (e.kind !== 'cites') continue
      const src = nodeMap.get(e.source)
      const dst = nodeMap.get(e.target)
      if (!src || !dst) continue
      const up = upstream.get(e.source) || []
      up.push(dst)
      upstream.set(e.source, up)
      const dn = downstream.get(e.target) || []
      dn.push(src)
      downstream.set(e.target, dn)
    }
    for (const list of upstream.values()) list.sort((a, b) => b.in_degree - a.in_degree || (a.year || 0) - (b.year || 0))
    for (const list of downstream.values()) list.sort((a, b) => (b.year || 0) - (a.year || 0) || b.in_degree - a.in_degree)
    return { upstream, downstream }
  }, [graph, nodeMap])

  const activeUpstream = useMemo(
    () => (activeNode ? lineageByNode.upstream.get(activeNode.id) || [] : []),
    [activeNode, lineageByNode],
  )
  const activeDownstream = useMemo(
    () => (activeNode ? lineageByNode.downstream.get(activeNode.id) || [] : []),
    [activeNode, lineageByNode],
  )

  // SPC 主路径集合
  const mainPathIds = useMemo(
    () => graph?.data.main_path?.main_path_ids || graph?.data.metrics?.main_path_ids || [],
    [graph],
  )
  const mainPathNodeSet = useMemo(() => new Set(mainPathIds), [mainPathIds])
  const mainPathEdgeSet = useMemo(() => {
    const s = new Set<string>()
    for (const mp of graph?.data.main_path?.main_path_edges || []) {
      s.add(edgeKey(mp.source, mp.target, 'cites'))
    }
    return s
  }, [graph])

  // 双篇路径实时追踪结果
  const pathResult = useMemo(() => {
    if (!pathMode || !pathStartId || !pathEndId || !graph) return null
    return findEvolutionPath(graph.data.nodes || [], graph.data.edges || [], pathStartId, pathEndId)
  }, [pathMode, pathStartId, pathEndId, graph])

  const roleCounts = useMemo(() => {
    const all = graph?.data.nodes || []
    return {
      all: all.length,
      keystone: all.filter((n) => n.role === 'keystone').length,
      bridge: all.filter((n) => n.role === 'bridge').length,
      derivative: all.filter((n) => n.role === 'derivative').length,
      peripheral: all.filter((n) => n.role === 'peripheral').length,
    }
  }, [graph])

  // 画布与右侧核心榜严格联动的过滤集合
  const filteredNodes = useMemo(() => {
    const all = graph?.data.nodes || []
    if (egoOnly && activeNode) {
      const keep = new Set<number>([activeNode.id])
      activeUpstream.forEach((n) => keep.add(n.id))
      activeDownstream.forEach((n) => keep.add(n.id))
      return all.filter((n) => keep.has(n.id))
    }
    const kw = nodeSearch.trim().toLowerCase()
    return all.filter((n) => {
      if (roleFilter !== 'all' && n.role !== roleFilter) return false
      if (communityFilter !== null && n.community !== communityFilter) return false
      if (kw) {
        const hay = `${n.title} ${n.venue || ''} ${n.authors_short || ''} ${n.year || ''} ${n.community_label || ''}`.toLowerCase()
        if (!hay.includes(kw)) return false
      }
      return true
    })
  }, [graph, egoOnly, activeNode, activeUpstream, activeDownstream, roleFilter, communityFilter, nodeSearch])

  const filteredEdges = useMemo(() => {
    const visibleIds = new Set(filteredNodes.map((n) => n.id))
    return (graph?.data.edges || []).filter((e) => {
      if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) return false
      if (e.kind === 'coupling' && !showCoupling) return false
      if (e.kind === 'semantic' && !showSemantic) return false
      if (egoOnly && activeNode) {
        return e.kind === 'cites' && (e.source === activeNode.id || e.target === activeNode.id)
      }
      return true
    })
  }, [graph, filteredNodes, showCoupling, showSemantic, egoOnly, activeNode])

  const hasActiveFilters =
    roleFilter !== 'all' || communityFilter !== null || nodeSearch.trim().length > 0 || egoOnly

  const clearAllFilters = () => {
    setRoleFilter('all')
    setCommunityFilter(null)
    setNodeSearch('')
    setEgoOnly(false)
  }

  const focusNodeFromAnywhere = useCallback(
    (paperId: number) => {
      const target = nodeMapRef.current.get(paperId)
      if (!target) {
        message.warning('该论文不在当前图谱中')
        return
      }
      setRoleFilter('all')
      setCommunityFilter(null)
      setNodeSearch('')
      setEgoOnly(false)
      setActiveEdge(null)
      setActiveNode(target)
    },
    [],
  )

  const tracePairInGraph = (a: number, b: number) => {
    clearAllFilters()
    setHighlightMainPath(false)
    setActiveEdge(null)
    setPathMode(true)
    setPathStartId(a)
    setPathEndId(b)
    const na = nodeMap.get(a)
    if (na) setActiveNode(na)
  }

  // ---------- 确定性坐标缓存（仅在图谱、可见节点、布局或容器真实尺寸变化时重算，点击节点 0 抖动！） ----------
  const layoutGeometry = useMemo(() => {
    const cw = canvasSize.w >= 120 ? canvasSize.w : 760
    const ch = canvasSize.h >= 120 ? canvasSize.h : 520
    if (layoutMode === 'timeline') {
      return {
        mode: 'timeline' as const,
        timeline: computeTimelineCartesian(filteredNodes),
        pos: new Map<number, { x: number; y: number }>(),
        hulls: [],
        rings: [],
        center: { x: cw / 2, y: ch / 2 },
      }
    }
    if (layoutMode === 'constellation') {
      const { pos, hulls } = computeConstellationLayout(filteredNodes, graph?.data.communities || [], cw, ch, false)
      return { mode: 'constellation' as const, timeline: null, pos, hulls, rings: [], center: { x: cw / 2, y: ch / 2 } }
    }
    if (layoutMode === 'concentric') {
      const { pos, rings, center } = computeConcentricLayout(filteredNodes, cw, ch, false)
      return { mode: 'concentric' as const, timeline: null, pos, hulls: [], rings, center }
    }
    const pos = computeGalaxyLayout(filteredNodes, filteredEdges, cw, ch, false)
    return { mode: 'galaxy' as const, timeline: null, pos, hulls: [], rings: [], center: { x: cw / 2, y: ch / 2 } }
  }, [filteredNodes, filteredEdges, layoutMode, canvasSize.w, canvasSize.h, graph?.data.communities])

  // ---------- 构造 ECharts Option（供主画布与离屏真矢量 SVG 导出共用） ----------
  const buildChartOption = useCallback(
    (forExport = false, exportW?: number, exportH?: number): echarts.EChartsOption | null => {
      if (!graph) return null
      if (!forExport && (canvasSize.w < 120 || canvasSize.h < 120)) return null
      const nodes = filteredNodes
      const edges = filteredEdges
      const cw = exportW ?? canvasSize.w
      const ch = exportH ?? canvasSize.h

      // 为离屏导出重算适配目标尺寸的几何坐标
      const geom =
        forExport && exportW && exportH
          ? layoutMode === 'timeline'
            ? {
                mode: 'timeline' as const,
                timeline: computeTimelineCartesian(nodes),
                pos: new Map<number, { x: number; y: number }>(),
                hulls: [],
                rings: [],
                center: { x: cw / 2, y: ch / 2 },
              }
            : layoutMode === 'constellation'
              ? {
                  mode: 'constellation' as const,
                  timeline: null,
                  ...computeConstellationLayout(nodes, graph.data.communities || [], cw, ch, true),
                  rings: [],
                  center: { x: cw / 2, y: ch / 2 },
                }
              : layoutMode === 'concentric'
                ? {
                    mode: 'concentric' as const,
                    timeline: null,
                    ...computeConcentricLayout(nodes, cw, ch, true),
                    hulls: [],
                  }
                : {
                    mode: 'galaxy' as const,
                    timeline: null,
                    pos: computeGalaxyLayout(nodes, edges, cw, ch, true),
                    hulls: [],
                    rings: [],
                    center: { x: cw / 2, y: ch / 2 },
                  }
          : layoutGeometry

      // 标签密度控制（克制留白，配合光晕排印与自动防重叠，彻底告别白底卡片互挡）
      const labelLimit =
        labelDensity === 'all'
          ? nodes.length
          : labelDensity === 'core'
            ? Math.min(nodes.length, 6)
            : nodes.length <= 14
              ? nodes.length
              : Math.min(nodes.length, 11)

      const visibleLabelIds = new Set(
        [...nodes]
          .sort(
            (a, b) =>
              b.in_degree * 0.08 + (b.core_score ?? b.pagerank) - (a.in_degree * 0.08 + (a.core_score ?? a.pagerank)),
          )
          .slice(0, labelLimit)
          .map((n) => n.id),
      )
      if (activeNode) visibleLabelIds.add(activeNode.id)
      if (activeEdge) {
        visibleLabelIds.add(activeEdge.source)
        visibleLabelIds.add(activeEdge.target)
      }
      if (highlightMainPath) mainPathIds.forEach((id) => visibleLabelIds.add(id))
      if (pathResult?.found) pathResult.nodeIds.forEach((id) => visibleLabelIds.add(id))

      const hasPathFocus = Boolean(pathResult?.found)
      const pathNodeSet = new Set(pathResult?.nodeIds || [])
      const activeAdjSet = new Set<number>()
      if (activeNode) {
        activeAdjSet.add(activeNode.id)
        for (const e of edges) {
          if (e.source === activeNode.id) activeAdjSet.add(e.target)
          if (e.target === activeNode.id) activeAdjSet.add(e.source)
        }
      }

      // 装饰图层统一包裹在可随 roam 同步变换的 decor-layer 分组中，缩放平移 100% 锁步不漂移
      const decorChildren: Array<Record<string, unknown>> = []
      if (geom.mode === 'constellation') {
        for (const h of geom.hulls) {
          const pal = COMMUNITY_PALETTE[h.colorIdx % COMMUNITY_PALETTE.length]
          decorChildren.push(
            {
              type: 'circle',
              silent: true,
              shape: { cx: h.cx, cy: h.cy, r: h.radius },
              style: { fill: pal.soft, stroke: pal.border, lineWidth: 1.25, lineDash: [5, 4] },
            },
            {
              type: 'text',
              silent: true,
              style: {
                text: `${h.label} (${h.count})`,
                x: h.cx,
                y: Math.max(16, h.cy - h.radius - 10),
                fill: pal.solid,
                font: '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
                align: 'center',
                verticalAlign: 'middle',
                backgroundColor: 'rgba(255,255,255,0.9)',
                padding: [2, 8],
                borderRadius: 999,
              },
            },
          )
        }
      } else if (geom.mode === 'concentric') {
        const cx = geom.center.x
        const cy = geom.center.y
        for (const ring of geom.rings) {
          decorChildren.push(
            {
              type: 'circle',
              silent: true,
              shape: { cx, cy, r: ring.r },
              style: { fill: 'transparent', stroke: ring.stroke, lineWidth: 1.25, lineDash: [5, 5] },
            },
            {
              type: 'text',
              silent: true,
              style: {
                text: ring.label,
                x: cx,
                y: Math.max(14, cy - ring.r + 10),
                fill: '#64748b',
                font: '600 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
                align: 'center',
                backgroundColor: 'rgba(248, 251, 255, 0.92)',
                padding: [1, 7],
                borderRadius: 999,
              },
            },
          )
        }
      }

      const graphics: NonNullable<echarts.EChartsOption['graphic']> =
        decorChildren.length > 0
          ? [
              {
                id: 'decor-layer',
                type: 'group',
                silent: true,
                z: 1,
                x: forExport ? 0 : roamRef.current.x,
                y: forExport ? 0 : roamRef.current.y,
                scaleX: forExport ? 1 : roamRef.current.scale,
                scaleY: forExport ? 1 : roamRef.current.scale,
                children: decorChildren as never[],
              },
            ]
          : []

      const seriesNodes = nodes.map((n) => {
        const isSelected = activeNode?.id === n.id
        const inMainPath = highlightMainPath && mainPathNodeSet.has(n.id)
        const inTracedPath = hasPathFocus && pathNodeSet.has(n.id)
        const inActiveEdge = Boolean(activeEdge && (activeEdge.source === n.id || activeEdge.target === n.id))
        const isHighlighted = isSelected || inTracedPath || inMainPath || inActiveEdge

        let dimmed = false
        if (hasPathFocus) dimmed = !inTracedPath
        else if (highlightMainPath) dimmed = !inMainPath
        else if (activeEdge) dimmed = !inActiveEdge
        else if (activeNode) dimmed = !activeAdjSet.has(n.id)

        const pal = COMMUNITY_PALETTE[(n.community || 0) % COMMUNITY_PALETTE.length]
        const rolePal = ROLE_STYLE[n.role] || ROLE_STYLE.bridge
        const yearPal = yearGradientStyle(n.year, yearRange.minYear, yearRange.maxYear)
        const fillColor =
          colorMode === 'year'
            ? makeSatinGradient(yearPal.light, yearPal.solid)
            : colorMode === 'community'
              ? makeSatinGradient(pal.light, pal.solid)
              : makeSatinGradient(rolePal.light, rolePal.solid)

        const glowColor =
          colorMode === 'year'
            ? yearPal.glow
            : colorMode === 'community'
              ? pal.border
              : rolePal.glow

        const borderColor = inTracedPath
          ? '#1d4ed8'
          : inMainPath
            ? '#f59e0b'
            : isSelected
              ? '#0f172a'
              : '#ffffff'

        const symSize = nodeSymbolSize(n, layoutMode === 'timeline')
        const baseNode: Record<string, unknown> = {
          ...n,
          id: String(n.id),
          name: n.title,
          symbol: 'circle',
          symbolKeepAspect: true,
          symbolSize: isSelected || inTracedPath || inMainPath ? Math.round(symSize * 1.14) : symSize,
          label: {
            show: visibleLabelIds.has(n.id) && !dimmed,
            position: 'bottom',
            distance: 6,
            fontSize: isHighlighted ? 11.5 : 10.8,
            fontWeight: isHighlighted ? 700 : 500,
            color: dimmed ? '#94a3b8' : isHighlighted ? '#0f172a' : '#1e293b',
            // 静态态使用轻盈文字光晕（杜绝厚重白方块互遮），仅高亮节点启用磨砂胶囊
            textBorderColor: isHighlighted ? 'transparent' : 'rgba(248, 251, 255, 0.96)',
            textBorderWidth: isHighlighted ? 0 : 3.5,
            backgroundColor: isHighlighted ? 'rgba(255, 255, 255, 0.95)' : 'transparent',
            borderColor: inTracedPath
              ? '#60a5fa'
              : inMainPath
                ? '#fbbf24'
                : isSelected
                  ? '#94a3b8'
                  : 'transparent',
            borderWidth: isHighlighted ? 1 : 0,
            borderRadius: 7,
            padding: isHighlighted ? [2, 6] : 0,
            shadowBlur: isHighlighted ? 8 : 0,
            shadowColor: isHighlighted ? 'rgba(15, 23, 42, 0.08)' : 'transparent',
            formatter: () => shortNodeLabel(n.title, n.year),
          },
          itemStyle: {
            color: fillColor,
            opacity: dimmed ? 0.18 : 0.98,
            borderColor,
            borderWidth: isSelected || inTracedPath || inMainPath ? 3.2 : n.role === 'keystone' ? 2.6 : 2.2,
            shadowBlur: inTracedPath ? 18 : inMainPath ? 16 : isSelected ? 18 : n.role === 'keystone' ? 12 : 7,
            shadowColor: inTracedPath
              ? 'rgba(37, 99, 235, 0.48)'
              : inMainPath
                ? 'rgba(245, 158, 11, 0.48)'
                : isSelected
                  ? 'rgba(37, 99, 235, 0.42)'
                  : glowColor,
          },
        }

        if (geom.mode === 'timeline' && geom.timeline) {
          baseNode.value = geom.timeline.coords.get(n.id) || [0, 50]
        } else {
          const pt = geom.pos.get(n.id)
          baseNode.x = pt?.x ?? cw / 2
          baseNode.y = pt?.y ?? ch / 2
        }
        return baseNode
      })

      const seriesLinks = edges.map((e) => {
        const ek = edgeKey(e.source, e.target, e.kind)
        const isCites = e.kind === 'cites'
        const isSemantic = e.kind === 'semantic'
        const isMainEdge = highlightMainPath && isCites && mainPathEdgeSet.has(ek)
        const isPathEdge = hasPathFocus && Boolean(pathResult?.edgeKeys.has(ek))
        const isSelectedEdge = Boolean(
          activeEdge && activeEdge.source === e.source && activeEdge.target === e.target && activeEdge.kind === e.kind,
        )
        const touchesActive = Boolean(activeNode && (e.source === activeNode.id || e.target === activeNode.id))

        // 克制静态连线透明度，消除百条连线毛球感；聚焦时电光蓝/琥珀金瞬间点亮
        let opacity = isCites ? 0.27 : isSemantic ? 0.21 : 0.2
        let width = isCites ? Math.min(2.1, 1.0 + ((e.cite_count || 1) - 1) * 0.34) : 0.95
        let color = isCites ? '#7c8ea6' : isSemantic ? '#8b5cf6' : '#94a3b8'

        if (isPathEdge) {
          color = '#2563eb'
          width = 3.0
          opacity = 0.96
        } else if (isMainEdge) {
          color = '#d97706'
          width = 2.9
          opacity = 0.95
        } else if (isSelectedEdge) {
          color = '#2563eb'
          width = 2.8
          opacity = 0.96
        } else if (hasPathFocus || highlightMainPath || activeEdge) {
          opacity = 0.06
          width = 0.75
        } else if (activeNode) {
          if (touchesActive) {
            color = isCites ? '#2563eb' : isSemantic ? '#7c3aed' : '#64748b'
            width = isCites ? 2.2 : 1.35
            opacity = 0.9
          } else {
            opacity = 0.07
            width = 0.75
          }
        }

        const srcYr = nodeMap.get(e.source)?.year
        const dstYr = nodeMap.get(e.target)?.year
        const curve = layoutMode === 'timeline' && srcYr && srcYr === dstYr ? 0.34 : isCites ? 0.15 : 0.19

        return {
          source: String(e.source),
          target: String(e.target),
          kind: e.kind,
          weight: e.weight,
          intent: e.intent,
          cite_count: e.cite_count,
          similarity: e.similarity,
          edgeKey: ek,
          symbol: isCites ? ['none', 'arrow'] : ['none', 'none'],
          symbolSize: isPathEdge || isMainEdge || isSelectedEdge || touchesActive ? [0, 8] : [0, 6],
          lineStyle: {
            color,
            width,
            opacity,
            curveness: curve,
            type: isCites ? ('solid' as const) : isSemantic ? ('dotted' as const) : ('dashed' as const),
          },
        }
      })

      const isTimeline = geom.mode === 'timeline' && geom.timeline
      // 关键防失真：为非时间轴布局计算严格单维约束的 ViewBox，保证 scaleX === scaleY === 1.0（绝对正圆 + 精确居中！）
      const viewBox = isTimeline ? null : computeExactGraphViewBox(geom.pos)

      return {
        animationDuration: forExport ? 0 : 420,
        animationDurationUpdate: forExport ? 0 : 440,
        animationEasingUpdate: 'cubicInOut',
        graphic: graphics,
        tooltip: forExport
          ? { show: false }
          : {
              trigger: 'item',
              confine: true,
              backgroundColor: 'rgba(255, 255, 255, 0.97)',
              borderColor: 'rgba(203, 213, 225, 0.9)',
              borderWidth: 1,
              extraCssText:
                'box-shadow: 0 12px 32px rgba(15, 23, 42, 0.12); border-radius: 13px; backdrop-filter: blur(12px);',
              textStyle: { color: '#0f172a', fontSize: 12 },
              formatter: (params: unknown) => {
                const p = params as {
                  dataType?: string
                  data?: GraphNode & {
                    source?: string
                    target?: string
                    kind?: string
                    weight?: number
                    intent?: string
                    cite_count?: number
                    similarity?: number
                    edgeKey?: string
                  }
                }
                if (p.dataType === 'edge' && p.data) {
                  const src = nodeMap.get(Number(p.data.source))
                  const dst = nodeMap.get(Number(p.data.target))
                  if (!src || !dst) return ''
                  if (p.data.kind === 'coupling') {
                    return `<b>文献耦合（共享 ${p.data.weight || 2} 篇外引）</b><br/>${shortNodeLabel(src.title, src.year)} ┄ ${shortNodeLabel(dst.title, dst.year)}`
                  }
                  if (p.data.kind === 'semantic') {
                    const pct = Math.round((p.data.similarity || p.data.weight || 0) * 100)
                    return `<b>语义高度相似（${pct}%）</b><br/>${shortNodeLabel(src.title, src.year)} ··· ${shortNodeLabel(dst.title, dst.year)}`
                  }
                  const im = INTENT_META[p.data.intent || 'background'] || INTENT_META.background
                  const fullEdge = p.data.edgeKey ? edgeLookupMap.get(p.data.edgeKey) : undefined
                  const hasSnip = (fullEdge?.contexts?.length || 0) > 0
                  return (
                    `<div style="max-width:296px;white-space:normal;line-height:1.55">` +
                    `<b>直接引用</b> · <span style="color:${im.color};font-weight:600">${im.label}</span>` +
                    `（正文提及 ${p.data.cite_count || 1} 次）<br/>` +
                    `${shortNodeLabel(src.title, src.year)} → ${shortNodeLabel(dst.title, dst.year)}` +
                    (hasSnip ? `<br/><span style="color:#2563eb;font-size:11px">点击此箭头查看 PDF 原文引用句并一键跳转</span>` : '') +
                    `</div>`
                  )
                }
                if (p.dataType !== 'node' || !p.data) return ''
                const d = p.data
                const rStyle = ROLE_STYLE[d.role] || ROLE_STYLE.bridge
                return (
                  `<div style="max-width:306px;white-space:normal;line-height:1.58">` +
                  `<b style="font-size:12.5px">${formatPaperTitle(d.title)}</b><br/>` +
                  `<span style="color:#475569">${d.authors_short ? `${d.authors_short} · ` : ''}${d.year || '年份未知'}${d.venue ? ` · ${d.venue}` : ''}</span><br/>` +
                  `角色：<b style="color:${rStyle.solid}">${rStyle.label}</b> · 流派：${d.community_label || `主题簇 ${d.community + 1}`}<br/>` +
                  `被引 <b>${d.in_degree}</b> · 引用 <b>${d.out_degree}</b> · Core <b>${Math.round((d.core_score ?? d.pagerank) * 100)}</b> · Auth/Hub <b>${d.authority ?? 0}/${d.hub ?? 0}</b>` +
                  `<div style="margin-top:4px;padding-top:4px;border-top:1px dashed #e2e8f0;color:#64748b;font-size:11px">单击看脉络详卡 · 双击直接进入原文精读</div>` +
                  `</div>`
                )
              },
            },
        ...(isTimeline
          ? {
              grid: { left: 32, right: 64, top: 56, bottom: 72 },
              xAxis: {
                type: 'category',
                position: 'top',
                data: geom.timeline!.yearLabels,
                axisLine: { lineStyle: { color: '#cbd5e1' } },
                axisTick: { show: false },
                axisLabel: { color: '#334155', fontWeight: 600, fontSize: 11, lineHeight: 14, margin: 10 },
                splitArea: { show: true, areaStyle: { color: ['rgba(241, 245, 249, 0.48)', 'rgba(255, 255, 255, 0.14)'] } },
                splitLine: { show: true, lineStyle: { color: 'rgba(148, 163, 184, 0.22)', type: 'dashed' } },
              },
              yAxis: { type: 'value', min: 0, max: 100, show: false },
              dataZoom: forExport
                ? []
                : [
                    { type: 'inside', xAxisIndex: 0, filterMode: 'none' },
                    { type: 'inside', yAxisIndex: 0, filterMode: 'none' },
                  ],
            }
          : {}),
        series: [
          {
            type: 'graph',
            coordinateSystem: isTimeline ? 'cartesian2d' : undefined,
            layout: 'none',
            roam: isTimeline ? false : true,
            scaleLimit: { min: 0.45, max: 2.8 },
            draggable: !isTimeline,
            ...(viewBox
              ? {
                  left: viewBox.left,
                  top: viewBox.top,
                  ...(viewBox.width !== undefined ? { width: viewBox.width } : {}),
                  ...(viewBox.height !== undefined ? { height: viewBox.height } : {}),
                }
              : {}),
            emphasis: {
              focus: 'adjacency',
              scale: true,
              label: {
                show: true,
                fontWeight: 700,
                color: '#0f172a',
                backgroundColor: 'rgba(255, 255, 255, 0.96)',
                borderColor: '#93c5fd',
                borderWidth: 1,
                borderRadius: 7,
                padding: [2, 6],
                textBorderWidth: 0,
              },
              lineStyle: { width: 2.6, opacity: 0.96, color: '#2563eb' },
            },
            blur: {
              itemStyle: { opacity: 0.22 },
              lineStyle: { opacity: 0.06 },
              label: { opacity: 0.18 },
            },
            labelLayout: { hideOverlap: labelDensity !== 'all', moveOverlap: 'shiftY' },
            data: seriesNodes as never[],
            links: seriesLinks as never[],
          },
        ],
      }
    },
    [
      graph,
      filteredNodes,
      filteredEdges,
      canvasSize.w,
      canvasSize.h,
      layoutMode,
      layoutGeometry,
      labelDensity,
      activeNode,
      activeEdge,
      highlightMainPath,
      mainPathIds,
      mainPathNodeSet,
      mainPathEdgeSet,
      pathResult,
      colorMode,
      yearRange,
      nodeMap,
      edgeLookupMap,
    ],
  )

  // ---------- 1) 等容器拿到真实宽高后再初始化 ECharts（杜绝 720×460 偏心与高分屏发虚），支持空白取消与双击精读 ----------
  useEffect(() => {
    const el = chartRef.current
    if (!el || !graph) return

    const ensureChart = (w: number, h: number) => {
      if (w < 120 || h < 120) return
      if (!chartInstanceRef.current) {
        const dpr = typeof window !== 'undefined' ? Math.max(2, window.devicePixelRatio || 1) : 2
        const chart = echarts.init(el, undefined, { width: w, height: h, devicePixelRatio: dpr })
        chartInstanceRef.current = chart
        setChartReadySeq((s) => s + 1)
        chart.on('click', (params: { dataType?: string; data?: unknown }) => {
          if (params.dataType === 'node' && params.data) {
            const clicked = params.data as { id?: string | number }
            const numId = Number(clicked.id)
            const live = nodeMapRef.current.get(numId)
            if (!live) return
            if (pathModeRef.current) {
              if (!pathStartRef.current || pathStartRef.current === numId) {
                setPathStartId(numId)
                setPathEndId(null)
                message.info(`已设路径起点：${shortNodeLabel(live.title, live.year)}，请点击第二篇论文`)
              } else {
                setPathEndId(numId)
              }
            }
            setActiveEdge(null)
            setActiveNode(live)
          } else if (params.dataType === 'edge' && params.data) {
            const ed = params.data as { edgeKey?: string; source?: string; target?: string; kind?: string }
            const full =
              (ed.edgeKey && edgeMapRef.current.get(ed.edgeKey)) ||
              edgeMapRef.current.get(edgeKey(Number(ed.source), Number(ed.target), ed.kind || 'cites'))
            if (full) {
              setActiveNode(null)
              setEgoOnly(false)
              setActiveEdge(full)
            }
          }
        })
        chart.on('dblclick', (params: { dataType?: string; data?: unknown }) => {
          if (params.dataType !== 'node' || !params.data) return
          const clicked = params.data as { id?: string | number }
          const numId = Number(clicked.id)
          if (onOpenReaderRef.current && livePaperIdsRef.current.has(numId)) {
            onOpenReaderRef.current(numId, 1)
          }
        })
        // 点击画布空白区域：优雅取消选中并恢复全图亮度
        chart.getZr().on('click', (zrEvent: { target?: unknown }) => {
          if (!zrEvent.target) {
            setActiveNode(null)
            setActiveEdge(null)
            setEgoOnly(false)
          }
        })
        chart.on('graphroam', (rawParams: unknown) => {
          const params = rawParams as { zoom?: number; dx?: number; dy?: number; originX?: number; originY?: number } | undefined
          if (!params) return
          const prev = roamRef.current
          let next = { ...prev }
          if (typeof params.dx === 'number' || typeof params.dy === 'number') {
            next.x = prev.x + (params.dx || 0)
            next.y = prev.y + (params.dy || 0)
          }
          if (typeof params.zoom === 'number' && params.zoom > 0) {
            const nextScale = Math.max(0.45, Math.min(2.8, prev.scale * params.zoom))
            const actualRatio = nextScale / prev.scale
            const ox = typeof params.originX === 'number' ? params.originX : canvasSizeRef.current.w / 2
            const oy = typeof params.originY === 'number' ? params.originY : canvasSizeRef.current.h / 2
            next = {
              scale: nextScale,
              x: ox + (prev.x - ox) * actualRatio,
              y: oy + (prev.y - oy) * actualRatio,
            }
            zoomRef.current = nextScale
            setZoomPct(Math.round(nextScale * 100))
          }
          roamRef.current = next
          if (layoutModeRef.current === 'constellation' || layoutModeRef.current === 'concentric') {
            chart.setOption({
              graphic: [
                {
                  id: 'decor-layer',
                  x: next.x,
                  y: next.y,
                  scaleX: next.scale,
                  scaleY: next.scale,
                },
              ],
            })
          }
        })
      } else {
        chartInstanceRef.current.resize({ width: w, height: h })
      }
      setCanvasSize((prev) => (Math.abs(prev.w - w) > 2 || Math.abs(prev.h - h) > 2 ? { w, h } : prev))
    }

    const initW = Math.round(el.clientWidth)
    const initH = Math.round(el.clientHeight)
    if (initW >= 120 && initH >= 120) {
      ensureChart(initW, initH)
    }

    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect) return
      const nw = Math.round(rect.width)
      const nh = Math.round(rect.height)
      if (nw < 120 || nh < 120) return
      ensureChart(nw, nh)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [graph])

  useEffect(() => {
    if (!graph && chartInstanceRef.current) {
      chartInstanceRef.current.dispose()
      chartInstanceRef.current = null
    }
  }, [graph])

  useEffect(() => {
    return () => {
      chartInstanceRef.current?.dispose()
      chartInstanceRef.current = null
    }
  }, [])

  // ---------- 2) 智能平滑更新：高亮切换保留缩放和平移（0 跳动），跨布局/筛选子集/换图谱/窗口变化时重置居中 ----------
  const visibleNodeSig = useMemo(() => filteredNodes.map((n) => n.id).join(','), [filteredNodes])

  useEffect(() => {
    const chart = chartInstanceRef.current
    if (!chart || !graph || canvasSize.w < 120 || canvasSize.h < 120) return
    const opt = buildChartOption(false)
    if (!opt) return
    const sizeChanged =
      Math.abs(lastRenderedSizeRef.current.w - canvasSize.w) > 4 ||
      Math.abs(lastRenderedSizeRef.current.h - canvasSize.h) > 4
    const switchedCoord =
      lastLayoutModeRef.current === null ||
      lastLayoutModeRef.current !== layoutMode ||
      lastGraphIdRef.current !== graph.id ||
      lastNodeSigRef.current !== visibleNodeSig ||
      sizeChanged

    if (switchedCoord) {
      zoomRef.current = 1
      roamRef.current = { x: 0, y: 0, scale: 1 }
      setZoomPct(100)
      chart.setOption(opt, { notMerge: true })
    } else {
      chart.setOption(opt, { replaceMerge: ['graphic'] })
    }
    lastLayoutModeRef.current = layoutMode
    lastGraphIdRef.current = graph.id
    lastNodeSigRef.current = visibleNodeSig
    lastRenderedSizeRef.current = { w: canvasSize.w, h: canvasSize.h }
  }, [graph, layoutMode, canvasSize.w, canvasSize.h, visibleNodeSig, chartReadySeq, buildChartOption])

  const applyZoom = useCallback((factor: number) => {
    if (layoutModeRef.current === 'timeline') {
      message.info('演进泳道模式支持鼠标滚轮自由缩放年份轴')
      return
    }
    const prevScale = zoomRef.current
    const next = Math.max(0.45, Math.min(2.8, prevScale * factor))
    const actualRatio = next / prevScale
    zoomRef.current = next
    setZoomPct(Math.round(next * 100))
    const ox = canvasSizeRef.current.w / 2
    const oy = canvasSizeRef.current.h / 2
    const prev = roamRef.current
    const nextRoam = {
      scale: next,
      x: ox + (prev.x - ox) * actualRatio,
      y: oy + (prev.y - oy) * actualRatio,
    }
    roamRef.current = nextRoam
    const chart = chartInstanceRef.current
    if (!chart) return
    chart.setOption({
      series: [{ zoom: next }],
      ...(layoutModeRef.current === 'constellation' || layoutModeRef.current === 'concentric'
        ? {
            graphic: [
              {
                id: 'decor-layer',
                x: nextRoam.x,
                y: nextRoam.y,
                scaleX: nextRoam.scale,
                scaleY: nextRoam.scale,
              },
            ],
          }
        : {}),
    })
  }, [])

  const handleResetView = useCallback(() => {
    const chart = chartInstanceRef.current
    zoomRef.current = 1
    roamRef.current = { x: 0, y: 0, scale: 1 }
    setZoomPct(100)
    const opt = buildChartOption(false)
    if (!chart || !opt) return
    chart.setOption(opt, { notMerge: true })
  }, [buildChartOption])

  // 图谱页键盘快捷键（+ / - 缩放，0 居中复位，Esc 收起详情或退出全屏）
  useEffect(() => {
    if (!isActive || !graph) return
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return
      if (e.key === 'Escape') {
        if (activeNode || activeEdge) {
          setActiveNode(null)
          setActiveEdge(null)
          setEgoOnly(false)
        } else if (fullscreen) {
          setFullscreen(false)
        }
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        applyZoom(1.22)
      } else if (e.key === '-') {
        e.preventDefault()
        applyZoom(0.82)
      } else if (e.key === '0') {
        e.preventDefault()
        handleResetView()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isActive, graph, activeNode, activeEdge, fullscreen, applyZoom, handleResetView])

  // ---------- 建图 / 重命名 / 删除 / 综述 / Future Work ----------
  const handleBuild = async (overridePids?: number[], overrideName?: string) => {
    setBuilding(true)
    try {
      const pids = overridePids ?? selectedPids
      const nm = (overrideName ?? graphName).trim() || '局域文献引用图谱'
      const g = await api<GraphObj>('/graph/build', {
        method: 'POST',
        body: JSON.stringify({ name: nm, paper_ids: pids }),
      })
      setGraph(g)
      setSavedGraphs((prev) => [g, ...prev.filter((x) => x.id !== g.id)])
      setActiveNode(null)
      setActiveEdge(null)
      setBuilderOpen(false)
      setMissingFocusPaper(null)
      setHighlightMainPath(false)
      setPathMode(false)
      clearAllFilters()
      message.success(
        `引用图谱已更新：${g.data.metrics.node_count} 篇文献 · ${g.data.metrics.edge_count} 条直接引用 · ${g.data.metrics.cited_with_context_count || 0} 条原文引证`,
      )
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setBuilding(false)
    }
  }

  const handleRenameSubmit = async () => {
    if (!graph) return
    const clean = renameVal.trim()
    if (!clean) {
      message.warning('图谱名称不能为空')
      return
    }
    setRenaming(true)
    try {
      const updated = await api<GraphObj>(`/graph/${graph.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: clean }),
      })
      setGraph(updated)
      setSavedGraphs((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
      setRenameOpen(false)
      message.success('图谱名称已更新')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setRenaming(false)
    }
  }

  const handleDeleteGraph = async (gid: number) => {
    try {
      await api(`/graph/${gid}`, { method: 'DELETE' })
      setSavedGraphs((prev) => {
        const next = prev.filter((x) => x.id !== gid)
        if (graph?.id === gid) {
          setGraph(next[0] || null)
          setActiveNode(null)
          setActiveEdge(null)
        }
        return next
      })
      message.success('已删除该历史图谱')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const handleSurvey = async () => {
    if (!graph) return
    const targetId = graph.id
    setSurveying(true)
    try {
      const res = await api<{ graph_id: number; survey: string }>(`/graph/${targetId}/survey`, { method: 'POST' })
      setSavedGraphs((prev) => prev.map((x) => (x.id === targetId ? { ...x, survey: res.survey, has_survey: true } : x)))
      if (graphIdRef.current === targetId) {
        setGraph((prev) => (prev && prev.id === targetId ? { ...prev, survey: res.survey, has_survey: true } : prev))
        setRightTab('survey')
        onRightTabChange?.('survey')
      }
      message.success('已生成带引用出处的领域演进综述')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setSurveying(false)
    }
  }

  const handleFutureWork = async () => {
    if (!graph) return
    const targetId = graph.id
    setExploring(true)
    try {
      const res = await api<{ graph_id: number; future_work: GraphObj['future_work'] }>(
        `/graph/${targetId}/future-work`,
        { method: 'POST' },
      )
      setSavedGraphs((prev) =>
        prev.map((x) => (x.id === targetId ? { ...x, future_work: res.future_work, has_future_work: true } : x)),
      )
      if (graphIdRef.current === targetId) {
        setGraph((prev) =>
          prev && prev.id === targetId ? { ...prev, future_work: res.future_work, has_future_work: true } : prev,
        )
        setRightTab('fw')
        onRightTabChange?.('fw')
      }
      message.success('已完成结构洞感知 Future Work 去伪与前沿方向提炼')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setExploring(false)
    }
  }

  // ---------- 5 格式学术级导出（真矢量 SVG / 300DPI PNG / Markdown 完整报告 / GraphML / JSON） ----------
  const handleExportPng = () => {
    const chart = chartInstanceRef.current
    if (!chart) return
    const url = chart.getDataURL({ type: 'png', pixelRatio: 3, backgroundColor: '#f8fbff' })
    const a = document.createElement('a')
    a.href = url
    a.download = `${(graph?.name || 'citation_graph').replace(/\s+/g, '_')}_300dpi.png`
    a.click()
    message.success('已导出 300DPI 高清图谱 PNG')
  }

  const handleExportSvg = () => {
    const opt = buildChartOption(true, 1360, 820)
    if (!opt || !graph) return
    const holder = document.createElement('div')
    holder.style.position = 'fixed'
    holder.style.left = '-9999px'
    holder.style.top = '-9999px'
    holder.style.width = '1360px'
    holder.style.height = '820px'
    document.body.appendChild(holder)
    try {
      const tmp = echarts.init(holder, undefined, { renderer: 'svg', width: 1360, height: 820 })
      tmp.setOption({ ...opt, backgroundColor: '#ffffff' }, { notMerge: true })
      const svgStr = tmp.renderToSVGString()
      tmp.dispose()
      const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${(graph.name || 'citation_graph').replace(/\s+/g, '_')}.svg`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      message.success('已导出无限分辨率矢量 SVG（可直接用于论文 / LaTeX / PPT）')
    } catch (e) {
      message.error(`矢量 SVG 导出失败：${(e as Error).message}`)
    } finally {
      holder.remove()
    }
  }

  const handleSecureExport = async (fmt: 'graphml' | 'json' | 'markdown') => {
    if (!graph) return
    setExporting(true)
    try {
      const token = getToken()
      const resp = await fetch(`/api/graph/${graph.id}/export?fmt=${fmt}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (resp.status === 401) {
        window.dispatchEvent(new CustomEvent('scholar:unauthorized'))
        return
      }
      if (!resp.ok) throw new Error(`导出失败 (HTTP ${resp.status})`)
      const blob = await resp.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const ext = fmt === 'markdown' ? 'md' : fmt
      a.download = `${(graph.name || `graph_${graph.id}`).replace(/\s+/g, '_')}.${ext}`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      message.success(
        fmt === 'markdown'
          ? '已导出完整图谱学术分析报告 (.md)'
          : fmt === 'graphml'
            ? '已导出 GraphML（兼容 Gephi / Cytoscape）'
            : '已导出完整结构 JSON',
      )
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  // [P#] 胶囊映射
  const surveyPaperChips = useMemo(() => {
    const out: Record<number, { label: string; title: string }> = {}
    for (const n of graph?.data.nodes || []) {
      out[n.id] = {
        label: shortNodeLabel(n.title, n.year),
        title: `${formatPaperTitle(n.title)} (${n.year || '?'})`,
      }
    }
    return out
  }, [graph])

  // 兼容 [P16]、[P16 | 2015] 与裸 P16 | 2015 多种格式的可点击论文芯片渲染
  const renderInlinePaperRefs = (text: string) => {
    const parts = (text || '').split(/(\[P\d+(?:\s*\|\s*\d{4})?\]|\bP\d+(?=\s*\|\s*\d{4}))/gi)
    if (parts.length === 1) return text
    return parts.map((part, idx) => {
      const m = part.match(/^\[?P(\d+)(?:\s*\|\s*\d{4})?\]?$/i)
      if (!m) return <React.Fragment key={idx}>{part}</React.Fragment>
      const pid = Number(m[1])
      const n = nodeMap.get(pid)
      if (!n) return <span key={idx} className="sa-cite-chip is-missing">{part}</span>
      return (
        <button
          key={idx}
          type="button"
          className="sa-cite-chip is-clickable"
          title={`定位图谱节点：${formatPaperTitle(n.title)}`}
          onClick={() => focusNodeFromAnywhere(pid)}
        >
          {shortNodeLabel(n.title, n.year)}
        </button>
      )
    })
  }

  const openDirs = graph?.future_work?.open_directions || []
  const resolvedIdeas = graph?.future_work?.resolved_ideas || []
  const hasFutureWorkData = openDirs.length > 0 || resolvedIdeas.length > 0
  const roadmapStages = graph?.data.reading_roadmap || []
  const structuralHoles = graph?.data.structural_holes || []
  const coCitations = graph?.data.co_citations || []
  const metrics = graph?.data.metrics

  const selectedCommMeta = useMemo(
    () => (communityFilter !== null ? (graph?.data.communities || []).find((c) => c.id === communityFilter) || null : null),
    [graph, communityFilter],
  )
  const selectedCommPaperIds = useMemo(() => {
    if (communityFilter === null || !graph) return []
    return (graph.data.nodes || [])
      .filter((n) => n.community === communityFilter && !n.deleted && livePaperIds.has(n.id))
      .map((n) => n.id)
  }, [graph, communityFilter, livePaperIds])

  const activeNodeDeleted = Boolean(activeNode && (activeNode.deleted || !livePaperIds.has(activeNode.id)))
  const activeEdgeSrc = activeEdge ? nodeMap.get(activeEdge.source) : null
  const activeEdgeDst = activeEdge ? nodeMap.get(activeEdge.target) : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%', minHeight: 0, overflow: 'hidden' }}>
      {/* 紧凑玻璃顶栏：历史图谱切换 + 重命名/删除 + 新建/重算 + 综述/未来方向/5格式导出 */}
      <Card className="sa-panel sa-graph-topbar" size="small" style={{ flexShrink: 0 }} styles={{ body: { padding: '8px 14px' } }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <Space size={6} wrap>
            {savedGraphs.length > 0 && (
              <Select
                size="small"
                aria-label="选择历史引用图谱"
                style={{ minWidth: 210, maxWidth: 290 }}
                value={graph?.id}
                onChange={(gid) => {
                  const picked = savedGraphs.find((x) => x.id === gid) || null
                  setGraph(picked)
                  setActiveNode(null)
                  setActiveEdge(null)
                  setHighlightMainPath(false)
                  setPathMode(false)
                  setMissingFocusPaper(null)
                  clearAllFilters()
                }}
                options={savedGraphs.map((g) => {
                  const ncnt = g.data?.metrics?.node_count ?? g.data?.nodes?.length ?? 0
                  const tags = [
                    g.has_survey || g.survey ? '综述' : '',
                    g.has_future_work || (g.future_work?.open_directions?.length || 0) > 0 ? '方向' : '',
                  ].filter(Boolean)
                  return {
                    value: g.id,
                    label: `${g.name} (${ncnt}篇${tags.length ? ` · ${tags.join('/')}` : ''})`,
                  }
                })}
              />
            )}
            {graph && (
              <>
                <Tooltip title="重命名当前图谱">
                  <Button
                    size="small"
                    aria-label="重命名图谱"
                    icon={<Edit3 size={13} />}
                    onClick={() => {
                      setRenameVal(graph.name)
                      setRenameOpen(true)
                    }}
                  />
                </Tooltip>
                <Popconfirm
                  title={`删除图谱「${graph.name}」？`}
                  description="仅删除图谱分析记录，不会删除文献库中的论文"
                  okText="删除"
                  cancelText="取消"
                  onConfirm={() => void handleDeleteGraph(graph.id)}
                >
                  <Tooltip title="删除当前图谱">
                    <Button size="small" aria-label="删除图谱" icon={<Trash2 size={13} />} />
                  </Tooltip>
                </Popconfirm>
              </>
            )}
            <Button
              size="small"
              type={builderOpen ? 'default' : 'primary'}
              icon={<Plus size={13} />}
              onClick={() => setBuilderOpen((v) => !v)}
            >
              {builderOpen ? '收起建图' : '新建 / 重算图谱'}
            </Button>
            {activeCollection && readyPapers.length >= 2 && (
              <Tooltip title={`一键为专题「${activeCollection.name}」的 ${readyPapers.length} 篇就绪论文构建独立图谱`}>
                <Button
                  size="small"
                  loading={building}
                  icon={<GitFork size={13} />}
                  onClick={() =>
                    void handleBuild(
                      readyPapers.map((p) => p.id),
                      `${activeCollection.name} · 引用图谱`,
                    )
                  }
                >
                  构建当前专题图谱
                </Button>
              </Tooltip>
            )}
          </Space>

          {graph && (
            <Space size={6} wrap>
              <Button size="small" icon={<FileText size={13} />} loading={surveying} onClick={() => void handleSurvey()}>
                {graph.survey ? '刷新综述' : '生成领域综述'}
              </Button>
              <Button
                size="small"
                type="primary"
                ghost
                icon={<Sparkles size={13} />}
                loading={exploring}
                onClick={() => void handleFutureWork()}
              >
                {hasFutureWorkData ? '刷新未来方向' : '探索未来方向'}
              </Button>
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [
                    { key: 'svg', icon: <FileCode2 size={13} />, label: '导出矢量 SVG（论文 / LaTeX 级）', onClick: handleExportSvg },
                    { key: 'png', icon: <Download size={13} />, label: '导出 300DPI 高清 PNG', onClick: handleExportPng },
                    { type: 'divider' },
                    {
                      key: 'markdown',
                      icon: <FileText size={13} />,
                      label: '导出完整学术分析报告 (.md)',
                      onClick: () => void handleSecureExport('markdown'),
                    },
                    {
                      key: 'graphml',
                      icon: <GitFork size={13} />,
                      label: '导出 GraphML（Gephi / Cytoscape）',
                      onClick: () => void handleSecureExport('graphml'),
                    },
                    {
                      key: 'json',
                      icon: <FileCode2 size={13} />,
                      label: '导出完整结构 JSON',
                      onClick: () => void handleSecureExport('json'),
                    },
                  ],
                }}
              >
                <Button size="small" icon={<Download size={13} />} loading={exporting}>
                  导出
                </Button>
              </Dropdown>
            </Space>
          )}
        </div>

        {(builderOpen || !graph) && (
          <div
            style={{
              marginTop: 8,
              paddingTop: 8,
              borderTop: '1px dashed rgba(203, 213, 225, 0.85)',
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <Input
              size="small"
              value={graphName}
              onChange={(e) => setGraphName(e.target.value)}
              style={{ width: 175 }}
              placeholder="输入新图谱名称"
            />
            <Select
              size="small"
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              maxTagCount="responsive"
              placeholder={`留空 = 全库 ${readyPapers.length} 篇已解析文献`}
              style={{ flex: 1, minWidth: 230, maxWidth: 480 }}
              value={selectedPids}
              onChange={setSelectedPids}
              options={readyPapers.map((p) => ({
                value: p.id,
                label: `${formatPaperTitle(p.title || p.filename)}${p.year ? ` (${p.year})` : ''}`,
              }))}
            />
            <Button
              size="small"
              type="primary"
              icon={<GitFork size={13} />}
              loading={building}
              onClick={() => void handleBuild()}
            >
              立即构建
            </Button>
            {graph && (
              <Button size="small" type="text" onClick={() => setBuilderOpen(false)}>
                取消
              </Button>
            )}
          </div>
        )}
      </Card>

      {activeCollection && graph && !graphMatchesActiveCol && readyPapers.length >= 2 && (
        <div className="sa-scope-banner" style={{ flexShrink: 0 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span className="sa-ws-dot" style={{ background: activeCollection.color }} />
            <span>
              当前图谱「{graph.name}」与专题「<b>{activeCollection.name}</b>」({readyPapers.length} 篇) 不一致，可一键隔离重建避免串台
            </span>
          </span>
          <Button
            size="small"
            type="primary"
            loading={building}
            onClick={() =>
              void handleBuild(
                readyPapers.map((p) => p.id),
                `${activeCollection.name} · 引用图谱`,
              )
            }
          >
            按本专题建图
          </Button>
        </div>
      )}

      {missingFocusPaper && (
        <Alert
          type="info"
          showIcon
          closable
          onClose={() => setMissingFocusPaper(null)}
          style={{ flexShrink: 0, borderRadius: 12 }}
          message={`当前图谱暂未包含《${formatPaperTitle(missingFocusPaper.title || missingFocusPaper.filename)}》`}
          action={
            <Button
              size="small"
              type="primary"
              loading={building}
              onClick={() => void handleBuild([], '局域文献引用图谱')}
            >
              全库重建并纳入
            </Button>
          }
        />
      )}

      {!graph ? (
        <Card className="sa-panel" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Empty description="点击上方「立即构建」，自动识别基石文献、Louvain 流派、SPC 演进主干与 PDF 原文引证关系" />
        </Card>
      ) : (
        <div
          style={
            isNarrow
              ? {
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  paddingBottom: 12,
                }
              : {
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0, 1.32fr) minmax(370px, 0.96fr)',
                  gap: 10,
                  flex: 1,
                  minHeight: 0,
                  overflow: 'hidden',
                }
          }
        >
          {/* ================= 左侧：沉浸式水光玻璃拓扑画布 ================= */}
          <Card
            className={`sa-panel ${fullscreen ? 'sa-graph-fullscreen' : ''}`}
            size="small"
            style={{
              display: 'flex',
              flexDirection: 'column',
              height: isNarrow && !fullscreen ? 530 : '100%',
              minHeight: isNarrow && !fullscreen ? 490 : 0,
              flexShrink: 0,
              overflow: 'hidden',
            }}
            styles={{
              body: {
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
                padding: '8px 11px 10px',
                overflow: 'hidden',
              },
            }}
          >
            {/* 极简单行筛选 + 算法高亮开关条（彻底告别旧版四层挤压，释放最大画布高度） */}
            <div
              style={{
                marginBottom: 7,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 6,
                flexShrink: 0,
              }}
            >
              <Space size={4} wrap>
                <button
                  type="button"
                  className={`sa-filter-btn ${roleFilter === 'all' && !egoOnly ? 'is-active' : ''}`}
                  style={{ padding: '2px 8px', fontSize: 11.5 }}
                  onClick={() => {
                    setRoleFilter('all')
                    setEgoOnly(false)
                  }}
                >
                  全部 {roleCounts.all}
                </button>
                {(['keystone', 'bridge', 'derivative', 'peripheral'] as const).map((k) => {
                  const cnt = roleCounts[k]
                  if (k === 'peripheral' && cnt === 0) return null
                  const st = ROLE_STYLE[k]
                  return (
                    <Tooltip key={k} title={st.desc} placement="bottom">
                      <button
                        type="button"
                        className={`sa-filter-btn ${roleFilter === k ? 'is-active' : ''}`}
                        style={{ padding: '2px 8px', fontSize: 11.5 }}
                        onClick={() => {
                          setEgoOnly(false)
                          setRoleFilter(roleFilter === k ? 'all' : k)
                        }}
                      >
                        <span className="sa-pill-dot" style={{ background: st.solid }} />
                        <span>{st.label}</span>
                        <span style={{ opacity: 0.72 }}>{cnt}</span>
                      </button>
                    </Tooltip>
                  )
                })}
              </Space>

              <Space size={5} wrap>
                {mainPathIds.length >= 2 && (
                  <Tooltip title="SPC 主路径分析：点亮领域从奠基到前沿的核心演进主干">
                    <Button
                      size="small"
                      type={highlightMainPath ? 'primary' : 'default'}
                      ghost={highlightMainPath}
                      icon={<Waypoints size={12} />}
                      style={{ fontSize: 11.5, paddingInline: 8 }}
                      onClick={() => {
                        setPathMode(false)
                        setActiveEdge(null)
                        setHighlightMainPath((v) => !v)
                      }}
                    >
                      演进主干 ({mainPathIds.length})
                    </Button>
                  </Tooltip>
                )}
                <Tooltip title="选择两篇论文，实时追踪它们之间的最短引用演进链或跨流派桥接路径">
                  <Button
                    size="small"
                    type={pathMode ? 'primary' : 'default'}
                    ghost={pathMode}
                    icon={<Route size={12} />}
                    style={{ fontSize: 11.5, paddingInline: 8 }}
                    onClick={() => {
                      setHighlightMainPath(false)
                      setPathMode((v) => {
                        if (!v && activeNode) setPathStartId(activeNode.id)
                        return !v
                      })
                    }}
                  >
                    路径追踪
                  </Button>
                </Tooltip>
                <Input
                  size="small"
                  allowClear
                  prefix={<Search size={12} style={{ color: '#94a3b8' }} />}
                  placeholder="搜节点…"
                  value={nodeSearch}
                  onChange={(e) => setNodeSearch(e.target.value)}
                  style={{ width: 122 }}
                />
              </Space>
            </div>

            {/* 流派色模式下显示社区筛选条 */}
            {colorMode === 'community' && (graph.data.communities?.length || 0) > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginBottom: 7, flexShrink: 0 }}>
                {graph.data.communities!.map((c) => {
                  const active = communityFilter === c.id
                  const pal = COMMUNITY_PALETTE[c.id % COMMUNITY_PALETTE.length]
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`sa-filter-btn ${active ? 'is-active' : ''}`}
                      style={{ fontSize: 11, padding: '2px 8px' }}
                      onClick={() => {
                        setEgoOnly(false)
                        setCommunityFilter(active ? null : c.id)
                      }}
                    >
                      <span className="sa-pill-dot" style={{ background: pal.solid }} />
                      <span>{c.label}</span>
                      <span style={{ opacity: 0.72 }}>({c.count})</span>
                    </button>
                  )
                })}
                {selectedCommMeta && onAskPapers && selectedCommPaperIds.length > 0 && (
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    icon={<MessageSquareText size={12} />}
                    style={{ height: 22, fontSize: 11 }}
                    onClick={() => onAskPapers(selectedCommPaperIds)}
                  >
                    本流派联问 ({selectedCommPaperIds.length}篇)
                  </Button>
                )}
              </div>
            )}

            {/* 双篇路径追踪浮动选择器 */}
            {pathMode && (
              <div
                style={{
                  marginBottom: 7,
                  padding: '6px 10px',
                  borderRadius: 12,
                  background: 'linear-gradient(135deg, #eff6ff 0%, #f0f9ff 100%)',
                  border: '1px solid #bfdbfe',
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 6,
                  flexShrink: 0,
                }}
              >
                <Route size={13} color="#1d4ed8" />
                <Select
                  size="small"
                  showSearch
                  optionFilterProp="label"
                  placeholder="起点论文 A"
                  style={{ width: 170 }}
                  value={pathStartId}
                  onChange={setPathStartId}
                  options={(graph.data.nodes || []).map((n) => ({
                    value: n.id,
                    label: shortNodeLabel(n.title, n.year),
                  }))}
                />
                <ArrowRight size={13} color="#64748b" />
                <Select
                  size="small"
                  showSearch
                  optionFilterProp="label"
                  placeholder="终点论文 B"
                  style={{ width: 170 }}
                  value={pathEndId}
                  onChange={setPathEndId}
                  options={(graph.data.nodes || []).map((n) => ({
                    value: n.id,
                    label: shortNodeLabel(n.title, n.year),
                  }))}
                />
                {pathResult && (
                  <span style={{ fontSize: 11.5, color: pathResult.found ? '#1d4ed8' : '#b45309', fontWeight: 500 }}>
                    {pathResult.found
                      ? `${pathResult.kind === 'direct_lineage' ? '直接引用演进链' : '跨流派桥接链'}（${pathResult.steps.length} 跳）`
                      : '两篇暂无连通路径'}
                  </span>
                )}
                <Button
                  size="small"
                  type="text"
                  icon={<X size={12} />}
                  style={{ marginLeft: 'auto' }}
                  onClick={() => {
                    setPathMode(false)
                    setPathStartId(null)
                    setPathEndId(null)
                  }}
                />
              </div>
            )}

            {/* 主交互画布（水光玻璃舞台 + 悬浮控制岛 + 非挤压磨砂玻璃详情抽屉） */}
            <div className="sa-graph-stage">
              <div ref={chartRef} style={{ width: '100%', height: '100%' }} />

              {/* 左上角图例与动态状态提示胶囊 */}
              <div className="sa-graph-float-banner">
                {colorMode === 'year' ? (
                  <div className="sa-graph-legend-chip">
                    <span style={{ fontWeight: 600, color: '#334155' }}>{yearRange.minYear}</span>
                    <span className="sa-graph-year-bar" />
                    <span style={{ fontWeight: 600, color: '#312e81' }}>{yearRange.maxYear}</span>
                    <span style={{ color: '#64748b', marginLeft: 2 }}>深色更前沿</span>
                  </div>
                ) : colorMode === 'role' ? (
                  <div className="sa-graph-legend-chip">
                    {(['keystone', 'bridge', 'derivative'] as const).map((k) => (
                      <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <span className="sa-pill-dot" style={{ background: ROLE_STYLE[k].solid }} />
                        <span>{ROLE_STYLE[k].label.slice(0, 2)}</span>
                      </span>
                    ))}
                    <span style={{ color: '#94a3b8' }}>· 圆径 = 被引核心度</span>
                  </div>
                ) : null}

                {egoOnly && activeNode && (
                  <div className="sa-graph-banner-pill">
                    <Focus size={12} />
                    <span>1-hop 脉络：「{shortNodeLabel(activeNode.title, activeNode.year)}」</span>
                    <button
                      type="button"
                      onClick={() => setEgoOnly(false)}
                      style={{ border: 'none', background: 'transparent', color: '#1e40af', cursor: 'pointer', padding: 0, display: 'inline-flex' }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
                {highlightMainPath && mainPathIds.length >= 2 && (
                  <div className="sa-graph-banner-pill is-gold">
                    <Waypoints size={12} />
                    <span>SPC 核心演进主干已点亮（{mainPathIds.length} 篇串联）</span>
                    <button
                      type="button"
                      onClick={() => setHighlightMainPath(false)}
                      style={{ border: 'none', background: 'transparent', color: '#b45309', cursor: 'pointer', padding: 0, display: 'inline-flex' }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
              </div>

              {/* 右上角垂直玻璃工具岛：放大 + 实时缩放比 + 缩小 + 居中适配 + 图层 + 全屏 */}
              <div className="sa-graph-float-tools">
                <Tooltip title="放大图谱 (+)" placement="left">
                  <Button size="small" type="text" aria-label="放大图谱" icon={<ZoomIn size={14} />} onClick={() => applyZoom(1.22)} />
                </Tooltip>
                {layoutMode !== 'timeline' && (
                  <Tooltip title="点击恢复 100% 居中适配 (快捷键 0)" placement="left">
                    <button
                      type="button"
                      className="sa-graph-zoom-pill"
                      onClick={handleResetView}
                    >
                      {zoomPct}%
                    </button>
                  </Tooltip>
                )}
                <Tooltip title="缩小图谱 (-)" placement="left">
                  <Button size="small" type="text" aria-label="缩小图谱" icon={<ZoomOut size={14} />} onClick={() => applyZoom(0.82)} />
                </Tooltip>
                <Tooltip title="居中适配与复位视图 (0)" placement="left">
                  <Button size="small" type="text" aria-label="复位视图" icon={<Crosshair size={14} />} onClick={handleResetView} />
                </Tooltip>
                <Popover
                  placement="left"
                  trigger="click"
                  content={
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: 176 }}>
                      <Text strong style={{ fontSize: 12 }}>边图层显示</Text>
                      <Checkbox checked disabled>
                        <span style={{ fontSize: 12 }}>→ 直接引用 ({metrics?.edge_count || 0})</span>
                      </Checkbox>
                      <Checkbox checked={showCoupling} onChange={(e) => setShowCoupling(e.target.checked)}>
                        <span style={{ fontSize: 12 }}>┄ 文献耦合 ({metrics?.coupling_count || 0})</span>
                      </Checkbox>
                      <Checkbox checked={showSemantic} onChange={(e) => setShowSemantic(e.target.checked)}>
                        <span style={{ fontSize: 12 }}>··· 语义相似 ({metrics?.semantic_count || 0})</span>
                      </Checkbox>
                      <Text strong style={{ fontSize: 12, marginTop: 4 }}>节点标签密度</Text>
                      <Segmented
                        size="small"
                        block
                        value={labelDensity}
                        onChange={(v) => setLabelDensity(v as LabelDensity)}
                        options={[
                          { value: 'core', label: '精简' },
                          { value: 'smart', label: '智能' },
                          { value: 'all', label: '全部' },
                        ]}
                      />
                    </div>
                  }
                >
                  <Tooltip title="边图层与标签密度" placement="left">
                    <Button size="small" type="text" aria-label="图层设置" icon={<Layers size={14} />} />
                  </Tooltip>
                </Popover>
                <Tooltip title={fullscreen ? '退出全屏 (Esc)' : '全屏沉浸画布'} placement="left">
                  <Button
                    size="small"
                    type="text"
                    aria-label={fullscreen ? '退出全屏' : '全屏画布'}
                    icon={fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                    onClick={() => setFullscreen((v) => !v)}
                  />
                </Tooltip>
              </div>

              {/* 悬浮磨砂玻璃详情抽屉（点击节点/边时平滑浮现，画布尺寸 0 挤压、节点 0 跳动！） */}
              {activeEdge && activeEdgeSrc && activeEdgeDst && (
                <div className="sa-graph-float-inspector is-edge">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, minWidth: 0 }}>
                      {activeEdge.kind === 'cites' ? (
                        <>
                          {(() => {
                            const im = INTENT_META[activeEdge.intent || 'background'] || INTENT_META.background
                            return (
                              <span
                                style={{
                                  fontSize: 11,
                                  fontWeight: 600,
                                  padding: '1px 8px',
                                  borderRadius: 999,
                                  color: im.color,
                                  background: im.bg,
                                  border: `1px solid ${im.border}`,
                                }}
                              >
                                {im.label} · 提及 {activeEdge.cite_count || 1} 次
                              </span>
                            )
                          })()}
                          <button type="button" className="sa-graph-lineage-chip" onClick={() => { setActiveEdge(null); setActiveNode(activeEdgeSrc) }}>
                            {shortNodeLabel(activeEdgeSrc.title, activeEdgeSrc.year)}
                          </button>
                          <ArrowRight size={12} color="#2563eb" />
                          <button type="button" className="sa-graph-lineage-chip is-down" onClick={() => { setActiveEdge(null); setActiveNode(activeEdgeDst) }}>
                            {shortNodeLabel(activeEdgeDst.title, activeEdgeDst.year)}
                          </button>
                        </>
                      ) : (
                        <span style={{ fontSize: 12, fontWeight: 600, color: '#0f172a' }}>
                          {activeEdge.kind === 'semantic'
                            ? `语义高度相似（${Math.round((activeEdge.similarity || activeEdge.weight || 0) * 100)}%）`
                            : `文献耦合（共同引用 ${activeEdge.weight || 2} 篇外部文献）`}
                          ：{shortNodeLabel(activeEdgeSrc.title, activeEdgeSrc.year)} ↔ {shortNodeLabel(activeEdgeDst.title, activeEdgeDst.year)}
                        </span>
                      )}
                    </div>
                    <Space size={4} style={{ flexShrink: 0 }}>
                      {onAskPapers && livePaperIds.has(activeEdgeSrc.id) && livePaperIds.has(activeEdgeDst.id) && (
                        <Button
                          size="small"
                          icon={<MessageSquareText size={12} />}
                          onClick={() => onAskPapers([activeEdgeSrc.id, activeEdgeDst.id])}
                        >
                          对比
                        </Button>
                      )}
                      <Button size="small" type="text" aria-label="关闭引证详情" icon={<X size={13} />} onClick={() => setActiveEdge(null)} />
                    </Space>
                  </div>

                  {activeEdge.kind === 'cites' && (
                    <div style={{ marginTop: 7, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {activeEdge.contexts && activeEdge.contexts.length > 0 ? (
                        activeEdge.contexts.map((ctx, idx) => (
                          <div key={idx} className="sa-graph-snippet">
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <span className="sa-pill primary" style={{ fontSize: 10.5, marginRight: 6 }}>
                                p.{ctx.page}
                              </span>
                              <span>“{ctx.snippet}”</span>
                            </div>
                            {onOpenReader && livePaperIds.has(activeEdgeSrc.id) && (
                              <Button
                                size="small"
                                type="primary"
                                ghost
                                style={{ flexShrink: 0, fontSize: 11.5 }}
                                icon={<BookOpen size={11} />}
                                onClick={() =>
                                  onOpenReader(
                                    activeEdgeSrc.id,
                                    ctx.page || 1,
                                    ctx.bbox && ctx.bbox.length === 4 ? ctx.bbox : undefined,
                                  )
                                }
                              >
                                跳原文红框
                              </Button>
                            )}
                          </div>
                        ))
                      ) : (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          该引用关系来自文末参考文献表匹配（正文内联编号未提取到独立摘录），可点击上方论文芯片进入精读或对比提问。
                        </Text>
                      )}
                    </div>
                  )}
                </div>
              )}

              {activeNode && !activeEdge && (
                <div className="sa-graph-float-inspector">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0, flex: 1 }}>
                      <span className="sa-pill" style={{ flexShrink: 0 }}>
                        <span className="sa-pill-dot" style={{ background: ROLE_STYLE[activeNode.role]?.solid }} />
                        {ROLE_STYLE[activeNode.role]?.label}
                      </span>
                      <Text strong style={{ fontSize: 12.5 }} ellipsis={{ tooltip: formatPaperTitle(activeNode.title) }}>
                        {formatPaperTitle(activeNode.title)}
                      </Text>
                      <Text type="secondary" style={{ fontSize: 11, flexShrink: 0 }}>
                        ({activeNode.year || '年份未知'}
                        {activeNode.venue ? ` · ${activeNode.venue}` : ''})
                      </Text>
                    </div>
                    <Button
                      size="small"
                      type="text"
                      aria-label="关闭节点详情"
                      icon={<X size={13} />}
                      onClick={() => {
                        setActiveNode(null)
                        setEgoOnly(false)
                      }}
                    />
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                    <div style={{ color: '#475569', fontSize: 11, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 8px' }}>
                      {activeNode.community_label && (
                        <span className="sa-pill primary" style={{ fontSize: 10.5, padding: '0 6px' }}>
                          {activeNode.community_label}
                        </span>
                      )}
                      <span>被引 <b>{activeNode.in_degree}</b></span>
                      <span>引用 <b>{activeNode.out_degree}</b></span>
                      <span>Core <b>{Math.round((activeNode.core_score ?? activeNode.pagerank) * 100)}</b></span>
                      <Tooltip title="HITS 算法：权威度(Auth)高代表被多篇核心综述引用；枢纽度(Hub)高代表广征博引整合多篇基石">
                        <span style={{ cursor: 'help' }}>
                          Auth/Hub <b>{activeNode.authority ?? 0}/{activeNode.hub ?? 0}</b>
                        </span>
                      </Tooltip>
                    </div>
                    <Space size={4} style={{ flexShrink: 0 }} wrap>
                      <Button
                        size="small"
                        type={egoOnly ? 'primary' : 'default'}
                        ghost={egoOnly}
                        icon={<Focus size={12} />}
                        onClick={() => setEgoOnly((v) => !v)}
                      >
                        {egoOnly ? '全图' : '1-hop'}
                      </Button>
                      <Tooltip title="以该篇为起点追踪到另一篇论文的演进路径">
                        <Button
                          size="small"
                          icon={<Route size={12} />}
                          onClick={() => {
                            setPathMode(true)
                            setPathStartId(activeNode.id)
                            setPathEndId(null)
                            message.info('已设为路径起点，请点击或选择目标论文 B')
                          }}
                        >
                          路径
                        </Button>
                      </Tooltip>
                      {onAskPaper && (
                        <Button
                          size="small"
                          disabled={activeNodeDeleted}
                          icon={<MessageSquareText size={12} />}
                          onClick={() => onAskPaper(activeNode.id)}
                        >
                          问答
                        </Button>
                      )}
                      {onAskPapers && !activeNodeDeleted && activeUpstream.length + activeDownstream.length > 0 && (
                        <Button
                          size="small"
                          icon={<GitFork size={12} />}
                          onClick={() => {
                            const ids = Array.from(
                              new Set([
                                activeNode.id,
                                ...activeUpstream.map((x) => x.id),
                                ...activeDownstream.map((x) => x.id),
                              ]),
                            )
                              .filter((id) => livePaperIds.has(id))
                              .slice(0, 10)
                            if (ids.length) onAskPapers(ids)
                          }}
                        >
                          联问
                        </Button>
                      )}
                      {onOpenReader && (
                        <Button
                          size="small"
                          type="primary"
                          disabled={activeNodeDeleted}
                          icon={<BookOpen size={12} />}
                          onClick={() => onOpenReader(activeNode.id, 1)}
                        >
                          精读
                        </Button>
                      )}
                    </Space>
                  </div>

                  {(activeUpstream.length > 0 || activeDownstream.length > 0) && (
                    <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px dashed #e2e8f0', display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {activeUpstream.length > 0 && (
                        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, fontSize: 11 }}>
                          <span style={{ color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 3, marginRight: 2 }}>
                            <ArrowUpRight size={11} /> 它引用了 ({activeUpstream.length})：
                          </span>
                          {activeUpstream.slice(0, 6).map((u) => (
                            <button
                              key={u.id}
                              type="button"
                              className="sa-graph-lineage-chip"
                              onClick={() => setActiveNode(u)}
                            >
                              {shortNodeLabel(u.title, u.year)}
                            </button>
                          ))}
                          {activeUpstream.length > 6 && (
                            <span style={{ color: '#94a3b8', fontSize: 10.5 }}>+{activeUpstream.length - 6}</span>
                          )}
                        </div>
                      )}
                      {activeDownstream.length > 0 && (
                        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, fontSize: 11 }}>
                          <span style={{ color: '#0f766e', display: 'inline-flex', alignItems: 'center', gap: 3, marginRight: 2 }}>
                            <ArrowDownLeft size={11} /> 被谁引用 ({activeDownstream.length})：
                          </span>
                          {activeDownstream.slice(0, 6).map((d) => (
                            <button
                              key={d.id}
                              type="button"
                              className="sa-graph-lineage-chip is-down"
                              onClick={() => setActiveNode(d)}
                            >
                              {shortNodeLabel(d.title, d.year)}
                            </button>
                          ))}
                          {activeDownstream.length > 6 && (
                            <span style={{ color: '#94a3b8', fontSize: 10.5 }}>+{activeDownstream.length - 6}</span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 右下角轻交互引导（无选中卡片时淡雅展示） */}
              {!activeNode && !activeEdge && !isNarrow && (
                <div className="sa-graph-hint-pill">
                  滚轮缩放 · 拖拽平移 · 双击节点精读 · 点连线溯源
                </div>
              )}

              {/* 底部居中悬浮布局与着色 Dock（Apple/ColorOS 药丸坞，新增 Connected Papers 年份色） */}
              <div className="sa-graph-float-dock">
                <Segmented
                  size="small"
                  value={layoutMode}
                  onChange={(v) => setLayoutMode(v as LayoutMode)}
                  options={[
                    { value: 'galaxy', label: '星图力导' },
                    { value: 'timeline', label: '演进泳道' },
                    { value: 'constellation', label: '流派星云' },
                    { value: 'concentric', label: '核心同心' },
                  ]}
                />
                <span style={{ width: 1, height: 16, background: '#e2e8f0' }} />
                <Segmented
                  size="small"
                  value={colorMode}
                  onChange={(v) => {
                    const next = v as ColorMode
                    setColorMode(next)
                    if (next !== 'community') setCommunityFilter(null)
                  }}
                  options={[
                    { value: 'role', label: '角色色' },
                    { value: 'community', label: '流派色' },
                    { value: 'year', label: '年份色' },
                  ]}
                />
              </div>
            </div>
          </Card>

          {/* ================= 右侧：4-Tab 学术图论洞察工作台 ================= */}
          <Card
            className="sa-panel"
            size="small"
            style={
              isNarrow
                ? { display: 'flex', flexDirection: 'column', minHeight: 440, flexShrink: 0 }
                : { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden' }
            }
            styles={{
              body: isNarrow
                ? { padding: '2px 12px 12px' }
                : {
                    flex: 1,
                    minHeight: 0,
                    padding: '2px 12px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                  },
            }}
          >
            <Tabs
              className={isNarrow ? undefined : 'sa-fill-tabs'}
              activeKey={rightTab}
              onChange={(k) => {
                const next = k as 'metrics' | 'insights' | 'survey' | 'fw'
                setRightTab(next)
                onRightTabChange?.(next)
              }}
              items={[
                {
                  key: 'metrics',
                  label: `核心榜 (${filteredNodes.length})`,
                  children: (
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
                      {/* 4 格水光图论 KPI 微仪表盘 */}
                      <div className="sa-graph-kpi-grid">
                        <Tooltip title="直接引用边总数 / 网络密度">
                          <div className="sa-graph-kpi-box">
                            <div className="sa-graph-kpi-val">{metrics?.edge_count || 0}</div>
                            <div className="sa-graph-kpi-lbl">直接引用 · 密度 {metrics?.density || 0}</div>
                          </div>
                        </Tooltip>
                        <Tooltip title="已挂载 PDF 原文引用句与页码坐标的直接引用边数量（点击箭头即可直跳原文）">
                          <div className="sa-graph-kpi-box">
                            <div className="sa-graph-kpi-val" style={{ color: '#2563eb' }}>
                              {metrics?.cited_with_context_count || 0}
                            </div>
                            <div className="sa-graph-kpi-lbl">原文引证边</div>
                          </div>
                        </Tooltip>
                        <Tooltip title="Louvain 社区划分模块度 Q 值（越高代表研究流派边界越清晰）">
                          <div className="sa-graph-kpi-box">
                            <div className="sa-graph-kpi-val" style={{ color: '#0d9488' }}>
                              {metrics?.modularity_q !== undefined ? metrics.modularity_q.toFixed(2) : '--'}
                            </div>
                            <div className="sa-graph-kpi-lbl">Louvain 模块度 Q</div>
                          </div>
                        </Tooltip>
                        <Tooltip title="SPC 算法提取的从奠基到前沿最长核心演进链长度">
                          <div className="sa-graph-kpi-box">
                            <div className="sa-graph-kpi-val" style={{ color: '#d97706' }}>
                              {mainPathIds.length || '--'}
                            </div>
                            <div className="sa-graph-kpi-lbl">SPC 主干篇数</div>
                          </div>
                        </Tooltip>
                      </div>

                      {hasActiveFilters && (
                        <div
                          style={{
                            marginBottom: 6,
                            padding: '5px 10px',
                            borderRadius: 10,
                            background: '#eff6ff',
                            border: '1px solid #bfdbfe',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            fontSize: 12,
                            color: '#1e40af',
                          }}
                        >
                          <span>
                            联动画布筛选：{filteredNodes.length} / {graph.data.nodes?.length || 0} 篇
                          </span>
                          <Button size="small" type="link" style={{ padding: 0, height: 'auto', fontSize: 12 }} onClick={clearAllFilters}>
                            清除筛选
                          </Button>
                        </div>
                      )}

                      <Table
                        size="small"
                        dataSource={filteredNodes}
                        rowKey="id"
                        scroll={{ x: 430 }}
                        pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
                        onRow={(record) => ({
                          style: {
                            cursor: 'pointer',
                            background: activeNode?.id === record.id ? '#eef2ff' : undefined,
                          },
                          onClick: () => {
                            setActiveEdge(null)
                            setActiveNode(record)
                          },
                        })}
                        columns={[
                          {
                            title: '论文（按核心影响力降序）',
                            dataIndex: 'title',
                            width: 195,
                            ellipsis: true,
                            render: (t: string, rec: GraphNode) => (
                              <Tooltip
                                title={`${formatPaperTitle(t)}${rec.year ? ` (${rec.year})` : ''}${rec.venue ? ` · ${rec.venue}` : ''} | HITS 权威=${rec.authority ?? 0} 枢纽=${rec.hub ?? 0}`}
                              >
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {formatPaperTitle(t)}
                                  </div>
                                  <div style={{ fontSize: 11, color: '#94a3b8' }}>
                                    {rec.year || '?'}
                                    {rec.community_label ? ` · ${rec.community_label.slice(0, 12)}` : ''}
                                  </div>
                                </div>
                              </Tooltip>
                            ),
                          },
                          {
                            title: '角色',
                            width: 82,
                            render: (_, n) => (
                              <span className="sa-pill" style={{ fontSize: 10.5, padding: '0 6px' }}>
                                <span className="sa-pill-dot" style={{ background: ROLE_STYLE[n.role]?.solid }} />
                                {ROLE_STYLE[n.role]?.label || n.role}
                              </span>
                            ),
                          },
                          {
                            title: '被引',
                            dataIndex: 'in_degree',
                            width: 52,
                            sorter: (a, b) => a.in_degree - b.in_degree,
                          },
                          {
                            title: (
                              <Tooltip title="混合核心度（兼顾直接被引入度与 PageRank，0–100 标度）">
                                <span style={{ cursor: 'help' }}>核心指数</span>
                              </Tooltip>
                            ),
                            width: 98,
                            sorter: (a, b) => (a.core_score ?? a.pagerank) - (b.core_score ?? b.pagerank),
                            render: (_, n) => {
                              const pct = Math.min(100, Math.round((n.core_score ?? n.pagerank * 4) * 100))
                              return (
                                <div style={{ display: 'flex', alignItems: 'center' }}>
                                  <span className="sa-graph-core-bar">
                                    <span style={{ width: `${pct}%` }} />
                                  </span>
                                  <span style={{ fontSize: 11.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{pct}</span>
                                </div>
                              )
                            },
                          },
                        ]}
                      />
                    </div>
                  ),
                },
                {
                  key: 'insights',
                  label: '主干与洞见',
                  children: (
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 4, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {/* 1. SPC 领域演进主干 */}
                      <div className="sa-graph-insight-card">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, fontSize: 13, color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Waypoints size={14} color="#d97706" /> SPC 领域演进主干（Main Path）
                          </span>
                          <Space size={4}>
                            {mainPathIds.length >= 2 && (
                              <Button
                                size="small"
                                type={highlightMainPath ? 'primary' : 'default'}
                                ghost={highlightMainPath}
                                onClick={() => setHighlightMainPath((v) => !v)}
                              >
                                {highlightMainPath ? '取消高亮' : '画布高亮'}
                              </Button>
                            )}
                            {onAskPapers && mainPathIds.length >= 2 && (
                              <Button
                                size="small"
                                icon={<MessageSquareText size={11} />}
                                onClick={() => onAskPapers(mainPathIds.filter((id) => livePaperIds.has(id)).slice(0, 10))}
                              >
                                主干联问
                              </Button>
                            )}
                          </Space>
                        </div>
                        {mainPathIds.length >= 2 ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                            {mainPathIds.map((pid, idx) => {
                              const n = nodeMap.get(pid)
                              if (!n) return null
                              return (
                                <React.Fragment key={pid}>
                                  <button
                                    type="button"
                                    className="sa-cite-chip is-clickable"
                                    onClick={() => focusNodeFromAnywhere(pid)}
                                    title={`第 ${idx + 1} 站：${formatPaperTitle(n.title)}`}
                                  >
                                    {idx + 1}. {shortNodeLabel(n.title, n.year)}
                                  </button>
                                  {idx < mainPathIds.length - 1 && <ArrowRight size={11} color="#94a3b8" />}
                                </React.Fragment>
                              )
                            })}
                          </div>
                        ) : (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            当前图谱尚未包含 SPC 主路径数据，点击「新建 / 重算图谱 → 立即构建」即可秒级生成。
                          </Text>
                        )}
                      </div>

                      {/* 2. 3 阶段推荐研读路线图 */}
                      {roadmapStages.length > 0 && (
                        <div className="sa-graph-insight-card">
                          <div style={{ fontWeight: 600, fontSize: 13, color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Compass size={14} color="#2563eb" /> 3 阶段推荐研读路线图
                          </div>
                          {roadmapStages.map((st) => (
                            <div key={st.stage} className="sa-graph-stage-row">
                              <div style={{ fontWeight: 600, fontSize: 12.5, color: '#1e293b' }}>{st.title}</div>
                              <div style={{ fontSize: 11.5, color: '#64748b', marginBottom: 6 }}>{st.subtitle}</div>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                                {st.paper_ids.map((pid) => {
                                  const n = nodeMap.get(pid)
                                  if (!n) return null
                                  return (
                                    <button
                                      key={pid}
                                      type="button"
                                      className="sa-graph-lineage-chip"
                                      title={`点击定位；当前被引 ${n.in_degree} 次`}
                                      onClick={() => focusNodeFromAnywhere(pid)}
                                    >
                                      {shortNodeLabel(n.title, n.year)}
                                    </button>
                                  )
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* 3. 跨流派融合空白点（Structural Holes） */}
                      {structuralHoles.length > 0 && (
                        <div className="sa-graph-insight-card">
                          <div style={{ fontWeight: 600, fontSize: 13, color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Sparkles size={14} color="#7c3aed" /> 跨流派融合空白点（结构洞）
                          </div>
                          <Text type="secondary" style={{ fontSize: 11.5 }}>
                            以下分属不同研究流派的论文语义高度相近却尚无直接互引，极易孕育交叉创新选题：
                          </Text>
                          {structuralHoles.map((h, idx) => {
                            const na = nodeMap.get(h.paper_a)
                            const nb = nodeMap.get(h.paper_b)
                            if (!na || !nb) return null
                            return (
                              <div
                                key={idx}
                                style={{
                                  padding: '8px 10px',
                                  borderRadius: 11,
                                  border: '1px solid #ede9fe',
                                  background: 'linear-gradient(135deg, #faf5ff 0%, #ffffff 100%)',
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5, fontSize: 12 }}>
                                  <button type="button" className="sa-cite-chip is-clickable" onClick={() => focusNodeFromAnywhere(na.id)}>
                                    {shortNodeLabel(na.title, na.year)}
                                  </button>
                                  <span style={{ color: '#7c3aed', fontWeight: 600 }}>×</span>
                                  <button type="button" className="sa-cite-chip is-clickable" onClick={() => focusNodeFromAnywhere(nb.id)}>
                                    {shortNodeLabel(nb.title, nb.year)}
                                  </button>
                                  {h.semantic_sim ? (
                                    <span className="sa-pill primary" style={{ fontSize: 10.5 }}>
                                      语义相似 {Math.round(h.semantic_sim * 100)}%
                                    </span>
                                  ) : null}
                                </div>
                                <div style={{ fontSize: 11, color: '#64748b', marginTop: 4, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
                                  <span>{h.comm_a} ↔ {h.comm_b}</span>
                                  <Space size={4}>
                                    <Button size="small" type="link" style={{ padding: 0, height: 'auto', fontSize: 11.5 }} onClick={() => tracePairInGraph(na.id, nb.id)}>
                                      查桥接路径
                                    </Button>
                                    {onSendToIdea && (
                                      <Button
                                        size="small"
                                        type="link"
                                        style={{ padding: 0, height: 'auto', fontSize: 11.5 }}
                                        onClick={() =>
                                          onSendToIdea(
                                            `跨流派融合探索：结合《${formatPaperTitle(na.title)}》（${h.comm_a}）与《${formatPaperTitle(nb.title)}》（${h.comm_b}）的方法优势解决交叉瓶颈`,
                                            [na.id, nb.id],
                                          )
                                        }
                                      >
                                        送去选题灵感
                                      </Button>
                                    )}
                                  </Space>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}

                      {/* 4. 高频共被引基石组合 */}
                      {coCitations.length > 0 && (
                        <div className="sa-graph-insight-card">
                          <div style={{ fontWeight: 600, fontSize: 13, color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Tag size={14} color="#0d9488" /> 高频共被引基石组合（Co-Citation）
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                            {coCitations.slice(0, 5).map((cc, idx) => {
                              const na = nodeMap.get(cc.source)
                              const nb = nodeMap.get(cc.target)
                              if (!na || !nb) return null
                              return (
                                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, gap: 6 }}>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                                    <button type="button" className="sa-graph-lineage-chip" onClick={() => focusNodeFromAnywhere(na.id)}>
                                      {shortNodeLabel(na.title, na.year)}
                                    </button>
                                    <span>+</span>
                                    <button type="button" className="sa-graph-lineage-chip" onClick={() => focusNodeFromAnywhere(nb.id)}>
                                      {shortNodeLabel(nb.title, nb.year)}
                                    </button>
                                  </span>
                                  <span className="sa-pill accent" style={{ fontSize: 11, flexShrink: 0 }}>
                                    共被引 {cc.count} 次
                                  </span>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'survey',
                  label: graph.survey ? '领域综述 · 已生成' : '领域综述',
                  children: (
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 4 }}>
                      {graph.survey ? (
                        <div>
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: 6,
                              marginBottom: 10,
                              paddingBottom: 8,
                              borderBottom: '1px solid #f1f5f9',
                            }}
                          >
                            <Text type="secondary" style={{ fontSize: 11.5 }}>
                              点击文内论文胶囊可直接定位左侧图谱节点并展开精读入口
                            </Text>
                            <Space size={6}>
                              <Button
                                size="small"
                                icon={<Copy size={12} />}
                                onClick={() => {
                                  void navigator.clipboard.writeText(graph.survey)
                                  message.success('已复制领域综述全文')
                                }}
                              >
                                复制
                              </Button>
                              {onSendToOutline && (
                                <Button
                                  size="small"
                                  type="primary"
                                  ghost
                                  icon={<FilePenLine size={12} />}
                                  onClick={() =>
                                    onSendToOutline(
                                      cleanTextForOutline(graph.survey, nodeMap, 2400),
                                      (graph.paper_ids || []).filter((id) => livePaperIds.has(id)).slice(0, 8),
                                    )
                                  }
                                >
                                  转论文大纲
                                </Button>
                              )}
                            </Space>
                          </div>
                          <MarkdownView
                            content={graph.survey}
                            paperChips={surveyPaperChips}
                            onClickPaperChip={focusNodeFromAnywhere}
                          />
                        </div>
                      ) : (
                        <Empty
                          style={{ marginTop: 48 }}
                          description="结合 SPC 演进主干与真实直接引用边，一键生成零幻觉、可点击溯源的领域演进综述"
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                        >
                          <Button type="primary" size="small" icon={<FileText size={13} />} loading={surveying} onClick={() => void handleSurvey()}>
                            立即生成领域综述
                          </Button>
                        </Empty>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'fw',
                  label: hasFutureWorkData ? `未来方向 (${openDirs.length})` : '未来方向',
                  children: (
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 4 }}>
                      {hasFutureWorkData ? (
                        <Space direction="vertical" style={{ width: '100%' }} size={12}>
                          <div
                            style={{
                              padding: '7px 12px',
                              background: '#f0fdfa',
                              borderLeft: '3px solid #0d9488',
                              borderRadius: '0 10px 10px 0',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              fontSize: 13,
                              fontWeight: 600,
                              color: '#0f766e',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <CheckCircle2 size={15} /> 去重高价值前沿开放方向（{openDirs.length}）
                            </span>
                          </div>

                          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {openDirs.map((d, idx) => {
                              const gmeta = GAP_TYPE_META[d.gap_type || 'unresolved_limitation'] || GAP_TYPE_META.unresolved_limitation
                              const supportIds: number[] = []
                              for (const sp of Array.isArray(d.supporting_papers) ? d.supporting_papers : []) {
                                const m = String(sp).match(/P(\d+)/i)
                                if (m) supportIds.push(Number(m[1]))
                              }
                              const validSupportIds = supportIds.filter((id) => livePaperIds.has(id))
                              return (
                                <div
                                  key={idx}
                                  style={{
                                    padding: '12px 14px',
                                    borderRadius: 15,
                                    border: '1px solid #e2e8f0',
                                    background: '#ffffff',
                                    boxShadow: '0 2px 8px rgba(15, 23, 42, 0.025)',
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                                    <span style={{ fontWeight: 600, fontSize: 13.5, color: '#0f172a' }}>{d.direction}</span>
                                    <span
                                      style={{
                                        fontSize: 10.5,
                                        fontWeight: 600,
                                        padding: '1px 8px',
                                        borderRadius: 999,
                                        color: gmeta.color,
                                        background: gmeta.bg,
                                        border: `1px solid ${gmeta.border}`,
                                      }}
                                    >
                                      {gmeta.label}
                                    </span>
                                  </div>

                                  {(d.novelty || d.feasibility || d.impact) && (
                                    <div className="sa-fw-score-strip">
                                      <span>创新 {renderScoreDots(d.novelty, 'blue')}</span>
                                      <span>可行 {renderScoreDots(d.feasibility, 'teal')}</span>
                                      <span>影响 {renderScoreDots(d.impact, 'amber')}</span>
                                    </div>
                                  )}

                                  <div style={{ fontSize: 12.5, color: '#475569', marginTop: 6, lineHeight: 1.65 }}>
                                    {renderInlinePaperRefs(d.rationale)}
                                  </div>

                                  {d.entry_hypothesis && (
                                    <div
                                      style={{
                                        marginTop: 7,
                                        padding: '7px 10px',
                                        borderRadius: 10,
                                        background: 'linear-gradient(135deg, #f8fbff 0%, #f5f3ff 100%)',
                                        borderLeft: '2.5px solid #2563eb',
                                        fontSize: 12,
                                        color: '#1e293b',
                                        lineHeight: 1.58,
                                      }}
                                    >
                                      <b style={{ color: '#1d4ed8' }}>实验切入假设：</b>
                                      {renderInlinePaperRefs(d.entry_hypothesis)}
                                    </div>
                                  )}

                                  <div
                                    style={{
                                      marginTop: 9,
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      alignItems: 'center',
                                      flexWrap: 'wrap',
                                      gap: 6,
                                    }}
                                  >
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                                      {(Array.isArray(d.supporting_papers) ? d.supporting_papers : []).map((sp, i) => {
                                        const pidMatch = String(sp).match(/P(\d+)/i)
                                        const targetNode = pidMatch
                                          ? nodeMap.get(Number(pidMatch[1]))
                                          : (graph.data.nodes || []).find((n) =>
                                              n.title.toLowerCase().includes(String(sp).toLowerCase().slice(0, 14)),
                                            )
                                        return targetNode ? (
                                          <button
                                            key={i}
                                            type="button"
                                            className="sa-cite-chip is-clickable"
                                            onClick={() => focusNodeFromAnywhere(targetNode.id)}
                                          >
                                            {shortNodeLabel(targetNode.title, targetNode.year)}
                                          </button>
                                        ) : (
                                          <span key={i} className="sa-pill primary">
                                            {sp}
                                          </span>
                                        )
                                      })}
                                    </div>
                                    <Space size={5}>
                                      {onSendToIdea && (
                                        <Button
                                          size="small"
                                          icon={<Lightbulb size={12} />}
                                          onClick={() => {
                                            const fallbackIds = (graph.paper_ids || []).filter((id) => livePaperIds.has(id)).slice(0, 4)
                                            onSendToIdea(
                                              `${d.direction}：${cleanTextForOutline(d.rationale, nodeMap, 400)}${d.entry_hypothesis ? `\n切入假设：${d.entry_hypothesis}` : ''}`,
                                              (validSupportIds.length ? validSupportIds : fallbackIds).slice(0, 6),
                                            )
                                          }}
                                        >
                                          送往选题灵感
                                        </Button>
                                      )}
                                      {onSendToOutline && (
                                        <Button
                                          size="small"
                                          type="primary"
                                          ghost
                                          icon={<FilePenLine size={12} />}
                                          onClick={() =>
                                            onSendToOutline(
                                              `研究方向：${d.direction}\n背景与局限：${cleanTextForOutline(d.rationale, nodeMap, 600)}${d.entry_hypothesis ? `\n切入假设：${d.entry_hypothesis}` : ''}`,
                                              validSupportIds.slice(0, 6),
                                            )
                                          }
                                        >
                                          转论文大纲
                                        </Button>
                                      )}
                                    </Space>
                                  </div>
                                </div>
                              )
                            })}
                          </div>

                          {resolvedIdeas.length > 0 && (
                            <>
                              <div
                                style={{
                                  padding: '7px 12px',
                                  background: '#fffbeb',
                                  borderLeft: '3px solid #b45309',
                                  borderRadius: '0 10px 10px 0',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 8,
                                  fontSize: 13,
                                  fontWeight: 600,
                                  color: '#b45309',
                                }}
                              >
                                <XCircle size={15} /> 已随时间线攻克的旧方向（去伪台账 · {resolvedIdeas.length}）
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {resolvedIdeas.map((r, idx) => (
                                  <div
                                    key={idx}
                                    style={{
                                      padding: '9px 12px',
                                      borderRadius: 12,
                                      border: '1px solid #f1f5f9',
                                      background: '#f8fafc',
                                    }}
                                  >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                                      <Text delete type="secondary" style={{ fontSize: 12.5 }}>
                                        {r.idea}
                                      </Text>
                                      <span className={`sa-pill ${r.resolution_degree === 'fully_solved' ? 'accent' : ''}`} style={{ fontSize: 10.5, flexShrink: 0 }}>
                                        {r.resolution_degree === 'fully_solved' ? '已攻克' : '部分缓解'}
                                      </span>
                                    </div>
                                    <div style={{ fontSize: 12, marginTop: 4, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, color: '#475569' }}>
                                      <span>原提出：{renderInlinePaperRefs(r.origin_paper)} →</span>
                                      <span>解决依据：{renderInlinePaperRefs(r.resolved_by)}</span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </>
                          )}
                        </Space>
                      ) : (
                        <Empty
                          style={{ marginTop: 48 }}
                          description="结合论文 Limitation/Future Work 原文摘录、图论结构洞与外部前沿进展，自动去伪提炼可落地新方向"
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                        >
                          <Button type="primary" size="small" icon={<Sparkles size={13} />} loading={exploring} onClick={() => void handleFutureWork()}>
                            立即探索未来方向
                          </Button>
                        </Empty>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </Card>
        </div>
      )}

      <Modal
        open={renameOpen}
        title="重命名引用图谱"
        okText="保存"
        cancelText="取消"
        confirmLoading={renaming}
        onOk={() => void handleRenameSubmit()}
        onCancel={() => setRenameOpen(false)}
        width={400}
      >
        <Input
          autoFocus
          value={renameVal}
          maxLength={120}
          onChange={(e) => setRenameVal(e.target.value)}
          onPressEnter={() => void handleRenameSubmit()}
          placeholder="请输入新的图谱名称"
        />
      </Modal>
    </div>
  )
}
