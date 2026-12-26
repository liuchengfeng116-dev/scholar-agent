import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Dropdown,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tooltip,
  Typography,
  Upload,
  message,
} from 'antd'
import {
  BarChart3,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  FilePenLine,
  History,
  ImageDown,
  Languages,
  Maximize2,
  Play,
  Plus,
  Radar,
  Redo2,
  Sparkles,
  Table2,
  Trash2,
  Undo2,
  Upload as UploadIcon,
  Wand2,
} from 'lucide-react'
import { api, getToken } from '../api/client'
import { ACADEMIC_THEMES, type AcademicThemeKey, MermaidCanvas } from './MermaidCanvas'

const { Text } = Typography

export type ChartTypeKey = 'bar' | 'line' | 'radar2d' | 'radar3d' | 'heatmap' | 'scatter' | 'table'

interface ChartApiRes {
  chart_type: ChartTypeKey
  style_preset: AcademicThemeKey
  normalize: boolean
  image_url: string
  svg_url?: string
  code: string
  caption_en: string
  caption_zh: string
  insights: string[]
  latex_table: string
  tikz_code?: string
  mermaid_code?: string
  columns?: string[]
  label_col?: string
  numeric_columns?: string[]
  selected_metrics?: string[]
  lower_better_cols?: string[]
  has_std_cols?: string[]
  cleaned_csv?: string
  row_count?: number
  truncated?: boolean
  custom_note?: string
}

interface ChartSnapshot {
  id: string
  createdAt: string
  label: string
  title: string
  chartType: ChartTypeKey
  theme: AcademicThemeKey
  normalize: boolean
  selectedMetrics: string[]
  lowerBetter: string[]
  csvText: string
  instruction: string
  imageUrl: string
  svgUrl: string
  code: string
  captionEn: string
  captionZh: string
  insights: string[]
  latexTable: string
  tikzCode: string
  mermaidCode: string
  hasStdCols: string[]
  truncated: boolean
  customNote: string
  renderError: string
}

interface Props {
  userId?: number
  incomingCsv?: { csv: string; title?: string; seq: number }
  onSendCaptionToTranslate?: (text: string, mode: 'zh2en' | 'en2en' | 'zh2zh') => void
  onSendInsightToOutline?: (text: string) => void
}

const CHART_TYPE_OPTIONS: Array<{ value: ChartTypeKey; label: string; tip: string }> = [
  { value: 'bar', label: '柱状图', tip: '分组柱状图（自动支持 ± 误差棒与多量纲归一化）' },
  { value: 'line', label: '折线图', tip: '趋势折线图（自动支持 ± 阴影误差带与顶部不遮挡图例）' },
  { value: 'radar2d', label: '2D 雷达', tip: '经典平面多维雷达图（自动极性校正，适合顶会主图）' },
  { value: 'radar3d', label: '3D 雷达', tip: '去噪立体层叠雷达图（清晰对比多模型综合画像）' },
  { value: 'heatmap', label: '热力图', tip: '列归一化性能热力图（每列最优值自动加粗高亮）' },
  { value: 'scatter', label: '帕累托散点', tip: '自动计算效率-精度非支配帕累托前沿曲线' },
  { value: 'table', label: '三线表', tip: '出版级 Booktabs 三线表高清图（最优加粗、次优下划线）' },
]

const CHART_PRESETS: Array<{
  name: string
  title: string
  chartType: ChartTypeKey
  normalize: boolean
  theme: AcademicThemeKey
  csv: string
}> = [
  {
    name: '多模型综合对比',
    title: 'Multi-Model Performance Comparison',
    chartType: 'radar2d',
    normalize: false,
    theme: 'neurips',
    csv: `Model,BLEU,ROUGE-L,Speed(x),Memory(GB),Accuracy(%)
Transformer-Base,27.3,41.2,1.0,8.2,84.1
Transformer-Big,28.4,43.5,0.6,15.8,86.7
Sparse-Attn,28.1,42.9,1.4,6.5,85.9
ScholarRAG-Net,29.8,45.6,1.1,9.1,89.4`,
  },
  {
    name: '含误差棒消融实验',
    title: 'Ablation Study with Mean ± Std Error Bars',
    chartType: 'bar',
    normalize: true,
    theme: 'nature',
    csv: `Variant,BLEU,ROUGE-L,Accuracy(%),Latency(ms)
Full ScholarAgent,29.8 ± 0.2,45.6 ± 0.3,89.4 ± 0.2,42
w/o Graph Retrieval,28.1 ± 0.4,43.2 ± 0.4,86.1 ± 0.3,36
w/o Source Verifier,28.7 ± 0.3,44.0 ± 0.5,84.8 ± 0.5,31
w/o Layout Parser,26.9 ± 0.5,41.4 ± 0.4,82.5 ± 0.4,28`,
  },
  {
    name: '精度-显存帕累托',
    title: 'Accuracy vs Memory Pareto Frontier',
    chartType: 'scatter',
    normalize: false,
    theme: 'ieee',
    csv: `Model,Memory(GB),Latency(ms),Accuracy(%),F1(%)
TinyRAG-1B,3.8,19,81.4,79.8
FastGraph-3B,6.2,27,85.2,84.1
Base-7B,11.5,48,86.0,85.1
ScholarRAG-7B,8.9,34,89.4,88.7
HeavyDense-13B,18.4,76,88.9,88.1
UltraEnsemble-30B,26.0,118,90.1,89.5`,
  },
  {
    name: '中文实验指标表',
    title: '不同检索增强方法在长文档基准上的实验对比',
    chartType: 'table',
    normalize: false,
    theme: 'cvpr',
    csv: `模型方法,准确率(%),引用忠实度(%),幻觉率(%),推理耗时(ms)
原生大模型,71.4 ± 0.8,54.2 ± 1.1,26.8,65
普通向量 RAG,81.6 ± 0.5,78.5 ± 0.7,12.4,82
重排混合检索,85.9 ± 0.4,86.3 ± 0.5,7.1,96
ScholarAgent (本文),91.2 ± 0.3,95.8 ± 0.3,2.3,88`,
  },
]

const QUICK_REFINES = [
  '改为横向柱状图展示，让模型名称更易阅读',
  '高亮综合最优模型，并在柱顶/点旁标出相对基线的提升幅度',
  '在图上添加一条水平虚线标示所有模型的平均水平',
  '切换为黑白灰高对比顶会印刷配色，适配纸质刊物',
]

