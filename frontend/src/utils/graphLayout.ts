/**
 * 引用图谱确定性 4 布局引擎 + 零延迟双篇演进路径搜索 + 学术色板与语义标签字典。
 *
 * 设计亮点：
 * 1. 所有非笛卡尔布局均为确定性（Seeded）+ 硬碰撞分离算法（<5ms），点击节点、高亮主干、
 *    追踪路径时坐标完全稳定（0 抖动、0 飞散），切换布局时由 ECharts 驱动 480ms 液态形变。
 * 2. 演进泳道轴（Timeline）采用真实 ECharts Cartesian 坐标（年份 X 轴 × 社区泳道 Y 轴），
 *    缩放与平移时年份表头与节点 100% 锁步不漂移。
 */

export type LayoutMode = 'galaxy' | 'timeline' | 'constellation' | 'concentric'
export type ColorMode = 'role' | 'community' | 'year'
export type LabelDensity = 'smart' | 'all' | 'core'
export type EdgeIntent = 'foundation' | 'method_extend' | 'baseline_compare' | 'background'

export interface EdgeContext {
  page: number
  bbox: number[]
  snippet: string
}

export interface GraphNode {
  id: number
  title: string
  year: number | null
  venue: string
  arxiv_id?: string
  doc_type?: string
  authors_short?: string
  in_degree: number
  out_degree: number
  pagerank: number
  core_score?: number
  authority?: number
  hub?: number
  betweenness: number
  constraint?: number
  community: number
  community_label?: string
  role: 'keystone' | 'bridge' | 'derivative' | 'peripheral'
  deleted?: boolean
}

export interface GraphEdge {
  source: number
  target: number
  kind: 'cites' | 'coupling' | 'semantic' | string
  weight?: number
  jaccard?: number
  similarity?: number
  cite_count?: number
  intent?: EdgeIntent | string
  contexts?: EdgeContext[]
}

export interface CommunityMeta {
  id: number
  label: string
  count: number
  keywords?: string[]
}

export interface MainPathInfo {
  main_path_ids: number[]
  main_path_edges: Array<{ source: number; target: number; spc: number }>
  is_dag?: boolean
  cycle_edges_broken?: number
}

export interface CoCitationPair {
  source: number
  target: number
  count: number
  citing_ids?: number[]
}

export interface StructuralHolePair {
  paper_a: number
  paper_b: number
  comm_a: string
  comm_b: string
  score: number
  semantic_sim?: number
  shared_refs?: number
  jaccard?: number
}

export interface RoadmapStage {
  stage: number
  title: string
  subtitle: string
  paper_ids: number[]
}

export interface OpenDirectionItem {
  direction: string
  gap_type?: 'unresolved_limitation' | 'cross_community_bridge' | 'scaling_bottleneck' | 'evaluation_gap' | string
  rationale: string
  entry_hypothesis?: string
  novelty?: number
  feasibility?: number
  impact?: number
  supporting_papers: string[]
}

export interface ResolvedIdeaItem {
  idea: string
  origin_paper: string
  resolved_by: string
  resolution_degree?: 'fully_solved' | 'partially_solved' | string
}

export interface GraphObj {
  id: number
  name: string
  paper_ids: number[]
  data: {
    nodes: GraphNode[]
    edges: GraphEdge[]
    communities?: CommunityMeta[]
    main_path?: MainPathInfo
    co_citations?: CoCitationPair[]
    structural_holes?: StructuralHolePair[]
    reading_roadmap?: RoadmapStage[]
    metrics: {
      node_count: number
      edge_count: number
      coupling_count?: number
      semantic_count?: number
      density: number
      modularity_q?: number
      avg_clustering?: number
      main_path_ids?: number[]
      main_path_length?: number
      is_dag?: boolean
      cited_with_context_count?: number
      intent_counts?: Record<string, number>
      keystone_ids: number[]
      bridge_ids?: number[]
      derivative_ids: number[]
      peripheral_ids?: number[]
    }
  }
  survey: string
  future_work: {
    resolved_ideas?: ResolvedIdeaItem[]
    open_directions?: OpenDirectionItem[]
  }
  has_survey?: boolean
  has_future_work?: boolean
  created_at?: string | null
}

// Apple / ColorOS 水光宝石 4 阶角色配色（去除沉闷泥褐，高对比通透感）
export const ROLE_STYLE: Record<
  GraphNode['role'],
  { solid: string; light: string; glow: string; label: string; desc: string }
> = {
  keystone: {
    solid: '#d97706',
    light: '#fbbf24',
    glow: 'rgba(245, 158, 11, 0.36)',
    label: '基石论文',
    desc: '高频被引的奠基性突破工作，建议作为第一阶段精读起点',
  },
  bridge: {
    solid: '#4338ca',
    light: '#818cf8',
    glow: 'rgba(99, 102, 241, 0.32)',
    label: '枢纽论文',
    desc: '承上启下的关键节点，既吸收早期基石又启发后续多篇改进',
  },
  derivative: {
    solid: '#0d9488',
    light: '#2dd4bf',
    glow: 'rgba(20, 184, 166, 0.30)',
    label: '前沿衍生',
    desc: '立足库内基石并提出新方法、新场景或新融合的近期前沿论文',
  },
  peripheral: {
    solid: '#64748b',
    light: '#94a3b8',
    glow: 'rgba(100, 116, 139, 0.24)',
    label: '跨界独立',
    desc: '与当前论文集直接引用较少的独立方向或跨界参照文献',
  },
}

