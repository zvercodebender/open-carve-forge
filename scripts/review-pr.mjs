#!/usr/bin/env node
/**
 * OpenCarveForge Automated PR Reviewer using Ollama (Rancher cluster or local) + GitHub CLI (`gh`).
 *
 * Zero runtime dependencies: uses Node 20+ built-ins (`node:http`, `node:https`, `execFileSync`)
 * with NDJSON streaming (`stream: true`) so long prompt prefill / generation on Rancher CPU or GPU
 * pods never triggers Undici's 300s `headersTimeout` or idle Ingress proxy timeouts.
 * Reads the shared review rubric from `.github/pr-review-checklist.md`.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const AI_REVIEW_MARKER = '<!-- open-carve-forge-ai-review -->';
export const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_MODEL = 'qwen2.5-coder:3b';
export const DEFAULT_MAX_DIFF_CHARS = 12000;
export const DEFAULT_MAX_PER_FILE_CHARS = 6000;
export const DEFAULT_NUM_CTX = 8192;
export const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
export const DEFAULT_TIMEOUT_SEC = 900;

const IGNORED_FILE_PATTERNS = [
  /^package-lock\.json$/,
  /^LICENSE$/,
  /^docs\/screenshots\//,
  /^public\/.*\.(png|jpg|jpeg|webp|ico)$/i,
  /^dist\//,
];

/**
 * Normalizes an Ollama base URL (e.g. `https://ollama.homelab.local/`, `10.0.0.50:11434`).
 */
export function normalizeOllamaHost(rawHost) {
  const trimmed = String(rawHost ?? '').trim();
  if (!trimmed) return DEFAULT_OLLAMA_HOST;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withScheme.replace(/\/+$/, '');
}

/**
 * Assigns review priority so CAM solvers, worker, and store changes are always included first.
 */
export function priorityOfFile(filename) {
  if (filename.startsWith('src/cam/')) return 0;
  if (filename.startsWith('src/workers/')) return 1;
  if (filename.startsWith('src/store/')) return 2;
  if (filename.startsWith('src/')) return 3;
  if (filename.startsWith('tests/')) return 4;
  if (filename.startsWith('scripts/') || filename.startsWith('.github/')) return 5;
  return 6;
}

/**
 * Filters, prioritizes, and caps changed file patches to fit safely inside the prompt budget.
 */
export function selectDiffFiles(files, options = {}) {
  const maxDiffChars = options.maxDiffChars ?? DEFAULT_MAX_DIFF_CHARS;
  const maxPerFileChars = options.maxPerFileChars ?? DEFAULT_MAX_PER_FILE_CHARS;

  const reviewable = [];
  const skipped = [];

  for (const file of files) {
    if (
      !file ||
      typeof file.filename !== 'string' ||
      IGNORED_FILE_PATTERNS.some((re) => re.test(file.filename)) ||
      !file.patch
    ) {
      if (file?.filename) skipped.push(file.filename);
      continue;
    }
    reviewable.push(file);
  }

  reviewable.sort((a, b) => {
    const p = priorityOfFile(a.filename) - priorityOfFile(b.filename);
    return p !== 0 ? p : a.filename.localeCompare(b.filename);
  });

  let usedChars = 0;
  const diffChunks = [];
  const truncatedFiles = [];
  const omittedFiles = [];

  for (const f of reviewable) {
    const header = `### File: ${f.filename} (${f.status ?? 'modified'}, +${f.additions ?? 0}/-${f.deletions ?? 0})\n\`\`\`diff\n`;
    const footer = '\n```\n';
    let patch = String(f.patch);

    if (patch.length > maxPerFileChars) {
      patch = patch.slice(0, maxPerFileChars) + '\n... [file diff truncated]';
      truncatedFiles.push(f.filename);
    }

    const entry = header + patch + footer;
    if (usedChars + entry.length > maxDiffChars) {
      const remaining = maxDiffChars - usedChars - header.length - footer.length - 40;
      if (remaining > 400 && diffChunks.length === 0) {
        diffChunks.push(header + patch.slice(0, remaining) + '\n... [diff truncated]' + footer);
        truncatedFiles.push(f.filename);
        usedChars = maxDiffChars;
      } else {
        omittedFiles.push(f.filename);
      }
      continue;
    }

    diffChunks.push(entry);
    usedChars += entry.length;
  }

  return {
    diffChunks,
    usedChars,
    truncatedFiles: [...new Set(truncatedFiles)],
    omittedFiles,
    skipped,
  };
}