const LOWER_BETTER_RE =
  /(memory|mem\b|latency|time|cost|loss|error|err\b|perplexity|\bppl\b|params|flops|delay|size|runtime|ms\b|sec\b|wer\b|cer\b|mse\b|mae\b|rmse\b|显存|延迟|耗时|误差|损失|成本|参数|时长|内存|功耗|幻觉)/i

const MISSING_TOKENS = new Set(['', '-', '--', '—', '–', 'n/a', 'na', 'nan', 'null', 'none', 'nil'])
const MEAN_STD_RE = /^\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*%?\s*(?:±|\+\/-|\+\s*\/\s*-)\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*%?\s*$/
const NUM_UNIT_RE = /^\s*([+-]?\d[\d,]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*(?:%|ms|s|gb|mb|kb|tb|x|×|m|b|k)?\s*$/i

function parseCellNumeric(raw: string): { val: number | null; hasStd: boolean } {
  const s = (raw || '').trim()
  if (MISSING_TOKENS.has(s.toLowerCase())) return { val: null, hasStd: false }
  const mStd = s.match(MEAN_STD_RE)
  if (mStd) {
    const v = Number(mStd[1].replace(/,/g, ''))
    return Number.isFinite(v) ? { val: v, hasStd: true } : { val: null, hasStd: false }
  }
  const mNum = s.match(NUM_UNIT_RE)
  if (mNum) {
    const v = Number(mNum[1].replace(/,/g, ''))
    return Number.isFinite(v) ? { val: v, hasStd: false } : { val: null, hasStd: false }
  }
  return { val: null, hasStd: false }
}

function detectDelimiter(text: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
  if (!firstLine) return ','
  const counts: Record<string, number> = {
    ',': (firstLine.match(/,/g) || []).length,
    '\t': (firstLine.match(/\t/g) || []).length,
    ';': (firstLine.match(/;/g) || []).length,
  }
  let best = ','
  let bestCount = 0
  for (const [d, c] of Object.entries(counts)) {
    if (c > bestCount) {
      best = d
      bestCount = c
    }
  }
  return best
}

function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\ufeff/, '')
  const delim = detectDelimiter(clean)
  const lines = clean
    .split(/\r?\n/)
    .filter((ln) => ln.trim().length > 0 && !ln.trim().startsWith('#'))
  const rows: string[][] = []
  for (const line of lines) {
    const cells: string[] = []
    let cur = ''
    let inQuotes = false
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"'
          i += 1
        } else {
          inQuotes = !inQuotes
        }
      } else if (ch === delim && !inQuotes) {
        cells.push(cur.trim())
        cur = ''
      } else {
        cur += ch
      }
    }
    cells.push(cur.trim())
    rows.push(cells)
  }
  if (!rows.length) return [['Model', 'Metric'], ['Baseline', '80.0']]
  const width = Math.max(...rows.map((r) => r.length), 2)
  return rows.map((r) => (r.length < width ? [...r, ...Array(width - r.length).fill('')] : r))
}

