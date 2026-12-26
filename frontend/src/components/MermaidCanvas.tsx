import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Modal, Space, Spin, Tooltip, message } from 'antd'
import { Crosshair, Download, ImageDown, Maximize2, ZoomIn, ZoomOut } from 'lucide-react'
import mermaid from 'mermaid'

export type AcademicThemeKey = 'neurips' | 'ieee' | 'nature' | 'cvpr'

export const ACADEMIC_THEMES: Record<
  AcademicThemeKey,
  {
    label: string
    dot: string
    vars: Record<string, string>
  }
> = {
  neurips: {
    label: 'NeurIPS 清蓝',
    dot: '#2563eb',
    vars: {
      fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif",
      fontSize: '13px',
      primaryColor: '#eff6ff',
      primaryTextColor: '#0f172a',
      primaryBorderColor: '#2563eb',
      secondaryColor: '#f0fdfa',
      secondaryTextColor: '#0f172a',
      secondaryBorderColor: '#0d9488',
      tertiaryColor: '#f8fafc',
      tertiaryTextColor: '#1e293b',
      tertiaryBorderColor: '#cbd5e1',
      lineColor: '#475569',
      clusterBkg: '#f8fafc',
      clusterBorder: '#93c5fd',
      edgeLabelBackground: '#ffffff',
      actorBkg: '#eff6ff',
      actorBorder: '#2563eb',
      actorTextColor: '#0f172a',
      signalColor: '#334155',
    },
  },
  ieee: {
    label: 'IEEE 极简灰',
    dot: '#334155',
    vars: {
      fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif",
      fontSize: '13px',
      primaryColor: '#f8fafc',
      primaryTextColor: '#0f172a',
      primaryBorderColor: '#334155',
      secondaryColor: '#f1f5f9',
      secondaryTextColor: '#0f172a',
      secondaryBorderColor: '#475569',
      tertiaryColor: '#ffffff',
      tertiaryTextColor: '#0f172a',
      tertiaryBorderColor: '#94a3b8',
      lineColor: '#334155',
      clusterBkg: '#ffffff',
      clusterBorder: '#94a3b8',
      edgeLabelBackground: '#ffffff',
      actorBkg: '#f8fafc',
      actorBorder: '#334155',
      actorTextColor: '#0f172a',
      signalColor: '#1e293b',
    },
  },
  nature: {
    label: 'Nature 青碧',
    dot: '#0d9488',
    vars: {
      fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif",
      fontSize: '13px',
      primaryColor: '#f0fdfa',
      primaryTextColor: '#0f172a',
      primaryBorderColor: '#0d9488',
      secondaryColor: '#ecfeff',
      secondaryTextColor: '#0f172a',
      secondaryBorderColor: '#0891b2',
      tertiaryColor: '#f8fafc',
      tertiaryTextColor: '#0f172a',
      tertiaryBorderColor: '#99f6e4',
      lineColor: '#334155',
      clusterBkg: '#f8fffe',
      clusterBorder: '#5eead4',
      edgeLabelBackground: '#ffffff',
      actorBkg: '#f0fdfa',
      actorBorder: '#0d9488',
      actorTextColor: '#0f172a',
      signalColor: '#0f766e',
    },
  },
  cvpr: {
    label: 'CVPR 暖琥珀',
    dot: '#d97706',
    vars: {
      fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif",
      fontSize: '13px',
      primaryColor: '#fffbeb',
      primaryTextColor: '#1c1917',
      primaryBorderColor: '#d97706',
      secondaryColor: '#fff1f2',
      secondaryTextColor: '#1c1917',
      secondaryBorderColor: '#e11d48',
      tertiaryColor: '#fafaf9',
      tertiaryTextColor: '#1c1917',
      tertiaryBorderColor: '#fcd34d',
      lineColor: '#57534e',
      clusterBkg: '#fffdf7',
      clusterBorder: '#fbbf24',
      edgeLabelBackground: '#ffffff',
      actorBkg: '#fffbeb',
      actorBorder: '#d97706',
      actorTextColor: '#1c1917',
      signalColor: '#b45309',
    },
  },
}