/**
 * Builds the user message sent to Ollama alongside `.github/pr-review-checklist.md`.
 */
export function buildReviewPrompt({ targetLabel, title, body, allFiles, selection }) {
  return [
    `${targetLabel}: ${title || '(no title)'}`,
    body ? `\nDescription:\n${String(body).slice(0, 2000)}` : '',
    `\nChanged files (${allFiles.length} total; ${selection.diffChunks.length} included in diff):`,
    ...allFiles
      .slice(0, 80)
      .map((f) => `- ${f.filename} (${f.status ?? 'modified'}, +${f.additions ?? 0}/-${f.deletions ?? 0})`),
    selection.omittedFiles.length > 0
      ? `\nOmitted due to char budget: ${selection.omittedFiles.join(', ')}`
      : '',
    '\n## Diffs\n',
    ...selection.diffChunks,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Formats the final GitHub PR review comment with an idempotent upsert marker.
 */
export function formatPrReviewComment({ model, shortSha, reviewText, selection, elapsedSec }) {
  const notes = [];
  if (selection.truncatedFiles.length > 0) {
    notes.push(`Truncated large diffs: \`${selection.truncatedFiles.join('`, `')}\``);
  }
  if (selection.omittedFiles.length > 0) {
    notes.push(`Omitted for prompt budget: \`${selection.omittedFiles.join('`, `')}\``);
  }
  if (selection.skipped.length > 0) {
    notes.push(`Skipped non-code/generated files: \`${selection.skipped.join('`, `')}\``);
  }

  const timing =
    typeof elapsedSec === 'number' && Number.isFinite(elapsedSec)
      ? ` · ${elapsedSec.toFixed(1)}s`
      : '';

  const footer =
    notes.length > 0
      ? `*Coverage notes: ${notes.join(' · ')}*`
      : '*Reviewed full diff against `.github/pr-review-checklist.md`.*';

  return [
    AI_REVIEW_MARKER,
    `## 🤖 Automated AI Review — \`${model}\` (\`${shortSha}\`${timing})`,
    '',
    String(reviewText).trim(),
    '',
    '---',
    footer,
  ].join('\n');
}

/**
 * Accumulates an Ollama `/api/chat` NDJSON stream payload into final text + token stats.
 */
export function parseOllamaNdjson(ndjsonText) {
  let content = '';
  let promptTokens;
  let completionTokens;

  for (const rawLine of String(ndjsonText ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const chunk = JSON.parse(line);
    if (chunk?.error) {
      throw new Error(`Ollama stream error: ${chunk.error}`);
    }
    if (typeof chunk?.message?.content === 'string') {
      content += chunk.message.content;
    }
    if (typeof chunk?.prompt_eval_count === 'number') {
      promptTokens = chunk.prompt_eval_count;
    }
    if (typeof chunk?.eval_count === 'number') {
      completionTokens = chunk.eval_count;
    }
  }

  return {
    content: content.trim(),
    promptTokens,
    completionTokens,
  };
}

/**
 * Parses CLI arguments and environment variable defaults.
 */
export function parseCliArgs(argv, env = process.env) {
  const positiveInt = (raw, fallback) => {
    const n = Number.parseInt(String(raw ?? ''), 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };

  const config = {
    prNumber: null,
    local: false,
    baseRef: 'main',
    post: false,
    listModels: false,
    help: false,
    host: normalizeOllamaHost(env.OLLAMA_HOST || DEFAULT_OLLAMA_HOST),
    model: (env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL).trim(),
    apiKey: (env.OLLAMA_API_KEY || '').trim(),
    maxDiffChars: positiveInt(env.OLLAMA_MAX_DIFF_CHARS, DEFAULT_MAX_DIFF_CHARS),
    maxPerFileChars: positiveInt(env.OLLAMA_MAX_PER_FILE_CHARS, DEFAULT_MAX_PER_FILE_CHARS),
    numCtx: positiveInt(env.OLLAMA_NUM_CTX, DEFAULT_NUM_CTX),
    maxOutputTokens: positiveInt(env.OLLAMA_MAX_OUTPUT_TOKENS, DEFAULT_MAX_OUTPUT_TOKENS),
    timeoutSec: positiveInt(env.OLLAMA_TIMEOUT_SEC, DEFAULT_TIMEOUT_SEC),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      config.help = true;
    } else if (arg === '--post') {
      config.post = true;
    } else if (arg === '--local') {
      config.local = true;
    } else if (arg === '--list-models') {
      config.listModels = true;
    } else if (arg === '--pr' && i + 1 < argv.length) {
      config.prNumber = positiveInt(argv[++i], null);
    } else if (arg === '--base' && i + 1 < argv.length) {
      config.baseRef = argv[++i];
    } else if (arg === '--host' && i + 1 < argv.length) {
      config.host = normalizeOllamaHost(argv[++i]);
    } else if (arg === '--model' && i + 1 < argv.length) {
      config.model = argv[++i].trim();
    } else if (arg === '--api-key' && i + 1 < argv.length) {
      config.apiKey = argv[++i].trim();
    } else if (arg === '--max-chars' && i + 1 < argv.length) {
      config.maxDiffChars = positiveInt(argv[++i], DEFAULT_MAX_DIFF_CHARS);
    } else if (arg === '--num-ctx' && i + 1 < argv.length) {
      config.numCtx = positiveInt(argv[++i], DEFAULT_NUM_CTX);
    } else if (arg === '--max-tokens' && i + 1 < argv.length) {
      config.maxOutputTokens = positiveInt(argv[++i], DEFAULT_MAX_OUTPUT_TOKENS);
    } else if (arg === '--timeout' && i + 1 < argv.length) {
      config.timeoutSec = positiveInt(argv[++i], DEFAULT_TIMEOUT_SEC);
    } else if (/^\d+$/.test(arg) && config.prNumber === null) {
      config.prNumber = Number.parseInt(arg, 10);
    } else {
      throw new Error(`Unknown argument: ${arg} (run with --help for usage)`);
    }
  }

  return config;
}

/**
 * Splits a unified `git diff` string into per-file `{ filename, status, additions, deletions, patch }` items.
 */
export function parseUnifiedDiffToFiles(diffText) {
  if (!diffText || !diffText.trim()) return [];
  const sections = diffText.split(/^diff --git /m).filter(Boolean);
  const files = [];

  for (const section of sections) {
    const lines = section.split('\n');
    const headerMatch = lines[0]?.match(/^a\/(.+?) b\/(.+)$/);
    if (!headerMatch) continue;
    const filename = headerMatch[2];

    let status = 'modified';
    if (section.includes('\nnew file mode ')) status = 'added';
    else if (section.includes('\ndeleted file mode ')) status = 'removed';
    else if (section.includes('\nrename to ')) status = 'renamed';

    const hunkStart = lines.findIndex((l) => l.startsWith('@@'));
    if (hunkStart === -1) {
      files.push({ filename, status, additions: 0, deletions: 0, patch: '' });
      continue;
    }

    const patchLines = lines.slice(hunkStart);
    let additions = 0;
    let deletions = 0;
    for (const line of patchLines) {
      if (line.startsWith('+') && !line.startsWith('+++')) additions++;
      else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
    }

    files.push({
      filename,
      status,
      additions,
      deletions,
      patch: patchLines.join('\n').trimEnd(),
    });
  }

  return files;
}

function buildAuthHeaders(apiKey, bodyBuffer) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (bodyBuffer) {
    headers['Content-Length'] = String(bodyBuffer.length);
  }
  return headers;
}

/**
 * Performs an HTTP/HTTPS request via `node:http`/`node:https` with explicit socket timeout
 * (avoiding Node `fetch`/Undici's hard-coded 300s `headersTimeout` during long LLM prefill).
 */
function httpRequest({ url, method = 'GET', headers = {}, bodyBuffer, timeoutMs, onLine }) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const transport = parsedUrl.protocol === 'https:' ? https : http;

    const req = transport.request(
      parsedUrl,
      {
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let rawBody = '';
        let lineBuffer = '';
        let settled = false;

        const fail = (err) => {
          if (settled) return;
          settled = true;
          res.destroy();
          reject(err);
        };

        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (onLine && status >= 200 && status < 300) {
            lineBuffer += chunk;
            const lines = lineBuffer.split('\n');
            lineBuffer = lines.pop() ?? '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              try {
                onLine(trimmed);
              } catch (err) {
                fail(err);
                return;
              }
            }
          } else {
            rawBody += chunk;
          }
        });

        res.on('end', () => {
          if (settled) return;
          if (onLine && status >= 200 && status < 300 && lineBuffer.trim()) {
            try {
              onLine(lineBuffer.trim());
            } catch (err) {
              fail(err);
              return;
            }
          }
          settled = true;
          resolve({ status, body: rawBody });
        });

        res.on('error', fail);
      }
    );

    req.setTimeout(timeoutMs, () => {
      const err = new Error(
        `Request timed out after ${Math.round(timeoutMs / 1000)}s (check Ingress proxy-read-timeout or try a smaller --max-chars / faster model)`
      );
      err.code = 'ETIMEDOUT';
      req.destroy(err);
    });

    req.on('error', (err) => {
      reject(err);
    });

    if (bodyBuffer) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

