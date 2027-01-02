import mermaid from 'mermaid';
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

const MERMAID_DARK_CONFIG = {
  startOnLoad: false,
  securityLevel: 'strict' as const,
  theme: 'dark' as const,
  themeVariables: {
    background: '#0f172a',
    primaryColor: '#1e293b',
    primaryTextColor: '#f1f5f9',
    primaryBorderColor: '#38bdf8',
    lineColor: '#94a3b8',
    secondaryColor: '#0f172a',
    tertiaryColor: '#020617',
    clusterBkg: '#0f172a',
    clusterBorder: '#334155',
    edgeLabelBackground: '#0f172a',
  },
  flowchart: {
    useMaxWidth: true,
    htmlLabels: false,
    curve: 'basis' as const,
  },
};

const MERMAID_LIGHT_CONFIG = {
  startOnLoad: false,
  securityLevel: 'strict' as const,
  theme: 'default' as const,
  themeVariables: {
    primaryColor: '#f0f9ff',
    primaryTextColor: '#0f172a',
    primaryBorderColor: '#0284c7',
    lineColor: '#475569',
    clusterBkg: '#f8fafc',
    clusterBorder: '#cbd5e1',
  },
  flowchart: {
    useMaxWidth: true,
    htmlLabels: false,
    curve: 'basis' as const,
  },
};

// Preload Mermaid v13 themes & diagram engines once at VitePress build startup so
// markdown-it's synchronous fence renderer can emit zero-JS static SVGs for both themes.
for (const cfg of [MERMAID_DARK_CONFIG, MERMAID_LIGHT_CONFIG]) {
  mermaid.initialize(cfg);
  for (const sample of ['flowchart LR\nA-->B', 'sequenceDiagram\nA->>B: ok']) {
    await mermaid.render(`ocf-warm-${cfg.theme}-${Math.random().toString(36).slice(2, 8)}`, sample);
  }
}

let mermaidSeq = 0;

function renderMermaidStaticHtml(source: string): string | null {
  try {
    const seq = ++mermaidSeq;
    mermaid.initialize(MERMAID_DARK_CONFIG);
    const darkSvg = mermaid.renderSync(source, { id: `ocf-mermaid-dark-${seq}` }).svg;
    mermaid.initialize(MERMAID_LIGHT_CONFIG);
    const lightSvg = mermaid.renderSync(source, { id: `ocf-mermaid-light-${seq}` }).svg;

    const darkUri = `data:image/svg+xml;base64,${Buffer.from(darkSvg, 'utf8').toString('base64')}`;
    const lightUri = `data:image/svg+xml;base64,${Buffer.from(lightSvg, 'utf8').toString('base64')}`;

    return (
      `<figure class="ocf-mermaid">\n` +
      `  <img class="ocf-mermaid-dark" src="${darkUri}" alt="Architecture diagram" loading="lazy" />\n` +
      `  <img class="ocf-mermaid-light" src="${lightUri}" alt="Architecture diagram" loading="lazy" />\n` +
      `</figure>\n`
    );
  } catch (err) {
    console.warn('[vitepress-mermaid] Failed to render Mermaid diagram at build time:', err);
    return null;
  }
}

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
  markdown: {
    languages: [
      {
        name: 'gcode',
        scopeName: 'source.gcode',
        aliases: ['nc', 'grbl'],
        patterns: [
          { name: 'comment.line.semicolon.gcode', match: ';.*$' },
          { name: 'comment.block.parentheses.gcode', match: '\\([^)]*\\)' },
          { name: 'keyword.control.gcode', match: '\\b[GM]\\d+(?:\\.\\d+)?\\b' },
          { name: 'entity.name.function.gcode', match: '\\b[FST]\\d+(?:\\.\\d+)?\\b' },
          { name: 'variable.parameter.gcode', match: '\\b[XYZIJKR]-?\\d+(?:\\.\\d+)?\\b' },
        ],
      },
    ],
    config(md) {
      const defaultFence = md.renderer.rules.fence;
      md.renderer.rules.fence = (tokens, idx, options, env, self) => {
        const token = tokens[idx];
        const lang = token.info.trim().split(/\s+/)[0]?.toLowerCase();
        if (lang === 'mermaid') {
          const rendered = renderMermaidStaticHtml(token.content.trim());
          if (rendered) return rendered;
        }
        return defaultFence
          ? defaultFence(tokens, idx, options, env, self)
          : self.renderToken(tokens, idx, options);
      };
    },
  },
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
      { text: 'Workspace', link: '/guides/workspace-and-export' },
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
          { text: 'Workspace, 3D Playback & Export', link: '/guides/workspace-and-export' },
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
