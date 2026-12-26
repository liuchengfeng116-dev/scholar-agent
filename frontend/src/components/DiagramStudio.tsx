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
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  BookOpen,
  Code2,
  Copy,
  Download,
  History,
  ImageDown,
  Layers,
  Maximize2,
  Play,
  Redo2,
  Sparkles,
  Undo2,
  Wand2,
  Wrench,
} from 'lucide-react'
import { api, getToken } from '../api/client'
import type { Paper } from '../types'
import { formatPaperTitle } from '../utils/format'
import {
  ACADEMIC_THEMES,
  type AcademicThemeKey,
  MermaidCanvas,
  downloadSvgFile,
  exportSvgToWhitePng,
} from './MermaidCanvas'

const { Text } = Typography

type DiagramFormat = 'mermaid' | 'matplotlib' | 'tikz' | 'graphviz'
type DiagramType = 'flowchart' | 'sequence' | 'class' | 'state'

interface DiagramSnapshot {
  id: string
  createdAt: string
  format: DiagramFormat
  diagramType: DiagramType
  direction: 'TD' | 'LR'
  lang: 'zh' | 'en'
  theme: AcademicThemeKey
  code: string
  caption: string
  previewUrl: string
  renderError: string
  sourcePapers: Array<{ id: number; title: string; year: number | null }>
  label: string
}

interface Props {
  userId?: number
  papers: Paper[]
  incomingIdea?: string
  incomingPaperIds?: number[]
  incomingSeq?: number
  onSendCaptionToPolish?: (caption: string, lang: 'zh' | 'en', paperIds?: number[]) => void
}

const DIAGRAM_TEMPLATES: Array<{
  name: string
  type: DiagramType
  direction: 'TD' | 'LR'
  prompt: string
}> = [
  {
    name: '多智能体抗幻觉 RAG',
    type: 'flowchart',
    direction: 'TD',
    prompt:
      '设计面向长篇学术论文的多智能体抗幻觉 RAG 系统架构：包含 PDF 多模态版面解析层（标题树/公式/表格）、混合检索层（BM25+向量+重排）、中央规划与专职智能体路由层，以及逐句原文出处核查与定位锚点输出层',
  },
  {
    name: 'Transformer 核心框架',
    type: 'flowchart',
    direction: 'LR',
    prompt:
      '绘制经典 Transformer 编码器-解码器论文架构图：包含输入嵌入与位置编码、多头自注意力（MHA）、残差连接与层归一化（Add & Norm）、前馈网络（FFN）、掩码自注意力与交叉注意力、线性投影与 Softmax 输出',
  },
  {
    name: '智能体交互时序图',
    type: 'sequence',
    direction: 'TD',
    prompt:
      '绘制科研智能体问答交互时序图：用户提问 -> 规划器拆解子任务 -> 检索智能体查询向量库 -> 图谱智能体补充引文脉络 -> 核查器校验每条证据页码 -> 流式返回带锚点回答',
  },
  {
    name: '实验训练推理 Pipeline',
    type: 'flowchart',
    direction: 'LR',
    prompt:
      '绘制大模型高效微调与评测实验流程：原始语料清洗与去重 -> 指令对构造 -> LoRA 低秩适配微调 -> 多基准自动评测（准确性/幻觉率/推理延迟） -> 消融实验与可视化分析',
  },
]

const QUICK_REFINES = [
  '改为横向（LR）从左到右排版',
  '翻译为英文顶会学术术语',
  '精简节点文字，增强层级对称感',
  '补充一条从结果核查回到检索的反馈迭代环',
]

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