async function fetchOllamaModels(host, apiKey, timeoutSec = 30) {
  const { status, body } = await httpRequest({
    url: `${host}/api/tags`,
    method: 'GET',
    headers: buildAuthHeaders(apiKey),
    timeoutMs: timeoutSec * 1000,
  });
  if (status < 200 || status >= 300) {
    throw new Error(`GET ${host}/api/tags failed (HTTP ${status}): ${body.slice(0, 200)}`);
  }
  const data = JSON.parse(body);
  return Array.isArray(data?.models) ? data.models : [];
}

async function callOllamaChat({
  host,
  model,
  apiKey,
  numCtx,
  maxOutputTokens,
  timeoutSec,
  systemPrompt,
  userPrompt,
  onProgressToken,
}) {
  const payload = Buffer.from(
    JSON.stringify({
      model,
      stream: true,
      options: {
        temperature: 0.2,
        num_ctx: numCtx,
        num_predict: maxOutputTokens,
      },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
    'utf8'
  );

  let content = '';
  let promptTokens;
  let completionTokens;
  let tokenCount = 0;

  const { status, body } = await httpRequest({
    url: `${host}/api/chat`,
    method: 'POST',
    headers: buildAuthHeaders(apiKey, payload),
    bodyBuffer: payload,
    timeoutMs: timeoutSec * 1000,
    onLine: (line) => {
      const chunk = JSON.parse(line);
      if (chunk?.error) {
        throw new Error(`Ollama stream error: ${chunk.error}`);
      }
      if (typeof chunk?.message?.content === 'string' && chunk.message.content.length > 0) {
        content += chunk.message.content;
        tokenCount++;
        if (onProgressToken) onProgressToken(tokenCount);
      }
      if (typeof chunk?.prompt_eval_count === 'number') {
        promptTokens = chunk.prompt_eval_count;
      }
      if (typeof chunk?.eval_count === 'number') {
        completionTokens = chunk.eval_count;
      }
    },
  });

  if (status < 200 || status >= 300) {
    let detail = body.slice(0, 400);
    try {
      const parsed = JSON.parse(body);
      if (parsed?.error) detail = parsed.error;
    } catch {
      // keep raw snippet
    }
    const err = new Error(`Ollama API error (HTTP ${status}): ${detail}`);
    err.status = status;
    throw err;
  }

  if (!content.trim()) {
    throw new Error('Ollama returned an empty review response.');
  }

  return {
    content: content.trim(),
    promptTokens,
    completionTokens,
  };
}

function runGh(args, input) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 25 * 1024 * 1024,
  }).trim();
}

