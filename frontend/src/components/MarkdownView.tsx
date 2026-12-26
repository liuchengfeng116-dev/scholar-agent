import React, { useEffect, useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { getToken } from '../api/client'
import type { CitationAnchor } from '../types'
import { MermaidCanvas } from './MermaidCanvas'

interface PaperChipMeta {
  label: string
  title: string
}

export interface RefChipMeta {
  title: string
  subtitle?: string
  clickable?: boolean
}

interface Props {
  content: string
  citations?: CitationAnchor[]
  onClickCitation?: (cit: CitationAnchor) => void
  paperChips?: Record<number, PaperChipMeta>
  onClickPaperChip?: (paperId: number) => void
  refChips?: Record<string, RefChipMeta>
  onClickRefChip?: (refKey: string) => void
  academicProse?: boolean
}

const AuthAssetImg: React.FC<{ src?: string; alt?: string }> = ({ src = '', alt = '' }) => {
  const [blobUrl, setBlobUrl] = useState('')
  const isProtectedAsset = src.startsWith('/api/copilot/assets/')

  useEffect(() => {
    if (!isProtectedAsset) return
    let alive = true
    let objUrl = ''
    const tok = getToken()
    fetch(src, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('load failed'))))
      .then((b) => {
        if (!alive) return
        objUrl = URL.createObjectURL(b)
        setBlobUrl(objUrl)
      })
      .catch(() => {
        if (alive) setBlobUrl('')
      })
    return () => {
      alive = false
      if (objUrl) URL.revokeObjectURL(objUrl)
    }
  }, [src, isProtectedAsset])

  const finalSrc = isProtectedAsset ? blobUrl : src
  if (!finalSrc) return null
  return <img src={finalSrc} alt={alt} style={{ maxWidth: '100%', borderRadius: 10, margin: '6px 0' }} />
}