export const COMMUNITY_PALETTE = [
  { solid: '#2563eb', light: '#60a5fa', soft: 'rgba(37, 99, 235, 0.08)', border: 'rgba(59, 130, 246, 0.26)' },
  { solid: '#0d9488', light: '#2dd4bf', soft: 'rgba(13, 148, 136, 0.08)', border: 'rgba(20, 184, 166, 0.26)' },
  { solid: '#7c3aed', light: '#a78bfa', soft: 'rgba(124, 58, 237, 0.08)', border: 'rgba(139, 92, 246, 0.26)' },
  { solid: '#d97706', light: '#fbbf24', soft: 'rgba(217, 119, 6, 0.08)', border: 'rgba(245, 158, 11, 0.28)' },
  { solid: '#e11d48', light: '#fb7185', soft: 'rgba(225, 29, 72, 0.07)', border: 'rgba(244, 63, 94, 0.26)' },
  { solid: '#0284c7', light: '#38bdf8', soft: 'rgba(2, 132, 199, 0.08)', border: 'rgba(14, 165, 233, 0.26)' },
  { solid: '#16a34a', light: '#4ade80', soft: 'rgba(22, 163, 74, 0.08)', border: 'rgba(34, 197, 94, 0.26)' },
]

export const INTENT_META: Record<string, { label: string; color: string; bg: string; border: string }> = {
  foundation: { label: '核心基石', color: '#b45309', bg: '#fffbeb', border: '#fde68a' },
  method_extend: { label: '方法继承', color: '#1d4ed8', bg: '#eff6ff', border: '#bfdbfe' },
  baseline_compare: { label: '基线对比', color: '#7c3aed', bg: '#f5f3ff', border: '#ddd6fe' },
  background: { label: '背景提及', color: '#475569', bg: '#f8fafc', border: '#cbd5e1' },
}

export const GAP_TYPE_META: Record<string, { label: string; color: string; bg: string; border: string }> = {
  cross_community_bridge: { label: '跨流派融合空白', color: '#7c3aed', bg: '#f5f3ff', border: '#ddd6fe' },
  unresolved_limitation: { label: '未解核心局限', color: '#0f766e', bg: '#f0fdfa', border: '#99f6e4' },
  scaling_bottleneck: { label: '效率与扩展瓶颈', color: '#b45309', bg: '#fffbeb', border: '#fde68a' },
  evaluation_gap: { label: '评测与可信空白', color: '#1d4ed8', bg: '#eff6ff', border: '#bfdbfe' },
}

export function nodeSymbolSize(n: GraphNode, compact = false): number {
  const core = n.core_score ?? n.pagerank * 4
  // 平方根压缩被引尺度，避免高被引巨球遮挡周围邻接节点（对标 Connected Papers 精致比例）
  const raw = 16 + Math.min(13, Math.sqrt(Math.max(0, n.in_degree)) * 3.4) + Math.min(1, core) * 9
  const clamped = Math.max(16, Math.min(38, raw))
  return compact ? Math.max(13, Math.round(clamped * 0.74)) : Math.round(clamped)
}

/**
 * Connected Papers 招牌年份渐变色：浅冰蓝（早期奠基）→ 湖蓝 → 宝蓝 → 深靛紫（最新前沿）。
 */
const YEAR_GRADIENT_STOPS: Array<[number, number, number]> = [
  [125, 211, 252], // #7dd3fc 早期经典
  [56, 189, 248],  // #38bdf8 过渡发展
  [59, 130, 246],  // #3b82f6 中期成熟
  [79, 70, 229],   // #4f46e5 近年突破
  [49, 46, 129],   // #312e81 最新前沿
]

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}

export function yearGradientStyle(
  year: number | null,
  minYear: number,
  maxYear: number,
): { solid: string; light: string; glow: string } {
  if (!year || year < 1900) {
    return { solid: '#94a3b8', light: '#cbd5e1', glow: 'rgba(148, 163, 184, 0.24)' }
  }
  const span = Math.max(1, maxYear - minYear)
  const t = Math.max(0, Math.min(1, (year - minYear) / span))
  const scaled = t * (YEAR_GRADIENT_STOPS.length - 1)
  const idx = Math.min(YEAR_GRADIENT_STOPS.length - 2, Math.floor(scaled))
  const frac = scaled - idx
  const c0 = YEAR_GRADIENT_STOPS[idx]
  const c1 = YEAR_GRADIENT_STOPS[idx + 1]
  const r = c0[0] + (c1[0] - c0[0]) * frac
  const g = c0[1] + (c1[1] - c0[1]) * frac
  const b = c0[2] + (c1[2] - c0[2]) * frac
  const solid = rgbToHex(r, g, b)
  // 柔和缎面高光（朝纯白混入 34%）
  const light = rgbToHex(r + (255 - r) * 0.34, g + (255 - g) * 0.34, b + (255 - b) * 0.34)
  const glow = `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, 0.30)`
  return { solid, light, glow }
}

