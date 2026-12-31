import { describe, expect, it } from 'vitest';
import indexHtml from '../index.html?raw';
import ciYml from '../.github/workflows/ci.yml?raw';
import deployPagesYml from '../.github/workflows/deploy-pages.yml?raw';

const srcFiles = import.meta.glob<string>('../src/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('CSP, Workflow & DOM Security Hardening (#62)', () => {
  it('declares a strict production Content-Security-Policy meta tag in index.html', () => {
    const match = indexHtml.match(
      /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*\/?>/i
    );
    expect(match).not.toBeNull();
    const policy = match![1];

    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("worker-src 'self' blob:");
    expect(policy).toContain("img-src 'self' data: blob:");
    expect(policy).toContain("style-src 'self' 'unsafe-inline'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'self'");
    expect(policy).toContain("form-action 'self'");

    // Never allow unsafe-eval or inline script execution in production
    expect(policy).not.toContain("'unsafe-eval'");
    const scriptSrc = policy
      .split(';')
      .map((s: string) => s.trim())
      .find((s: string) => s.startsWith('script-src '));
    expect(scriptSrc).toBe("script-src 'self'");
    // frame-ancestors is ignored in <meta> CSP and triggers browser warnings
    expect(policy).not.toContain('frame-ancestors');
  });

  it('hardens deploy-pages.yml and ci.yml with env-passed expressions, job permissions, and Node 22', () => {
    expect(deployPagesYml).toContain('TAG_NAME: ${{ github.ref_name }}');
    expect(deployPagesYml).toContain('node-version: 22');
    // Ensure github.ref_name is not interpolated directly inside shell quotes
    expect(deployPagesYml).not.toMatch(/["']\$\{\{\s*github\.ref_name\s*\}\}["']/);
    expect(deployPagesYml).not.toMatch(/Tag '\$\{\{\s*github\.ref_name\s*\}\}'/);

    expect(ciYml).toContain('node-version: 22');
    expect(ciYml).toContain('OUTCOME_TYPECHECK: ${{ steps.typecheck.outcome }}');
  });

  it('keeps src/ free of dangerous raw HTML or dynamic code execution sinks', () => {
    const entries = Object.entries(srcFiles);
    expect(entries.length).toBeGreaterThan(20);
    const forbidden = [
      /\bdangerouslySetInnerHTML\b/,
      /\.innerHTML\s*=/,
      /\beval\s*\(/,
      /\bnew\s+Function\s*\(/,
    ];
    for (const [file, content] of entries) {
      for (const pattern of forbidden) {
        expect(pattern.test(content), `${file} matched forbidden sink ${pattern}`).toBe(false);
      }
    }
  });
});