export const DiagramStudio: React.FC<Props> = ({
  userId = 0,
  papers,
  incomingIdea = '',
  incomingPaperIds,
  incomingSeq = 0,
  onSendCaptionToPolish,
}) => {
  const readyPapers = useMemo(() => papers.filter((p) => p.status === 'ready'), [papers])
  const storageKey = `scholar_diagram_studio_v1_${userId}`

  const [idea, setIdea] = useState('')
  const [selectedPids, setSelectedPids] = useState<number[]>([])
  const [fmt, setFmt] = useState<DiagramFormat>('mermaid')
  const [diagType, setDiagType] = useState<DiagramType>('flowchart')
  const [direction, setDirection] = useState<'TD' | 'LR'>('TD')
  const [lang, setLang] = useState<'zh' | 'en'>('zh')
  const [theme, setTheme] = useState<AcademicThemeKey>('neurips')

  const [history, setHistory] = useState<DiagramSnapshot[]>(() => {
    try {
      const raw = localStorage.getItem(`scholar_diagram_studio_v1_${userId}`)
      const parsed = raw ? (JSON.parse(raw) as unknown) : []
      return Array.isArray(parsed) ? (parsed as DiagramSnapshot[]).slice(0, 12) : []
    } catch {
      return []
    }
  })
  const [histIdx, setHistIdx] = useState<number>(() => (history.length > 0 ? 0 : -1))

  const currentSnap = histIdx >= 0 ? history[histIdx] || null : null

  // 可编辑源码区状态 + Mermaid 防抖实时预览
  const [editorCode, setEditorCode] = useState<string>(currentSnap?.code || '')
  const [debouncedCode, setDebouncedCode] = useState<string>(currentSnap?.code || '')
  const [showEditor, setShowEditor] = useState<boolean>(true)
  const [mermaidError, setMermaidError] = useState('')
  const [mermaidSvg, setMermaidSvg] = useState('')

  // 多轮增量微调
  const [refineText, setRefineText] = useState('')
  const [generating, setGenerating] = useState(false)
  const [refining, setRefining] = useState(false)
  const [fixing, setFixing] = useState(false)
  const [rerendering, setRerendering] = useState(false)
  const [exportingPng, setExportingPng] = useState(false)

  // 安全认证加载 Matplotlib / Graphviz 图像 Blob（彻底杜绝 URL ?token= 泄露）
  const [assetBlobUrl, setAssetBlobUrl] = useState('')
  const [assetLoading, setAssetLoading] = useState(false)
  const [imgFullscreen, setImgFullscreen] = useState(false)

  const abortRef = useRef<AbortController | null>(null)
  const lastIncomingSeqRef = useRef(0)

  // 持久化历史版本至 localStorage（每用户隔离，最多保留 12 份）
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(history.slice(0, 12)))
    } catch {
      /* ignore */
    }
  }, [history, storageKey])

  // 当切换历史快照时同步编辑器源码与格式参数
  useEffect(() => {
    if (!currentSnap) return
    setEditorCode(currentSnap.code)
    setDebouncedCode(currentSnap.code)
    setFmt(currentSnap.format)
    setTheme(currentSnap.theme || 'neurips')
    setMermaidError('')
  }, [currentSnap?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // 420ms 防抖将手改源码同步到 Mermaid 实时画布
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedCode(editorCode)
    }, 420)
    return () => window.clearTimeout(t)
  }, [editorCode])

  // 接收来自「论文大纲」或「文献库」的一键跳转绘图请求
  useEffect(() => {
    if (!incomingSeq || incomingSeq === lastIncomingSeqRef.current) return
    lastIncomingSeqRef.current = incomingSeq
    if (incomingIdea.trim()) setIdea(incomingIdea.trim())
    if (incomingPaperIds && incomingPaperIds.length) setSelectedPids(incomingPaperIds.slice(0, 3))
  }, [incomingSeq, incomingIdea, incomingPaperIds])

  // 安全认证拉取 Matplotlib / Graphviz 预览图像（Header Bearer Token + Blob URL）
  useEffect(() => {
    const url = currentSnap?.previewUrl || ''
    if (!url) {
      setAssetBlobUrl('')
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
        if (!resp.ok) throw new Error(`预览资源加载失败 (HTTP ${resp.status})`)
        return resp.blob()
      })
      .then((blob) => {
        if (!alive) return
        createdUrl = URL.createObjectURL(blob)
        setAssetBlobUrl(createdUrl)
        setAssetLoading(false)
      })
      .catch(() => {
        if (alive) {
          setAssetBlobUrl('')
          setAssetLoading(false)
        }
      })

    return () => {
      alive = false
      if (createdUrl) URL.revokeObjectURL(createdUrl)
    }
  }, [currentSnap?.previewUrl])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const pushSnapshot = (snap: DiagramSnapshot) => {
    setHistory((prev) => {
      const sliced = histIdx > 0 ? prev.slice(histIdx) : prev
      return [snap, ...sliced].slice(0, 12)
    })
    setHistIdx(0)
  }

  const updateCurrentSnap = (patch: Partial<DiagramSnapshot>) => {
    setHistory((prev) =>
      prev.map((item, idx) => (idx === histIdx ? { ...item, ...patch } : item)),
    )
  }

  const handleGenerate = async (overrideFmt?: DiagramFormat) => {
    const effFmt = overrideFmt ?? fmt
    const cleanIdea = idea.trim()
    if (cleanIdea.length < 2 && selectedPids.length === 0) {
      message.warning('请先输入架构描述，或选择至少 1 篇库内论文')
      return
    }
    const finalIdea =
      cleanIdea ||
      '根据选中论文的核心方法与模型章节，绘制结构清晰、忠实于原文的论文方法架构图'

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setGenerating(true)
    setMermaidError('')
    try {
      const res = await api<{
        format: DiagramFormat
        diagram_type: DiagramType
        direction: 'TD' | 'LR'
        lang: 'zh' | 'en'
        style_preset: AcademicThemeKey
        code: string
        caption: string
        preview_url: string
        render_error: string
        source_papers?: Array<{ id: number; title: string; year: number | null }>
      }>('/copilot/diagram', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({
          idea: finalIdea,
          format: effFmt,
          paper_ids: selectedPids,
          diagram_type: diagType,
          direction,
          lang,
          style_preset: theme,
        }),
      })
      const snap: DiagramSnapshot = {
        id: `d_${Date.now().toString(36)}`,
        createdAt: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
        format: res.format,
        diagramType: res.diagram_type || diagType,
        direction: res.direction || direction,
        lang: res.lang || lang,
        theme,
        code: res.code,
        caption: res.caption || '',
        previewUrl: res.preview_url || '',
        renderError: res.render_error || '',
        sourcePapers: res.source_papers || [],
        label: `${res.format.toUpperCase()} · ${(res.caption || finalIdea).slice(0, 18)}`,
      }
      pushSnapshot(snap)
      setEditorCode(res.code)
      setDebouncedCode(res.code)
      if (res.render_error) {
        message.warning('源码已生成，但渲染出现提示，可点击「AI 自动修复」')
      } else {
        message.success('架构拓扑图生成完成')
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      message.error((e as Error).message)
    } finally {
      setGenerating(false)
    }
  }

  const handleRefine = async (customInstr?: string) => {
    const instr = (customInstr ?? refineText).trim()
    if (!currentSnap || !editorCode.trim()) return
    if (instr.length < 2) {
      message.warning('请输入具体的微调要求（如：改成横向布局、合并两个模块）')
      return
    }
    setRefining(true)
    try {
      const res = await api<{
        format: DiagramFormat
        code: string
        caption: string
        preview_url: string
        render_error: string
      }>('/copilot/diagram/refine', {
        method: 'POST',
        body: JSON.stringify({
          current_code: editorCode,
          instruction: instr,
          format: currentSnap.format,
          direction,
          lang,
          style_preset: theme,
        }),
      })
      const snap: DiagramSnapshot = {
        ...currentSnap,
        id: `d_${Date.now().toString(36)}`,
        createdAt: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
        code: res.code,
        caption: res.caption || currentSnap.caption,
        previewUrl: res.preview_url || '',
        renderError: res.render_error || '',
        label: `微调 · ${instr.slice(0, 16)}`,
      }
      pushSnapshot(snap)
      setEditorCode(res.code)
      setDebouncedCode(res.code)
      if (!customInstr) setRefineText('')
      message.success('已按您的要求完成增量微调')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setRefining(false)
    }
  }

  const handleAutoFix = async () => {
    if (!currentSnap || !editorCode.trim()) return
    const errMsg = currentSnap.format === 'mermaid' ? mermaidError : currentSnap.renderError
    setFixing(true)
    try {
      const res = await api<{
        format: DiagramFormat
        code: string
        preview_url: string
        render_error: string
      }>('/copilot/diagram/fix', {
        method: 'POST',
        body: JSON.stringify({
          code: editorCode,
          error_msg: errMsg || '语法解析失败',
          format: currentSnap.format,
        }),
      })
      const snap: DiagramSnapshot = {
        ...currentSnap,
        id: `d_${Date.now().toString(36)}`,
        createdAt: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
        code: res.code,
        previewUrl: res.preview_url || '',
        renderError: res.render_error || '',
        label: `AI修复 · ${currentSnap.format.toUpperCase()}`,
      }
      pushSnapshot(snap)
      setEditorCode(res.code)
      setDebouncedCode(res.code)
      setMermaidError('')
      message.success('AI 已自动修复绘图语法')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setFixing(false)
    }
  }

  const handleRerenderBackend = async () => {
    if (!currentSnap || (currentSnap.format !== 'matplotlib' && currentSnap.format !== 'graphviz')) return
    setRerendering(true)
    try {
      const res = await api<{
        format: DiagramFormat
        code: string
        preview_url: string
        render_error: string
      }>('/copilot/diagram/render', {
        method: 'POST',
        body: JSON.stringify({ code: editorCode, format: currentSnap.format }),
      })
      updateCurrentSnap({
        code: res.code,
        previewUrl: res.preview_url || '',
        renderError: res.render_error || '',
      })
      if (res.render_error) {
        message.warning(res.render_error)
      } else {
        message.success('已按修改后的源码重新渲染')
      }
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setRerendering(false)
    }
  }

  const handleDownloadSource = () => {
    if (!currentSnap || !editorCode.trim()) return
    const extMap: Record<DiagramFormat, string> = {
      mermaid: 'mmd',
      matplotlib: 'py',
      tikz: 'tex',
      graphviz: 'dot',
    }
    downloadTextFile(`scholar_architecture.${extMap[currentSnap.format]}`, editorCode)
    message.success(`已导出 .${extMap[currentSnap.format]} 源文件`)
  }

  const handleDownloadAssetBlob = () => {
    if (!assetBlobUrl || !currentSnap) return
    const ext = currentSnap.format === 'graphviz' ? 'svg' : 'png'
    const a = document.createElement('a')
    a.href = assetBlobUrl
    a.download = `scholar_architecture.${ext}`
    document.body.appendChild(a)
    a.click()
    a.remove()
    message.success(`已导出高清 ${ext.toUpperCase()} 图像`)
  }

  const activeFormat = currentSnap?.format || fmt
  const hasAnyError =
    (activeFormat === 'mermaid' && Boolean(mermaidError)) ||
    (activeFormat !== 'mermaid' && Boolean(currentSnap?.renderError))

  const canUndo = histIdx >= 0 && histIdx < history.length - 1
  const canRedo = histIdx > 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* 1. 顶层配置与文献绑定面板 */}
      <Card className="sa-panel" size="small" styles={{ body: { padding: '11px 14px' } }}>
        <Space direction="vertical" style={{ width: '100%' }} size={9}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <Input.TextArea
              style={{ flex: '1 1 380px', minWidth: 260 }}
              autoSize={{ minRows: 2, maxRows: 4 }}
              placeholder="描述您要绘制的系统架构、模型数据流或实验流程；也可以直接右侧关联 1~3 篇库内论文自动提取方法章节绘图…"
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              onPressEnter={(e) => {
                if (e.ctrlKey || e.metaKey) {
                  e.preventDefault()
                  void handleGenerate()
                }
              }}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '0 1 280px', minWidth: 220 }}>
              <Select
                size="small"
                mode="multiple"
                allowClear
                showSearch
                maxCount={3}
                optionFilterProp="label"
                maxTagCount="responsive"
                prefix={<BookOpen size={12} />}
                placeholder="关联库内论文（可选，最多 3 篇）"
                value={selectedPids}
                onChange={setSelectedPids}
                options={readyPapers.map((p) => ({
                  value: p.id,
                  label: `${formatPaperTitle(p.title || p.filename)}${p.year ? ` (${p.year})` : ''}`,
                }))}
              />
              <Button
                type="primary"
                icon={<Wand2 size={14} />}
                loading={generating}
                onClick={() => void handleGenerate()}
                block
              >
                {currentSnap ? '重新生成架构图' : '生成论文级架构图'}
              </Button>
            </div>
          </div>

          {/* 快捷学术模板 + 图引擎 / 图型 / 方向 / 语言 / 顶会配色一排排布 */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <Space size={5} wrap>
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                学术模板：
              </Text>
              {DIAGRAM_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.name}
                  type="button"
                  className="sa-filter-btn"
                  style={{ fontSize: 11.5, padding: '2px 9px' }}
                  onClick={() => {
                    setIdea(tpl.prompt)
                    setDiagType(tpl.type)
                    setDirection(tpl.direction)
                  }}
                >
                  {tpl.name}
                </button>
              ))}
            </Space>

            <Space size={6} wrap>
              <Segmented
                size="small"
                value={fmt}
                onChange={(v) => setFmt(v as DiagramFormat)}
                options={[
                  { value: 'mermaid', label: 'Mermaid 矢量' },
                  { value: 'matplotlib', label: 'Matplotlib 图' },
                  { value: 'tikz', label: 'LaTeX TikZ' },
                  { value: 'graphviz', label: 'Graphviz' },
                ]}
              />
              {fmt === 'mermaid' && (
                <>
                  <Select
                    size="small"
                    aria-label="选择图表类型"
                    value={diagType}
                    onChange={(v) => setDiagType(v as DiagramType)}
                    style={{ width: 98 }}
                    options={[
                      { value: 'flowchart', label: '系统框架' },
                      { value: 'sequence', label: '交互时序' },
                      { value: 'class', label: '组件结构' },
                      { value: 'state', label: '状态流转' },
                    ]}
                  />
                  {diagType === 'flowchart' && (
                    <Segmented
                      size="small"
                      value={direction}
                      onChange={(v) => setDirection(v as 'TD' | 'LR')}
                      options={[
                        { value: 'TD', label: '竖版' },
                        { value: 'LR', label: '横版' },
                      ]}
                    />
                  )}
                </>
              )}
              <Segmented
                size="small"
                value={lang}
                onChange={(v) => setLang(v as 'zh' | 'en')}
                options={[
                  { value: 'zh', label: '中文' },
                  { value: 'en', label: 'English' },
                ]}
              />
            </Space>
          </div>
        </Space>
      </Card>

      {/* 2. 主工作区：画布 + 可编辑源码（首次生成时显示优雅加载态） */}
      {generating && !currentSnap ? (
        <Card className="sa-panel" styles={{ body: { padding: '56px 24px', textAlign: 'center' } }}>
          <Spin size="large" />
          <div style={{ marginTop: 14, fontWeight: 600, color: '#16181d' }}>
            {selectedPids.length > 0
              ? '正在读取所选论文的方法章节 → 构建学术拓扑层级 → 生成矢量架构图…'
              : '正在规划模块分层与数据流 → 生成学术级架构拓扑图…'}
          </div>
          <Text type="secondary" style={{ fontSize: 12.5 }}>
            通常耗时 3~8 秒（Mermaid 自动执行语法防错清洗；Matplotlib 启用安全沙箱自修）
          </Text>
        </Card>
      ) : currentSnap ? (
        <>
          <div className={showEditor ? 'sa-diagram-studio-grid' : undefined}>
            {/* 左侧：可实时编辑源码区（支持折叠释放 100% 画布） */}
            {showEditor && (
              <Card
                className="sa-panel"
                size="small"
                styles={{ body: { padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 } }}
                title={
                  <Space size={6}>
                    <Code2 size={14} style={{ color: '#2563eb' }} />
                    <span>{currentSnap.format.toUpperCase()} 实时源码</span>
                    <Text type="secondary" style={{ fontSize: 11.5, fontWeight: 400 }}>
                      {currentSnap.format === 'mermaid' ? '修改即预览' : '改完可重跑'}
                    </Text>
                  </Space>
                }
                extra={
                  <Space size={4}>
                    {(currentSnap.format === 'matplotlib' || currentSnap.format === 'graphviz') && (
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        icon={<Play size={12} />}
                        loading={rerendering}
                        onClick={() => void handleRerenderBackend()}
                      >
                        运行渲染
                      </Button>
                    )}
                    <Tooltip title="复制完整源码">
                      <Button
                        size="small"
                        icon={<Copy size={12} />}
                        onClick={() => {
                          void navigator.clipboard.writeText(editorCode)
                          message.success('已复制完整源码')
                        }}
                      >
                        复制
                      </Button>
                    </Tooltip>
                    <Tooltip title="下载源文件">
                      <Button size="small" icon={<Download size={12} />} onClick={handleDownloadSource} />
                    </Tooltip>
                  </Space>
                }
              >
                <Input.TextArea
                  className="sa-code-editor"
                  value={editorCode}
                  onChange={(e) => setEditorCode(e.target.value)}
                  spellCheck={false}
                  rows={18}
                  style={{ fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace", fontSize: 12 }}
                />

                {/* 关联论文出处 & 图注 */}
                {(currentSnap.sourcePapers.length > 0 || currentSnap.caption) && (
                  <div
                    style={{
                      padding: '7px 10px',
                      borderRadius: 10,
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      fontSize: 12,
                      color: '#475569',
                    }}
                  >
                    {currentSnap.sourcePapers.length > 0 && (
                      <div style={{ marginBottom: currentSnap.caption ? 4 : 0, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                        <span style={{ color: '#64748b' }}>方法依据：</span>
                        {currentSnap.sourcePapers.map((sp) => (
                          <span key={sp.id} className="sa-pill primary" style={{ fontSize: 11 }}>
                            {sp.title.slice(0, 32)}
                            {sp.title.length > 32 ? '…' : ''} ({sp.year || '?'})
                          </span>
                        ))}
                      </div>
                    )}
                    {currentSnap.caption && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                        <div>
                          <b>图注：</b>
                          {currentSnap.caption}
                        </div>
                        {onSendCaptionToPolish && (
                          <Button
                            size="small"
                            type="link"
                            style={{ padding: 0, height: 'auto', fontSize: 11.5, flexShrink: 0 }}
                            onClick={() =>
                              onSendCaptionToPolish(
                                currentSnap.caption,
                                currentSnap.lang,
                                currentSnap.sourcePapers.map((p) => p.id),
                              )
                            }
                          >
                            润色图注
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </Card>
            )}

            {/* 右侧：高清交互预览画布 */}
            <Card
              className="sa-panel"
              size="small"
              styles={{ body: { padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 } }}
              title={
                <Space size={6} wrap>
                  <span style={{ fontWeight: 600 }}>高清预览</span>
                  {currentSnap.format === 'mermaid' && (
                    <Space size={4} wrap>
                      {(Object.keys(ACADEMIC_THEMES) as AcademicThemeKey[]).map((tk) => (
                        <button
                          key={tk}
                          type="button"
                          className={`sa-filter-btn ${theme === tk ? 'is-active' : ''}`}
                          style={{ padding: '1px 7px', fontSize: 11 }}
                          onClick={() => {
                            setTheme(tk)
                            updateCurrentSnap({ theme: tk })
                          }}
                        >
                          <span className="sa-pill-dot" style={{ background: ACADEMIC_THEMES[tk].dot }} />
                          {ACADEMIC_THEMES[tk].label}
                        </button>
                      ))}
                    </Space>
                  )}
                </Space>
              }
              extra={
                <Space size={4} wrap>
                  <Tooltip title="撤销到上一版">
                    <Button
                      size="small"
                      disabled={!canUndo}
                      aria-label="撤销"
                      icon={<Undo2 size={13} />}
                      onClick={() => canUndo && setHistIdx((i) => i + 1)}
                    />
                  </Tooltip>
                  <Tooltip title="重做到下一版">
                    <Button
                      size="small"
                      disabled={!canRedo}
                      aria-label="重做"
                      icon={<Redo2 size={13} />}
                      onClick={() => canRedo && setHistIdx((i) => i - 1)}
                    />
                  </Tooltip>
                  {history.length > 1 && (
                    <Dropdown
                      trigger={['click']}
                      menu={{
                        items: history.map((h, idx) => ({
                          key: h.id,
                          label: `${idx === histIdx ? '● ' : ''}${h.createdAt} · ${h.label}`,
                          onClick: () => setHistIdx(idx),
                        })),
                      }}
                    >
                      <Button size="small" icon={<History size={13} />}>
                        历史 ({history.length})
                      </Button>
                    </Dropdown>
                  )}
                  <Button size="small" icon={<Code2 size={13} />} onClick={() => setShowEditor((v) => !v)}>
                    {showEditor ? '收起源码' : '编辑源码'}
                  </Button>
                  {currentSnap.format === 'mermaid' && mermaidSvg && (
                    <Dropdown
                      trigger={['click']}
                      menu={{
                        items: [
                          {
                            key: 'png',
                            icon: <ImageDown size={13} />,
                            label: '导出 300DPI 白底 PNG（推荐插入论文）',
                            onClick: () => {
                              setExportingPng(true)
                              void exportSvgToWhitePng(mermaidSvg, 'scholar_architecture_300dpi.png')
                                .then(() => message.success('已导出 300DPI 白底高清 PNG'))
                                .catch((e) => message.error((e as Error).message))
                                .finally(() => setExportingPng(false))
                            },
                          },
                          {
                            key: 'svg',
                            icon: <Download size={13} />,
                            label: '导出矢量 SVG（兼容 PPT / Word / AI）',
                            onClick: () => {
                              downloadSvgFile(mermaidSvg, 'scholar_architecture.svg')
                              message.success('已导出矢量 SVG')
                            },
                          },
                        ],
                      }}
                    >
                      <Button size="small" type="primary" ghost icon={<Download size={13} />} loading={exportingPng}>
                        导出图像
                      </Button>
                    </Dropdown>
                  )}
                  {currentSnap.format !== 'mermaid' && assetBlobUrl && (
                    <>
                      <Button size="small" icon={<Maximize2 size={13} />} onClick={() => setImgFullscreen(true)}>
                        全屏
                      </Button>
                      <Button size="small" type="primary" ghost icon={<Download size={13} />} onClick={handleDownloadAssetBlob}>
                        下载高清图
                      </Button>
                    </>
                  )}
                </Space>
              }
            >
              <Spin spinning={generating || refining || fixing || rerendering} tip="正在生成与校验架构图…">
                {hasAnyError && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 8, borderRadius: 12 }}
                    message={
                      activeFormat === 'mermaid'
                        ? 'Mermaid 语法存在报错，未能渲染预览'
                        : '绘图脚本执行出现异常'
                    }
                    description={
                      <div style={{ fontSize: 12, wordBreak: 'break-word' }}>
                        {(activeFormat === 'mermaid' ? mermaidError : currentSnap.renderError).slice(0, 260)}
                      </div>
                    }
                    action={
                      <Button
                        size="small"
                        type="primary"
                        icon={<Wrench size={12} />}
                        loading={fixing}
                        onClick={() => void handleAutoFix()}
                      >
                        AI 一键修复
                      </Button>
                    }
                  />
                )}

                {currentSnap.format === 'mermaid' ? (
                  <MermaidCanvas
                    code={debouncedCode}
                    themeKey={theme}
                    height={435}
                    filenameBase="scholar_architecture"
                    onRenderState={({ error, svg }) => {
                      setMermaidError(error)
                      setMermaidSvg(svg)
                    }}
                  />
                ) : assetLoading ? (
                  <div style={{ padding: '72px 16px', textAlign: 'center' }}>
                    <Spin />
                    <div style={{ marginTop: 10, fontSize: 12.5, color: '#64748b' }}>正在安全加载高清渲染图…</div>
                  </div>
                ) : assetBlobUrl ? (
                  <div
                    className="sa-mermaid-stage"
                    style={{ height: 435, padding: 14, cursor: 'zoom-in', overflow: 'auto' }}
                    onClick={() => setImgFullscreen(true)}
                  >
                    <img
                      src={assetBlobUrl}
                      alt={currentSnap.caption || '学术架构图'}
                      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 8 }}
                    />
                  </div>
                ) : (
                  <div
                    style={{
                      padding: '36px 20px',
                      borderRadius: 14,
                      border: '1px dashed #cbd5e1',
                      background: '#f8fafc',
                      textAlign: 'center',
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 14, color: '#0f172a', marginBottom: 6 }}>
                      {currentSnap.format === 'tikz'
                        ? 'LaTeX TikZ 矢量源码已就绪（无反斜杠损坏，支持中文 XeLaTeX 编译）'
                        : 'Graphviz DOT 源码已就绪'}
                    </div>
                    <Text type="secondary" style={{ fontSize: 12.5, display: 'block', marginBottom: 14 }}>
                      {currentSnap.format === 'tikz'
                        ? '可直接复制左侧 .tex 代码粘贴到 Overleaf 编译出出版级 PDF 矢量图；也可以一键转为 Mermaid 实时预览拓扑结构。'
                        : '可下载 .dot 文件用 Graphviz / Edotor 渲染，或一键转为 Mermaid 在当前画布实时预览与交互缩放。'}
                    </Text>
                    <Space wrap>
                      <Button
                        size="small"
                        icon={<Copy size={13} />}
                        onClick={() => {
                          void navigator.clipboard.writeText(editorCode)
                          message.success('已复制完整源码')
                        }}
                      >
                        复制源码
                      </Button>
                      <Button size="small" icon={<Download size={13} />} onClick={handleDownloadSource}>
                        下载源文件
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        icon={<Sparkles size={13} />}
                        loading={generating}
                        onClick={() => {
                          setFmt('mermaid')
                          void handleGenerate('mermaid')
                        }}
                      >
                        转为 Mermaid 实时预览
                      </Button>
                    </Space>
                  </div>
                )}
              </Spin>
            </Card>
          </div>

          {/* 3. 自然语言多轮增量微调栏（无需重头生成） */}
          <Card className="sa-panel" size="small" styles={{ body: { padding: '9px 14px' } }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Input
                  size="small"
                  style={{ flex: '1 1 320px' }}
                  prefix={<Sparkles size={13} style={{ color: '#2563eb' }} />}
                  placeholder="继续对话微调当前架构图（例如：改成横向布局、合并检索与重排模块、补充反馈闭环、改成英文顶会术语…）"
                  value={refineText}
                  onChange={(e) => setRefineText(e.target.value)}
                  onPressEnter={() => void handleRefine()}
                />
                <Button
                  size="small"
                  type="primary"
                  icon={<Sparkles size={13} />}
                  loading={refining}
                  onClick={() => void handleRefine()}
                >
                  增量微调
                </Button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5 }}>
                <Text type="secondary" style={{ fontSize: 11.5 }}>
                  快捷微调：
                </Text>
                {QUICK_REFINES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="sa-filter-btn"
                    style={{ fontSize: 11, padding: '1px 8px' }}
                    disabled={refining}
                    onClick={() => void handleRefine(q)}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </Card>
        </>
      ) : (
        <Card className="sa-panel">
          <div style={{ textAlign: 'center', padding: '38px 18px', maxWidth: 520, margin: '0 auto' }}>
            <div
              className="sa-bento-icon"
              style={{
                width: 56,
                height: 56,
                borderRadius: 18,
                background: 'linear-gradient(135deg, #f3e8ff 0%, #dbeafe 100%)',
                color: '#7c3aed',
                margin: '0 auto 14px',
              }}
            >
              <Layers size={25} />
            </div>
            <div style={{ fontSize: 15.5, fontWeight: 600, color: '#16181d', marginBottom: 6 }}>
              自然语言 & 库内论文一键生成论文级架构图
            </div>
            <Text type="secondary" style={{ fontSize: 13, lineHeight: 1.75 }}>
              支持绑定文献库论文自动提取 Method 章节绘图，内置 4 套顶会学术配色即时切换、源码实时编辑、AI 一键修错、多轮对话微调以及 300DPI 白底 PNG / 矢量 SVG / Overleaf TikZ 导出。
            </Text>
          </div>
        </Card>
      )}

      {/* Matplotlib / Graphviz 高清全屏预览弹窗 */}
      <Modal
        open={imgFullscreen}
        title={currentSnap?.caption || '架构图高清预览'}
        onCancel={() => setImgFullscreen(false)}
        footer={
          <Button type="primary" icon={<Download size={13} />} onClick={handleDownloadAssetBlob}>
            下载高清图
          </Button>
        }
        width="88vw"
        centered
        styles={{ body: { maxHeight: '78vh', overflow: 'auto', textAlign: 'center', padding: 16 } }}
      >
        {assetBlobUrl && (
          <img
            src={assetBlobUrl}
            alt="架构图高清全屏"
            style={{ maxWidth: '100%', height: 'auto', borderRadius: 10 }}
          />
        )}
      </Modal>
    </div>
  )
}