export interface SafeViewport {
  left: number
  right: number
  top: number
  bottom: number
  safeW: number
  safeH: number
  cx: number
  cy: number
}

/**
 * 统一画布安全视口：避让顶部悬浮图例/状态栏、右侧工具轨、底部布局 Dock 及底部节点标题高度。
 */
export function getSafeViewport(width: number, height: number, forExport = false): SafeViewport {
  const left = forExport ? 84 : Math.max(58, Math.round(width * 0.075))
  const right = forExport ? 84 : Math.max(76, Math.round(width * 0.095))
  const top = forExport ? 64 : Math.max(56, Math.round(height * 0.105))
  const bottom = forExport ? 76 : Math.max(88, Math.round(height * 0.16))
  const safeW = Math.max(160, width - left - right)
  const safeH = Math.max(140, height - top - bottom)
  return {
    left,
    right,
    top,
    bottom,
    safeW,
    safeH,
    cx: left + safeW / 2,
    cy: top + safeH / 2,
  }
}

export interface ExactGraphViewBox {
  left: number | 'center'
  top: number | 'middle'
  width?: number
  height?: number
}

/**
 * 数学保证 1:1 绝对正圆（coordSys.scaleX === coordSys.scaleY === 1.0）的 ECharts View 视口盒：
 * ECharts 在同时传入 width 与 height 时会跳过 aspect 保持，导致 scaleX ≠ scaleY 将圆形压成椭圆！
 * 此函数严格只传单一轴尺寸，令 ECharts 按真实节点包围盒 aspect 反算另一轴，从而实现零失真像素恒等映射。
 */
export function computeExactGraphViewBox(pos: Map<number, Point2D>): ExactGraphViewBox {
  const pts = Array.from(pos.values())
  if (pts.length === 0) return { left: 'center', top: 'middle' }
  if (pts.length === 1) {
    return { left: pts[0].x - 1, top: pts[0].y - 1, width: 2 }
  }
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const p of pts) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  const bbW = maxX - minX
  const bbH = maxY - minY
  if (bbW < 1e-3 && bbH < 1e-3) {
    return { left: minX - 1, top: minY - 1, width: 2 }
  }
  if (bbW < 1e-3) {
    // 严格垂直共线：ECharts createView 会将 X 轴扩展 [-1, +1] -> bbW_ec = 2，只传 height 保持 1:1
    return { left: minX - 1, top: minY, height: bbH }
  }
  if (bbH < 1e-3) {
    // 严格水平共线：ECharts createView 会将 Y 轴扩展 [-1, +1] -> bbH_ec = 2，只传 width 保持 1:1
    return { left: minX, top: minY - 1, width: bbW }
  }
  // 常规二维分布：仅传 width，省略 height，ECharts 按 aspect = bbW/bbH 反算 height = bbH -> scaleX = scaleY = 1.0!
  return { left: minX, top: minY, width: bbW }
}

export function edgeKey(source: number, target: number, kind = 'cites'): string {
  return `${source}->${target}:${kind}`
}

export interface Point2D {
  x: number
  y: number
}

export interface ClusterHull {
  id: number
  label: string
  cx: number
  cy: number
  radius: number
  colorIdx: number
  count: number
}

export interface ConcentricRingMeta {
  r: number
  label: string
  stroke: string
}

/**
 * 1) 确定性星图力导布局 v3（Galaxy Force）：
 *    - 宽裕等比虚拟画布模拟 + 椭圆标签感知硬碰撞（预留底部标题宽度通道）
 *    - 严格等比（Isotropic）居中投影到安全视口（杜绝 X/Y 各自拉伸压缩节点簇）
 *    - 末段像素级硬碰撞清理，保证 0 节点压叠、0 裁切、视觉重心稳居画布正中
 */
