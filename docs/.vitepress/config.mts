import { defineConfig } from 'vitepress';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;

function normalizeBase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') return '/';
  return `/${trimmed}/`.replace(/\/+/g, '/');
}

function resolveDocsBase(): string {
  if (env?.VITE_DOCS_BASE) {
    return normalizeBase(env.VITE_DOCS_BASE);
  }
  if (env?.VITE_BASE) {
    const appBase = normalizeBase(env.VITE_BASE);
    return appBase === '/' ? '/docs/' : `${appBase}docs/`;
  }
  if (env?.GITHUB_ACTIONS) {
    const repoName = env.GITHUB_REPOSITORY?.split('/')[1]?.trim() || 'open-carve-forge';
    return normalizeBase(`/${repoName}/docs/`);
  }
  return '/docs/';
}

const docsBase = resolveDocsBase();
const appRootLink = docsBase.replace(/docs\/$/, '') || '/';

export default defineConfig({
  title: 'OpenCarveForge Docs',
  description:
    'User manual, operation guides, and CNC CAM parameter reference for OpenCarveForge — browser-only 2.5D V-carving, prismatic inlays, pocketing, and 3D relief G-code for GRBL & CNCjs.',
  base: docsBase,
  outDir: '../dist/docs',
  appearance: 'dark',
  lastUpdated: true,
  cleanUrls: false,
  ignoreDeadLinks: [/^http:\/\/localhost/, /^\.\.\/src\//],
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${appRootLink}favicon.svg` }],
  ],
  themeConfig: {
    siteTitle: 'OpenCarveForge',
    search: {
      provider: 'local',
      options: {
        detailedView: true,
      },
    },
    nav: [
      { text: 'Guides', link: '/guides/vcarve' },
      { text: 'Parameters', link: '/guides/parameters' },
      { text: 'Workflows', link: '/guides/operations-and-contours' },
      { text: 'Roadmap', link: '/ROADMAP' },
      { text: 'Launch App ↗', link: appRootLink, target: '_self' },
    ],
    sidebar: [
      {
        text: 'Getting Started',
        items: [
          { text: 'Overview', link: '/' },
          { text: 'CAM Parameter Glossary', link: '/guides/parameters' },
          { text: 'Operations, Layers & Templates', link: '/guides/operations-and-contours' },
        ],
      },
      {
        text: 'Operation Mode Guides',
        items: [
          { text: 'V-Carve (Medial Axis)', link: '/guides/vcarve' },
          { text: 'Prismatic Inlay — Female Pocket', link: '/guides/inlay-female-pocket' },
          { text: 'Prismatic Inlay — Male Plug', link: '/guides/inlay-male-plug' },
          { text: '2D Pocket (+ Rest Machining)', link: '/guides/pocket' },
          { text: '2D Profile Cutout (+ Tabs)', link: '/guides/profile' },
          { text: '3D Relief Carving', link: '/guides/relief' },
        ],
      },
      {
        text: 'Architecture & Project',
        items: [
          { text: 'Feature Roadmap', link: '/ROADMAP' },
          { text: 'Architecture Context', link: '/ARCHITECTURE_CONTEXT' },
          { text: 'Third-Party Notices', link: '/THIRD_PARTY_NOTICES' },
        ],
      },
    ],
    socialLinks: [
      { icon: 'github', link: 'https://github.com/zvercodebender/open-carve-forge' },
    ],
    editLink: {
      pattern: 'https://github.com/zvercodebender/open-carve-forge/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },
    outline: {
      level: [2, 3],
      label: 'On this page',
    },
    footer: {
      message: 'OpenCarveForge — Zero-install 2.5D CNC CAM for GRBL 1.1+ & CNCjs (GPL-3.0-or-later).',
      copyright: 'All internal CAM geometry uses millimeters (mm) with Z = 0.0 at top-of-stock.',
    },
  },
});
