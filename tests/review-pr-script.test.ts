import { describe, expect, it } from 'vitest';
import {
  AI_REVIEW_MARKER,
  buildReviewPrompt,
  formatOllamaError,
  formatPrReviewComment,
  normalizeOllamaHost,
  parseCliArgs,
  parseModelList,
  parseOllamaNdjson,
  parseUnifiedDiffToFiles,
  priorityOfFile,
  resolveModelName,
  selectDiffFiles,
} from '../scripts/review-pr.mjs';

describe('Ollama PR review script helpers (scripts/review-pr.mjs)', () => {
  it('normalizes Ollama host URLs for Rancher Ingress, bare host:port, and trailing slashes', () => {
    expect(normalizeOllamaHost('https://ollama.homelab.local///')).toBe(
      'https://ollama.homelab.local'
    );
    expect(normalizeOllamaHost('10.0.0.42:11434/')).toBe('http://10.0.0.42:11434');
    expect(normalizeOllamaHost('')).toBe('http://127.0.0.1:11434');
  });

  it('resolves model aliases and supports repeatable or comma-separated multi-model selection', () => {
    expect(resolveModelName('fast')).toBe('qwen2.5-coder:3b');
    expect(resolveModelName('balanced')).toBe('qwen2.5-coder:7b');
    expect(resolveModelName('deep')).toBe('qwen2.5-coder:14b');
    expect(resolveModelName('max')).toBe('qwen2.5-coder:32b');
    expect(resolveModelName('llama')).toBe('llama3.2:latest');
    expect(resolveModelName('deepseek-coder-v2:16b')).toBe('deepseek-coder-v2:16b');

    expect(parseModelList(['fast,llama', 'deep', 'fast'])).toEqual([
      'qwen2.5-coder:3b',
      'llama3.2:latest',
      'qwen2.5-coder:14b',
    ]);

    const defaults = parseCliArgs([], {});
    expect(defaults.model).toBe('qwen2.5-coder:3b');
    expect(defaults.models).toEqual(['qwen2.5-coder:3b']);
    expect(defaults.numCtx).toBe(8192);
    expect(defaults.maxOutputTokens).toBe(1024);

    const multi = parseCliArgs(
      [
        '20',
        '--post',
        '--model',
        'fast,llama',
        '--model',
        'deepseek-coder-v2:16b',
        '--fallback-model',
        'balanced',
        '--num-ctx',
        '65536',
        '--max-tokens',
        '1500',
        '--timeout',
        '1200',
      ],
      { OLLAMA_HOST: 'https://ollama.cluster.local/' }
    );
    expect(multi.prNumber).toBe(20);
    expect(multi.post).toBe(true);
    expect(multi.host).toBe('https://ollama.cluster.local');
    expect(multi.models).toEqual([
      'qwen2.5-coder:3b',
      'llama3.2:latest',
      'deepseek-coder-v2:16b',
    ]);
    expect(multi.model).toBe('qwen2.5-coder:3b');
    expect(multi.fallbackModel).toBe('qwen2.5-coder:7b');
    expect(multi.numCtx).toBe(65536);
    expect(multi.maxOutputTokens).toBe(1500);
    expect(multi.timeoutSec).toBe(1200);

    expect(() => parseCliArgs(['--unknown-flag'])).toThrow(/Unknown argument/);
  });

  it('produces actionable error messages for unreachable host, DNS, TLS, timeout, auth, 404, and 504', () => {
    const ctx = { host: 'https://ollama.cluster.local', model: 'qwen2.5-coder:7b', timeoutSec: 300 };

    expect(formatOllamaError({ code: 'ECONNREFUSED', message: 'connect refused' }, ctx)).toContain(
      'Cannot connect to Ollama'
    );
    expect(formatOllamaError({ code: 'ENOTFOUND', message: 'getaddrinfo' }, ctx)).toContain(
      'DNS lookup failed'
    );
    expect(
      formatOllamaError({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed' }, ctx)
    ).toContain('NODE_EXTRA_CA_CERTS');
    expect(formatOllamaError({ code: 'ETIMEDOUT', message: 'timeout' }, ctx)).toContain(
      'timed out after 300s'
    );
    expect(formatOllamaError({ status: 401, message: 'unauthorized' }, ctx)).toContain(
      'OLLAMA_API_KEY'
    );
    expect(formatOllamaError({ status: 404, message: 'not found' }, ctx)).toContain('/api/pull');
    expect(formatOllamaError({ status: 504, message: 'gateway timeout' }, ctx)).toContain(
      'proxy-read-timeout'
    );
  });

  it('accumulates streamed Ollama NDJSON chunks and surfaces stream errors', () => {
    const ndjson = [
      JSON.stringify({ message: { content: '### Summary\n' }, done: false }),
      JSON.stringify({ message: { content: 'Looks safe.' }, done: false }),
      JSON.stringify({
        message: { content: '' },
        done: true,
        prompt_eval_count: 420,
        eval_count: 85,
      }),
    ].join('\n');

    expect(parseOllamaNdjson(ndjson)).toEqual({
      content: '### Summary\nLooks safe.',
      promptTokens: 420,
      completionTokens: 85,
    });

    expect(() =>
      parseOllamaNdjson(JSON.stringify({ error: 'model not found' }))
    ).toThrow(/model not found/);
  });

  it('prioritizes GRBL/CNC safety and performance-critical CAM solvers ahead of worker, UI, and docs', () => {
    expect(priorityOfFile('src/cam/post/grbl.ts')).toBe(0);
    expect(priorityOfFile('src/cam/preflight.ts')).toBe(0);
    expect(priorityOfFile('src/cam/arcs.ts')).toBe(0);
    expect(priorityOfFile('src/cam/solvers/vcarve.ts')).toBe(1);
    expect(priorityOfFile('src/cam/optimize.ts')).toBe(1);
    expect(priorityOfFile('src/workers/cam.worker.ts')).toBe(2);
    expect(priorityOfFile('src/store/projectStore.ts')).toBe(3);
    expect(priorityOfFile('src/App.tsx')).toBe(4);
    expect(priorityOfFile('tests/grbl-safety.test.ts')).toBe(5);
    expect(priorityOfFile('scripts/review-pr.mjs')).toBe(6);
    expect(priorityOfFile('README.md')).toBe(7);

    const selection = selectDiffFiles([
      { filename: 'package-lock.json', status: 'modified', additions: 500, deletions: 10, patch: '+lock' },
      { filename: 'docs/screenshots/workspace-split-inlay.png', status: 'modified', patch: '' },
      { filename: 'README.md', status: 'modified', additions: 5, deletions: 1, patch: '+docs' },
      { filename: 'src/cam/solvers/vcarve.ts', status: 'modified', additions: 20, deletions: 2, patch: '+solver' },
      { filename: 'src/cam/post/grbl.ts', status: 'modified', additions: 5, deletions: 1, patch: '+grbl' },
      { filename: 'binary.dat', status: 'modified', additions: 1, deletions: 0, patch: 'abc\0def' },
    ]);

    expect(selection.skipped).toEqual([
      'package-lock.json',
      'docs/screenshots/workspace-split-inlay.png',
      'binary.dat',
    ]);
    expect(selection.warnings.length).toBe(1);
    expect(selection.diffChunks).toHaveLength(3);
    expect(selection.diffChunks[0]).toContain('src/cam/post/grbl.ts');
    expect(selection.diffChunks[1]).toContain('src/cam/solvers/vcarve.ts');
    expect(selection.diffChunks[2]).toContain('README.md');
  });

  it('truncates oversized files and omits trailing files when hitting maxDiffChars', () => {
    const bigPatch = '+'.repeat(1500);
    const selection = selectDiffFiles(
      [
        { filename: 'src/cam/engine.ts', status: 'modified', additions: 100, deletions: 0, patch: bigPatch },
        { filename: 'README.md', status: 'modified', additions: 10, deletions: 0, patch: '+'.repeat(200) },
      ],
      { maxPerFileChars: 800, maxDiffChars: 950 }
    );

    expect(selection.truncatedFiles).toContain('src/cam/engine.ts');
    expect(selection.omittedFiles).toContain('README.md');
  });

  it('parses unified git diff output into structured per-file patches', () => {
    const sampleDiff = [
      'diff --git a/src/cam/cad.ts b/src/cam/cad.ts',
      'index 1111111..2222222 100644',
      '--- a/src/cam/cad.ts',
      '+++ b/src/cam/cad.ts',
      '@@ -1,2 +1,3 @@',
      ' const a = 1;',
      '+const b = 2;',
      '-const old = 0;',
      'diff --git a/newfile.md b/newfile.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/newfile.md',
      '@@ -0,0 +1 @@',
      '+hello',
    ].join('\n');

    const files = parseUnifiedDiffToFiles(sampleDiff);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({
      filename: 'src/cam/cad.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
    });
    expect(files[1]).toMatchObject({
      filename: 'newfile.md',
      status: 'added',
      additions: 1,
      deletions: 0,
    });
  });

  it('builds prompts and single/multi-model PR comments containing the upsert marker', () => {
    const files = [
      { filename: 'src/cam/post/grbl.ts', status: 'modified', additions: 3, deletions: 1, patch: '+G21' },
    ];
    const selection = selectDiffFiles(files);
    const prompt = buildReviewPrompt({
      targetLabel: 'Pull Request #20',
      title: 'Test PR',
      body: 'Body details',
      allFiles: files,
      selection,
    });
    expect(prompt).toContain('Pull Request #20: Test PR');
    expect(prompt).toContain('src/cam/post/grbl.ts');

    const singleComment = formatPrReviewComment({
      model: 'qwen2.5-coder:3b',
      shortSha: 'abc1234',
      reviewText: '## Summary\nLooks good.',
      selection,
      elapsedSec: 4.2,
    });
    expect(singleComment).toContain(AI_REVIEW_MARKER);
    expect(singleComment).toContain('`qwen2.5-coder:3b`');
    expect(singleComment).toContain('4.2s');

    const multiComment = formatPrReviewComment({
      model: 'qwen2.5-coder:3b + llama3.2:latest',
      shortSha: 'abc1234',
      reviewText: '',
      selection,
      modelReviews: [
        { model: 'qwen2.5-coder:3b', reviewText: '## Summary\nCoder OK.', elapsedSec: 12.1 },
        { model: 'llama3.2:latest', reviewText: '## Summary\nLlama OK.', elapsedSec: 8.4 },
      ],
    });
    expect(multiComment).toContain(AI_REVIEW_MARKER);
    expect(multiComment).toContain('Automated Multi-Model AI Review');
    expect(multiComment).toContain('### Model: `qwen2.5-coder:3b`');
    expect(multiComment).toContain('### Model: `llama3.2:latest`');
    expect(multiComment).toContain('20.5s');
  });
});
