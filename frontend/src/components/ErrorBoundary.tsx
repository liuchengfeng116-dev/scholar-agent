import React from 'react'
import { Alert, Button, Card, Space, Typography } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'

const { Text } = Typography

interface Props {
  resetKey?: string
  children: React.ReactNode
}

interface State {
  hasError: boolean
  errorMsg: string
}

export class ErrorBoundary extends React.Component<Props, State> {
  public state: State = { hasError: false, errorMsg: '' }

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMsg: error?.message || '未知前端渲染异常' }
  }

  public componentDidUpdate(prevProps: Props): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, errorMsg: '' })
    }
  }

  public render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }
    return (
      <Card style={{ maxWidth: 680, margin: '48px auto', borderRadius: 10 }}>
        <Space direction="vertical" size={14} style={{ width: '100%' }}>
          <Alert
            type="error"
            showIcon
            message="当前模块视图渲染遇到异常（已由错误边界安全隔离）"
            description={
              <div>
                <Text type="secondary">错误信息：{this.state.errorMsg}</Text>
              </div>
            }
          />
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            onClick={() => this.setState({ hasError: false, errorMsg: '' })}
          >
            重置并恢复当前视图
          </Button>
        </Space>
      </Card>
    )
  }
}
