import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Card, Empty, Input, Select, Space, Spin, Tooltip, Typography, message } from 'antd'
import { CheckCircle2, Clock, CloudDownload, Search, X } from 'lucide-react'
import { api } from '../api/client'
import type { CollectionItem, Paper } from '../types'
import {
  BatchImportStickyBar,
  ExternalPaperCard,
  ImportReportAlert,
  SOURCE_LABELS,
  paperKey,
  useExternalPaperImport,
  type ExternalPaperHit,
} from './ExternalPaperCard'

const { Title, Text } = Typography

const SEARCH_SAMPLES = [
  'GraphRAG',
  '大模型 抗幻觉 检索增强',
  'Agentic RAG multi-agent',
  '2210.03629',
  'PDF layout parsing OCR',
]

interface Props {
  userId?: number
  papers: Paper[]
  activeCollection?: CollectionItem | null
  onCollectionsChanged?: () => void
  initialQuery?: string
  searchTrigger?: number
  onLibraryChanged: () => void
  onOpenReader: (paperId: number, page?: number) => void
  onOpenLibrary?: () => void
  onAskPaper?: (paperId: number) => void
}

/**
 * 学术搜索工作台（全网主动检索 arXiv / OpenAlex / Semantic Scholar / Crossref，多维二次筛选、AI 中文速览与分片一键入库）。
 * 「选题灵感」已完全解耦为独立组件 IdeaStudio.tsx。
 */
