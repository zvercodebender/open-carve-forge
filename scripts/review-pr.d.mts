export const AI_REVIEW_MARKER: string;
export const DEFAULT_OLLAMA_HOST: string;
export const DEFAULT_OLLAMA_MODEL: string;
export const DEFAULT_MAX_DIFF_CHARS: number;
export const DEFAULT_MAX_PER_FILE_CHARS: number;
export const DEFAULT_NUM_CTX: number;
export const DEFAULT_MAX_OUTPUT_TOKENS: number;
export const DEFAULT_TIMEOUT_SEC: number;

export interface DiffFileEntry {
  filename: string;
  status?: string;
  additions?: number;
  deletions?: number;
  patch?: string;
}

export interface DiffSelectionResult {
  diffChunks: string[];
  usedChars: number;
  truncatedFiles: string[];
  omittedFiles: string[];
  skipped: string[];
}

export interface CliConfig {
  prNumber: number | null;
  local: boolean;
  baseRef: string;
  post: boolean;
  listModels: boolean;
  help: boolean;
  host: string;
  model: string;
  apiKey: string;
  maxDiffChars: number;
  maxPerFileChars: number;
  numCtx: number;
  maxOutputTokens: number;
  timeoutSec: number;
}

export interface OllamaStreamResult {
  content: string;
  promptTokens?: number;
  completionTokens?: number;
}

export function normalizeOllamaHost(rawHost: string | undefined): string;
export function priorityOfFile(filename: string): number;
export function selectDiffFiles(
  files: DiffFileEntry[],
  options?: { maxDiffChars?: number; maxPerFileChars?: number }
): DiffSelectionResult;
export function buildReviewPrompt(params: {
  targetLabel: string;
  title?: string;
  body?: string;
  allFiles: DiffFileEntry[];
  selection: DiffSelectionResult;
}): string;
export function formatPrReviewComment(params: {
  model: string;
  shortSha: string;
  reviewText: string;
  selection: DiffSelectionResult;
  elapsedSec?: number;
}): string;
export function parseOllamaNdjson(ndjsonText: string): OllamaStreamResult;
export function parseCliArgs(
  argv: string[],
  env?: Record<string, string | undefined>
): CliConfig;
export function parseUnifiedDiffToFiles(diffText: string): DiffFileEntry[];