// 串行化 Mermaid 全局渲染队列，防止多组件并发初始化主题互相覆盖
let renderQueue: Promise<void> = Promise.resolve()
let renderCounter = 0

export async function renderMermaidSafe(code: string, themeKey: AcademicThemeKey = 'neurips'): Promise<string> {
  const clean = (code || '').trim()
  if (!clean) return ''
  let resultSvg = ''
  let caughtErr: unknown = null

  const job = renderQueue.then(async () => {
    const id = `mmd_${++renderCounter}_${Math.random().toString(36).slice(2, 7)}`
    const theme = ACADEMIC_THEMES[themeKey] || ACADEMIC_THEMES.neurips
    try {
      // 显式锁定 securityLevel='strict'、suppressErrorRendering=true、htmlLabels=false（根除僵尸DOM与foreignObject导出丢字/画布污染）
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        htmlLabels: false,
        theme: 'base',
        themeVariables: theme.vars,
        flowchart: {
          useMaxWidth: false,
          curve: 'basis',
          nodeSpacing: 46,
          rankSpacing: 52,
          padding: 14,
        },
        sequence: {
          useMaxWidth: false,
          actorMargin: 48,
        },
      })
      await mermaid.parse(clean)
      const { svg } = await mermaid.render(id, clean)
      resultSvg = svg
    } catch (err) {
      caughtErr = err
    } finally {
      // 彻底清理 Mermaid v11 失败或成功时在 document.body 遗留的临时节点
      if (typeof document !== 'undefined') {
        document.getElementById(`d${id}`)?.remove()
        document.getElementById(id)?.remove()
      }
    }
  })

  renderQueue = job.catch(() => {})
  await job
  if (caughtErr) {
    throw caughtErr
  }
  return resultSvg
}