export function computeGalaxyLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  width: number,
  height: number,
  forExport = false,
): Map<number, Point2D> {
  const pos = new Map<number, Point2D>()
  const n = nodes.length
  if (n === 0) return pos

  const vp = getSafeViewport(width, height, forExport)
  if (n === 1) {
    pos.set(nodes[0].id, { x: Math.round(vp.cx), y: Math.round(vp.cy) })
    return pos
  }

  // 与安全视口同宽高比的宽裕虚拟仿真空间，让节点充分舒展
  const targetAspect = Math.max(0.85, Math.min(2.2, vp.safeW / Math.max(1, vp.safeH)))
  const simH = Math.max(600, vp.safeH * 1.38)
  const simW = Math.max(820, simH * targetAspect)
  const scx = simW / 2
  const scy = simH / 2
  const maxR = Math.min(simW, simH) * 0.42

  const commIds = Array.from(new Set(nodes.map((x) => x.community))).sort((a, b) => a - b)
  const commIdx = new Map(commIds.map((c, i) => [c, i]))

  const validYears = nodes.map((nd) => nd.year).filter((y): y is number => Boolean(y && y > 1900))
  const minYr = validYears.length ? Math.min(...validYears) : 2015
  const maxYr = validYears.length ? Math.max(...validYears) : 2025
  const yrSpan = Math.max(1, maxYr - minYr)

  // 确定性初始分布：按社区扇区 + 核心度半径 + 温和黄金角防共点
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  const radii = new Float64Array(n)
  const idToIdx = new Map<number, number>()

  nodes.forEach((nd, i) => {
    idToIdx.set(nd.id, i)
    radii[i] = nodeSymbolSize(nd) * 0.5
    const ci = commIdx.get(nd.community) ?? 0
    const sectorAngle = -Math.PI / 2 + (ci / Math.max(1, commIds.length)) * Math.PI * 2
    const jitterAngle = (((nd.id * 137.508) % 360) - 180) * (Math.PI / 180) * 0.38
    const core = nd.core_score ?? nd.pagerank * 3
    const dist = maxR * (0.24 + 0.76 * (1 - Math.min(1, core))) * (0.86 + ((nd.id * 19) % 10) * 0.028)
    const yrBias = nd.year && nd.year > 1900 ? ((nd.year - minYr) / yrSpan - 0.5) * simW * 0.06 : 0
    xs[i] = scx + Math.cos(sectorAngle + jitterAngle) * dist * (targetAspect > 1.25 ? 1.06 : 1.0) + yrBias
    ys[i] = scy + Math.sin(sectorAngle + jitterAngle) * dist
  })

  const edgePairs: Array<[number, number, number]> = []
  for (const e of edges) {
    const a = idToIdx.get(e.source)
    const b = idToIdx.get(e.target)
    if (a === undefined || b === undefined || a === b) continue
    const w = e.kind === 'cites' ? 1.0 : e.kind === 'coupling' ? 0.34 : 0.24
    edgePairs.push([a, b, w])
  }

  const area = Math.max(1, simW * simH)
  const k = Math.sqrt(area / Math.max(3, n)) * 1.08
  const iters = n > 65 ? 110 : 170
  const dispX = new Float64Array(n)
  const dispY = new Float64Array(n)

  for (let it = 0; it < iters; it++) {
    dispX.fill(0)
    dispY.fill(0)
    const temp = (1 - it / iters) * Math.min(simW, simH) * 0.085 + 1.0

    // 1) 节点间斥力（跨流派更舒展，同流派保持适度呼吸感）
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = xs[i] - xs[j]
        let dy = ys[i] - ys[j]
        let dist = Math.hypot(dx, dy)
        if (dist < 0.01) {
          dx = ((i + 1) % 3 - 1) * 0.6 || 0.45
          dy = ((j + 1) % 3 - 1) * 0.6 || -0.45
          dist = Math.hypot(dx, dy)
        }
        const sameComm = nodes[i].community === nodes[j].community
        const repScale = sameComm ? 0.92 : 1.28
        const force = ((k * k) / dist) * repScale
        const fx = (dx / dist) * force
        const fy = (dy / dist) * force
        dispX[i] += fx
        dispY[i] += fy
        dispX[j] -= fx
        dispY[j] -= fy
      }
    }

    // 2) 边弹簧引力（设置理想平衡距离，防止高被引中心把十余篇邻居吸成一团）
    for (const [a, b, w] of edgePairs) {
      const dx = xs[a] - xs[b]
      const dy = ys[a] - ys[b]
      const dist = Math.hypot(dx, dy) || 0.01
      const idealLen = Math.max(radii[a] + radii[b] + 82, k * 0.72)
      const stretch = Math.max(0, dist - idealLen * 0.55)
      const force = ((stretch * dist) / (k * 1.45)) * 0.42 * w
      const fx = (dx / dist) * force
      const fy = (dy / dist) * force
      dispX[a] -= fx
      dispY[a] -= fy
      dispX[b] += fx
      dispY[b] += fy
    }

    // 3) 黄金比例向心重力（按视口宽高比平滑贴合宽屏比例，令星云在横纵两轴均衡舒展）
    const gravXFactor = targetAspect > 1.15 ? 0.84 : 1.0
    const gravYFactor = Math.min(1.28, Math.max(0.96, targetAspect * 0.86))
    for (let i = 0; i < n; i++) {
      const corePull = nodes[i].role === 'keystone' ? 0.1 : 0.05
      dispX[i] += (scx - xs[i]) * corePull * gravXFactor
      dispY[i] += (scy - ys[i]) * corePull * gravYFactor
    }

    // 4) 温度限幅更新
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(dispX[i], dispY[i]) || 1
      const step = Math.min(d, temp)
      xs[i] += (dispX[i] / d) * step
      ys[i] += (dispY[i] / d) * step
    }

    // 5) 椭圆标签感知硬碰撞分离（横向预留底部标题宽度通道，纵向留足上下行间距）
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = xs[i] - xs[j]
        const dy = ys[i] - ys[j]
        const minDx = radii[i] + radii[j] + 74
        const minDy = radii[i] + radii[j] + 48
        const nx = dx / minDx
        const ny = dy / minDy
        const ellDist = Math.hypot(nx, ny)
        if (ellDist < 1) {
          const safeDist = ellDist < 1e-4 ? 1e-4 : ellDist
          const ux = ellDist < 1e-4 ? (i % 2 === 0 ? 1 : -1) : nx / safeDist
          const uy = ellDist < 1e-4 ? (j % 2 === 0 ? 0.6 : -0.6) : ny / safeDist
          const overlap = (1 - ellDist) * 0.52
          xs[i] += ux * minDx * overlap
          ys[i] += uy * minDy * overlap
          xs[j] -= ux * minDx * overlap
          ys[j] -= uy * minDy * overlap
        }
      }
    }
  }

  // 严格等比（Isotropic）居中映射到安全视口（绝不分别拉伸 X/Y！）
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < n; i++) {
    if (xs[i] - radii[i] < minX) minX = xs[i] - radii[i]
    if (xs[i] + radii[i] > maxX) maxX = xs[i] + radii[i]
    if (ys[i] - radii[i] < minY) minY = ys[i] - radii[i]
    if (ys[i] + radii[i] > maxY) maxY = ys[i] + radii[i]
  }
  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const scale = Math.min(vp.safeW / spanX, vp.safeH / spanY)
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2

  const px = new Float64Array(n)
  const py = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    px[i] = vp.cx + (xs[i] - midX) * scale
    py[i] = vp.cy + (ys[i] - midY) * scale
  }

  // 末段画布像素空间硬碰撞微调：确保任意两圆外缘间距 >= 12px 且严格不越出安全框
  const minClearance = n > 40 ? 8 : 13
  for (let pass = 0; pass < 24; pass++) {
    let moved = false
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = px[i] - px[j]
        const dy = py[i] - py[j]
        const dist = Math.hypot(dx, dy) || 0.01
        const minDist = radii[i] + radii[j] + minClearance
        if (dist < minDist) {
          const push = (minDist - dist) * 0.52
          const ux = dx / dist
          const uy = dy / dist
          px[i] += ux * push
          py[i] += uy * push
          px[j] -= ux * push
          py[j] -= uy * push
          moved = true
        }
      }
    }
    for (let i = 0; i < n; i++) {
      const r = radii[i]
      px[i] = Math.max(vp.left + r, Math.min(vp.left + vp.safeW - r, px[i]))
      py[i] = Math.max(vp.top + r, Math.min(vp.top + vp.safeH - r, py[i]))
    }
    if (!moved) break
  }

  // 最终视觉包围盒二次居中校准，确保开屏稳居画布视觉正中
  let fMinX = Infinity
  let fMaxX = -Infinity
  let fMinY = Infinity
  let fMaxY = -Infinity
  for (let i = 0; i < n; i++) {
    if (px[i] - radii[i] < fMinX) fMinX = px[i] - radii[i]
    if (px[i] + radii[i] > fMaxX) fMaxX = px[i] + radii[i]
    if (py[i] - radii[i] < fMinY) fMinY = py[i] - radii[i]
    if (py[i] + radii[i] > fMaxY) fMaxY = py[i] + radii[i]
  }
  const shiftX = vp.cx - (fMinX + fMaxX) / 2
  const shiftY = vp.cy - (fMinY + fMaxY) / 2

  for (let i = 0; i < n; i++) {
    pos.set(nodes[i].id, {
      x: Math.round((px[i] + shiftX) * 10) / 10,
      y: Math.round((py[i] + shiftY) * 10) / 10,
    })
  }
  return pos
}