const MermaidMarkdownBlock: React.FC<{ code: string }> = ({ code }) => {
  const [showSrc, setShowSrc] = useState(false)
  const [hasErr, setHasErr] = useState(false)
  return (
    <div style={{ margin: '10px 0' }}>
      {!showSrc && !hasErr && (
        <MermaidCanvas
          code={code}
          compact
          showExport={false}
          onRenderState={({ error }) => setHasErr(Boolean(error))}
        />
      )}
      {(showSrc || hasErr) && (
        <pre>
          <code>{code}</code>
        </pre>
      )}
      {!hasErr && (
        <div style={{ marginTop: 4, textAlign: 'right' }}>
          <button
            type="button"
            className="sa-filter-btn"
            style={{ fontSize: 11, padding: '1px 8px' }}
            onClick={() => setShowSrc((v) => !v)}
          >
            {showSrc ? '切回矢量预览' : '查看 Mermaid 源码'}
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * 渲染支持 GFM 表格 + KaTeX 公式 + 内联安全 Mermaid 矢量图 + 鉴权图片 + 可点击 [E#]/[P#] 溯源锚点的学术 Markdown。
 */
export const MarkdownView: React.FC<Props> = ({
  content,
  citations = [],
  onClickCitation,
  paperChips,
  onClickPaperChip,
  refChips,
  onClickRefChip,
  academicProse = false,
}) => {
  const enableRefChips = Boolean(refChips && Object.keys(refChips).length > 0)
  const enableEvidenceChips = citations.length > 0 || Boolean(paperChips) || enableRefChips
  const citMap = useMemo(() => {
    const m = new Map<string, CitationAnchor>()
    for (const c of citations) m.set(c.ref, c)
    return m
  }, [citations])

  const normalizedContent = useMemo(() => {
    // 按围栏代码块切分：代码块内部严禁做 Markdown/公式/引用正则替换，避免破坏源码
    const segments = (content || '').split(/(```[\s\S]*?```)/g)
    return segments
      .map((seg, idx) => {
        if (idx % 2 === 1) return seg
        let out = seg
          // 避免 GFM 自动链接吞掉 URL 后紧跟的中文句号/逗号/括号导致 404
          .replace(/(https?:\/\/[^\s)）\]】"'<>]+?)([。，、；：！？）】》]+)/g, '$1 $2')
          // 兼容 CommonMark 对中文标点紧贴加粗边界（如 **“推理”**中文）无法闭合的解析问题
          .replace(/\*\*([^*\n]+?[”’）」』】》）)])\*\*(?=[\u4e00-\u9fff])/g, '**$1** ')
          .replace(/([\u4e00-\u9fff])\*\*([“‘（「『【《（(][^*\n]+?)\*\*/g, '$1 **$2**')
          // 统一将 LaTeX \(...\) 与 \[...\] 转为 remark-math/KaTeX 标准 $...$ / $$...$$ 以便清晰预览
          .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
          .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`)

        if (academicProse) {
          out = out
            .replace(
              /\\begin\{(equation|align|gather|multline)\*?\}([\s\S]*?)\\end\{\1\*?\}/g,
              (_m, _e: string, inner: string) => `\n$$\n${inner.trim()}\n$$\n`,
            )
            .replace(/\\textbf\{([^{}]+)\}/g, '**$1**')
            .replace(/\\(?:textit|emph)\{([^{}]+)\}/g, '*$1*')
            .replace(/\\texttt\{([^{}]+)\}/g, '`$1`')
            .replace(
              /~?\\(?:cite[a-zA-Z]*\*?|ref|eqref|autoref|cref|Cref|label)\*?(?:\[[^\]]*\])?\{[^{}]*\}/g,
              (m) => ` \`${m.replace(/^~/, '')}\``,
            )
            .replace(/\\%/g, '%')
            .replace(/\\\$/g, '&#36;')
        }

        if (enableEvidenceChips) {
          out = out
            .replace(
              /[[<【]\s*E\d+(?:\s*[,，、;；]\s*E\d+)*\s*[\]>】]/g,
              (m) => (m.match(/E\d+/g) || []).map((r) => `[${r}]`).join(''),
            )
            .replace(
              /[[<【]\s*P\d+(?:\s*[,，、;；]\s*P\d+)*\s*[\]>】]/gi,
              (m) => (m.match(/P\d+/gi) || []).map((r) => `[${r.toUpperCase()}]`).join(''),
            )
          if (enableRefChips && refChips) {
            out = out.replace(/\[(\s*\d+(?:\s*[,;，、]\s*\d+)*\s*)\]/g, (full, inner: string) => {
              const nums = inner
                .split(/[,;，、]/)
                .map((s) => s.trim())
                .filter(Boolean)
              if (nums.length > 0 && nums.every((n) => Boolean(refChips[n]))) {
                return nums.map((n) => `[REF:${n}]`).join('')
              }
              return full
            })
          }
        }
        return out
      })
      .join('')
  }, [content, academicProse, enableEvidenceChips, enableRefChips, refChips])

  const renderTextWithRefs = (text: string) => {
    if (!enableEvidenceChips) return text
    const parts = text.split(/(\[(?:E|P)\d+\]|\[REF:\d+\])/g)
    if (parts.length === 1) return text
    return parts.map((part, idx) => {
      const rm = part.match(/^\[REF:(\d+)\]$/)
      if (rm && refChips) {
        const rk = rm[1]
        const meta = refChips[rk]
        if (meta) {
          const tip = `${meta.title}${meta.subtitle ? ` · ${meta.subtitle}` : ''}`
          if (onClickRefChip) {
            return (
              <button
                key={idx}
                type="button"
                className="sa-cite-chip is-clickable"
                title={tip}
                onClick={(e) => {
                  e.stopPropagation()
                  onClickRefChip(rk)
                }}
              >
                [{rk}]
              </button>
            )
          }
          return (
            <span key={idx} className="sa-cite-chip" title={tip}>
              [{rk}]
            </span>
          )
        }
      }

      const em = part.match(/^\[(E\d+)\]$/)
      if (em) {
        const cit = citMap.get(em[1])
        const clickable = Boolean(cit && onClickCitation)
        if (clickable && cit) {
          return (
            <button
              key={idx}
              type="button"
              className="sa-cite-chip is-clickable"
              title={`跳转原文：${cit.paper_title} p.${cit.page}`}
              onClick={(e) => {
                e.stopPropagation()
                onClickCitation?.(cit)
              }}
            >
              {em[1]}·p{cit.page}
            </button>
          )
        }
        return (
          <span
            key={idx}
            className={`sa-cite-chip ${cit ? '' : 'is-missing'}`}
            title={cit ? `${cit.paper_title} p.${cit.page}` : em[1]}
          >
            {em[1]}
            {cit ? `·p${cit.page}` : ''}
          </span>
        )
      }

      const pm = part.match(/^\[P(\d+)\]$/)
      if (pm && paperChips) {
        const pid = Number(pm[1])
        const chip = paperChips[pid]
        if (chip && onClickPaperChip) {
          return (
            <button
              key={idx}
              type="button"
              className="sa-cite-chip is-clickable"
              title={`点击定位图谱节点：${chip.title}`}
              onClick={(e) => {
                e.stopPropagation()
                onClickPaperChip(pid)
              }}
            >
              {chip.label}
            </button>
          )
        }
        return (
          <span key={idx} className="sa-cite-chip is-missing" title={chip ? chip.title : part}>
            {chip ? chip.label : part}
          </span>
        )
      }

      return <React.Fragment key={idx}>{part}</React.Fragment>
    })
  }

  const renderInline = (nodes: React.ReactNode): React.ReactNode =>
    React.Children.map(nodes, (ch) => {
      if (typeof ch === 'string') return renderTextWithRefs(ch)
      if (React.isValidElement<{ children?: React.ReactNode; className?: string }>(ch)) {
        const cls = typeof ch.props?.className === 'string' ? ch.props.className : ''
        // 跳过行内代码与已渲染的 KaTeX 公式子树，防止破坏数学表达式结构
        if (ch.type === 'code' || ch.type === 'pre' || cls.includes('katex')) {
          return ch
        }
        if (ch.props?.children) {
          return React.cloneElement(ch, undefined, renderInline(ch.props.children))
        }
      }
      return ch
    })

  return (
    <div className="scholar-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          p: ({ children }) => <p>{renderInline(children)}</p>,
          li: ({ children }) => <li>{renderInline(children)}</li>,
          td: ({ children }) => <td>{renderInline(children)}</td>,
          th: ({ children }) => <th>{renderInline(children)}</th>,
          blockquote: ({ children }) => <blockquote>{renderInline(children)}</blockquote>,
          h1: ({ children }) => <h1>{renderInline(children)}</h1>,
          h2: ({ children }) => <h2>{renderInline(children)}</h2>,
          h3: ({ children }) => <h3>{renderInline(children)}</h3>,
          h4: ({ children }) => <h4>{renderInline(children)}</h4>,
          img: ({ src, alt }) => <AuthAssetImg src={src} alt={alt} />,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
          pre: ({ children }) => {
            const only = React.Children.only(children)
            if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(only)) {
              const cls = only.props?.className || ''
              if (/\blanguage-mermaid\b/i.test(cls)) {
                const rawCode = String(only.props?.children || '').trim()
                if (rawCode) return <MermaidMarkdownBlock code={rawCode} />
              }
            }
            return <pre>{children}</pre>
          },
          code: ({ children, className }) => {
            const raw = String(children || '').trim()
            if (enableEvidenceChips && !className && /^\[(?:E|P)\d+\]$/.test(raw)) {
              return <>{renderTextWithRefs(raw)}</>
            }
            return <code className={className}>{children}</code>
          },
        }}
      >
        {normalizedContent}
      </ReactMarkdown>
    </div>
  )
}
