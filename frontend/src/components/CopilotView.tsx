import React, { useEffect, useRef, useState } from 'react'
import type { Paper } from '../types'
import { ChartStudio } from './ChartStudio'
import { DiagramStudio } from './DiagramStudio'
import { type OutlineJumpPayload, OutlineStudio } from './OutlineStudio'
import {
  type PolishJumpPayload,
  type PolishMode,
  type PolishSection,
  PolishStudio,
} from './PolishStudio'

export type CopilotTabKey = 'outline' | 'diagram' | 'chart' | 'translate'

interface Props {
  userId?: number
  papers: Paper[]
  activeTab: CopilotTabKey
  outlineJump?: OutlineJumpPayload
  diagramJump?: { idea: string; paperIds?: number[]; seq: number }
  polishJump?: PolishJumpPayload
  onSendMethodToDiagram?: (idea: string, paperIds?: number[]) => void
  onSwitchTab?: (tab: CopilotTabKey) => void
  onOpenReader?: (paperId: number, page?: number, bbox?: number[]) => void
  onSearchKeyword?: (kw: string) => void
}

export const CopilotView: React.FC<Props> = ({
  userId = 0,
  papers,
  activeTab,
  outlineJump,
  diagramJump,
  polishJump,
  onSendMethodToDiagram,
  onSwitchTab,
  onOpenReader,
  onSearchKeyword,
}) => {
  const jumpSeqRef = useRef(100)
  const nextSeq = () => {
    jumpSeqRef.current += 1
    return jumpSeqRef.current
  }

  const [localOutlineJump, setLocalOutlineJump] = useState<OutlineJumpPayload>({ idea: '', seq: 0 })
  const [localPolishJump, setLocalPolishJump] = useState<PolishJumpPayload>({ text: '', seq: 0 })
  const [localChartCsv, setLocalChartCsv] = useState<{ csv: string; title?: string; seq: number }>({
    csv: '',
    seq: 0,
  })
  // 记录最近一次从论文大纲哪一节送去润色，润色完毕点击「写入论文大纲」可直接回写该节而非覆盖顶部构想框
  const polishOriginSectionRef = useRef<string | null>(null)

  useEffect(() => {
    if (outlineJump && outlineJump.seq > 0) {
      setLocalOutlineJump({ ...outlineJump, seq: nextSeq(), sourceLabel: outlineJump.sourceLabel || '站内联动带入' })
    }
  }, [outlineJump])

  useEffect(() => {
    if (polishJump && polishJump.seq > 0) {
      polishOriginSectionRef.current = null
      setLocalPolishJump({ ...polishJump, seq: nextSeq() })
    }
  }, [polishJump])

  const sendToPolish = (
    text: string,
    mode: PolishMode,
    sectionType: PolishSection = 'general',
    paperIds?: number[],
    originOutlineSectionId?: string,
  ) => {
    polishOriginSectionRef.current = originOutlineSectionId || null
    setLocalPolishJump({
      text,
      mode,
      sectionType,
      paperIds,
      seq: nextSeq(),
    })
    onSwitchTab?.('translate')
  }

  const sendToOutline = (ideaText: string, paperIds?: number[], sourceLabel = '写作工作坊带入', targetSectionId?: string) => {
    setLocalOutlineJump({
      idea: ideaText,
      paperIds,
      sourceLabel,
      targetSectionId,
      seq: nextSeq(),
    })
    onSwitchTab?.('outline')
  }

  const sendCsvToChart = (csv: string, title?: string) => {
    setLocalChartCsv({ csv, title, seq: nextSeq() })
    onSwitchTab?.('chart')
  }

  return (
    <div>
      {/* 四大写作工作坊全部常驻挂载：切去精读、文献库、问答或四子工作坊间来回切换时状态 100% 保留 */}
      <div style={{ display: activeTab === 'outline' ? 'block' : 'none' }}>
        <OutlineStudio
          userId={userId}
          papers={papers}
          incomingJump={localOutlineJump}
          onSendMethodToDiagram={onSendMethodToDiagram}
          onSendExperimentsToChart={sendCsvToChart}
          onSendSectionToPolish={(txt, mode, sec, pids, secId) =>
            sendToPolish(txt, mode, sec, pids, secId)
          }
          onOpenReader={onOpenReader}
          onSearchKeyword={onSearchKeyword}
        />
      </div>

      <div style={{ display: activeTab === 'diagram' ? 'block' : 'none' }}>
        <DiagramStudio
          userId={userId}
          papers={papers}
          incomingIdea={diagramJump?.idea}
          incomingPaperIds={diagramJump?.paperIds}
          incomingSeq={diagramJump?.seq}
          onSendCaptionToPolish={(caption, lang, pids) =>
            sendToPolish(caption, lang === 'en' ? 'en2en' : 'zh2en', 'caption', pids)
          }
        />
      </div>

      <div style={{ display: activeTab === 'chart' ? 'block' : 'none' }}>
        <ChartStudio
          userId={userId}
          incomingCsv={localChartCsv}
          onSendCaptionToTranslate={(txt, mode) => sendToPolish(txt, mode, 'caption')}
          onSendInsightToOutline={(txt) => sendToOutline(txt, undefined, '数据图表洞察带入')}
        />
      </div>

      <div style={{ display: activeTab === 'translate' ? 'block' : 'none' }}>
        <PolishStudio
          userId={userId}
          papers={papers}
          incomingJump={localPolishJump}
          onSendToOutline={(txt) => {
            const targetSec = polishOriginSectionRef.current || undefined
            polishOriginSectionRef.current = null
            sendToOutline(txt, undefined, targetSec ? '学术润色回写原章节' : '学术润色成稿带入', targetSec)
          }}
        />
      </div>
    </div>
  )
}