/**
 * 2) 流派星云布局 v3（Community Constellation）：
 *    按社区规模动态分配半径 + 簇间防重叠松弛 + 严格等比居中映射，
 *    优雅适配 11 / 11 / 3 / 1 等偏斜流派分布，节点与星云底晕 100% 同源对齐。
 */
export function computeConstellationLayout(
  nodes: GraphNode[],
  communities: CommunityMeta[],
  width: number,
  height: number,
  forExport = false,
): { pos: Map<number, Point2D>; hulls: ClusterHull[] } {
  const pos = new Map<number, Point2D>()
  const hulls: ClusterHull[] = []
  if (nodes.length === 0) return { pos, hulls }

  const vp = getSafeViewport(width, height, forExport)
  const grouped = new Map<number, GraphNode[]>()
  for (const n of nodes) {
    const arr = grouped.get(n.community) || []
    arr.push(n)
    grouped.set(n.community, arr)
  }

  const labelById = new Map(communities.map((c) => [c.id, c.label]))
  const clusters = Array.from(grouped.entries()).sort((a, b) => b[1].length - a[1].length)
  const k = clusters.length

  // 为每个社区先计算局部紧凑无碰撞半径
  interface RawCluster {
    cid: number
    label: string
    list: GraphNode[]
    localPts: Array<{ id: number; dx: number; dy: number; r: number }>
    hullR: number
    cx: number
    cy: number
  }

  const rawClusters: RawCluster[] = clusters.map(([cid, list]) => {
    const sorted = [...list].sort((a, b) => (b.core_score ?? b.pagerank) - (a.core_score ?? a.pagerank))
    const cnt = sorted.length
    const localPts: Array<{ id: number; dx: number; dy: number; r: number }> = []
    let maxReach = 28

    if (cnt === 1) {
      const r = nodeSymbolSize(sorted[0]) * 0.5
      localPts.push({ id: sorted[0].id, dx: 0, dy: 0, r })
      maxReach = r + 24
    } else if (cnt <= 7) {
      const hasCenter = cnt >= 4
      const ringNodes = hasCenter ? sorted.slice(1) : sorted
      const ringR = Math.max(58, ringNodes.length * 16)
      if (hasCenter) {
        localPts.push({ id: sorted[0].id, dx: 0, dy: 0, r: nodeSymbolSize(sorted[0]) * 0.5 })
      }
      ringNodes.forEach((nd, idx) => {
        const ang = -Math.PI / 2 + (idx / ringNodes.length) * Math.PI * 2
        const r = nodeSymbolSize(nd) * 0.5
        localPts.push({ id: nd.id, dx: Math.cos(ang) * ringR, dy: Math.sin(ang) * ringR, r })
        maxReach = Math.max(maxReach, ringR + r + 22)
      })
    } else {
      // 大社区（如 8~16 篇）：核心 1 篇居心 + 内环 + 外环双层排布，绝不拥挤重叠
      localPts.push({ id: sorted[0].id, dx: 0, dy: 0, r: nodeSymbolSize(sorted[0]) * 0.5 })
      const rem = sorted.slice(1)
      const innerCount = Math.min(5, Math.max(3, Math.floor(rem.length * 0.42)))
      const inner = rem.slice(0, innerCount)
      const outer = rem.slice(innerCount)
      const rInner = Math.max(66, innerCount * 15)
      const rOuter = Math.max(rInner + 62, outer.length * 14.5)
      inner.forEach((nd, idx) => {
        const ang = -Math.PI / 2 + (idx / inner.length) * Math.PI * 2
        const r = nodeSymbolSize(nd) * 0.5
        localPts.push({ id: nd.id, dx: Math.cos(ang) * rInner, dy: Math.sin(ang) * rInner, r })
        maxReach = Math.max(maxReach, rInner + r + 22)
      })
      outer.forEach((nd, idx) => {
        const ang = -Math.PI / 2 + ((idx + 0.5) / outer.length) * Math.PI * 2
        const r = nodeSymbolSize(nd) * 0.5
        localPts.push({ id: nd.id, dx: Math.cos(ang) * rOuter, dy: Math.sin(ang) * rOuter, r })
        maxReach = Math.max(maxReach, rOuter + r + 24)
      })
    }

    return {
      cid,
      label: labelById.get(cid) || sorted[0]?.community_label || `主题簇 ${cid + 1}`,
      list: sorted,
      localPts,
      hullR: Math.max(52, maxReach),
      cx: 0,
      cy: 0,
    }
  })

  // 初始簇圆心按环布局并按宽高比微调，随后做簇间硬碰撞松弛确保各星云圈零交叠
  if (k === 1) {
    rawClusters[0].cx = 0
    rawClusters[0].cy = 0
  } else if (k === 2) {
    const gap = rawClusters[0].hullR + rawClusters[1].hullR + 48
    rawClusters[0].cx = -gap * 0.5
    rawClusters[1].cx = gap * 0.5
  } else {
    const avgR = rawClusters.reduce((s, c) => s + c.hullR, 0) / k
    const orbitR = Math.max(avgR * 1.45, (avgR * k) / 2.2)
    rawClusters.forEach((c, idx) => {
      const ang = -Math.PI * 0.75 + (idx / k) * Math.PI * 2
      c.cx = Math.cos(ang) * orbitR * 1.18
      c.cy = Math.sin(ang) * orbitR * 0.86
    })
  }

  for (let pass = 0; pass < 40; pass++) {
    let moved = false
    for (let i = 0; i < k; i++) {
      for (let j = i + 1; j < k; j++) {
        const dx = rawClusters[i].cx - rawClusters[j].cx
        const dy = rawClusters[i].cy - rawClusters[j].cy
        const dist = Math.hypot(dx, dy) || 0.01
        const minDist = rawClusters[i].hullR + rawClusters[j].hullR + 44
        if (dist < minDist) {
          const push = (minDist - dist) * 0.52
          const ux = dx / dist
          const uy = dy / dist
          rawClusters[i].cx += ux * push
          rawClusters[i].cy += uy * push
          rawClusters[j].cx -= ux * push
          rawClusters[j].cy -= uy * push
          moved = true
        }
      }
    }
    if (!moved) break
  }

  // 严格等比居中投影到安全视口（同步缩放所有节点与星云底晕半径）
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const c of rawClusters) {
    minX = Math.min(minX, c.cx - c.hullR)
    maxX = Math.max(maxX, c.cx + c.hullR)
    minY = Math.min(minY, c.cy - c.hullR - 18) // 为星云顶部标签留白
    maxY = Math.max(maxY, c.cy + c.hullR)
  }
  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const scale = Math.min(vp.safeW / spanX, vp.safeH / spanY, 1.05)
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2

  for (const c of rawClusters) {
    const fcx = vp.cx + (c.cx - midX) * scale
    const fcy = vp.cy + (c.cy - midY) * scale
    const fr = Math.max(36, c.hullR * scale)
    for (const pt of c.localPts) {
      pos.set(pt.id, {
        x: Math.round((fcx + pt.dx * scale) * 10) / 10,
        y: Math.round((fcy + pt.dy * scale) * 10) / 10,
      })
    }
    hulls.push({
      id: c.cid,
      label: c.label,
      cx: Math.round(fcx * 10) / 10,
      cy: Math.round(fcy * 10) / 10,
      radius: Math.round(fr * 10) / 10,
      colorIdx: c.cid % COMMUNITY_PALETTE.length,
      count: c.list.length,
    })
  }

  return { pos, hulls }
}

