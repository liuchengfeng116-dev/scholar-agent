import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Button, Checkbox, Dropdown, Space, Tooltip, Typography, message } from 'antd'
import {
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Code2,
  Copy,
  Languages,
  Lock,
  MessageSquareText,
  Upload,
} from 'lucide-react'
import { api } from '../api/client'
import type { Paper } from '../types'
import { formatAPA, formatBibtex, formatGBT7714, safeHttpUrl } from '../utils/citation'
import { formatPaperTitle } from '../utils/format'

const { Text } = Typography

export interface ExternalPaperHit {
  title: string
  authors: string
  author_list?: string[]
  year: number | null
  venue: string
  doi: string
  arxiv_id: string
  citations: number
  influential_citations?: number
  pdf_url: string
  has_pdf: boolean
  url?: string
  github_url?: string
  abstract: string
  source: string
  sources?: string[]
  relevance_score?: number | null
  in_library?: boolean
  library_paper_id?: number | null
  library_status?: string
}

export interface ImportResult {
  imported: Array<{ index?: number; title: string; paper: Paper; task_id: number | null }>
  already_exists: Array<{ index?: number; title: string; paper_id: number | null; status: string }>
  duplicate_pending: Array<{ index?: number; title: string; paper: Paper }>
  failed: Array<{ index?: number; title: string; reason: string }>
}

export interface AbstractQuickView {
  title_zh: string
  tldr_zh: string
  abstract_zh: string
}

export const SOURCE_LABELS: Record<string, string> = {
  arXiv: 'arXiv',
  OpenAlex: 'OpenAlex',
  SemanticScholar: 'Semantic Scholar',
  Crossref: 'Crossref',
}

export function paperKey(p: ExternalPaperHit): string {
  if (p.arxiv_id) return `ax:${p.arxiv_id.replace(/v\d+$/i, '')}`
  if (p.doi) return `doi:${p.doi.trim().toLowerCase()}`
  return `t:${(p.title || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')}`
}

export function copyText(txt: string, okMsg: string) {
  void navigator.clipboard
    .writeText(txt)
    .then(() => message.success(okMsg))
    .catch(() => message.error('剪贴板写入失败，请手动复制'))
}

export interface ResolvedLibState {
  inLibrary: boolean
  paperId: number | null
  status: string
}

/**
 * 共享外部论文勾选、自动分片批量入库（每片 <=12 篇，彻底杜绝 16 篇 422）、
 * 本地库实时状态对齐与 AI 中文速览状态管理 Hook。
 */
