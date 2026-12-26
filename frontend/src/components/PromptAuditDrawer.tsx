import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Card, Drawer, Empty, Select, Space, Statistic, Table, Tabs, Tooltip, Typography, message } from 'antd'
import { CheckCircle2, Copy, Download, FileSearch, RefreshCw, ShieldCheck, Wrench } from 'lucide-react'
import { api, getToken } from '../api/client'

const { Text } = Typography

interface AuditEntry {
  id: number
  timestamp: string
  caller: string
  kind: string
  model: string
  system_preview: string
  prompt_preview: string
  response_preview: string
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  latency_ms: number
  has_tools: boolean
  status: string
}

interface GuardrailPolicy {
  id: string
  name: string
  stage: string
  description: string
  enabled: boolean
}

interface GuardrailEvent {
  timestamp: string
  policy_id: string
  action: string
  detail: string
}

interface RegisteredTool {
  name: string
  agent: string
  description: string
}

interface AuditReport {
  summary: {
    total_calls: number
    total_prompt_tokens: number
    total_completion_tokens: number
    total_tokens: number
    avg_latency_ms: number
    by_model: Record<string, { calls: number; prompt: number; completion: number }>
    by_caller: Record<string, { calls: number; tokens: number }>
  }
  models_configured: Record<string, string>
  items: AuditEntry[]
  guardrails?: {
    policies: GuardrailPolicy[]
    stats: {
      total_checks: number
      blocked_inputs: number
      indirect_sanitized: number
      stripped_refs: number
      evidence_refusals: number
      pii_redacted: number
    }
    recent_events: GuardrailEvent[]
  }
  registered_tools?: RegisteredTool[]
}

interface Props {
  open: boolean
  onClose: () => void
}

const AGENT_GROUP_META: Record<string, { label: string; color: string; bg: string }> = {
  retriever: { label: 'Retriever · 混合检索专家', color: '#2563eb', bg: '#eff6ff' },
  parser: { label: 'Parser · 结构解析专家', color: '#0d9488', bg: '#f0fdfa' },
  scout: { label: 'Scout · 学术追踪专家', color: '#7c3aed', bg: '#f5f3ff' },
  graph: { label: 'Graph · 引用图谱专家', color: '#d97706', bg: '#fffbeb' },
  writer: { label: 'Writer · 写作绘图专家', color: '#db2777', bg: '#fdf2f8' },
  general: { label: 'General · 通用协同', color: '#475569', bg: '#f8fafc' },
}

const ACTION_BADGE: Record<string, { label: string; cls: string }> = {
  blocked: { label: '已拦截', cls: 'warn' },
  sanitized: { label: '已隔离', cls: 'primary' },
  stripped: { label: '已清洗', cls: 'warn' },
  refused: { label: '已拒答', cls: 'accent' },
  redacted: { label: '已脱敏', cls: 'primary' },
}

