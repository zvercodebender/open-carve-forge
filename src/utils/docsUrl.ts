import { OperationMode } from '../cam/types';

/** Fallback hosted GitHub Pages docs root used during local `npm run dev` when `VITE_DOCS_DEV_URL` is unset. */
export const PUBLISHED_DOCS_ROOT_URL =
  'https://zvercodebender.github.io/open-carve-forge/docs/';

/**
 * Canonical relative paths (and `#anchor` fragments) into the VitePress User Manual.
 * Shared across the top-bar Docs button and inline parameter `?` tooltips (#16).
 */
export const DOCS_ANCHORS = {
  home: '',
  parameters: 'guides/parameters',
  safeZ: 'guides/parameters#safe-z',
  workOrigin: 'guides/parameters#work-origin',
  stepover: 'guides/parameters#stepover',
  cleanupDirection: 'guides/parameters#cleanup-direction',
  glueGap: 'guides/parameters#glue-gap',
  topAirGap: 'guides/parameters#top-air-gap',
  rampEntry: 'guides/parameters#ramp-entry',
  holdingTabs: 'guides/parameters#holding-tabs',
  operations: 'guides/operations-and-contours',
  twoSidedFlip: 'guides/operations-and-contours#_5-two-sided-job-flip-xy-job-tiling-stock-machine',
  vcarve: 'guides/vcarve',
  inlayFemale: 'guides/inlay-female-pocket',
  inlayMale: 'guides/inlay-male-plug',
  pocket: 'guides/pocket',
  profile: 'guides/profile',
  relief: 'guides/relief',
} as const;

/** Maps each `OperationMode` to its dedicated VitePress How-To Guide path. */
export const MODE_DOCS_PATH: Record<OperationMode, string> = {
  vcarve: DOCS_ANCHORS.vcarve,
  inlay_female_pocket: DOCS_ANCHORS.inlayFemale,
  inlay_male_plug: DOCS_ANCHORS.inlayMale,
  pocket: DOCS_ANCHORS.pocket,
  profile: DOCS_ANCHORS.profile,
  relief: DOCS_ANCHORS.relief,
};

export interface DocsUrlOptions {
  /** Overrides `import.meta.env.BASE_URL` (e.g. `'/open-carve-forge/'` or `'/'`). */
  baseUrl?: string;
  /** Overrides `import.meta.env.DEV` for deterministic testing. */
  isDev?: boolean;
  /** Optional local VitePress dev server root (e.g. `'http://localhost:5174/docs/'`). */
  devDocsUrl?: string;
}

function normalizeTrailingSlash(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '/';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

/**
 * Sanitizes a relative documentation path (and optional `#hash` fragment) so untrusted
 * strings cannot inject external origins, `javascript:` URIs, or `..` path traversals.
 * Appends `.html` to extensionless page paths for consistent GitHub Pages + VitePress routing.
 */
function sanitizeDocsRelativePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//')) {
    return '';
  }

  const hashIdx = trimmed.indexOf('#');
  const rawRoute = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const rawHash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';

  const segments = rawRoute
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .map((seg) => seg.replace(/[^a-zA-Z0-9._-]/g, ''));

  const cleanHash = rawHash.replace(/[^a-zA-Z0-9_-]/g, '');
  const hashSuffix = cleanHash ? `#${cleanHash}` : '';

  if (segments.length === 0) {
    return hashSuffix;
  }

  let route = segments.join('/');
  if (!route.endsWith('.html')) {
    route = `${route}.html`;
  }

  return `${route}${hashSuffix}`;
}

/**
 * Resolves a full URL into the OpenCarveForge VitePress User Manual (`/docs/`).
 *
 * - **Production builds (GitHub Pages / `vite preview`):** Resolves relative to
 *   `import.meta.env.BASE_URL` (e.g. `/open-carve-forge/docs/guides/vcarve.html`).
 * - **Local `npm run dev`:** Uses `VITE_DOCS_DEV_URL` when configured (e.g.
 *   `http://localhost:5174/docs/`), otherwise falls back gracefully to the published
 *   GitHub Pages docs URL so links always open working documentation.
 *
 * @param path Optional relative doc path with optional `#anchor` (e.g. `'guides/parameters#safe-z'`).
 * @param options Optional environment overrides for unit testing.
 * @returns Safe, ready-to-use `href` string for `<a href={...}>`.
 */
export function getDocsUrl(path = '', options?: DocsUrlOptions): string {
  const metaEnv = (
    import.meta as unknown as {
      env?: { BASE_URL?: string; DEV?: boolean; VITE_DOCS_DEV_URL?: string };
    }
  ).env;

  const isDev = options?.isDev ?? Boolean(metaEnv?.DEV);
  const devDocsUrl = (options?.devDocsUrl ?? metaEnv?.VITE_DOCS_DEV_URL ?? '').trim();
  const baseUrl = options?.baseUrl ?? metaEnv?.BASE_URL ?? '/';

  const rel = sanitizeDocsRelativePath(path);

  if (isDev) {
    const devRoot = devDocsUrl ? normalizeTrailingSlash(devDocsUrl) : PUBLISHED_DOCS_ROOT_URL;
    return `${devRoot}${rel}`;
  }

  const appBase = normalizeTrailingSlash(baseUrl);
  const docsRoot = appBase === '/' ? '/docs/' : `${appBase}docs/`;
  return `${docsRoot}${rel}`;
}