export const DiscoverView: React.FC<Props> = ({
  userId = 0,
  papers,
  activeCollection = null,
  onCollectionsChanged,
  initialQuery = '',
  searchTrigger = 0,
  onLibraryChanged,
  onOpenReader,
  onOpenLibrary,
  onAskPaper,
}) => {
  const historyStorageKey = `scholar_search_history_${userId}`
  const [searchHistory, setSearchHistory] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`scholar_search_history_${userId}`)
      const parsed = raw ? (JSON.parse(raw) as unknown) : []
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 8) : []
    } catch {
      return []
    }
  })
  const [searchQ, setSearchQ] = useState(initialQuery)
  const [lastSearchedQ, setLastSearchedQ] = useState('')
  const [translatedQ, setTranslatedQ] = useState('')
  const [queryKind, setQueryKind] = useState<'topic' | 'arxiv_id' | 'doi' | 'empty'>('empty')
  const [sourceStatus, setSourceStatus] = useState<Record<string, string>>({})
  const [searching, setSearching] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasSearched, setHasSearched] = useState(false)
  const [searchHits, setSearchHits] = useState<ExternalPaperHit[]>([])
  const [totalAvailable, setTotalAvailable] = useState(0)
  const [hasMore, setHasMore] = useState(false)

  // 二次筛选与排序
  const [onlyPdf, setOnlyPdf] = useState(false)
  const [onlyCode, setOnlyCode] = useState(false)
  const [hideInLib, setHideInLib] = useState(false)
  const [yearScope, setYearScope] = useState<'all' | '1y' | '3y' | '5y'>('all')
  const [sourceFilter, setSourceFilter] = useState<string>('all')
  const [inResultFilter, setInResultFilter] = useState('')
  const [sortBy, setSortBy] = useState<'default' | 'citations' | 'year'>('default')

  const searchSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const lastTriggerRef = useRef(0)

  const imp = useExternalPaperImport(papers, onLibraryChanged, {
    collectionId: activeCollection?.id ?? null,
    collectionName: activeCollection?.name || '',
    onCollectionChanged: onCollectionsChanged,
  })

  const saveHistory = (q: string) => {
    const clean = q.trim()
    if (!clean) return
    setSearchHistory((prev) => {
      const next = [clean, ...prev.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 8)
      try {
        localStorage.setItem(historyStorageKey, JSON.stringify(next))
      } catch {
        /* ignore */
      }
      return next
    })
  }

  const removeHistoryItem = (q: string) => {
    setSearchHistory((prev) => {
      const next = prev.filter((x) => x !== q)
      try {
        localStorage.setItem(historyStorageKey, JSON.stringify(next))
      } catch {
        /* ignore */
      }
      return next
    })
  }

  const runSearch = async (queryOverride?: string, opts?: { append?: boolean }) => {
    const q = (queryOverride ?? searchQ).trim()
    if (q.length < 2) {
      message.warning('请输入至少 2 个字符的关键词、题目、arXiv ID/链接或 DOI')
      return
    }
    const isAppend = Boolean(opts?.append)
    if (queryOverride !== undefined && !isAppend) {
      setSearchQ(queryOverride)
    }

    const reqSeq = ++searchSeqRef.current
    if (!isAppend) {
      abortRef.current?.abort()
      imp.clearSelection()
      imp.setLastImportReport(null)
      setInResultFilter('')
      setSearching(true)
    } else {
      setLoadingMore(true)
    }
    const controller = new AbortController()
    if (!isAppend) abortRef.current = controller

    const offset = isAppend ? searchHits.length : 0
    try {
      const res = await api<{
        query: string
        search_query: string
        query_kind?: 'topic' | 'arxiv_id' | 'doi' | 'empty'
        source_status?: Record<string, string>
        total: number
        total_available?: number
        has_more?: boolean
        items: ExternalPaperHit[]
      }>(`/scout/discover?q=${encodeURIComponent(q)}&limit=14&offset=${offset}`, {
        signal: controller.signal,
      })
      if (reqSeq !== searchSeqRef.current) return
      if (!isAppend && (res.items || []).length > 0) {
        saveHistory(q)
      }
      setHasSearched(true)
      setLastSearchedQ(q)
      setQueryKind(res.query_kind || 'topic')
      setSourceStatus(res.source_status || {})
      setTranslatedQ(
        res.search_query && res.search_query.toLowerCase() !== res.query.toLowerCase() ? res.search_query : '',
      )
      setTotalAvailable(res.total_available ?? res.items.length)
      setHasMore(Boolean(res.has_more))
      if (isAppend) {
        setSearchHits((prev) => {
          const seen = new Set(prev.map(paperKey))
          const added = (res.items || []).filter((it) => !seen.has(paperKey(it)))
          return [...prev, ...added]
        })
      } else {
        setSearchHits(res.items || [])
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError' || reqSeq !== searchSeqRef.current) return
      message.error((e as Error).message)
    } finally {
      if (reqSeq === searchSeqRef.current) {
        setSearching(false)
        setLoadingMore(false)
      }
    }
  }

  useEffect(() => {
    if (searchTrigger > 0 && searchTrigger !== lastTriggerRef.current && initialQuery.trim()) {
      lastTriggerRef.current = searchTrigger
      void runSearch(initialQuery)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery, searchTrigger])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const availableSources = useMemo(() => {
    const s = new Set<string>()
    for (const h of searchHits) {
      for (const src of h.sources?.length ? h.sources : [h.source]) {
        if (src) s.add(src)
      }
    }
    return Array.from(s)
  }, [searchHits])

  const visibleSearchHits = useMemo(() => {
    const curYear = new Date().getFullYear()
    const minYear =
      yearScope === '1y' ? curYear - 1 : yearScope === '3y' ? curYear - 3 : yearScope === '5y' ? curYear - 5 : 0
    const kw = inResultFilter.trim().toLowerCase()

    const list = searchHits.filter((h) => {
      if (onlyPdf && !h.has_pdf) return false
      if (onlyCode && !h.github_url) return false
      if (hideInLib && imp.resolveLibState(h).inLibrary) return false
      if (minYear > 0 && (h.year || 0) < minYear) return false
      if (sourceFilter !== 'all') {
        const srcs = h.sources?.length ? h.sources : [h.source]
        if (!srcs.includes(sourceFilter)) return false
      }
      if (kw) {
        const hay = `${h.title} ${h.authors} ${h.venue} ${h.abstract} ${h.arxiv_id}`.toLowerCase()
        if (!hay.includes(kw)) return false
      }
      return true
    })
    if (sortBy === 'citations') {
      list.sort((a, b) => (b.citations || 0) - (a.citations || 0))
    } else if (sortBy === 'year') {
      list.sort((a, b) => (b.year || 0) - (a.year || 0) || (b.citations || 0) - (a.citations || 0))
    }
    return list
  }, [searchHits, onlyPdf, onlyCode, hideInLib, yearScope, sourceFilter, inResultFilter, sortBy, imp])

  const visibleImportableKeys = useMemo(
    () =>
      visibleSearchHits
        .filter((h) => {
          const st = imp.resolveLibState(h)
          return (!st.inLibrary || st.status === 'failed') && h.has_pdf
        })
        .map(paperKey),
    [visibleSearchHits, imp],
  )

  const allVisibleSelected =
    visibleImportableKeys.length > 0 && visibleImportableKeys.every((k) => Boolean(imp.selectedMap[k]))

  const toggleSelectAllVisibleSearch = () => {
    if (!visibleImportableKeys.length) return
    if (allVisibleSelected) {
      imp.setSelectedMap((prev) => {
        const next = { ...prev }
        visibleImportableKeys.forEach((k) => delete next[k])
        return next
      })
      message.info('已取消本页全选')
      return
    }
    const next = { ...imp.selectedMap }
    let added = 0
    for (const h of visibleSearchHits) {
      const st = imp.resolveLibState(h)
      if ((!st.inLibrary || st.status === 'failed') && h.has_pdf) {
        next[paperKey(h)] = h
        added += 1
      }
    }
    imp.setSelectedMap(next)
    if (added > 0) message.success(`已勾选当前页 ${added} 篇可直下论文`)
  }

  const degradedSources = useMemo(
    () =>
      Object.entries(sourceStatus)
        .filter(([, st]) => st && st !== 'ok')
        .map(
          ([name, st]) =>
            `${SOURCE_LABELS[name] || name}(${st === 'rate_limited' ? '限流' : st === 'timeout' ? '超时' : '暂不可用'})`,
        ),
    [sourceStatus],
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
      <BatchImportStickyBar
        count={imp.selectedItems.length}
        loading={imp.batchImporting}
        onClear={imp.clearSelection}
        onImport={() => void imp.handleImportList(imp.selectedItems, true)}
      />

      <ImportReportAlert
        report={imp.lastImportReport}
        onClose={() => imp.setLastImportReport(null)}
        onOpenLibrary={onOpenLibrary}
      />

      <div className="sa-visual-hero tone-sky">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <span className="sa-pill primary">arXiv · OpenAlex · S2 · Crossref</span>
            <span className="sa-pill accent">中英转译 · arXiv/DOI 精确直达</span>
            <span className="sa-pill violet">AI 速览 · 批量入库</span>
          </div>
          <Title level={4} style={{ margin: '0 0 11px', fontSize: 18.5, color: '#0f172a', letterSpacing: -0.2 }}>
            在线查找学术论文，勾选一键导入文献库
          </Title>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Input
              size="large"
              allowClear
              placeholder="输入中英主题、标题、作者、arXiv 链接/ID 或 DOI（如 https://arxiv.org/abs/2210.03629）"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              onPressEnter={() => void runSearch()}
              style={{ flex: '1 1 260px', minWidth: 0, background: 'rgba(255,255,255,0.96)', borderRadius: 999 }}
            />
            <Button
              size="large"
              type="primary"
              icon={<Search size={16} />}
              loading={searching}
              onClick={() => void runSearch()}
            >
              全网查找
            </Button>
          </div>

          <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              快捷检索：
            </Text>
            {SEARCH_SAMPLES.map((s) => (
              <button
                key={s}
                type="button"
                className="sa-filter-btn"
                style={{ padding: '1px 10px', fontSize: 12 }}
                onClick={() => void runSearch(s)}
              >
                {s}
              </button>
            ))}
          </div>

          {searchHistory.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Text type="secondary" style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <Clock size={12} /> 最近搜索：
              </Text>
              {searchHistory.map((h) => (
                <span
                  key={h}
                  className="sa-pill"
                  style={{ fontSize: 11.5, padding: '0 6px 0 9px', gap: 4, cursor: 'pointer' }}
                >
                  <span onClick={() => void runSearch(h)}>{h.length > 26 ? `${h.slice(0, 26)}…` : h}</span>
                  <button
                    type="button"
                    aria-label={`移除历史 ${h}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      removeHistoryItem(h)
                    }}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: '#94a3b8',
                      padding: 0,
                      display: 'inline-flex',
                      cursor: 'pointer',
                    }}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {(translatedQ || queryKind === 'arxiv_id' || queryKind === 'doi') && hasSearched && (
            <div
              style={{
                marginTop: 10,
                fontSize: 12.5,
                color: '#475569',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              {queryKind === 'arxiv_id' ? (
                <span className="sa-pill accent">arXiv 精确直达：{translatedQ || lastSearchedQ}</span>
              ) : queryKind === 'doi' ? (
                <span className="sa-pill accent">DOI 精确直达：{translatedQ || lastSearchedQ}</span>
              ) : (
                <>
                  <span className="sa-pill primary">英文检索词</span>
                  <Input
                    size="small"
                    value={translatedQ}
                    onChange={(e) => setTranslatedQ(e.target.value)}
                    onPressEnter={() => void runSearch(translatedQ)}
                    style={{ flex: '1 1 220px', maxWidth: 380, fontSize: 12 }}
                  />
                  <Button size="small" onClick={() => void runSearch(translatedQ)}>
                    修改并重搜
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
        <img src="/art/spot-chat.jpg" alt="学术搜索" className="sa-visual-hero-art" />
      </div>

      {searching ? (
        <Card className="sa-panel" styles={{ body: { padding: '44px 24px', textAlign: 'center' } }}>
          <Spin size="large" />
          <div style={{ marginTop: 12, fontWeight: 600, color: '#0f172a' }}>
            正在并发检索 arXiv · OpenAlex · Semantic Scholar…
          </div>
          <Text type="secondary" style={{ fontSize: 12, marginTop: 4, display: 'block' }}>
            自动执行多源相关性融合、去重与本地库状态比对
          </Text>
        </Card>
      ) : !hasSearched ? (
        <div className="sa-guide-trio">
          {[
            {
              icon: <Search size={19} />,
              bg: 'linear-gradient(135deg, #dbeafe 0%, #cffafe 100%)',
              color: '#0284c7',
              cardBg: 'linear-gradient(145deg, #ffffff 0%, #f0f9ff 100%)',
              title: '中英检索 · 链接直达',
              desc: '输入中文自动转译为精准英文检索式，粘贴 arXiv 链接或 DOI 即可精确直达单篇论文。',
            },
            {
              icon: <CloudDownload size={19} />,
              bg: 'linear-gradient(135deg, #d1fae5 0%, #ccfbf1 100%)',
              color: '#059669',
              cardBg: 'linear-gradient(145deg, #ffffff 0%, #f0fdfa 100%)',
              title: '并发下载 · 一键入库',
              desc: '勾选论文并发抓取开放 PDF，入库后自动解析目录树、公式、表格并构建溯源检索索引。',
            },
            {
              icon: <CheckCircle2 size={19} />,
              bg: 'linear-gradient(135deg, #ede9fe 0%, #fae8ff 100%)',
              color: '#7c3aed',
              cardBg: 'linear-gradient(145deg, #ffffff 0%, #f5f3ff 100%)',
              title: '库内对照 · AI 中文速览',
              desc: '实时对照文献库标注已入库论文直跳精读；支持单篇一键 AI 中文速览与三格式引用复制。',
            },
          ].map((step) => (
            <div
              key={step.title}
              className="sa-bento-card"
              style={{ cursor: 'default', background: step.cardBg, padding: '18px 20px' }}
            >
              <span className="sa-bento-icon" style={{ background: step.bg, color: step.color }}>
                {step.icon}
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 14.5, color: '#0f172a', marginBottom: 6 }}>{step.title}</div>
                <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.65 }}>{step.desc}</div>
              </div>
            </div>
          ))}
        </div>
      ) : searchHits.length === 0 ? (
        <Card className="sa-panel" styles={{ body: { padding: '36px 24px', textAlign: 'center' } }}>
          <Empty
            description={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
                <Text strong style={{ fontSize: 14.5 }}>
                  未找到与「{lastSearchedQ}」匹配的论文
                </Text>
                <Text type="secondary" style={{ fontSize: 12.5 }}>
                  建议：① 缩短为 2~4 个核心学术词；② 改用英文缩写（如 LoRA / RAG / CoT）；③ 直接粘贴 arXiv ID 或 DOI。
                </Text>
              </div>
            }
          >
            <Space wrap style={{ marginTop: 6 }}>
              {SEARCH_SAMPLES.slice(0, 4).map((s) => (
                <Button key={s} size="small" onClick={() => void runSearch(s)}>
                  试试：{s}
                </Button>
              ))}
            </Space>
          </Empty>
        </Card>
      ) : (
        <Card className="sa-panel" size="small" styles={{ body: { padding: '14px 16px' } }}>
          {degradedSources.length > 0 && (
            <div style={{ marginBottom: 10, fontSize: 12, color: '#64748b' }}>
              提示：部分外部数据源暂忙（{degradedSources.join('、')}），当前已展示其他数据源的实时融合结果。
            </div>
          )}

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
              marginBottom: 12,
              paddingBottom: 10,
              borderBottom: '1px solid rgba(226, 232, 240, 0.85)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <Space size={8} wrap>
                <Text strong style={{ fontSize: 14, color: '#0f172a' }}>
                  检索结果（展示 {visibleSearchHits.length} / 已载入 {searchHits.length}
                  {totalAvailable > searchHits.length ? ` · 候选池 ${totalAvailable}` : ''} 篇）
                </Text>
                <button
                  type="button"
                  className={`sa-filter-btn ${onlyPdf ? 'is-active' : ''}`}
                  style={{ padding: '1px 10px', fontSize: 12 }}
                  onClick={() => setOnlyPdf((v) => !v)}
                >
                  可直下 PDF
                </button>
                <button
                  type="button"
                  className={`sa-filter-btn ${onlyCode ? 'is-active' : ''}`}
                  style={{ padding: '1px 10px', fontSize: 12 }}
                  onClick={() => setOnlyCode((v) => !v)}
                >
                  含开源代码
                </button>
                <button
                  type="button"
                  className={`sa-filter-btn ${hideInLib ? 'is-active' : ''}`}
                  style={{ padding: '1px 10px', fontSize: 12 }}
                  onClick={() => setHideInLib((v) => !v)}
                >
                  隐藏已在库
                </button>
              </Space>

              <Space size={8} wrap>
                <Tooltip
                  title={
                    visibleImportableKeys.length === 0
                      ? '当前结果均已在文献库或无直下 PDF'
                      : `勾选当前页全部 ${visibleImportableKeys.length} 篇可一键导入论文`
                  }
                >
                  <span>
                    <Button
                      size="small"
                      disabled={visibleImportableKeys.length === 0}
                      onClick={toggleSelectAllVisibleSearch}
                    >
                      {allVisibleSelected ? '取消本页全选' : `全选可导入 (${visibleImportableKeys.length})`}
                    </Button>
                  </span>
                </Tooltip>
              </Space>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <Space size={8} wrap>
                <Select
                  size="small"
                  value={yearScope}
                  onChange={setYearScope}
                  style={{ width: 104 }}
                  options={[
                    { value: 'all', label: '全部年份' },
                    { value: '1y', label: '近 1 年' },
                    { value: '3y', label: '近 3 年' },
                    { value: '5y', label: '近 5 年' },
                  ]}
                />
                <Select
                  size="small"
                  value={sourceFilter}
                  onChange={setSourceFilter}
                  style={{ width: 130 }}
                  options={[
                    { value: 'all', label: '全部数据源' },
                    ...availableSources.map((s) => ({ value: s, label: SOURCE_LABELS[s] || s })),
                  ]}
                />
                <Select
                  size="small"
                  value={sortBy}
                  onChange={setSortBy}
                  style={{ width: 122 }}
                  options={[
                    { value: 'default', label: '综合相关性' },
                    { value: 'citations', label: '按被引次数' },
                    { value: 'year', label: '按发表年份' },
                  ]}
                />
              </Space>

              <Space size={8} wrap>
                <Input
                  size="small"
                  allowClear
                  prefix={<Search size={12} style={{ color: '#94a3b8' }} />}
                  placeholder="在当前结果中过滤…"
                  value={inResultFilter}
                  onChange={(e) => setInResultFilter(e.target.value)}
                  style={{ width: 190 }}
                />
                {(onlyPdf || onlyCode || hideInLib || yearScope !== 'all' || sourceFilter !== 'all' || inResultFilter) && (
                  <Button
                    size="small"
                    type="text"
                    onClick={() => {
                      setOnlyPdf(false)
                      setOnlyCode(false)
                      setHideInLib(false)
                      setYearScope('all')
                      setSourceFilter('all')
                      setInResultFilter('')
                    }}
                  >
                    重置筛选
                  </Button>
                )}
              </Space>
            </div>
          </div>

          {visibleSearchHits.length === 0 ? (
            <Empty description="当前筛选条件下暂无匹配结果" image={Empty.PRESENTED_IMAGE_SIMPLE}>
              <Button
                size="small"
                onClick={() => {
                  setOnlyPdf(false)
                  setOnlyCode(false)
                  setHideInLib(false)
                  setYearScope('all')
                  setSourceFilter('all')
                  setInResultFilter('')
                }}
              >
                清空筛选条件
              </Button>
            </Empty>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {visibleSearchHits.map((h) => {
                const k = paperKey(h)
                return (
                  <ExternalPaperCard
                    key={k}
                    hit={h}
                    compact={false}
                    lib={imp.resolveLibState(h)}
                    checked={Boolean(imp.selectedMap[k])}
                    importing={Boolean(imp.importingKeys[k])}
                    isExpanded={Boolean(imp.expandedAbs[k])}
                    tldr={imp.tldrMap[k]}
                    showTldr={Boolean(imp.tldrMap[k] && imp.tldrOpen[k])}
                    tldrLoading={Boolean(imp.tldrLoading[k])}
                    onToggleSelect={imp.toggleSelect}
                    onToggleExpand={imp.toggleExpandAbs}
                    onToggleTldr={(hit) => void imp.handleToggleTldr(hit)}
                    onHideTldr={imp.hideTldr}
                    onImportOne={(hit) => void imp.handleImportList([hit], false)}
                    onOpenReader={onOpenReader}
                    onAskPaper={onAskPaper}
                    onOpenLibrary={onOpenLibrary}
                  />
                )
              })}
            </div>
          )}

          {hasMore && (
            <div style={{ marginTop: 14, textAlign: 'center' }}>
              <Button loading={loadingMore} onClick={() => void runSearch(lastSearchedQ, { append: true })}>
                加载更多结果（已加载 {searchHits.length} / {totalAvailable} 篇）
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
