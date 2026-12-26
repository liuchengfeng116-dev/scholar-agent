/**
 * 学术引用格式生成与安全外链校验工具（文献库与学术搜索共用）。
 */
import { formatPaperTitle } from './format'

export interface CiteablePaper {
  id?: number
  title: string
  filename?: string
  authors?: Array<{ name: string; affiliations?: string[] } | string> | string
  year?: number | null
  venue?: string
  arxiv_id?: string
  doi?: string
  doc_type?: string
}

export function normalizeAuthorList(authors?: CiteablePaper['authors']): string[] {
  if (!authors) return []
  if (typeof authors === 'string') {
    return authors
      .split(/[,，;\n]+|\s+and\s+/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
  }
  return authors
    .map((a) => (typeof a === 'string' ? a : a?.name || '').trim())
    .filter(Boolean)
}

export function safeHttpUrl(url?: string | null): string {
  const s = (url || '').trim()
  if (/^https?:\/\//i.test(s)) return s
  return ''
}

export function formatBibtex(p: CiteablePaper): string {
  const names = normalizeAuthorList(p.authors)
  const firstAuthor = (() => {
    const raw = names[0] || 'author'
    const last = raw.trim().split(/\s+/).pop() || 'paper'
    return last.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'paper'
  })()
  const yr = p.year || '2024'
  const suffix = p.id ? `_${p.id}` : p.arxiv_id ? `_${p.arxiv_id.replace(/[^a-zA-Z0-9]/g, '')}` : ''
  const key = `${firstAuthor}${yr}${suffix}`
  const titleClean = formatPaperTitle(p.title || p.filename || 'Untitled').replace(/[{}]/g, '')
  const lines = [`@article{${key},`, `  title = {${titleClean}},`]
  if (names.length) lines.push(`  author = {${names.join(' and ')}},`)
  if (p.year) lines.push(`  year = {${p.year}},`)
  if (p.venue) lines.push(`  journal = {${p.venue}},`)
  if (p.arxiv_id) lines.push(`  eprint = {${p.arxiv_id}},`, `  archivePrefix = {arXiv},`)
  if (p.doi) lines.push(`  doi = {${p.doi}},`)
  lines.push('}')
  return lines.join('\n')
}

export function formatGBT7714(p: CiteablePaper): string {
  const names = normalizeAuthorList(p.authors)
  const authorPart =
    names.length === 0
      ? '佚名'
      : names.length <= 3
        ? names.join(', ')
        : `${names.slice(0, 3).join(', ')}, et al`
  const titleClean = formatPaperTitle(p.title || p.filename || '未命名文献')
  const typeMark = p.doc_type === 'book' ? '[M]' : '[J]'
  const venuePart = p.venue || (p.arxiv_id ? `arXiv:${p.arxiv_id}` : '')
  const yr = p.year ? `${p.year}` : ''
  const tail = [venuePart, yr].filter(Boolean).join(', ')
  return `${authorPart}. ${titleClean}${typeMark}${tail ? `. ${tail}` : ''}.`
}

export function formatAPA(p: CiteablePaper): string {
  const names = normalizeAuthorList(p.authors)
  const authorPart =
    names.length === 0
      ? 'Unknown'
      : names.length <= 3
        ? names.join(', ')
        : `${names[0]}, et al.`
  const titleClean = formatPaperTitle(p.title || p.filename || 'Untitled')
  const yr = p.year ? `(${p.year})` : '(n.d.)'
  const venuePart = p.venue ? ` ${p.venue}.` : p.arxiv_id ? ` arXiv preprint arXiv:${p.arxiv_id}.` : ''
  return `${authorPart} ${yr}. ${titleClean}.${venuePart}`
}