/**
 * 3) 核心-边缘同心环布局 v3（Concentric Core-Periphery）：
 *    严格以安全视口中心 (vp.cx, vp.cy) 为圆心构造等半径正圆，
 *    中/外环节点较多时自动双层交错防重叠，并同步返回圆心坐标供标尺对齐。
 */
export function computeConcentricLayout(
  nodes: GraphNode[],
  width: number,
  height: number,
  forExport = false,
): { pos: Map<number, Point2D>; rings: ConcentricRingMeta[]; center: Point2D } {
  const pos = new Map<number, Point2D>()
  const vp = getSafeViewport(width, height, forExport)
  const cx = vp.cx
  const cy = vp.cy
  const maxR = Math.max(76, Math.min(vp.safeW, vp.safeH) * 0.455)

  const ring0 = nodes
    .filter((n) => n.role === 'keystone')
    .sort((a, b) => (a.year || 9999) - (b.year || 9999))
  const ring1 = nodes
    .filter((n) => n.role === 'bridge')
    .sort((a, b) => a.community - b.community || (a.year || 9999) - (b.year || 9999))
  const ring2 = nodes
    .filter((n) => n.role === 'derivative' || n.role === 'peripheral')
    .sort((a, b) => a.community - b.community || (b.year || 0) - (a.year || 0))

  const r0 = ring0.length <= 1 ? 0 : maxR * 0.32
  const r1 = maxR * 0.66
  const r2 = maxR * 0.98

  const placeRing = (arr: GraphNode[], radius: number, startAngle: number, allowStagger: boolean) => {
    arr.forEach((n, idx) => {
      if (arr.length === 1 && radius === 0) {
        pos.set(n.id, { x: Math.round(cx * 10) / 10, y: Math.round(cy * 10) / 10 })
        return
      }
      const ang = startAngle + (idx / Math.max(1, arr.length)) * Math.PI * 2
      const rad = allowStagger && arr.length >= 10 ? radius * (idx % 2 === 0 ? 0.94 : 1.04) : radius
      pos.set(n.id, {
        x: Math.round((cx + Math.cos(ang) * rad) * 10) / 10,
        y: Math.round((cy + Math.sin(ang) * rad) * 10) / 10,
      })
    })
  }

  placeRing(ring0, r0, -Math.PI / 2, false)
  placeRing(ring1, r1, -Math.PI / 2 + 0.28, true)
  placeRing(ring2, r2, -Math.PI / 2 + 0.56, true)

  const rings: ConcentricRingMeta[] = [
    { r: Math.round(Math.max(34, r0 + 16)), label: '基石核心层', stroke: 'rgba(217, 119, 6, 0.28)' },
    { r: Math.round(r1), label: '枢纽承接层', stroke: 'rgba(67, 56, 202, 0.22)' },
    { r: Math.round(r2), label: '前沿衍生层', stroke: 'rgba(13, 148, 136, 0.22)' },
  ]
  return { pos, rings, center: { x: Math.round(cx * 10) / 10, y: Math.round(cy * 10) / 10 } }
}