function runGit(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
  });
}

function upsertGitHubPrComment(repoSlug, prNumber, body) {
  const commentsRaw = runGh([
    'api',
    '--paginate',
    `repos/${repoSlug}/issues/${prNumber}/comments?per_page=100`,
  ]);

  let comments = [];
  if (commentsRaw) {
    // `--paginate` may concatenate JSON arrays on multiple pages (`][`)
    const normalized = commentsRaw.replace(/\]\s*\[/g, ',');
    comments = JSON.parse(normalized);
  }

  const existing = comments.find(
    (c) => typeof c?.body === 'string' && c.body.includes(AI_REVIEW_MARKER)
  );

  const payload = JSON.stringify({ body });
  if (existing?.id) {
    runGh(
      ['api', '--method', 'PATCH', `repos/${repoSlug}/issues/comments/${existing.id}`, '--input', '-'],
      payload
    );
    return { action: 'updated', url: existing.html_url };
  }

  const createdRaw = runGh(
    ['api', '--method', 'POST', `repos/${repoSlug}/issues/${prNumber}/comments`, '--input', '-'],
    payload
  );
  const created = JSON.parse(createdRaw);
  return { action: 'created', url: created.html_url };
}

function printHelp() {
  console.log(`OpenCarveForge Ollama PR Reviewer (Rancher cluster or local)

Usage:
  npm run review:pr -- [PR_NUMBER] [options]

Options:
  --pr <number>       GitHub PR number (default: auto-detected from current branch)
  --post              Post or update the review comment on the GitHub PR via \`gh\`
  --local             Review local branch diff against --base (no GitHub PR required)
  --base <ref>        Base git ref for --local mode (default: main)
  --host <url>        Ollama server URL (default: $OLLAMA_HOST or ${DEFAULT_OLLAMA_HOST})
  --model <name>      Ollama model name (default: $OLLAMA_MODEL or ${DEFAULT_OLLAMA_MODEL})
  --api-key <token>   Optional Bearer token if Ollama sits behind auth ($OLLAMA_API_KEY)
  --max-chars <n>     Max diff characters sent to model (default: ${DEFAULT_MAX_DIFF_CHARS})
  --num-ctx <n>       Ollama context window size (default: ${DEFAULT_NUM_CTX})
  --max-tokens <n>    Max review output tokens / num_predict (default: ${DEFAULT_MAX_OUTPUT_TOKENS})
  --timeout <sec>     Socket/response timeout in seconds (default: ${DEFAULT_TIMEOUT_SEC})
  --list-models       List available models on the configured Ollama server and exit
  -h, --help          Show this help message

Examples:
  OLLAMA_HOST=http://ollama.inhouse-broker.org npm run review:pr -- --list-models
  OLLAMA_HOST=http://ollama.inhouse-broker.org npm run review:pr -- 21
  OLLAMA_HOST=http://ollama.inhouse-broker.org npm run review:pr -- 21 --post
  OLLAMA_HOST=http://127.0.0.1:11434 npm run review:pr -- --local

Tip (Rancher self-signed TLS CA):
  NODE_EXTRA_CA_CERTS=/path/to/homelab-ca.crt OLLAMA_HOST=https://ollama.inhouse-broker.org npm run review:pr -- 21
`);
}