/** 将纯矢量 SVG（htmlLabels=false 无 foreignObject）稳健转为 300DPI 白底高清 PNG 下载。 */
export async function exportSvgToWhitePng(svgMarkup: string, filename = 'architecture_diagram_300dpi.png'): Promise<void> {
  const parser = new DOMParser()
  const doc = parser.parseFromString(svgMarkup, 'image/svg+xml')
  const svgEl = doc.querySelector('svg')
  if (!svgEl) throw new Error('未检测到有效 SVG 元素')

  if (!svgEl.getAttribute('xmlns')) {
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  }

  let width = 1000
  let height = 700
  const vb = svgEl.getAttribute('viewBox')
  if (vb) {
    const parts = vb.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      width = Math.ceil(parts[2])
      height = Math.ceil(parts[3])
    }
  } else {
    const wAttr = parseFloat(svgEl.getAttribute('width') || '')
    const hAttr = parseFloat(svgEl.getAttribute('height') || '')
    if (wAttr > 0 && hAttr > 0) {
      width = Math.ceil(wAttr)
      height = Math.ceil(hAttr)
    }
  }

  svgEl.setAttribute('width', String(width))
  svgEl.setAttribute('height', String(height))
  const serialized = new XMLSerializer().serializeToString(svgEl)
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`

  const img = new Image()
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('SVG 光栅化失败，请改用「下载 SVG」'))
    img.src = dataUrl
  })

  const pad = 28
  const scale = Math.min(3, Math.max(2, Math.floor(3600 / Math.max(width, height, 1))))
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil((width + pad * 2) * scale)
  canvas.height = Math.ceil((height + pad * 2) * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 导出')

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.scale(scale, scale)
  ctx.drawImage(img, pad, pad, width, height)

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('PNG 编码失败')
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function downloadSvgFile(svgMarkup: string, filename = 'architecture_diagram.svg'): void {
  const parser = new DOMParser()
  const doc = parser.parseFromString(svgMarkup, 'image/svg+xml')
  const svgEl = doc.querySelector('svg')
  if (svgEl && !svgEl.getAttribute('xmlns')) {
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  }
  const finalSvg = svgEl ? new XMLSerializer().serializeToString(svgEl) : svgMarkup
  const blob = new Blob([finalSvg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

interface Props {
  code: string
  themeKey?: AcademicThemeKey
  height?: number | string
  compact?: boolean
  showExport?: boolean
  filenameBase?: string
  onRenderState?: (state: { rendering: boolean; error: string; svg: string }) => void
}

/**
 * 学术级交互式 Mermaid 矢量画布：
 * - 安全 strict 模式 + htmlLabels=false（导出 PPT/Word/PNG 零丢字、零 Tainted Canvas）
 * - 滚轮缩放 + 左键拖拽平移 + 一键自适应复位 + 独立 ID 全屏预览（零箭头冲突）
 */
export const MermaidCanvas: React.FC<Props> = ({
  code,
  themeKey = 'neurips',
  height = 440,
  compact = false,
  showExport = true,
  filenameBase = 'architecture_diagram',
  onRenderState,
}) => {
  const [svg, setSvg] = useState('')
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState('')
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [exportingPng, setExportingPng] = useState(false)

  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const onRenderStateRef = useRef(onRenderState)
  onRenderStateRef.current = onRenderState

  const fitReset = useCallback(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  useEffect(() => {
    const clean = (code || '').trim()
    if (!clean) {
      setSvg('')
      setError('')
      setRendering(false)
      onRenderStateRef.current?.({ rendering: false, error: '', svg: '' })
      return
    }
    let alive = true
    setRendering(true)
    setError('')
    onRenderStateRef.current?.({ rendering: true, error: '', svg: '' })

    renderMermaidSafe(clean, themeKey)
      .then((rendered) => {
        if (!alive) return
        setSvg(rendered)
        setError('')
        setRendering(false)
        setScale(1)
        setOffset({ x: 0, y: 0 })
        onRenderStateRef.current?.({ rendering: false, error: '', svg: rendered })
      })
      .catch((err) => {
        if (!alive) return
        const msg = String((err as Error)?.message || 'Mermaid 语法解析失败').trim()
        setSvg('')
        setError(msg)
        setRendering(false)
        onRenderStateRef.current?.({ rendering: false, error: msg, svg: '' })
      })

    return () => {
      alive = false
    }
  }, [code, themeKey])

  const handleWheel: React.WheelEventHandler<HTMLDivElement> = (e) => {
    if (compact) return
    e.preventDefault()
    const delta = e.deltaY < 0 ? 1.12 : 0.9
    setScale((s) => Math.max(0.35, Math.min(3.0, Number((s * delta).toFixed(3)))))
  }

  const handleMouseDown: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (compact || e.button !== 0) return
    setDragging(true)
    dragStartRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
  }

  const handleMouseMove: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (!dragging || !dragStartRef.current) return
    const dx = e.clientX - dragStartRef.current.x
    const dy = e.clientY - dragStartRef.current.y
    setOffset({ x: dragStartRef.current.ox + dx, y: dragStartRef.current.oy + dy })
  }

  const stopDrag = () => {
    setDragging(false)
    dragStartRef.current = null
  }

  const handlePngDownload = async () => {
    if (!svg) return
    setExportingPng(true)
    try {
      await exportSvgToWhitePng(svg, `${filenameBase}_300dpi.png`)
      message.success('已导出 300DPI 白底高清论文 PNG')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setExportingPng(false)
    }
  }

  const handleSvgDownload = () => {
    if (!svg) return
    downloadSvgFile(svg, `${filenameBase}.svg`)
    message.success('已导出纯矢量 SVG（兼容 PPT / Word / Illustrator）')
  }

  return (
    <>
      <div
        ref={viewportRef}
        className={`sa-mermaid-stage ${compact ? 'is-compact' : ''}`}
        style={{
          height: compact ? 'auto' : height,
          cursor: compact ? 'default' : dragging ? 'grabbing' : 'grab',
        }}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={stopDrag}
        onMouseLeave={stopDrag}
        onDoubleClick={fitReset}
      >
        {rendering ? (
          <div style={{ padding: '56px 16px', textAlign: 'center', width: '100%' }}>
            <Spin />
            <div style={{ marginTop: 10, fontSize: 12.5, color: '#64748b' }}>正在渲染高清矢量架构图…</div>
          </div>
        ) : svg ? (
          <div
            className="sa-mermaid-stage-inner"
            style={{
              transform: compact ? undefined : `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
              transformOrigin: 'center center',
            }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : error ? null : (
          <div style={{ padding: '48px 16px', color: '#94a3b8', fontSize: 12.5 }}>暂无预览</div>
        )}

        {/* 右上角浮动缩放/全屏/导出控制栏 */}
        {svg && !compact && (
          <div
            className="sa-mermaid-toolbar"
            onMouseDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <Tooltip title="放大">
              <Button
                size="small"
                type="text"
                aria-label="放大画布"
                icon={<ZoomIn size={14} />}
                onClick={() => setScale((s) => Math.min(3.0, Number((s * 1.2).toFixed(2))))}
              />
            </Tooltip>
            <span style={{ fontSize: 11, color: '#64748b', minWidth: 34, textAlign: 'center', userSelect: 'none' }}>
              {Math.round(scale * 100)}%
            </span>
            <Tooltip title="缩小">
              <Button
                size="small"
                type="text"
                aria-label="缩小画布"
                icon={<ZoomOut size={14} />}
                onClick={() => setScale((s) => Math.max(0.35, Number((s * 0.82).toFixed(2))))}
              />
            </Tooltip>
            <Tooltip title="复位居中（双击画布亦可）">
              <Button size="small" type="text" aria-label="复位画布" icon={<Crosshair size={14} />} onClick={fitReset} />
            </Tooltip>
            <Tooltip title="沉浸全屏查看">
              <Button
                size="small"
                type="text"
                aria-label="全屏查看"
                icon={<Maximize2 size={14} />}
                onClick={() => setFullscreen(true)}
              />
            </Tooltip>
            {showExport && (
              <>
                <span style={{ width: 1, height: 14, background: '#e2e8f0', margin: '0 2px' }} />
                <Tooltip title="导出 300DPI 白底高清 PNG">
                  <Button
                    size="small"
                    type="text"
                    aria-label="导出高清PNG"
                    loading={exportingPng}
                    icon={<ImageDown size={14} />}
                    onClick={() => void handlePngDownload()}
                  />
                </Tooltip>
                <Tooltip title="导出矢量 SVG（兼容 PPT / Word / Illustrator）">
                  <Button
                    size="small"
                    type="text"
                    aria-label="导出矢量SVG"
                    icon={<Download size={14} />}
                    onClick={handleSvgDownload}
                  />
                </Tooltip>
              </>
            )}
          </div>
        )}

        {svg && !compact && (
          <div className="sa-graph-legend-float">
            <span>滚轮缩放 · 拖拽平移 · 双击复位</span>
          </div>
        )}
      </div>

      {/* 独立全屏弹窗：使用独立 MermaidCanvas 实例生成全新唯一 SVG ID，彻底杜绝双挂载箭头 marker 冲突 */}
      <Modal
        open={fullscreen}
        title="架构图高清全屏预览"
        onCancel={() => setFullscreen(false)}
        footer={
          <Space>
            <Button icon={<Download size={13} />} onClick={handleSvgDownload}>
              下载矢量 SVG
            </Button>
            <Button type="primary" icon={<ImageDown size={13} />} loading={exportingPng} onClick={() => void handlePngDownload()}>
              下载 300DPI 白底 PNG
            </Button>
          </Space>
        }
        width="90vw"
        centered
        destroyOnClose
        styles={{ body: { padding: 12 } }}
      >
        {fullscreen && (
          <MermaidCanvas code={code} themeKey={themeKey} height="72vh" showExport={false} filenameBase={filenameBase} />
        )}
      </Modal>
    </>
  )
}
