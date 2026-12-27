import { describe, expect, it } from 'vitest';
import {
  AI_REVIEW_MARKER,
  buildReviewPrompt,
  formatPrReviewComment,
  normalizeOllamaHost,
  parseCliArgs,
  parseOllamaNdjson,
  parseUnifiedDiffToFiles,
  priorityOfFile,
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

  it('parses CLI flags and environment defaults cleanly', () => {
    const defaults = parseCliArgs([], {});
    expect(defaults.model).toBe('qwen2.5-coder:3b');
    expect(defaults.numCtx).toBe(8192);
    expect(defaults.maxOutputTokens).toBe(1024);

    const cfg = parseCliArgs(
      ['20', '--post', '--model', 'qwen2.5-coder:32b', '--num-ctx', '65536', '--max-tokens', '1500', '--timeout', '1200'],
      { OLLAMA_HOST: 'https://ollama.cluster.local/' }
    );
    expect(cfg.prNumber).toBe(20);
    expect(cfg.post).toBe(true);
    expect(cfg.host).toBe('https://ollama.cluster.local');
    expect(cfg.model).toBe('qwen2.5-coder:32b');
    expect(cfg.numCtx).toBe(65536);
    expect(cfg.maxOutputTokens).toBe(1500);
    expect(cfg.timeoutSec).toBe(1200);

    expect(() => parseCliArgs(['--unknown-flag'])).toThrow(/Unknown argument/);
  });

  it('accumulates streamed Ollama NDJSON chunks and surfaces stream errors', () => {
    const ndjson = [
      JSON.stringify({ message: { content: '### Summary\n' }, done: false }),
      JSON.stringify({ message: { content: 'Looks safe.' }, done: false }),
      JSON.stringify({ message: { content: '' }, done: true, prompt_eval_count: 420, eval_count: 85 }),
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

  it('prioritizes src/cam and workers ahead of docs and skips lockfiles/screenshots', () => {
    expect(priorityOfFile('src/cam/post/grbl.ts')).toBeLessThan(
      priorityOfFile('src/workers/cam.worker.ts')
    );
    expect(priorityOfFile('src/workers/cam.worker.ts')).toBeLessThan(
      priorityOfFile('README.md')
    );

    const selection = selectDiffFiles([
      { filename: 'package-lock.json', status: 'modified', additions: 500, deletions: 10, patch: '+lock' },
      { filename: 'docs/screenshots/workspace-split-inlay.png', status: 'modified', patch: '' },
      { filename: 'README.md', status: 'modified', additions: 5, deletions: 1, patch: '+docs' },
      { filename: 'src/cam/solvers/vcarve.ts', status: 'modified', additions: 20, deletions: 2, patch: '+solver' },
    ]);

    expect(selection.skipped).toEqual([
      'package-lock.json',
      'docs/screenshots/workspace-split-inlay.png',
    ]);
    expect(selection.diffChunks).toHaveLength(2);
    expect(selection.diffChunks[0]).toContain('src/cam/solvers/vcarve.ts');
    expect(selection.diffChunks[1]).toContain('README.md');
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

  it('builds prompts and idempotent PR comments containing the upsert marker', () => {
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

    const comment = formatPrReviewComment({
      model: 'qwen2.5-coder:32b',
      shortSha: 'abc1234',
      reviewText: '### Summary\nLooks good.',
      selection,
      elapsedSec: 4.2,
    });
    expect(comment).toContain(AI_REVIEW_MARKER);
    expect(comment).toContain('`qwen2.5-coder:32b`');
    expect(comment).toContain('`abc1234`');
    expect(comment).toContain('4.2s');
  });
});