function serializeCsvRows(rows: string[][]): string {
  return rows
    .map((r) =>
      r
        .map((cell) => {
          const s = String(cell ?? '')
          if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
          return s
        })
        .join(','),
    )
    .join('\n')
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

function downloadBlobFile(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export const ChartStudio: React.FC<Props> = ({
  userId = 0,
  incomingCsv,
  onSendCaptionToTranslate,
  onSendInsightToOutline,
}) => {
  const storageKey = `scholar_chart_studio_v1_${userId}`

  const [csvText, setCsvText] = useState<string>(CHART_PRESETS[0].csv)
  const [chartTitle, setChartTitle] = useState<string>(CHART_PRESETS[0].title)
  const lastIncomingCsvSeqRef = useRef(0)

  useEffect(() => {
    if (!incomingCsv || !incomingCsv.seq || incomingCsv.seq === lastIncomingCsvSeqRef.current) return
    lastIncomingCsvSeqRef.current = incomingCsv.seq
    if (incomingCsv.csv?.trim()) {
      setCsvText(incomingCsv.csv.trim())
      if (incomingCsv.title?.trim()) setChartTitle(incomingCsv.title.trim())
      setSelectedMetrics([])
      setLowerBetter([])
      setLowerCustomized(false)
      setDataPanelOpen(true)
      message.success('已从「论文大纲」导入实验对比表骨架，可直接修改数据或生成顶会图表')
    }
  }, [incomingCsv])
  const [chartType, setChartType] = useState<ChartTypeKey>('bar')
  const [theme, setTheme] = useState<AcademicThemeKey>('neurips')
  const [normalize, setNormalize] = useState<boolean>(false)
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([])
  const [lowerBetter, setLowerBetter] = useState<string[]>([])
  const [lowerCustomized, setLowerCustomized] = useState<boolean>(false)
  const [instruction, setInstruction] = useState<string>('')

  const [dataPanelOpen, setDataPanelOpen] = useState<boolean>(true)
  const [dataEditMode, setDataEditMode] = useState<'table' | 'raw'>('table')

  const [history, setHistory] = useState<ChartSnapshot[]>(() => {
    try {
      const raw = localStorage.getItem(`scholar_chart_studio_v1_${userId}`)
      const parsed = raw ? (JSON.parse(raw) as unknown) : []
      return Array.isArray(parsed) ? (parsed as ChartSnapshot[]).slice(0, 12) : []
    } catch {
      return []
    }
  })
  const [histIdx, setHistIdx] = useState<number>(() => (history.length > 0 ? 0 : -1))
  const currentSnap = histIdx >= 0 ? history[histIdx] || null : null

  const [pyEditor, setPyEditor] = useState<string>(currentSnap?.code || '')
  const [refineText, setRefineText] = useState<string>('')
  const [generating, setGenerating] = useState<boolean>(false)
  const [refining, setRefining] = useState<boolean>(false)
  const [rerendering, setRerendering] = useState<boolean>(false)

  // 安全 Bearer Token Blob 预览（杜绝 URL ?token= JWT 泄露）
  const [pngBlob, setPngBlob] = useState<Blob | null>(null)
  const [pngBlobUrl, setPngBlobUrl] = useState<string>('')
  const [assetLoading, setAssetLoading] = useState<boolean>(false)
  const [fullscreenOpen, setFullscreenOpen] = useState<boolean>(false)

  const abortRef = useRef<AbortController | null>(null)

  // 实时轻量前端解析 CSV 结构（供表格直编、指标筛选胶囊、量纲跨度提醒）
  const csvMeta = useMemo(() => {
    const rows = parseCsvRows(csvText)
    const headers = rows[0] || []
    const body = rows.slice(1)
    const numericCols: string[] = []
    const stdCols: string[] = []
    const colMaxMap: Record<string, number> = {}

    headers.forEach((h, ci) => {
      if (!h.trim()) return
      let nonEmpty = 0
      let parsedOk = 0
      let anyStd = false
      let colMax = 0
      for (const row of body) {
        const cell = (row[ci] || '').trim()
        if (cell && !MISSING_TOKENS.has(cell.toLowerCase())) nonEmpty += 1
        const p = parseCellNumeric(cell)
        if (p.val !== null) {
          parsedOk += 1
          colMax = Math.max(colMax, Math.abs(p.val))
        }
        if (p.hasStd) anyStd = true
      }
      if (nonEmpty > 0 && parsedOk / nonEmpty >= 0.6) {
        numericCols.push(h)
        colMaxMap[h] = colMax
        if (anyStd) stdCols.push(h)
      }
    })

    // 若全为数值列，首列作为 X 轴标签
    const labelCol = headers.find((h) => !numericCols.includes(h)) || headers[0] || 'Model'
    const effNumeric =
      numericCols.length > 1 && numericCols.includes(labelCol)
        ? numericCols.filter((c) => c !== labelCol)
        : numericCols
    const autoLower = effNumeric.filter((c) => LOWER_BETTER_RE.test(c))
    const activeMetrics =
      selectedMetrics.filter((m) => effNumeric.includes(m)).length > 0
        ? selectedMetrics.filter((m) => effNumeric.includes(m))
        : effNumeric.slice(0, 6)
    const maxes = activeMetrics.map((m) => colMaxMap[m] || 0).filter((v) => v > 0)
    const scaleRatio = maxes.length >= 2 ? Math.max(...maxes) / Math.min(...maxes) : 1

    return {
      rows,
      headers,
      body,
      labelCol,
      numericCols: effNumeric,
      stdCols,
      autoLower,
      activeMetrics,
      scaleRatio,
    }
  }, [csvText, selectedMetrics])

  const effectiveLower = lowerCustomized
    ? lowerBetter.filter((c) => csvMeta.numericCols.includes(c))
    : csvMeta.autoLower

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(history.slice(0, 12)))
    } catch {
      /* ignore */
    }
  }, [history, storageKey])

  useEffect(() => {
    if (!currentSnap) return
    setPyEditor(currentSnap.code)
  }, [currentSnap?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // 安全 Bearer Fetch 拉取当前快照 PNG（无 ?token=）
  useEffect(() => {
    const url = currentSnap?.imageUrl || ''
    if (!url) {
      setPngBlob(null)
      setPngBlobUrl('')
      setAssetLoading(false)
      return
    }
    let alive = true
    let createdUrl = ''
    setAssetLoading(true)
    const token = getToken()
    fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((resp) => {
        if (resp.status === 401) {
          window.dispatchEvent(new CustomEvent('scholar:unauthorized'))
          throw new Error('登录状态已过期')
        }
        if (!resp.ok) throw new Error(`图表资源加载失败 (HTTP ${resp.status})`)
        return resp.blob()
      })
      .then((blob) => {
        if (!alive) return
        createdUrl = URL.createObjectURL(blob)
        setPngBlob(blob)
        setPngBlobUrl(createdUrl)
        setAssetLoading(false)
      })
      .catch(() => {
        if (alive) {
          setPngBlob(null)
          setPngBlobUrl('')
          setAssetLoading(false)
        }
      })

    return () => {
      alive = false
      if (createdUrl) URL.revokeObjectURL(createdUrl)
    }
  }, [currentSnap?.imageUrl])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const pushSnapshot = (snap: ChartSnapshot) => {
    setHistory((prev) => {
      const trimmed = histIdx > 0 ? prev.slice(histIdx) : prev
      return [snap, ...trimmed].slice(0, 12)
    })
    setHistIdx(0)
  }

  const applyPreset = (p: (typeof CHART_PRESETS)[number]) => {
    setCsvText(p.csv)
    setChartTitle(p.title)
    setChartType(p.chartType)
    setNormalize(p.normalize)
    setTheme(p.theme)
    setSelectedMetrics([])
    setLowerCustomized(false)
    setLowerBetter([])
    setInstruction('')
    setDataPanelOpen(true)
  }

  const toggleMetric = (col: string) => {
    const cur =
      selectedMetrics.filter((m) => csvMeta.numericCols.includes(m)).length > 0
        ? selectedMetrics.filter((m) => csvMeta.numericCols.includes(m))
        : [...csvMeta.numericCols]
    if (cur.includes(col)) {
      if (cur.length <= 1) {
        message.info('至少保留 1 个数值指标列')
        return
      }
      setSelectedMetrics(cur.filter((m) => m !== col))
    } else {
      setSelectedMetrics([...cur, col])
    }
  }

  const updateCell = (ri: number, ci: number, val: string) => {
    const next = csvMeta.rows.map((r) => [...r])
    if (!next[ri]) return
    next[ri][ci] = val
    setCsvText(serializeCsvRows(next))
  }

  const addRow = () => {
    const width = Math.max(2, csvMeta.headers.length)
    const emptyRow = [`Model-${csvMeta.body.length + 1}`, ...Array(width - 1).fill('0')]
    setCsvText(serializeCsvRows([...csvMeta.rows, emptyRow]))
  }

  const removeRow = (bodyIdx: number) => {
    if (csvMeta.body.length <= 1) {
      message.info('至少需要保留 1 行数据')
      return
    }
    const next = csvMeta.rows.filter((_, idx) => idx !== bodyIdx + 1)
    setCsvText(serializeCsvRows(next))
  }

  const addCol = () => {
    const colName = `Metric_${csvMeta.headers.length}`
    const next = csvMeta.rows.map((r, ri) => [...r, ri === 0 ? colName : '0'])
    setCsvText(serializeCsvRows(next))
  }

  const removeCol = (ci: number) => {
    if (csvMeta.headers.length <= 2) {
      message.info('至少保留 1 个标签列和 1 个指标列')
      return
    }
    const next = csvMeta.rows.map((r) => r.filter((_, idx) => idx !== ci))
    setCsvText(serializeCsvRows(next))
  }

  const runGenerate = async (file?: File) => {
    if (!file && !csvText.trim()) {
      message.warning('请先填入或上传 CSV 实验数据')
      return
    }
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setGenerating(true)
    try {
      const fd = new FormData()
      fd.append('chart_type', chartType)
      fd.append('title', chartTitle.trim() || 'Experimental Results Comparison')
      fd.append('style_preset', theme)
      fd.append('normalize', normalize ? 'true' : 'false')
      if (instruction.trim()) fd.append('instruction', instruction.trim())
      if (!file && selectedMetrics.length > 0) {
        const validSel = selectedMetrics.filter((m) => csvMeta.numericCols.includes(m))
        if (validSel.length > 0) fd.append('selected_metrics', JSON.stringify(validSel))
      }
      if (!file && lowerCustomized) {
        fd.append('lower_better', JSON.stringify(effectiveLower))
      }
      if (file) fd.append('file', file)
      else fd.append('csv_text', csvText)

      const res = await api<ChartApiRes>('/copilot/chart', {
        method: 'POST',
        body: fd,
        signal: ctrl.signal,
      })

      const syncedCsv = res.cleaned_csv?.trim() ? res.cleaned_csv.trim() : csvText
      if (file && res.cleaned_csv?.trim()) {
        setCsvText(syncedCsv)
        setSelectedMetrics(res.selected_metrics || [])
        setLowerCustomized(false)
        setLowerBetter(res.lower_better_cols || [])
      }

      const typeLabel = CHART_TYPE_OPTIONS.find((o) => o.value === res.chart_type)?.label || res.chart_type
      const snap: ChartSnapshot = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        label: `${typeLabel} · ${(chartTitle.trim() || '实验图表').slice(0, 14)}`,
        title: chartTitle.trim() || 'Experimental Results Comparison',
        chartType: res.chart_type || chartType,
        theme: (res.style_preset as AcademicThemeKey) || theme,
        normalize: Boolean(res.normalize),
        selectedMetrics: res.selected_metrics || [],
        lowerBetter: res.lower_better_cols || [],
        csvText: syncedCsv,
        instruction: instruction.trim(),
        imageUrl: res.image_url,
        svgUrl: res.svg_url || '',
        code: res.code || '',
        captionEn: res.caption_en || '',
        captionZh: res.caption_zh || '',
        insights: res.insights || [],
        latexTable: res.latex_table || '',
        tikzCode: res.tikz_code || '',
        mermaidCode: res.mermaid_code || '',
        hasStdCols: res.has_std_cols || [],
        truncated: Boolean(res.truncated),
        customNote: res.custom_note || '',
        renderError: '',
      }
      pushSnapshot(snap)
      setPyEditor(snap.code)
      setDataPanelOpen(false)
      if (res.custom_note) {
        message.warning(res.custom_note)
      } else {
        message.success('出版级图表（PNG + SVG）、双语图注与多格式脚本已生成')
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      message.error((e as Error).message || '图表生成失败')
    } finally {
      if (abortRef.current === ctrl) setGenerating(false)
    }
  }

  const runRefine = async (customInstr?: string) => {
    const instr = (customInstr ?? refineText).trim()
    if (!currentSnap || !instr) {
      message.warning('请输入要微调的图表视觉或数据要求')
      return
    }
    setRefining(true)
    try {
      const res = await api<{
        code: string
        image_url: string
        svg_url?: string
        render_error?: string
      }>('/copilot/chart/refine', {
        method: 'POST',
        body: JSON.stringify({
          csv_text: currentSnap.csvText || csvText,
          current_code: pyEditor || currentSnap.code,
          instruction: instr,
        }),
      })
      const snap: ChartSnapshot = {
        ...currentSnap,
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        label: `AI微调 · ${instr.slice(0, 12)}`,
        instruction: instr,
        code: res.code,
        imageUrl: res.image_url,
        svgUrl: res.svg_url || '',
        customNote: '',
        renderError: res.render_error || '',
      }
      pushSnapshot(snap)
      setPyEditor(res.code)
      setRefineText('')
      message.success('已完成自然语言增量微调并重绘高清图')
    } catch (e) {
      message.error((e as Error).message || 'AI 微调失败')
    } finally {
      setRefining(false)
    }
  }

  const runManualRender = async () => {
    if (!currentSnap || !pyEditor.trim()) return
    setRerendering(true)
    try {
      const res = await api<{
        code: string
        image_url: string
        svg_url?: string
        render_error?: string
      }>('/copilot/chart/render', {
        method: 'POST',
        body: JSON.stringify({
          csv_text: currentSnap.csvText || csvText,
          code: pyEditor,
        }),
      })
      if (res.render_error || !res.image_url) {
        setHistory((prev) =>
          prev.map((s, idx) =>
            idx === histIdx ? { ...s, code: res.code, renderError: res.render_error || '脚本渲染失败' } : s,
          ),
        )
        message.warning(res.render_error || '脚本渲染失败，请检查语法或安全规范')
      } else {
        const snap: ChartSnapshot = {
          ...currentSnap,
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          label: `手改重绘 · ${currentSnap.title.slice(0, 10)}`,
          code: res.code,
          imageUrl: res.image_url,
          svgUrl: res.svg_url || '',
          customNote: '',
          renderError: '',
        }
        pushSnapshot(snap)
        setPyEditor(res.code)
        message.success('已按修改后的 Python 脚本重新渲染')
      }
    } catch (e) {
      message.error((e as Error).message || '重绘失败')
    } finally {
      setRerendering(false)
    }
  }

  const copyText = async (txt: string, label = '内容') => {
    if (!txt) return
    await navigator.clipboard.writeText(txt)
    message.success(`已复制${label}`)
  }

  const downloadAuthenticatedAsset = async (url: string, filename: string, cached?: Blob | null) => {
    if (cached) {
      downloadBlobFile(filename, cached)
      message.success(`已导出 ${filename}`)
      return
    }
    if (!url) {
      message.warning('当前版本暂未生成该格式文件')
      return
    }
    try {
      const token = getToken()
      const resp = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      if (resp.status === 401) {
        window.dispatchEvent(new CustomEvent('scholar:unauthorized'))
        return
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const blob = await resp.blob()
      downloadBlobFile(filename, blob)
      message.success(`已导出 ${filename}`)
    } catch (e) {
      message.error(`导出失败：${(e as Error).message}`)
    }
  }

  const restoreHistoryItem = (idx: number) => {
    const snap = history[idx]
    if (!snap) return
    setHistIdx(idx)
    setChartTitle(snap.title)
    setChartType(snap.chartType)
    setTheme(snap.theme)
    setNormalize(snap.normalize)
    if (snap.csvText) setCsvText(snap.csvText)
    setPyEditor(snap.code)
  }

  const safeSlug = (currentSnap?.title || chartTitle || 'chart')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '_')
    .slice(0, 32)

  const exportMenuItems = [
    {
      key: 'png',
      label: '高清位图 PNG (240 DPI)',
      icon: <ImageDown size={13} />,
      onClick: () => void downloadAuthenticatedAsset(currentSnap?.imageUrl || '', `${safeSlug}.png`, pngBlob),
    },
    {
      key: 'svg',
      label: '出版级矢量图 SVG（可无限放大）',
      icon: <Download size={13} />,
      disabled: !currentSnap?.svgUrl,
      onClick: () => void downloadAuthenticatedAsset(currentSnap?.svgUrl || '', `${safeSlug}.svg`),
    },
    { type: 'divider' as const },
    {
      key: 'csv',
      label: '清洗后标准 CSV (.csv)',
      icon: <Table2 size={13} />,
      onClick: () => {
        downloadTextFile(`${safeSlug}.csv`, currentSnap?.csvText || csvText, 'text/csv;charset=utf-8')
        message.success('已导出标准 CSV')
      },
    },
    {
      key: 'latex',
      label: 'LaTeX 三线表 (.tex)',
      icon: <Code2 size={13} />,
      onClick: () => {
        downloadTextFile(`${safeSlug}_table.tex`, currentSnap?.latexTable || '', 'text/x-tex;charset=utf-8')
        message.success('已导出 LaTeX 三线表')
      },
    },
    {
      key: 'tikz',
      label: 'TikZ / PGFPlots (.tex)',
      icon: <Code2 size={13} />,
      onClick: () => {
        downloadTextFile(`${safeSlug}_tikz.tex`, currentSnap?.tikzCode || '', 'text/x-tex;charset=utf-8')
        message.success('已导出 TikZ 源码')
      },
    },
    {
      key: 'py',
      label: 'Python 复现脚本 (.py)',
      icon: <Code2 size={13} />,
      onClick: () => {
        downloadTextFile(`${safeSlug}.py`, pyEditor || currentSnap?.code || '', 'text/x-python;charset=utf-8')
        message.success('已导出 Python 脚本')
      },
    },
  ]

  const scaleWarningVisible =
    csvMeta.scaleRatio > 8 && !normalize && (chartType === 'bar' || chartType === 'line')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 顶部紧凑控制台 + 可折叠科研数据工作区 */}
      <Card className="sa-panel" size="small" styles={{ body: { padding: '12px 14px' } }}>
        <Space direction="vertical" style={{ width: '100%' }} size={10}>
          {/* 第一行：标题 + 学术配色 + 上传 CSV + 主生成按钮 */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: '1 1 360px', minWidth: 0 }}>
              <Input
                size="small"
                value={chartTitle}
                onChange={(e) => setChartTitle(e.target.value)}
                placeholder="输入论文图表标题（如 Fig. 3: Multi-Model Benchmark）"
                style={{ flex: '1 1 240px', minWidth: 210, maxWidth: 380 }}
                prefix={<BarChart3 size={13} style={{ color: '#64748b' }} />}
              />
              <Select
                size="small"
                value={theme}
                onChange={(v) => setTheme(v as AcademicThemeKey)}
                style={{ width: 142 }}
                options={(Object.keys(ACADEMIC_THEMES) as AcademicThemeKey[]).map((k) => ({
                  value: k,
                  label: (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span
                        style={{
                          width: 9,
                          height: 9,
                          borderRadius: '50%',
                          background: ACADEMIC_THEMES[k].dot,
                          display: 'inline-block',
                        }}
                      />
                      {ACADEMIC_THEMES[k].label}
                    </span>
                  ),
                }))}
              />
              <Button
                size="small"
                type="text"
                icon={dataPanelOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                onClick={() => setDataPanelOpen((v) => !v)}
              >
                {dataPanelOpen ? '收起数据与参数' : `展开数据 (${csvMeta.body.length} 行 × ${csvMeta.numericCols.length} 指标)`}
              </Button>
            </div>

            <Space size={8} wrap>
              <Upload
                accept=".csv,.tsv,.txt"
                showUploadList={false}
                disabled={generating}
                beforeUpload={(file) => {
                  void runGenerate(file)
                  return false
                }}
              >
                <Button size="small" icon={<UploadIcon size={13} />} disabled={generating}>
                  上传 CSV/TSV
                </Button>
              </Upload>
              <Button
                size="small"
                type="primary"
                icon={<Sparkles size={13} />}
                loading={generating}
                onClick={() => void runGenerate()}
              >
                生成图表与图注
              </Button>
            </Space>
          </div>

          {/* 第二行：7 大出版级图型切换 + 快速科研样例数据集 */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Segmented
              size="small"
              value={chartType}
              onChange={(v) => setChartType(v as ChartTypeKey)}
              options={CHART_TYPE_OPTIONS.map((o) => ({
                value: o.value,
                label: (
                  <Tooltip title={o.tip} placement="top">
                    <span>{o.label}</span>
                  </Tooltip>
                ),
              }))}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                科研样例：
              </Text>
              {CHART_PRESETS.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  className="sa-filter-btn"
                  style={{ fontSize: 11.5, padding: '2px 9px' }}
                  onClick={() => applyPreset(p)}
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>

          {/* 可折叠数据工作区：指标筛选 + 极性/归一化控制 + 表格直编 / 原始 CSV + 自然语言定制 */}
          {dataPanelOpen && (
            <div
              style={{
                borderTop: '1px solid rgba(226, 232, 240, 0.85)',
                paddingTop: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
              }}
            >
              {/* 指标列选择、多量纲归一化开关、越低越优极性配置 */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    绘制指标：
                  </Text>
                  {csvMeta.numericCols.map((col) => {
                    const active = csvMeta.activeMetrics.includes(col)
                    const isLow = effectiveLower.includes(col)
                    const hasStd = csvMeta.stdCols.includes(col)
                    return (
                      <button
                        key={col}
                        type="button"
                        className={`sa-filter-btn ${active ? 'is-active' : ''}`}
                        style={{ fontSize: 11.5, padding: '1px 9px' }}
                        onClick={() => toggleMetric(col)}
                        title={active ? '点击取消绘制该列' : '点击纳入该指标列'}
                      >
                        {col}
                        {isLow ? ' ↓' : ''}
                        {hasStd ? ' ±' : ''}
                      </button>
                    )
                  })}
                </div>

                <Space size={12} wrap>
                  <Tooltip title="当多指标量纲相差悬殊（如 Speed 1.0 vs Accuracy 89.4）时，按各列最大值缩放到 0-100%，避免小数值指标被压成贴地细线">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#334155' }}>
                      <Switch size="small" checked={normalize} onChange={setNormalize} />
                      <span>多量纲归一化</span>
                    </span>
                  </Tooltip>
                  <Select
                    mode="multiple"
                    size="small"
                    allowClear
                    maxTagCount="responsive"
                    placeholder="越低越优列 (↓)"
                    style={{ minWidth: 165, maxWidth: 260 }}
                    value={effectiveLower}
                    onChange={(vals) => {
                      setLowerCustomized(true)
                      setLowerBetter(vals)
                    }}
                    options={csvMeta.numericCols.map((c) => ({ value: c, label: `${c} (↓)` }))}
                  />
                  <Segmented
                    size="small"
                    value={dataEditMode}
                    onChange={(v) => setDataEditMode(v as 'table' | 'raw')}
                    options={[
                      { value: 'table', label: '表格直编' },
                      { value: 'raw', label: '原始 CSV' },
                    ]}
                  />
                </Space>
              </div>

              {scaleWarningVisible && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '5px 10px',
                    borderRadius: 10,
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    fontSize: 12,
                    color: '#92400e',
                  }}
                >
                  <span>
                    检测到当前选中指标的最大量纲相差约 <b>{Math.round(csvMeta.scaleRatio)}×</b>，直接同轴绘制会将小数值指标压扁。
                  </span>
                  <Button size="small" type="link" style={{ padding: 0, height: 'auto' }} onClick={() => setNormalize(true)}>
                    一键开启归一化
                  </Button>
                </div>
              )}

              {/* 数据编辑区：交互式迷你表格 vs 原始 CSV 文本框 */}
              {dataEditMode === 'table' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className="sa-mini-sheet-wrap">
                    <table className="sa-mini-sheet">
                      <thead>
                        <tr>
                          {csvMeta.headers.map((h, ci) => (
                            <th key={ci}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                                <input
                                  value={h}
                                  onChange={(e) => updateCell(0, ci, e.target.value)}
                                  className="sa-sheet-input is-head"
                                  aria-label={`列标题 ${ci + 1}`}
                                />
                                {ci > 0 && csvMeta.headers.length > 2 && (
                                  <button
                                    type="button"
                                    className="sa-sheet-del-btn"
                                    title="删除此列"
                                    onClick={() => removeCol(ci)}
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            </th>
                          ))}
                          <th style={{ width: 32 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {csvMeta.body.slice(0, 20).map((row, bi) => (
                          <tr key={bi}>
                            {csvMeta.headers.map((_, ci) => (
                              <td key={ci}>
                                <input
                                  value={row[ci] ?? ''}
                                  onChange={(e) => updateCell(bi + 1, ci, e.target.value)}
                                  className={`sa-sheet-input ${ci === 0 ? 'is-label' : ''}`}
                                  aria-label={`第 ${bi + 1} 行第 ${ci + 1} 列`}
                                />
                              </td>
                            ))}
                            <td style={{ textAlign: 'center', padding: '0 4px' }}>
                              <button
                                type="button"
                                className="sa-sheet-del-btn"
                                title="删除该行"
                                onClick={() => removeRow(bi)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    <Space size={6}>
                      <Button size="small" icon={<Plus size={12} />} onClick={addRow}>
                        添加行
                      </Button>
                      <Button size="small" icon={<Plus size={12} />} onClick={addCol}>
                        添加指标列
                      </Button>
                    </Space>
                    <Text type="secondary" style={{ fontSize: 11.5 }}>
                      支持直接输入 <code>89.4 ± 0.2</code>、<code>85.1%</code>、千分位与 <code>-</code> 缺失值
                      {csvMeta.body.length > 20 ? `（当前表格预览前 20 / ${csvMeta.body.length} 行，全量可切「原始 CSV」）` : ''}
                    </Text>
                  </div>
                </div>
              ) : (
                <Input.TextArea
                  rows={5}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder="粘贴逗号/制表符/分号分隔的实验数据（自动兼容 Excel GBK、% 符号、± 误差棒与千分位）"
                  style={{ fontFamily: 'Cascadia Mono, Consolas, monospace', fontSize: 12 }}
                />
              )}

              {/* 可选自然语言绘图定制要求 */}
              <Input
                size="small"
                allowClear
                prefix={<Wand2 size={13} style={{ color: '#64748b' }} />}
                placeholder="可选定制指令：如「改成横向柱状图」「只突出 ScholarRAG-Net 并用虚线标出基线均值」（留空则使用零幻觉出版级模板秒出图）"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                onPressEnter={() => void runGenerate()}
              />
            </div>
          )}
        </Space>
      </Card>

      {/* 主体展示区：生成中 / 结果双栏工作台 / 空态 */}
      {generating ? (
        <Card className="sa-panel" styles={{ body: { padding: '46px 24px', textAlign: 'center' } }}>
          <Spin size="large" />
          <div style={{ marginTop: 14, fontWeight: 600, color: '#16181d' }}>
            正在解析科研数据 → 沙箱渲染 240 DPI PNG 与矢量 SVG → 生成零幻觉双语图注与 LaTeX / TikZ…
          </div>
          <Text type="secondary" style={{ fontSize: 12.5 }}>
            自动识别误差棒 (±)、多量纲跨度与最优/次优指标
          </Text>
        </Card>
      ) : currentSnap ? (
        <div className="sa-two-col-wide" style={{ alignItems: 'start' }}>
          {/* 左栏：出版级图表画布 + 历史回溯 + 多轮自然语言微调 */}
          <Card
            className="sa-panel"
            size="small"
            title={
              <Space size={6} wrap>
                <span>出版级图表预览</span>
                {currentSnap.hasStdCols.length > 0 && (
                  <span className="sa-pill accent">含 ± 误差棒</span>
                )}
                {currentSnap.normalize && (
                  <span className="sa-pill primary">归一化 0-100%</span>
                )}
                {currentSnap.svgUrl && (
                  <span className="sa-pill">PNG + SVG</span>
                )}
              </Space>
            }
            extra={
              <Space size={4} wrap>
                <Tooltip title="撤销上一版本">
                  <Button
                    size="small"
                    type="text"
                    icon={<Undo2 size={13} />}
                    disabled={histIdx >= history.length - 1}
                    onClick={() => restoreHistoryItem(histIdx + 1)}
                  />
                </Tooltip>
                <Tooltip title="重做下一版本">
                  <Button
                    size="small"
                    type="text"
                    icon={<Redo2 size={13} />}
                    disabled={histIdx <= 0}
                    onClick={() => restoreHistoryItem(histIdx - 1)}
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
                        onClick: () => restoreHistoryItem(idx),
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
                  icon={<Maximize2 size={13} />}
                  disabled={!pngBlobUrl}
                  onClick={() => setFullscreenOpen(true)}
                >
                  放大
                </Button>
                <Dropdown menu={{ items: exportMenuItems }}>
                  <Button size="small" type="primary" ghost icon={<Download size={13} />}>
                    导出
                  </Button>
                </Dropdown>
              </Space>
            }
          >
            <Space direction="vertical" style={{ width: '100%' }} size={10}>
              {currentSnap.customNote && (
                <Alert type="warning" showIcon message={currentSnap.customNote} />
              )}
              {currentSnap.truncated && (
                <Alert
                  type="info"
                  showIcon
                  message="输入表格超出 100 行或 20 列上限，已自动截取前部核心数据以保障清晰排版。"
                />
              )}
              {currentSnap.renderError && (
                <Alert type="error" showIcon message="脚本渲染异常" description={currentSnap.renderError} />
              )}

              <div
                style={{
                  minHeight: 280,
                  borderRadius: 14,
                  border: '1px solid #e2e8f0',
                  background: '#ffffff',
                  padding: 12,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {assetLoading ? (
                  <Spin tip="安全拉取高清图…" />
                ) : pngBlobUrl ? (
                  <img
                    src={pngBlobUrl}
                    alt={currentSnap.title}
                    title="点击放大查看高清图"
                    onClick={() => setFullscreenOpen(true)}
                    style={{
                      maxWidth: '100%',
                      maxHeight: 520,
                      display: 'block',
                      borderRadius: 8,
                      cursor: 'zoom-in',
                    }}
                  />
                ) : (
                  <Text type="secondary">预览图片已过期或未生成，请点击「生成图表与图注」重新绘制。</Text>
                )}
              </div>

              {/* 多轮自然语言增量微调区 */}
              <div
                style={{
                  padding: '9px 11px',
                  borderRadius: 12,
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                }}
              >
                <div style={{ display: 'flex', gap: 6 }}>
                  <Input
                    size="small"
                    placeholder="不满意排版或配色？输入自然语言继续微调当前图（如：改为横向柱状图 / 加均值参考线 / 高亮最优模型）…"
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
                    AI 微调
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
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </Space>
          </Card>

          {/* 右栏：双语图注与跨模块联动 + LaTeX / TikZ / Mermaid / 可编辑重跑 Python */}
          <Card className="sa-panel" size="small" title="学术图注、结论洞察与多格式源码">
            <Space direction="vertical" style={{ width: '100%' }} size={10}>
              {/* 英文图注 */}
              <div
                style={{
                  padding: '9px 11px',
                  background: '#f0fdfa',
                  borderLeft: '3px solid #0f766e',
                  borderRadius: '0 10px 10px 0',
                  fontSize: 12.5,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text strong style={{ color: '#0f766e' }}>
                    EN Figure Caption
                  </Text>
                  <Space size={4}>
                    <Button
                      size="small"
                      type="text"
                      icon={<Copy size={12} />}
                      onClick={() => void copyText(currentSnap.captionEn, '英文图注')}
                    >
                      复制
                    </Button>
                    {onSendCaptionToTranslate && currentSnap.captionEn && (
                      <Button
                        size="small"
                        type="text"
                        icon={<Languages size={12} />}
                        onClick={() => onSendCaptionToTranslate(currentSnap.captionEn, 'en2en')}
                      >
                        送去润色
                      </Button>
                    )}
                  </Space>
                </div>
                <div style={{ lineHeight: 1.65, color: '#134e4a' }}>{currentSnap.captionEn}</div>
              </div>

              {/* 中文图注 */}
              <div
                style={{
                  padding: '9px 11px',
                  background: '#eef2ff',
                  borderLeft: '3px solid #3730a3',
                  borderRadius: '0 10px 10px 0',
                  fontSize: 12.5,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text strong style={{ color: '#3730a3' }}>
                    中文图注
                  </Text>
                  <Space size={4}>
                    <Button
                      size="small"
                      type="text"
                      icon={<Copy size={12} />}
                      onClick={() => void copyText(currentSnap.captionZh, '中文图注')}
                    >
                      复制
                    </Button>
                    {onSendCaptionToTranslate && currentSnap.captionZh && (
                      <Button
                        size="small"
                        type="text"
                        icon={<Languages size={12} />}
                        onClick={() => onSendCaptionToTranslate(currentSnap.captionZh, 'zh2en')}
                      >
                        送去英译
                      </Button>
                    )}
                  </Space>
                </div>
                <div style={{ lineHeight: 1.65, color: '#1e1b4b' }}>{currentSnap.captionZh}</div>
              </div>

              {/* 核心趋势洞察 + 一键写入论文大纲 */}
              {currentSnap.insights.length > 0 && (
                <div
                  style={{
                    padding: '8px 11px',
                    borderRadius: 10,
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <Text strong>核心数据结论</Text>
                    {onSendInsightToOutline && (
                      <Button
                        size="small"
                        type="link"
                        style={{ padding: 0, height: 'auto', fontSize: 12 }}
                        icon={<FilePenLine size={12} />}
                        onClick={() =>
                          onSendInsightToOutline(
                            `【实验结论素材：${currentSnap.title}】\n${currentSnap.insights.map((s) => `- ${s}`).join('\n')}\n图注：${currentSnap.captionZh}`,
                          )
                        }
                      >
                        带入论文大纲
                      </Button>
                    )}
                  </div>
                  <ul style={{ margin: '0 0 0 18px', padding: 0, lineHeight: 1.65 }}>
                    {currentSnap.insights.map((ins, i) => (
                      <li key={i}>{ins}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 四大出版级代码与矢量输出面板 */}
              <Tabs
                size="small"
                items={[
                  {
                    key: 'latex',
                    label: 'LaTeX 三线表',
                    children: (
                      <div>
                        <Space size={6} style={{ marginBottom: 6 }}>
                          <Button size="small" icon={<Copy size={12} />} onClick={() => void copyText(currentSnap.latexTable, 'LaTeX 三线表')}>
                            复制源码
                          </Button>
                          <Button
                            size="small"
                            icon={<Download size={12} />}
                            onClick={() => downloadTextFile(`${safeSlug}_table.tex`, currentSnap.latexTable, 'text/x-tex;charset=utf-8')}
                          >
                            下载 .tex
                          </Button>
                        </Space>
                        <pre className="sa-code-block light" style={{ maxHeight: 220 }}>
                          {currentSnap.latexTable}
                        </pre>
                      </div>
                    ),
                  },
                  {
                    key: 'tikz',
                    label: 'TikZ / PGFPlots',
                    children: (
                      <div>
                        <Space size={6} style={{ marginBottom: 6 }}>
                          <Button size="small" icon={<Copy size={12} />} onClick={() => void copyText(currentSnap.tikzCode, 'TikZ 源码')}>
                            复制 TikZ
                          </Button>
                          <Button
                            size="small"
                            icon={<Download size={12} />}
                            onClick={() => downloadTextFile(`${safeSlug}_tikz.tex`, currentSnap.tikzCode, 'text/x-tex;charset=utf-8')}
                          >
                            下载 .tex
                          </Button>
                        </Space>
                        <pre className="sa-code-block light" style={{ maxHeight: 220 }}>
                          {currentSnap.tikzCode}
                        </pre>
                      </div>
                    ),
                  },
                  {
                    key: 'mermaid',
                    label: 'Mermaid 图表',
                    children: (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <Space size={6}>
                          <Button size="small" icon={<Copy size={12} />} onClick={() => void copyText(currentSnap.mermaidCode, 'Mermaid 源码')}>
                            复制源码
                          </Button>
                        </Space>
                        {currentSnap.mermaidCode && (
                          <MermaidCanvas
                            code={currentSnap.mermaidCode}
                            themeKey={currentSnap.theme}
                            compact
                            showExport={false}
                            filenameBase={safeSlug}
                          />
                        )}
                        <pre className="sa-code-block light" style={{ maxHeight: 140 }}>
                          {currentSnap.mermaidCode}
                        </pre>
                      </div>
                    ),
                  },
                  {
                    key: 'py',
                    label: 'Python 可编辑重绘',
                    children: (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                          <Space size={6}>
                            <Button
                              size="small"
                              type="primary"
                              icon={<Play size={12} />}
                              loading={rerendering}
                              onClick={() => void runManualRender()}
                            >
                              运行重绘
                            </Button>
                            <Button size="small" icon={<Copy size={12} />} onClick={() => void copyText(pyEditor, 'Python 脚本')}>
                              复制
                            </Button>
                            <Button
                              size="small"
                              icon={<Download size={12} />}
                              onClick={() => downloadTextFile(`${safeSlug}.py`, pyEditor, 'text/x-python;charset=utf-8')}
                            >
                              下载 .py
                            </Button>
                          </Space>
                          <Text type="secondary" style={{ fontSize: 11 }}>
                            改颜色/字号/标注后点「运行重绘」实时生效
                          </Text>
                        </div>
                        <Input.TextArea
                          className="sa-code-editor"
                          rows={10}
                          value={pyEditor}
                          onChange={(e) => setPyEditor(e.target.value)}
                          spellCheck={false}
                        />
                      </div>
                    ),
                  },
                ]}
              />
            </Space>
          </Card>
        </div>
      ) : (
        <Card className="sa-panel">
          <div style={{ textAlign: 'center', padding: '32px 18px', maxWidth: 520, margin: '0 auto' }}>
            <div
              className="sa-bento-icon"
              style={{
                width: 54,
                height: 54,
                borderRadius: 18,
                background: 'linear-gradient(135deg, #ffedd5 0%, #fef3c7 100%)',
                color: '#ea580c',
                margin: '0 auto 14px',
              }}
            >
              <Radar size={24} />
            </div>
            <div style={{ fontSize: 15.5, fontWeight: 600, color: '#16181d', marginBottom: 6 }}>
              出版级科研数据图表与多格式脚本工作坊
            </div>
            <Text type="secondary" style={{ fontSize: 13, lineHeight: 1.75 }}>
              支持直接表格编辑或上传 Excel 导出的 GBK/UTF-8 CSV，自动识别 <b>± 误差棒</b>、百分号与越低越优指标（↓）；
              一键产出 7 大顶会图型（PNG + 矢量 SVG）、双语 Figure Caption、Booktabs 三线表、Overleaf 可编译 TikZ 与可手改重绘的 Python 脚本。
            </Text>
          </div>
        </Card>
      )}

      {/* 高清全屏预览弹窗（安全 Blob URL） */}
      <Modal
        open={fullscreenOpen}
        title={currentSnap?.title || '图表高清预览'}
        onCancel={() => setFullscreenOpen(false)}
        footer={null}
        width="86vw"
        centered
        styles={{ body: { maxHeight: '80vh', overflow: 'auto', textAlign: 'center', padding: 20, background: '#ffffff' } }}
      >
        {pngBlobUrl && (
          <img
            src={pngBlobUrl}
            alt={currentSnap?.title || 'chart'}
            style={{ maxWidth: '100%', height: 'auto', borderRadius: 10 }}
          />
        )}
      </Modal>
    </div>
  )
}
