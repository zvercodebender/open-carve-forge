import { describe, expect, it } from 'vitest';
import {
  DOCS_ANCHORS,
  getDocsUrl,
  MODE_DOCS_PATH,
  PUBLISHED_DOCS_ROOT_URL,
} from '../src/utils/docsUrl';

const guideDocs = import.meta.glob('../docs/guides/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

describe('VitePress Docs URL Helper & Parameter Anchors (#30)', () => {
  it('resolves production subpath and root URLs with .html suffixes and #anchors', () => {
    expect(getDocsUrl('', { isDev: false, baseUrl: '/open-carve-forge/' })).toBe(
      '/open-carve-forge/docs/'
    );
    expect(
      getDocsUrl('guides/parameters#safe-z', { isDev: false, baseUrl: '/open-carve-forge/' })
    ).toBe('/open-carve-forge/docs/guides/parameters.html#safe-z');
    expect(
      getDocsUrl('/guides/vcarve', { isDev: false, baseUrl: '/' })
    ).toBe('/docs/guides/vcarve.html');
    expect(
      getDocsUrl('guides/pocket.html#complete-parameter-reference', {
        isDev: false,
        baseUrl: '/open-carve-forge',
      })
    ).toBe('/open-carve-forge/docs/guides/pocket.html#complete-parameter-reference');
  });

  it('falls back gracefully in local dev and honors explicit VITE_DOCS_DEV_URL overrides', () => {
    expect(getDocsUrl('guides/parameters#glue-gap', { isDev: true })).toBe(
      `${PUBLISHED_DOCS_ROOT_URL}guides/parameters.html#glue-gap`
    );
    expect(
      getDocsUrl('guides/vcarve', {
        isDev: true,
        devDocsUrl: 'http://localhost:5174/docs',
      })
    ).toBe('http://localhost:5174/docs/guides/vcarve.html');
  });

  it('sanitizes unsafe schemes and path traversals in docs paths', () => {
    expect(getDocsUrl('javascript:alert(1)', { isDev: false, baseUrl: '/' })).toBe('/docs/');
    expect(getDocsUrl('//evil.example/phish', { isDev: false, baseUrl: '/' })).toBe('/docs/');
    expect(getDocsUrl('../../etc/passwd#foo', { isDev: false, baseUrl: '/' })).toBe(
      '/docs/etc/passwd.html#foo'
    );
  });

  it('maps every OperationMode and core CAM parameter anchor to an existing Markdown doc and heading', () => {
    for (const guidePath of Object.values(MODE_DOCS_PATH)) {
      const key = `../docs/${guidePath}.md`;
      expect(typeof guideDocs[key]).toBe('string');
      expect(guideDocs[key].length).toBeGreaterThan(100);
    }

    const paramsMd = guideDocs['../docs/guides/parameters.md'];
    expect(typeof paramsMd).toBe('string');
    const requiredParameterHeadings = [
      { anchor: DOCS_ANCHORS.safeZ, heading: '### Safe Z' },
      { anchor: DOCS_ANCHORS.workOrigin, heading: '### Work Origin' },
      { anchor: DOCS_ANCHORS.stepover, heading: '### Stepover' },
      { anchor: DOCS_ANCHORS.cleanupDirection, heading: '### Cleanup Direction' },
      { anchor: DOCS_ANCHORS.glueGap, heading: '### Glue Gap' },
      { anchor: DOCS_ANCHORS.topAirGap, heading: '### Top Air Gap' },
      { anchor: DOCS_ANCHORS.rampEntry, heading: '### Ramp Entry' },
      { anchor: DOCS_ANCHORS.holdingTabs, heading: '### Holding Tabs' },
    ];

    for (const { anchor, heading } of requiredParameterHeadings) {
      expect(anchor).toMatch(/^guides\/parameters#[a-z0-9-]+$/);
      expect(paramsMd).toContain(heading);
    }
  });
});
