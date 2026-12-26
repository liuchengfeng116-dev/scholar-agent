export interface User {
  id: number;
  username: string;
  role: string;
  interests: { keywords: string[]; categories: string[] };
}

export interface CollectionItem {
  id: number;
  name: string;
  description: string;
  color: string;
  archived: boolean;
  paper_ids: number[];
  paper_count: number;
  ready_count: number;
  created_at?: string | null;
}

export interface ReproducibilityReport {
  score: number;
  grade: 'A+' | 'A' | 'B' | 'C' | string;
  github_url: string;
  repo_name: string;
  reachable: boolean;
  source?: string;
  stars: number;
  forks: number;
  language: string;
  license: string;
  archived: boolean;
  pushed_at?: string;
  breakdown: {
    code_artifacts: number;
    community_proof: number;
    maintenance: number;
    paper_disclosure: number;
  };
  checklist: Array<{ label: string; passed: boolean; detail: string }>;
  summary: string;
  evaluated_at?: string;
}

export interface DedupDiffDetail {
  exact_match?: boolean;
  added_count: number;
  removed_count: number;
  metric_changes: Array<{ tag: string; before: string; after: string }>;
  removed_samples: string[];
  added_samples: string[];
  meta_compare?: {
    old_version?: string;
    new_version?: string;
    old_date?: string;
    new_date?: string;
    old_pages?: number;
    new_pages?: number;
    old_github?: string;
    new_github?: string;
  };
}

export interface DuplicateInfo {
  id: number;
  existing_paper_id: number;
  existing_title: string;
  existing_version: string;
  existing_pub_date?: string;
  existing_github_url?: string;
  existing_repro_score?: number | null;
  existing_filename: string;
  existing_page_count?: number;
  existing_file_size?: number;
  same_file_hash?: boolean;
  text_similarity: number;
  semantic_similarity: number;
  suggestion: string;
  suggestion_reason: string;
  diff_summary: string;
  diff_detail?: DedupDiffDetail | null;
  decision: string;
}

export interface Paper {
  id: number;
  title: string;
  filename: string;
  authors: Array<{ name: string; affiliations?: string[]; email?: string } | string>;
  affiliations: string[];
  abstract: string;
  keywords: string[];
  arxiv_id: string;
  version: string;
  year: number | null;
  pub_date: string;
  venue: string;
  doi: string;
  github_url: string;
  tags: string[];
  note: string;
  file_size?: number;
  page_count: number;
  has_text_layer: boolean;
  doc_type: string;
  source: string;
  status: string;
  progress: number;
  status_msg: string;
  stats: Record<string, number | boolean | string | ReproducibilityReport | unknown>;
  read_status?: 'unread' | 'reading' | 'done';
  starred?: boolean;
  translated_count?: number;
  collection_ids?: number[];
  created_at?: string;
  duplicate?: DuplicateInfo;
}

export interface SectionItem {
  id: number;
  parent_id: number | null;
  level: number;
  number: string;
  title: string;
  page: number;
  kind: string;
}

export interface BlockItem {
  id: number;
  section_id: number | null;
  type: string;
  page: number;
  bbox: number[];
  content: string;
  latex: string;
  html: string;
  image_url: string;
}

export interface ReferenceItem {
  id: number;
  idx: number;
  raw_text: string;
  title: string;
  authors: string;
  year: number | null;
  venue: string;
  doi: string;
  arxiv_id: string;
  page: number;
  bbox: number[];
  cite_contexts: Array<{ page: number; bbox: number[]; snippet: string }>;
}

export interface CitationAnchor {
  ref: string;
  paper_id: number;
  paper_title: string;
  page: number;
  bbox: number[];
  section_path: string;
  snippet: string;
  bm25_score?: number | null;
  dense_score?: number | null;
  rerank_score?: number | null;
}

export interface TraceEvent {
  type: string;
  ts?: number;
  agent?: string;
  tool?: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  elapsed?: number;
  summary?: string;
  preview?: string;
  intent?: string;
  mode?: string;
  reason?: string;
  reasoning?: string;
  steps?: Array<{ step: number; agent: string; goal: string; suggested_tool?: string }>;
  grounded_ratio?: number;
  warnings?: string[];
  short_turns?: number;
  long_items?: number;
  tools?: string[];
  agents?: string[];
  sub_queries?: string[];
  count?: number;
  [key: string]: unknown;
}

export interface CriticClaimCheck {
  claim?: string;
  status?: 'supported' | 'weak' | 'unsupported' | string;
  refs?: string[];
  note?: string;
  [key: string]: unknown;
}

export interface ChatMessage {
  id?: number;
  role: 'user' | 'assistant';
  content: string;
  citations?: CitationAnchor[];
  trace?: TraceEvent[];
  critic?: { grounded_ratio: number; claim_checks: CriticClaimCheck[]; warnings: string[] };
  followups?: string[];
}