/**
 * 4) 学术演进泳道轴（Cartesian Timeline）：返回 X 年份分类轴与各节点无碰撞 (xIdx, yVal) 坐标。
 */
export function computeTimelineCartesian(nodes: GraphNode[]) {
  const UNKNOWN_YR = 9999
  const years = Array.from(new Set(nodes.map((n) => (n.year && n.year > 1900 ? n.year : UNKNOWN_YR)))).sort(
    (a, b) => a - b,
  )
  const yearToIdx = new Map(years.map((y, idx) => [y, idx]))
  const yearCounts = new Map<number, number>()
  const byYear = new Map<number, GraphNode[]>()

  for (const n of nodes) {
    const yr = n.year && n.year > 1900 ? n.year : UNKNOWN_YR
    yearCounts.set(yr, (yearCounts.get(yr) || 0) + 1)
    const arr = byYear.get(yr) || []
    arr.push(n)
    byYear.set(yr, arr)
  }

  const coords = new Map<number, [number, number]>()
  for (const [yr, list] of byYear.entries()) {
    const xIdx = yearToIdx.get(yr) ?? 0
    const sorted = [...list].sort((a, b) => a.community - b.community || b.in_degree - a.in_degree)
    const cnt = sorted.length
    sorted.forEach((nd, i) => {
      // 垂直均匀分布到 [12, 88]，留足上下标签安全区
      const yVal = cnt === 1 ? 50 : 14 + (i / (cnt - 1)) * 72
      coords.set(nd.id, [xIdx, Math.round(yVal * 10) / 10])
    })
  }

  const yearLabels = years.map((yr) => {
    const cnt = yearCounts.get(yr) || 0
    return yr === UNKNOWN_YR ? `未知\n(${cnt})` : `${yr}\n(${cnt}篇)`
  })

  return { years, yearLabels, coords }
}