export const PromptAuditDrawer: React.FC<Props> = ({ open, onClose }) => {
  const [data, setData] = useState<AuditReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [callerFilter, setCallerFilter] = useState<string>('all')
  const [kindFilter, setKindFilter] = useState<string>('all')

  const loadAudit = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api<AuditReport>('/audit/prompts?limit=80')
      setData(res)
    } catch {
      /* ignore */
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) void loadAudit()
  }, [open, loadAudit])

  const s = data?.summary
  const g = data?.guardrails
  const tools = useMemo(() => data?.registered_tools || [], [data])

  const callerOptions = useMemo(() => {
    const set = new Set((data?.items || []).map((i) => i.caller))
    return [{ value: 'all', label: '全部角色' }, ...Array.from(set).map((c) => ({ value: c, label: c }))]
  }, [data])

  const filteredItems = useMemo(() => {
    return (data?.items || []).filter((item) => {
      if (callerFilter !== 'all' && item.caller !== callerFilter) return false
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false
      return true
    })
  }, [data, callerFilter, kindFilter])

  const groupedTools = useMemo(() => {
    const map = new Map<string, RegisteredTool[]>()
    for (const t of tools) {
      const key = t.agent || 'general'
      const list = map.get(key) || []
      list.push(t)
      map.set(key, list)
    }
    return Array.from(map.entries())
  }, [tools])

  const copyPrompt = async (txt: string) => {
    try {
      await navigator.clipboard.writeText(txt)
      message.success('已复制 Prompt 内容')
    } catch {
      message.error('复制失败，请手动复制')
    }
  }

  const handleExportJson = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const token = getToken()
      const resp = await fetch('/api/audit/export', {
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
      a.download = 'scholar_agent_prompt_audit.json'
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      message.success('已导出完整审计台账 JSON（含 Prompt / Guardrails / 工具总线）')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  const drawerW = typeof window !== 'undefined' ? Math.min(940, Math.round(window.innerWidth * 0.94)) : 940

  return (
    <Drawer
      title={
        <Space>
          <FileSearch size={16} />
          <span>Prompt 审计台账 · Guardrails 与工具总线观测</span>
        </Space>
      }
      width={drawerW}
      open={open}
      onClose={onClose}
      extra={
        <Space>
          <Button size="small" icon={<RefreshCw size={13} />} loading={loading} onClick={() => void loadAudit()}>
            刷新
          </Button>
          <Button
            size="small"
            type="primary"
            loading={exporting}
            icon={<Download size={13} />}
            onClick={() => void handleExportJson()}
          >
            导出 JSON
          </Button>
        </Space>
      }
    >
      <Tabs
        defaultActiveKey="prompts"
        items={[
          {
            key: 'prompts',
            label: (
              <Space size={5}>
                <FileSearch size={13} />
                <span>Prompt 调用台账 ({data?.items?.length || 0})</span>
              </Space>
            ),
            children: (
              <Space direction="vertical" size={14} style={{ width: '100%' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                  <Card size="small" className="sa-panel">
                    <Statistic title="累计调用" value={s?.total_calls || 0} suffix="次" valueStyle={{ fontSize: 20 }} />
                  </Card>
                  <Card size="small" className="sa-panel">
                    <Statistic title="总 Tokens" value={s?.total_tokens || 0} valueStyle={{ fontSize: 20 }} />
                  </Card>
                  <Card size="small" className="sa-panel">
                    <Statistic
                      title="输入 / 输出"
                      value={`${s?.total_prompt_tokens || 0} / ${s?.total_completion_tokens || 0}`}
                      valueStyle={{ fontSize: 16 }}
                    />
                  </Card>
                  <Card size="small" className="sa-panel">
                    <Statistic title="平均延迟" value={s?.avg_latency_ms || 0} suffix="ms" valueStyle={{ fontSize: 20 }} />
                  </Card>
                </div>

                {data?.models_configured && (
                  <Card size="small" className="sa-panel" title="异构模型分级路由（敏感密钥已脱敏）">
                    <Space wrap size={[8, 8]}>
                      {Object.entries(data.models_configured).map(([role, mName]) => {
                        const stat = s?.by_model?.[mName]
                        return (
                          <span key={role} className={`sa-pill ${stat ? 'primary' : ''}`}>
                            <span className="sa-pill-dot" style={{ background: stat ? '#0f766e' : '#d4cfc3' }} />
                            <b>{role}</b>: {mName}
                            {stat ? ` (${stat.calls}次)` : ''}
                          </span>
                        )
                      })}
                    </Space>
                  </Card>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <Space size={8}>
                    <Select size="small" value={callerFilter} onChange={setCallerFilter} style={{ width: 160 }} options={callerOptions} />
                    <Select
                      size="small"
                      value={kindFilter}
                      onChange={setKindFilter}
                      style={{ width: 130 }}
                      options={[
                        { value: 'all', label: '全部类型' },
                        { value: 'chat', label: 'chat' },
                        { value: 'stream', label: 'stream' },
                        { value: 'rerank', label: 'rerank' },
                        { value: 'embed', label: 'embed' },
                        { value: 'vision', label: 'vision' },
                      ]}
                    />
                  </Space>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    点击行首 + 号展开查看完整 System / User Prompt 与响应摘要
                  </Text>
                </div>

                <Table
                  size="small"
                  loading={loading}
                  dataSource={filteredItems}
                  rowKey="id"
                  locale={{ emptyText: <Empty description="暂无匹配调用记录" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
                  pagination={{ pageSize: 10 }}
                  expandable={{
                    expandedRowRender: (r) => (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
                        {r.system_preview && (
                          <div>
                            <Text strong>System Prompt</Text>
                            <pre className="sa-code-block light" style={{ marginTop: 4 }}>
                              {r.system_preview}
                            </pre>
                          </div>
                        )}
                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Text strong>User Prompt / 输入</Text>
                            <Tooltip title="复制输入">
                              <Button size="small" type="text" icon={<Copy size={13} />} onClick={() => void copyPrompt(r.prompt_preview)} />
                            </Tooltip>
                          </div>
                          <pre className="sa-code-block light" style={{ marginTop: 4 }}>
                            {r.prompt_preview}
                          </pre>
                        </div>
                        <div>
                          <Text strong>模型输出 / Tool Calls 摘要</Text>
                          <pre className="sa-code-block" style={{ marginTop: 4 }}>
                            {r.response_preview || '（空）'}
                          </pre>
                        </div>
                      </div>
                    ),
                  }}
                  columns={[
                    { title: '#', dataIndex: 'id', width: 52 },
                    {
                      title: '角色',
                      dataIndex: 'caller',
                      width: 130,
                      render: (v: string) => <span className="sa-pill">{v}</span>,
                    },
                    {
                      title: '类型',
                      dataIndex: 'kind',
                      width: 82,
                      render: (v: string) => (
                        <span className={`sa-pill ${v === 'rerank' ? 'accent' : v === 'vision' ? 'warn' : 'primary'}`}>
                          {v}
                        </span>
                      ),
                    },
                    { title: '模型', dataIndex: 'model', width: 148 },
                    {
                      title: 'Tokens',
                      width: 132,
                      render: (_, r) => (
                        <Text style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                          {r.total_tokens} <Text type="secondary">({r.prompt_tokens}+{r.completion_tokens})</Text>
                        </Text>
                      ),
                    },
                    {
                      title: '耗时',
                      dataIndex: 'latency_ms',
                      width: 82,
                      render: (v: number) => `${v} ms`,
                    },
                    {
                      title: '输入预览',
                      dataIndex: 'prompt_preview',
                      ellipsis: true,
                    },
                  ]}
                />
              </Space>
            ),
          },
          {
            key: 'guardrails',
            label: (
              <Space size={5}>
                <ShieldCheck size={13} />
                <span>
                  Guardrails 安全护栏
                  {g?.recent_events?.length ? ` (${g.recent_events.length})` : ''}
                </span>
              </Space>
            ),
            children: (
              <Space direction="vertical" size={14} style={{ width: '100%' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                  <Card size="small" className="sa-panel">
                    <Statistic title="安全校验次数" value={g?.stats?.total_checks || 0} suffix="次" valueStyle={{ fontSize: 20 }} />
                  </Card>
                  <Card size="small" className="sa-panel">
                    <Statistic title="注入与伦理拦截" value={g?.stats?.blocked_inputs || 0} suffix="次" valueStyle={{ fontSize: 20, color: '#d97706' }} />
                  </Card>
                  <Card size="small" className="sa-panel">
                    <Statistic title="幻觉引用清洗" value={g?.stats?.stripped_refs || 0} suffix="处" valueStyle={{ fontSize: 20, color: '#2563eb' }} />
                  </Card>
                  <Card size="small" className="sa-panel">
                    <Statistic title="无证据拒答" value={g?.stats?.evidence_refusals || 0} suffix="次" valueStyle={{ fontSize: 20, color: '#0d9488' }} />
                  </Card>
                </div>

                <Card
                  size="small"
                  className="sa-panel"
                  title="五层学术安全防护策略（输入 → 检索 → 输出全链路）"
                  extra={
                    <Text type="secondary" style={{ fontSize: 11.5 }}>
                      间接注入隔离：{g?.stats?.indirect_sanitized || 0} 次 · 密钥脱敏：{g?.stats?.pii_redacted || 0} 次
                    </Text>
                  }
                >
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 10 }}>
                    {(g?.policies || []).map((pol) => (
                      <div key={pol.id} className="sa-guard-policy-card">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                          <Space size={6}>
                            <span className="sa-pill primary" style={{ fontSize: 10.5, padding: '0 6px' }}>
                              {pol.stage}
                            </span>
                            <Text strong style={{ fontSize: 12.5 }}>
                              {pol.name}
                            </Text>
                          </Space>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, color: '#0d9488', fontWeight: 600 }}>
                            <CheckCircle2 size={12} /> 已启用
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: '#475569', lineHeight: 1.55 }}>{pol.description}</div>
                      </div>
                    ))}
                  </div>
                </Card>

                <Card size="small" className="sa-panel" title="最近 Guardrails 拦截 / 清洗审计事件">
                  <Table
                    size="small"
                    dataSource={g?.recent_events || []}
                    rowKey={(r, idx) => `${r.timestamp}-${r.policy_id}-${idx}`}
                    pagination={{ pageSize: 8 }}
                    locale={{ emptyText: <Empty description="暂无触发拦截或清洗的安全事件" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
                    columns={[
                      {
                        title: '时间',
                        dataIndex: 'timestamp',
                        width: 155,
                        render: (v: string) => v ? v.replace('T', ' ').slice(0, 19) : '-',
                      },
                      {
                        title: '策略',
                        dataIndex: 'policy_id',
                        width: 165,
                        render: (v: string) => <span className="sa-pill">{v}</span>,
                      },
                      {
                        title: '动作',
                        dataIndex: 'action',
                        width: 84,
                        render: (v: string) => {
                          const meta = ACTION_BADGE[v] || { label: v, cls: '' }
                          return <span className={`sa-pill ${meta.cls}`}>{meta.label}</span>
                        },
                      },
                      { title: '详情', dataIndex: 'detail' },
                    ]}
                  />
                </Card>
              </Space>
            ),
          },
          {
            key: 'tools',
            label: (
              <Space size={5}>
                <Wrench size={13} />
                <span>Multi-Agent 工具总线 ({tools.length})</span>
              </Space>
            ),
            children: (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                <Text type="secondary" style={{ fontSize: 12.5 }}>
                  全部工具通过 `@tool` 装饰器统一注册为 OpenAI Function Calling Schema，由中央 Task Planner 按意图路由并支持同轮并发调度。
                </Text>
                {groupedTools.length === 0 ? (
                  <Empty description="暂未读取到注册工具" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                ) : (
                  groupedTools.map(([agentKey, list]) => {
                    const meta = AGENT_GROUP_META[agentKey] || AGENT_GROUP_META.general
                    return (
                      <Card
                        key={agentKey}
                        size="small"
                        className="sa-panel"
                        title={
                          <Space size={8}>
                            <span
                              className="sa-agent-tag"
                              style={{ color: meta.color, background: meta.bg, borderColor: `${meta.color}33` }}
                            >
                              {meta.label}
                            </span>
                            <Text type="secondary" style={{ fontSize: 11.5 }}>
                              {list.length} 个工具
                            </Text>
                          </Space>
                        }
                      >
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 9 }}>
                          {list.map((tool) => (
                            <div key={tool.name} className="sa-guard-policy-card">
                              <div style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12, fontWeight: 600, color: '#0f172a', marginBottom: 4 }}>
                                {tool.name}
                              </div>
                              <div style={{ fontSize: 12, color: '#475569', lineHeight: 1.55 }}>{tool.description}</div>
                            </div>
                          ))}
                        </div>
                      </Card>
                    )
                  })
                )}
              </Space>
            ),
          },
        ]}
      />
    </Drawer>
  )
}
