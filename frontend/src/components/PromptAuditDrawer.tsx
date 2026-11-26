import React, { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Card, Drawer, Space, Statistic, Table, Tag, Typography } from 'antd'
import { AuditOutlined, DownloadOutlined, ReloadOutlined } from '@ant-design/icons'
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
}

interface Props {
  open: boolean
  onClose: () => void
}

export const PromptAuditDrawer: React.FC<Props> = ({ open, onClose }) => {
  const [data, setData] = useState<AuditReport | null>(null)
  const [loading, setLoading] = useState(false)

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

  return (
    <Drawer
      title={
        <Space>
          <AuditOutlined />
          <span>Prompt 审计记录与异构大模型路由观测台</span>
        </Space>
      }
      width={940}
      open={open}
      onClose={onClose}
      extra={
        <Space>
          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void loadAudit()}>
            刷新台账
          </Button>
          <Button
            size="small"
            type="primary"
            icon={<DownloadOutlined />}
            href={`/api/audit/export?token=${encodeURIComponent(getToken())}`}
            target="_blank"
          >
            导出审计 JSON
          </Button>
        </Space>
      }
    >
      <Space direction="vertical" size={14} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          message="全链路白盒可审计架构（敏感密钥已自动脱敏）"
          description="系统对 Planner 规划、Orchestrator 工具调度、gte-rerank-v2 语义重排、Critic 逐句核查、VLM 公式/扫描识别与写作润色的每一次调用均自动记录角色归属、Prompt 摘要、Token 开销与响应延迟。"
        />

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
          <Card size="small">
            <Statistic title="累计模型调用" value={s?.total_calls || 0} suffix="次" />
          </Card>
          <Card size="small">
            <Statistic title="总消耗 Tokens" value={s?.total_tokens || 0} />
          </Card>
          <Card size="small">
            <Statistic title="输入 / 输出 Tokens" value={`${s?.total_prompt_tokens || 0} / ${s?.total_completion_tokens || 0}`} valueStyle={{ fontSize: 16 }} />
          </Card>
          <Card size="small">
            <Statistic title="近期平均延迟" value={s?.avg_latency_ms || 0} suffix="ms" />
          </Card>
        </div>

        {data?.models_configured && (
          <Card size="small" title="异构模型分级路由策略（成本与精度平衡）">
            <Space wrap size={[8, 8]}>
              {Object.entries(data.models_configured).map(([role, mName]) => {
                const stat = s?.by_model?.[mName]
                return (
                  <Tag key={role} color="geekblue">
                    <b>{role}</b>: {mName}
                    {stat ? ` (${stat.calls}次 · ${stat.prompt + stat.completion} tok)` : ''}
                  </Tag>
                )
              })}
            </Space>
          </Card>
        )}

        <Table
          size="small"
          loading={loading}
          dataSource={data?.items || []}
          rowKey="id"
          pagination={{ pageSize: 10 }}
          expandable={{
            expandedRowRender: (r) => (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
                {r.system_preview && (
                  <div>
                    <Text strong>System Prompt 约束：</Text>
                    <pre style={{ margin: '4px 0 0', padding: 8, background: '#f8fafc', borderRadius: 6, whiteSpace: 'pre-wrap' }}>
                      {r.system_preview}
                    </pre>
                  </div>
                )}
                <div>
                  <Text strong>User Prompt / 检索输入：</Text>
                  <pre style={{ margin: '4px 0 0', padding: 8, background: '#f8fafc', borderRadius: 6, whiteSpace: 'pre-wrap' }}>
                    {r.prompt_preview}
                  </pre>
                </div>
                <div>
                  <Text strong>模型输出 / Tool Calls 审计摘要：</Text>
                  <pre style={{ margin: '4px 0 0', padding: 8, background: '#f0fdf4', borderRadius: 6, whiteSpace: 'pre-wrap' }}>
                    {r.response_preview || '（空）'}
                  </pre>
                </div>
              </div>
            ),
          }}
          columns={[
            { title: '#', dataIndex: 'id', width: 55 },
            {
              title: 'Agent 角色',
              dataIndex: 'caller',
              width: 135,
              render: (v: string) => <Tag color="purple">{v}</Tag>,
            },
            {
              title: '类型',
              dataIndex: 'kind',
              width: 80,
              render: (v: string) => <Tag color={v === 'rerank' ? 'cyan' : v === 'vision' ? 'gold' : 'blue'}>{v}</Tag>,
            },
            { title: '调用模型', dataIndex: 'model', width: 145 },
            {
              title: 'Tokens',
              width: 110,
              render: (_, r) => (
                <Text style={{ fontSize: 12 }}>
                  {r.total_tokens} <Text type="secondary">({r.prompt_tokens}+{r.completion_tokens})</Text>
                </Text>
              ),
            },
            {
              title: '耗时',
              dataIndex: 'latency_ms',
              width: 85,
              render: (v: number) => `${v} ms`,
            },
            {
              title: 'Prompt 预览',
              dataIndex: 'prompt_preview',
              ellipsis: true,
            },
          ]}
        />
      </Space>
    </Drawer>
  )
}