export function useExternalPaperImport(
  papers: Paper[],
  onLibraryChanged: () => void,
  options?: {
    collectionId?: number | null
    collectionName?: string
    onCollectionChanged?: () => void
  },
) {
  const collectionId = options?.collectionId ?? null
  const collectionName = options?.collectionName || ''
  const onCollectionChanged = options?.onCollectionChanged
  const [selectedMap, setSelectedMap] = useState<Record<string, ExternalPaperHit>>({})
  const [importingKeys, setImportingKeys] = useState<Record<string, boolean>>({})
  const [batchImporting, setBatchImporting] = useState(false)
  const [lastImportReport, setLastImportReport] = useState<ImportResult | null>(null)
  const [localImportedMap, setLocalImportedMap] = useState<Record<string, { paperId: number | null; status: string }>>(
    {},
  )

  const [expandedAbs, setExpandedAbs] = useState<Record<string, boolean>>({})
  const [tldrMap, setTldrMap] = useState<Record<string, AbstractQuickView>>({})
  const [tldrOpen, setTldrOpen] = useState<Record<string, boolean>>({})
  const [tldrLoading, setTldrLoading] = useState<Record<string, boolean>>({})

  const libIndex = useMemo(() => {
    const prio: Record<string, number> = {
      ready: 4,
      indexing: 3,
      parsing: 3,
      uploaded: 3,
      duplicate_pending: 2,
      failed: 1,
    }
    const byAx = new Map<string, Paper>()
    const byDoi = new Map<string, Paper>()
    const byTitle = new Map<string, Paper>()
    const put = (m: Map<string, Paper>, k: string, p: Paper) => {
      if (!k) return
      const cur = m.get(k)
      if (!cur || (prio[p.status] || 0) >= (prio[cur.status] || 0)) m.set(k, p)
    }
    for (const p of papers) {
      if (p.arxiv_id) put(byAx, p.arxiv_id.replace(/v\d+$/i, ''), p)
      if (p.doi) put(byDoi, p.doi.trim().toLowerCase(), p)
      const nt = (p.title || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
      if (nt.length >= 8) put(byTitle, nt, p)
    }
    return { byAx, byDoi, byTitle, idSet: new Set(papers.map((p) => p.id)) }
  }, [papers])

  // 当库内文献被删除时，清理过期的本地乐观导入缓存
  useEffect(() => {
    setLocalImportedMap((prev) => {
      const entries = Object.entries(prev)
      if (!entries.length) return prev
      const next: Record<string, { paperId: number | null; status: string }> = {}
      let changed = false
      for (const [k, v] of entries) {
        if (v.paperId && !libIndex.idSet.has(v.paperId)) {
          changed = true
          continue
        }
        next[k] = v
      }
      return changed ? next : prev
    })
  }, [libIndex])

  const resolveLibState = useCallback(
    (hit: ExternalPaperHit): ResolvedLibState => {
      const k = paperKey(hit)
      if (hit.arxiv_id) {
        const m = libIndex.byAx.get(hit.arxiv_id.replace(/v\d+$/i, ''))
        if (m) return { inLibrary: true, paperId: m.id, status: m.status }
      }
      if (hit.doi) {
        const m = libIndex.byDoi.get(hit.doi.trim().toLowerCase())
        if (m) return { inLibrary: true, paperId: m.id, status: m.status }
      }
      const nt = (hit.title || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
      if (nt.length >= 8) {
        const m = libIndex.byTitle.get(nt)
        if (m) return { inLibrary: true, paperId: m.id, status: m.status }
      }
      if (localImportedMap[k]) {
        return { inLibrary: true, paperId: localImportedMap[k].paperId, status: localImportedMap[k].status }
      }
      if (hit.in_library && (!hit.library_paper_id || libIndex.idSet.has(hit.library_paper_id))) {
        return { inLibrary: true, paperId: hit.library_paper_id ?? null, status: hit.library_status || 'ready' }
      }
      return { inLibrary: false, paperId: null, status: '' }
    },
    [libIndex, localImportedMap],
  )

  const selectedItems = useMemo(() => Object.values(selectedMap), [selectedMap])

  const toggleSelect = useCallback((hit: ExternalPaperHit, checked: boolean) => {
    const k = paperKey(hit)
    setSelectedMap((prev) => {
      const next = { ...prev }
      if (checked) next[k] = hit
      else delete next[k]
      return next
    })
  }, [])

  const clearSelection = useCallback(() => {
    setSelectedMap({})
  }, [])

  const toggleExpandAbs = useCallback((key: string) => {
    setExpandedAbs((prev) => ({ ...prev, [key]: !prev[key] }))
  }, [])

  const hideTldr = useCallback((key: string) => {
    setTldrOpen((prev) => ({ ...prev, [key]: false }))
  }, [])

  const handleToggleTldr = useCallback(
    async (hit: ExternalPaperHit) => {
      const k = paperKey(hit)
      if (tldrMap[k]) {
        setTldrOpen((prev) => ({ ...prev, [k]: !prev[k] }))
        return
      }
      if (tldrLoading[k]) return
      setTldrLoading((prev) => ({ ...prev, [k]: true }))
      try {
        const res = await api<AbstractQuickView>('/scout/translate-abstract', {
          method: 'POST',
          body: JSON.stringify({ title: hit.title, abstract: hit.abstract || '' }),
        })
        setTldrMap((prev) => ({ ...prev, [k]: res }))
        setTldrOpen((prev) => ({ ...prev, [k]: true }))
      } catch (e) {
        message.error(`中文速览生成失败：${(e as Error).message}`)
      } finally {
        setTldrLoading((prev) => ({ ...prev, [k]: false }))
      }
    },
    [tldrMap, tldrLoading],
  )

  const handleImportList = useCallback(
    async (items: ExternalPaperHit[], isBatch = false) => {
      if (!items.length) return
      const keys = items.map(paperKey)
      if (isBatch) {
        setBatchImporting(true)
      } else {
        setImportingKeys((prev) => ({ ...prev, [keys[0]]: true }))
      }
      setLastImportReport(null)

      // 自动按每批最多 12 篇分片提交，无论勾选 16 篇还是 24 篇都不会触发后端限制
      const CHUNK_SIZE = 12
      const merged: ImportResult = {
        imported: [],
        already_exists: [],
        duplicate_pending: [],
        failed: [],
      }

      try {
        for (let offset = 0; offset < items.length; offset += CHUNK_SIZE) {
          const chunk = items.slice(offset, offset + CHUNK_SIZE)
          const res = await api<ImportResult>('/scout/import-items', {
            method: 'POST',
            body: JSON.stringify({
              collection_id: collectionId ?? undefined,
              items: chunk.map((it) => ({
                title: it.title,
                authors: it.authors || '',
                year: it.year,
                venue: it.venue || '',
                doi: it.doi || '',
                arxiv_id: it.arxiv_id || '',
                pdf_url: it.pdf_url || '',
                github_url: it.github_url || '',
                abstract: it.abstract || '',
              })),
            }),
          })
          for (const imp of res.imported) {
            merged.imported.push({
              ...imp,
              index: typeof imp.index === 'number' ? offset + imp.index : undefined,
            })
          }
          for (const ex of res.already_exists) {
            merged.already_exists.push({
              ...ex,
              index: typeof ex.index === 'number' ? offset + ex.index : undefined,
            })
          }
          for (const dup of res.duplicate_pending) {
            merged.duplicate_pending.push({
              ...dup,
              index: typeof dup.index === 'number' ? offset + dup.index : undefined,
            })
          }
          for (const fail of res.failed) {
            merged.failed.push({
              ...fail,
              index: typeof fail.index === 'number' ? offset + fail.index : undefined,
            })
          }
        }

        const updates: Record<string, { paperId: number | null; status: string }> = {}
        const toUnselect = new Set<string>()
        const findHit = (idx?: number, title?: string) =>
          typeof idx === 'number' && items[idx] ? items[idx] : items.find((x) => x.title === title)

        for (const imp of merged.imported) {
          const hit = findHit(imp.index, imp.title)
          if (hit) {
            const k = paperKey(hit)
            updates[k] = { paperId: imp.paper?.id ?? null, status: imp.paper?.status || 'parsing' }
            toUnselect.add(k)
          }
        }
        for (const dup of merged.duplicate_pending) {
          const hit = findHit(dup.index, dup.title)
          if (hit) {
            const k = paperKey(hit)
            updates[k] = { paperId: dup.paper?.id ?? null, status: 'duplicate_pending' }
            toUnselect.add(k)
          }
        }
        for (const ex of merged.already_exists) {
          const hit = findHit(ex.index, ex.title)
          if (hit) {
            const k = paperKey(hit)
            updates[k] = { paperId: ex.paper_id ?? null, status: ex.status || 'ready' }
            toUnselect.add(k)
          }
        }
        for (const fail of merged.failed) {
          const hit = findHit(fail.index, fail.title)
          if (hit) toUnselect.add(paperKey(hit))
        }

        if (Object.keys(updates).length) {
          setLocalImportedMap((prev) => ({ ...prev, ...updates }))
        }
        if (toUnselect.size) {
          setSelectedMap((prev) => {
            const next = { ...prev }
            toUnselect.forEach((k) => delete next[k])
            return next
          })
        }

        if (isBatch || merged.failed.length > 0 || merged.duplicate_pending.length > 0) {
          setLastImportReport(merged)
        }

        const msgs: string[] = []
        if (merged.imported.length) {
          msgs.push(
            collectionId && collectionName
              ? `已导入 ${merged.imported.length} 篇并归入「${collectionName}」`
              : `已导入 ${merged.imported.length} 篇并启动后台解析`,
          )
        }
        if (merged.duplicate_pending.length) msgs.push(`${merged.duplicate_pending.length} 篇触发语义查重待确认`)
        if (merged.already_exists.length) {
          msgs.push(
            collectionId && collectionName
              ? `${merged.already_exists.length} 篇已在库并挂入「${collectionName}」`
              : `${merged.already_exists.length} 篇已在文献库中`,
          )
        }
        if (merged.failed.length) msgs.push(`${merged.failed.length} 篇未能下载`)

        if (merged.imported.length || merged.duplicate_pending.length || (collectionId && merged.already_exists.length)) {
          message.success(msgs.join('；'))
          onLibraryChanged()
          if (collectionId) onCollectionChanged?.()
        } else if (merged.already_exists.length && !merged.failed.length) {
          message.info(msgs.join('；'))
        } else {
          message.warning(merged.failed[0]?.reason || '未能获取到可开放下载的 PDF')
        }
      } catch (e) {
        message.error((e as Error).message)
      } finally {
        if (isBatch) {
          setBatchImporting(false)
        } else {
          setImportingKeys((prev) => {
            const next = { ...prev }
            delete next[keys[0]]
            return next
          })
        }
      }
    },
    [onLibraryChanged, collectionId, collectionName, onCollectionChanged],
  )

  return {
    libIndex,
    localImportedMap,
    selectedMap,
    setSelectedMap,
    selectedItems,
    importingKeys,
    batchImporting,
    lastImportReport,
    setLastImportReport,
    expandedAbs,
    tldrMap,
    tldrOpen,
    tldrLoading,
    resolveLibState,
    toggleSelect,
    clearSelection,
    toggleExpandAbs,
    hideTldr,
    handleToggleTldr,
    handleImportList,
  }
}

export const BatchImportStickyBar: React.FC<{
  count: number
  loading: boolean
  onClear: () => void
  onImport: () => void
}> = ({ count, loading, onClear, onImport }) => {
  if (count <= 0) return null
  return (
    <div className="sa-search-sticky-bar">
      <Space size={8} wrap>
        <span className="sa-pill primary" style={{ fontWeight: 600 }}>
          已勾选 {count} 篇论文
        </span>
        <Text type="secondary" style={{ fontSize: 12.5 }}>
          并发下载 PDF · 自动分片提交 · 语义查重与后台结构化解析
        </Text>
      </Space>
      <Space size={8}>
        <Button size="small" onClick={onClear}>
          清空选择
        </Button>
        <Button size="small" type="primary" loading={loading} icon={<CloudDownload size={13} />} onClick={onImport}>
          批量导入文献库 ({count})
        </Button>
      </Space>
    </div>
  )
}

export const ImportReportAlert: React.FC<{
  report: ImportResult | null
  onClose: () => void
  onOpenLibrary?: () => void
}> = ({ report, onClose, onOpenLibrary }) => {
  if (!report) return null
  return (
    <Alert
      type={report.failed.length > 0 && report.imported.length === 0 ? 'warning' : 'info'}
      showIcon
      closable
      onClose={onClose}
      style={{ borderRadius: 14 }}
      message={
        <Space size={10} wrap>
          <span>
            本次导入结果：成功 <b>{report.imported.length}</b> 篇
            {report.duplicate_pending.length > 0 && ` · 查重待审 ${report.duplicate_pending.length} 篇`}
            {report.already_exists.length > 0 && ` · 已在库 ${report.already_exists.length} 篇`}
            {report.failed.length > 0 && ` · 未下载 ${report.failed.length} 篇`}
          </span>
          {report.duplicate_pending.length > 0 && onOpenLibrary && (
            <Button size="small" type="primary" onClick={onOpenLibrary}>
              去文献库处理查重
            </Button>
          )}
        </Space>
      }
      description={
        report.failed.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
            {report.failed.map((f, idx) => (
              <div key={idx}>
                · <b>{formatPaperTitle(f.title)}</b>：{f.reason}
              </div>
            ))}
          </div>
        ) : undefined
      }
    />
  )
}

interface CardProps {
  hit: ExternalPaperHit
  compact?: boolean
  lib: ResolvedLibState
  checked: boolean
  importing: boolean
  isExpanded: boolean
  tldr?: AbstractQuickView
  showTldr: boolean
  tldrLoading: boolean
  onToggleSelect: (hit: ExternalPaperHit, checked: boolean) => void
  onToggleExpand: (key: string) => void
  onToggleTldr: (hit: ExternalPaperHit) => void
  onHideTldr: (key: string) => void
  onImportOne: (hit: ExternalPaperHit) => void
  onOpenReader: (paperId: number, page?: number) => void
  onAskPaper?: (paperId: number) => void
  onOpenLibrary?: () => void
}

export const ExternalPaperCard: React.FC<CardProps> = ({
  hit,
  compact = false,
  lib,
  checked,
  importing,
  isExpanded,
  tldr,
  showTldr,
  tldrLoading,
  onToggleSelect,
  onToggleExpand,
  onToggleTldr,
  onHideTldr,
  onImportOne,
  onOpenReader,
  onAskPaper,
  onOpenLibrary,
}) => {
  const k = paperKey(hit)
  const isFailedInLib = lib.inLibrary && lib.status === 'failed'
  const isSelectable = !lib.inLibrary || isFailedInLib
  const absText = (hit.abstract || '').trim()
  const isLongAbs = absText.length > (compact ? 170 : 240)
  const safeGithub = safeHttpUrl(hit.github_url)
  const safeOrigUrl = safeHttpUrl(hit.url) || safeHttpUrl(hit.pdf_url)
  const srcs = (hit.sources?.length ? hit.sources : [hit.source]).filter(Boolean)
  const relPct =
    typeof hit.relevance_score === 'number' && hit.relevance_score > 0
      ? Math.round(hit.relevance_score * 100)
      : null

  return (
    <div
      className={`sa-pebble-item sa-search-row ${checked ? 'is-selected' : ''}`}
      style={{ padding: compact ? '13px 15px' : '15px 17px' }}
    >
      <div style={{ paddingTop: 2, flexShrink: 0 }}>
        <Tooltip
          title={
            !isSelectable
              ? '已在本地文献库中'
              : !hit.has_pdf
                ? '暂无直连开放 PDF（勾选导入将自动检索同标题开放预印本）'
                : '勾选后可批量导入文献库'
          }
        >
          <Checkbox
            checked={checked}
            disabled={!isSelectable}
            onChange={(e) => onToggleSelect(hit, e.target.checked)}
          />
        </Tooltip>
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, lineHeight: 1.45 }}>
          <Text strong style={{ fontSize: compact ? 14 : 14.5, color: '#0f172a' }}>
            {formatPaperTitle(hit.title)}
          </Text>
          {relPct !== null && (
            <Tooltip title="Cross-Encoder 语义重排契合度（结合方向主题与摘要计算）">
              <span
                className={`sa-pill ${relPct >= 65 ? 'accent' : 'primary'}`}
                style={{ fontSize: 11, padding: '0 8px', fontVariantNumeric: 'tabular-nums' }}
              >
                契合 {relPct}%
              </span>
            </Tooltip>
          )}
          {hit.venue && !hit.venue.startsWith('arXiv') && (
            <span className="sa-pill primary" style={{ fontSize: 11, padding: '0 8px' }}>
              {hit.venue}
            </span>
          )}
          {hit.has_pdf ? (
            <span className="sa-pill accent" style={{ fontSize: 11, padding: '0 8px' }}>
              可直下 PDF
            </span>
          ) : (
            <Tooltip title="出版商未提供开放 PDF，可能受付费墙限制；可尝试自动检索同标题预印本，或点「原文 ↗」下载后上传至文献库">
              <span className="sa-pill" style={{ fontSize: 11, padding: '0 8px', color: '#64748b' }}>
                <Lock size={10} /> 无开放 PDF
              </span>
            </Tooltip>
          )}
          {safeGithub && (
            <a
              href={safeGithub}
              target="_blank"
              rel="noreferrer"
              className="sa-pill accent"
              style={{ fontSize: 11, padding: '0 8px', textDecoration: 'none' }}
            >
              <Code2 size={11} /> 开源代码
            </a>
          )}
        </div>

        <div className="sa-meta-line">
          <span style={{ color: '#475569', fontWeight: 500 }}>{hit.authors || '未知作者'}</span>
          {hit.year && <span style={{ fontVariantNumeric: 'tabular-nums' }}>{hit.year}</span>}
          {hit.arxiv_id && (
            <span style={{ color: '#2563eb', fontSize: 11.5, fontFamily: 'ui-monospace, Consolas, monospace' }}>
              arXiv:{hit.arxiv_id}
            </span>
          )}
          {hit.citations > 0 && (
            <Tooltip
              title={
                hit.influential_citations
                  ? `总被引 ${hit.citations} 次（含 ${hit.influential_citations} 次高影响力实质引用）`
                  : `外部学术库统计被引 ${hit.citations} 次`
              }
            >
              <span
                style={{
                  color: hit.citations >= 50 ? '#b45309' : '#64748b',
                  fontWeight: hit.citations >= 50 ? 600 : 500,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                被引 {hit.citations}
                {hit.influential_citations ? `（高影响 ${hit.influential_citations}）` : ''}
              </span>
            </Tooltip>
          )}
          {srcs.map((s) => (
            <span
              key={s}
              style={{
                fontSize: 11,
                padding: '0 6px',
                borderRadius: 6,
                background: '#f1f5f9',
                color: '#64748b',
              }}
            >
              {SOURCE_LABELS[s] || s}
            </span>
          ))}
        </div>

        {absText ? (
          <div style={{ marginTop: 7, fontSize: 12.5, color: '#475569', lineHeight: 1.65 }}>
            <span
              style={
                isExpanded
                  ? undefined
                  : {
                      display: '-webkit-box',
                      WebkitLineClamp: compact ? 2 : 3,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }
              }
            >
              {absText}
            </span>
            {isLongAbs && (
              <button
                type="button"
                onClick={() => onToggleExpand(k)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: '#2563eb',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                  padding: '2px 0 0',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                }}
              >
                {isExpanded ? (
                  <>
                    收起摘要 <ChevronUp size={13} />
                  </>
                ) : (
                  <>
                    展开摘要 <ChevronDown size={13} />
                  </>
                )}
              </button>
            )}
          </div>
        ) : (
          <div style={{ marginTop: 6, fontSize: 12, color: '#94a3b8' }}>数据源暂未收录该文摘要</div>
        )}

        {showTldr && tldr && (
          <div className="sa-tldr-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <span style={{ fontWeight: 600, color: '#1d4ed8', fontSize: 12 }}>
                AI 中文速览 · {tldr.title_zh || formatPaperTitle(hit.title)}
              </span>
              <button
                type="button"
                onClick={() => onHideTldr(k)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: '#64748b',
                  cursor: 'pointer',
                  fontSize: 11.5,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  marginLeft: 8,
                }}
              >
                收起
              </button>
            </div>
            {tldr.tldr_zh && (
              <div style={{ fontWeight: 500, color: '#0f172a', marginBottom: tldr.abstract_zh ? 5 : 0 }}>
                核心要点：{tldr.tldr_zh}
              </div>
            )}
            {tldr.abstract_zh && <div style={{ color: '#475569' }}>{tldr.abstract_zh}</div>}
          </div>
        )}

        <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <button
            type="button"
            className="sa-row-btn"
            style={{ height: 24, fontSize: 11.5, padding: '0 9px' }}
            disabled={tldrLoading}
            onClick={() => onToggleTldr(hit)}
          >
            <Languages size={12} />
            <span>{tldrLoading ? '速览生成中…' : showTldr ? '隐藏中文速览' : 'AI 中文速览'}</span>
          </button>

          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                {
                  key: 'bib',
                  icon: <Copy size={12} />,
                  label: '复制 BibTeX',
                  onClick: () => copyText(formatBibtex(hit), '已复制 BibTeX 引用'),
                },
                {
                  key: 'gbt',
                  icon: <Copy size={12} />,
                  label: '复制 GB/T 7714',
                  onClick: () => copyText(formatGBT7714(hit), '已复制 GB/T 7714 国标引用'),
                },
                {
                  key: 'apa',
                  icon: <Copy size={12} />,
                  label: '复制 APA',
                  onClick: () => copyText(formatAPA(hit), '已复制 APA 引用'),
                },
              ],
            }}
          >
            <button type="button" className="sa-row-btn" style={{ height: 24, fontSize: 11.5, padding: '0 9px' }}>
              <Copy size={12} />
              <span>引用</span>
            </button>
          </Dropdown>

          {safeOrigUrl && (
            <a
              href={safeOrigUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                fontSize: 12,
                color: '#64748b',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                textDecoration: 'none',
              }}
            >
              原文 <ArrowUpRight size={11} />
            </a>
          )}
          {!hit.has_pdf && onOpenLibrary && (
            <button
              type="button"
              onClick={onOpenLibrary}
              style={{
                border: 'none',
                background: 'transparent',
                color: '#2563eb',
                fontSize: 11.5,
                cursor: 'pointer',
                padding: 0,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
              }}
            >
              <Upload size={11} /> 手动上传 PDF
            </button>
          )}
        </div>
      </div>

      <div className="sa-search-row-actions">
        {lib.inLibrary && !isFailedInLib ? (
          <>
            {lib.status === 'duplicate_pending' ? (
              <Button size="small" danger onClick={() => onOpenLibrary?.()}>
                查重待确认 →
              </Button>
            ) : (
              <span className="sa-pill accent" style={{ fontWeight: 600 }}>
                <CheckCircle2 size={12} /> {lib.status === 'ready' ? '已在文献库' : '后台解析中…'}
              </span>
            )}
            {lib.paperId && lib.status === 'ready' && (
              <Space size={4}>
                <Button
                  size="small"
                  type="primary"
                  ghost
                  icon={<BookOpen size={13} />}
                  onClick={() => onOpenReader(lib.paperId!, 1)}
                >
                  立即精读
                </Button>
                {onAskPaper && (
                  <Button size="small" icon={<MessageSquareText size={13} />} onClick={() => onAskPaper(lib.paperId!)}>
                    提问
                  </Button>
                )}
              </Space>
            )}
          </>
        ) : (
          <>
            {isFailedInLib && (
              <span className="sa-pill warn" style={{ fontSize: 11 }}>
                上次解析失败
              </span>
            )}
            <Button
              size="small"
              type={hit.has_pdf ? 'primary' : 'default'}
              ghost={hit.has_pdf}
              loading={importing}
              icon={<CloudDownload size={13} />}
              onClick={() => onImportOne(hit)}
            >
              {isFailedInLib ? '重新导入' : hit.has_pdf ? '一键导入' : '查找预印本导入'}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