async function main() {
  const config = parseCliArgs(process.argv.slice(2));

  if (config.help) {
    printHelp();
    return;
  }

  if (config.listModels) {
    const models = await fetchOllamaModels(config.host, config.apiKey);
    if (models.length === 0) {
      console.log(`No models reported by ${config.host}`);
      return;
    }
    console.log(`Available models on ${config.host}:`);
    for (const m of models) {
      const sizeGb = typeof m.size === 'number' ? ` (${(m.size / 1e9).toFixed(1)} GB)` : '';
      console.log(`  - ${m.name}${sizeGb}`);
    }
    return;
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const checklistPath = path.join(repoRoot, '.github', 'pr-review-checklist.md');
  const systemPrompt = fs.existsSync(checklistPath)
    ? fs.readFileSync(checklistPath, 'utf8')
    : 'Review this pull request for correctness, safety, and maintainability.';

  let targetLabel = '';
  let title = '';
  let body = '';
  let shortSha = '';
  let allFiles = [];
  let repoSlug = '';
  let resolvedPrNumber = config.prNumber;

  if (config.local) {
    const branch = runGit(['branch', '--show-current']).trim() || 'HEAD';
    shortSha = runGit(['rev-parse', '--short', 'HEAD']).trim();
    const diffText = runGit(['diff', `${config.baseRef}...HEAD`]) + '\n' + runGit(['diff']);
    allFiles = parseUnifiedDiffToFiles(diffText);
    targetLabel = `Local Branch (${branch} vs ${config.baseRef})`;
    title = `Local changes on ${branch}`;
  } else {
    const repoInfo = JSON.parse(runGh(['repo', 'view', '--json', 'nameWithOwner']));
    repoSlug = repoInfo.nameWithOwner;

    const prViewArgs = resolvedPrNumber
      ? ['pr', 'view', String(resolvedPrNumber), '--json', 'number,title,body,headRefOid,url']
      : ['pr', 'view', '--json', 'number,title,body,headRefOid,url'];
    const pr = JSON.parse(runGh(prViewArgs));
    resolvedPrNumber = pr.number;
    title = pr.title || '';
    body = pr.body || '';
    shortSha = String(pr.headRefOid || '').slice(0, 7) || 'unknown';
    targetLabel = `Pull Request #${resolvedPrNumber}`;

    const filesRaw = runGh([
      'api',
      '--paginate',
      `repos/${repoSlug}/pulls/${resolvedPrNumber}/files?per_page=100`,
    ]);
    allFiles = filesRaw ? JSON.parse(filesRaw.replace(/\]\s*\[/g, ',')) : [];
  }

  const selection = selectDiffFiles(allFiles, {
    maxDiffChars: config.maxDiffChars,
    maxPerFileChars: config.maxPerFileChars,
  });

  if (selection.diffChunks.length === 0) {
    console.log('No reviewable text diffs found (only lockfiles, binaries, or screenshots changed).');
    return;
  }

  const userPrompt = buildReviewPrompt({
    targetLabel,
    title,
    body,
    allFiles,
    selection,
  });

  console.error(
    `Reviewing ${targetLabel} (${selection.diffChunks.length}/${allFiles.length} files, ${selection.usedChars} diff chars, ctx=${config.numCtx}) with ${config.model} at ${config.host}...`
  );

  const startedAt = Date.now();
  let streamingStarted = false;
  let result;
  try {
    result = await callOllamaChat({
      host: config.host,
      model: config.model,
      apiKey: config.apiKey,
      numCtx: config.numCtx,
      maxOutputTokens: config.maxOutputTokens,
      timeoutSec: config.timeoutSec,
      systemPrompt,
      userPrompt,
      onProgressToken: (count) => {
        if (!streamingStarted) {
          streamingStarted = true;
          process.stderr.write('Generating review');
        }
        if (count % 25 === 0) {
          process.stderr.write('.');
        }
      },
    });
    if (streamingStarted) {
      process.stderr.write('\n');
    }
  } catch (err) {
    if (streamingStarted) process.stderr.write('\n');
    const code = err?.code || err?.cause?.code;
    const causeMsg = err?.cause?.message ? ` (${err.cause.message})` : '';
    const codeTag = code ? ` [${code}]` : '';
    console.error(`\nFailed to run Ollama review: ${err.message}${codeTag}${causeMsg}`);
    if (err.status === 404) {
      try {
        const models = await fetchOllamaModels(config.host, config.apiKey);
        if (models.length > 0) {
          console.error(
            `Available models on ${config.host}: ${models.map((m) => m.name).join(', ')}`
          );
        }
      } catch {
        // ignore secondary listing error
      }
    }
    process.exitCode = 1;
    return;
  }

  const elapsedSec = (Date.now() - startedAt) / 1000;
  const formatted = formatPrReviewComment({
    model: config.model,
    shortSha,
    reviewText: result.content,
    selection,
    elapsedSec,
  });

  const tokenStats =
    result.promptTokens || result.completionTokens
      ? ` (prompt: ${result.promptTokens ?? '?'} tok, output: ${result.completionTokens ?? '?'} tok)`
      : '';
  console.error(`Completed in ${elapsedSec.toFixed(1)}s${tokenStats}.`);

  if (config.post) {
    if (config.local || !resolvedPrNumber || !repoSlug) {
      console.error('Skipping --post because --local mode does not target a GitHub PR.');
      console.log('\n' + formatted);
      return;
    }
    const res = upsertGitHubPrComment(repoSlug, resolvedPrNumber, formatted);
    console.error(`PR comment ${res.action}: ${res.url}`);
  } else {
    console.log('\n' + formatted);
    if (!config.local && resolvedPrNumber) {
      console.error(`\nDry-run preview only. Re-run with --post to publish to PR #${resolvedPrNumber}.`);
    }
  }
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