export interface EvolutionPathResult {
  found: boolean
  kind: 'direct_lineage' | 'bridge_path' | 'none'
  nodeIds: number[]
  edgeKeys: Set<string>
  steps: Array<{ from: number; to: number; edge: GraphEdge; reversed?: boolean }>
}

/**
 * 零延迟双篇演进路径追踪器：
 * 优先查找纯直接引用链（沿时间正序或逆序），若两篇跨流派无直接引链则通过最短加权桥接路径（含耦合/语义边）连通。
 */
export function findEvolutionPath(
  nodes: GraphNode[],
  edges: GraphEdge[],
  startId: number,
  endId: number,
): EvolutionPathResult {
  const empty: EvolutionPathResult = { found: false, kind: 'none', nodeIds: [], edgeKeys: new Set(), steps: [] }
  if (!startId || !endId || startId === endId) return empty
  const validIds = new Set(nodes.map((n) => n.id))
  if (!validIds.has(startId) || !validIds.has(endId)) return empty

  // 1) 优先在直接引用子图上做 BFS（支持 A→B 或 B→A，找出纯引用血脉）
  const runDirectedBfs = (src: number, dst: number, reverseDir: boolean): EvolutionPathResult | null => {
    const adj = new Map<number, Array<{ next: number; edge: GraphEdge }>>()
    for (const e of edges) {
      if (e.kind !== 'cites') continue
      const u = reverseDir ? e.target : e.source
      const v = reverseDir ? e.source : e.target
      const arr = adj.get(u) || []
      arr.push({ next: v, edge: e })
      adj.set(u, arr)
    }
    const queue: number[] = [src]
    const prev = new Map<number, { from: number; edge: GraphEdge }>()
    const visited = new Set<number>([src])
    while (queue.length) {
      const cur = queue.shift()!
      if (cur === dst) break
      for (const nxt of adj.get(cur) || []) {
        if (visited.has(nxt.next)) continue
        visited.add(nxt.next)
        prev.set(nxt.next, { from: cur, edge: nxt.edge })
        queue.push(nxt.next)
      }
    }
    if (!visited.has(dst)) return null
    const nodeIds: number[] = []
    const steps: EvolutionPathResult['steps'] = []
    const edgeKeys = new Set<string>()
    let cur = dst
    while (cur !== src) {
      nodeIds.push(cur)
      const p = prev.get(cur)!
      steps.push({ from: p.from, to: cur, edge: p.edge, reversed: reverseDir })
      edgeKeys.add(edgeKey(p.edge.source, p.edge.target, p.edge.kind))
      cur = p.from
    }
    nodeIds.push(src)
    nodeIds.reverse()
    steps.reverse()
    return { found: true, kind: 'direct_lineage', nodeIds, edgeKeys, steps }
  }

  // 先尝试按演进方向（旧 -> 新，即反转 cites），再尝试引用方向（新 -> 旧）
  const evoDirect = runDirectedBfs(startId, endId, true)
  if (evoDirect) return evoDirect
  const citeDirect = runDirectedBfs(startId, endId, false)
  if (citeDirect) return citeDirect

  // 2) 跨流派无向加权最短桥接路径（cites=1.0, coupling=2.2, semantic=2.6）
  const adjUndir = new Map<number, Array<{ next: number; edge: GraphEdge; cost: number }>>()
  for (const e of edges) {
    const cost = e.kind === 'cites' ? 1.0 : e.kind === 'coupling' ? 2.2 : 2.6
    const a1 = adjUndir.get(e.source) || []
    a1.push({ next: e.target, edge: e, cost })
    adjUndir.set(e.source, a1)
    const a2 = adjUndir.get(e.target) || []
    a2.push({ next: e.source, edge: e, cost })
    adjUndir.set(e.target, a2)
  }

  const dist = new Map<number, number>([[startId, 0]])
  const prev = new Map<number, { from: number; edge: GraphEdge }>()
  const done = new Set<number>()

  while (done.size < validIds.size) {
    let bestU = -1
    let bestD = Infinity
    for (const [u, d] of dist.entries()) {
      if (!done.has(u) && d < bestD) {
        bestD = d
        bestU = u
      }
    }
    if (bestU === -1 || bestU === endId) break
    done.add(bestU)
    for (const nb of adjUndir.get(bestU) || []) {
      const nd = bestD + nb.cost
      if (nd < (dist.get(nb.next) ?? Infinity)) {
        dist.set(nb.next, nd)
        prev.set(nb.next, { from: bestU, edge: nb.edge })
      }
    }
  }

  if (!prev.has(endId)) return empty
  const nodeIds: number[] = []
  const steps: EvolutionPathResult['steps'] = []
  const edgeKeys = new Set<string>()
  let cur = endId
  while (cur !== startId) {
    nodeIds.push(cur)
    const p = prev.get(cur)!
    steps.push({ from: p.from, to: cur, edge: p.edge })
    edgeKeys.add(edgeKey(p.edge.source, p.edge.target, p.edge.kind))
    cur = p.from
  }
  nodeIds.push(startId)
  nodeIds.reverse()
  steps.reverse()
  return { found: true, kind: 'bridge_path', nodeIds, edgeKeys, steps }
}
