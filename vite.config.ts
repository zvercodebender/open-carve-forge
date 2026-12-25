import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;

function normalizeBase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') return '/';
  const collapsed = `/${trimmed}/`.replace(/\/+/g, '/');
  return collapsed;
}

function resolvePagesBase(): string {
  if (env?.VITE_BASE) {
    return normalizeBase(env.VITE_BASE);
  }
  if (env?.GITHUB_ACTIONS) {
    const repoName = env.GITHUB_REPOSITORY?.split('/')[1]?.trim() || 'open-carve-forge';
    return normalizeBase(`/${repoName}/`);
  }
  return '/';
}

function resolveAppVersion(): string {
  const explicit = env?.VITE_APP_VERSION?.trim();
  if (explicit) return explicit;
  if (env?.GITHUB_REF_TYPE === 'tag' && env?.GITHUB_REF_NAME?.trim()) {
    return env.GITHUB_REF_NAME.trim();
  }
  const pkgVersion = env?.npm_package_version?.trim();
  return pkgVersion ? `v${pkgVersion}-dev` : 'v0.2.0-dev';
}

const base = resolvePagesBase();
const appVersion = resolveAppVersion();

export default defineConfig({
  base,
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [react()],
  worker: {
    format: 'es',
  },
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three', '@react-three/fiber', '@react-three/drei'],
        },
      },
    },
  },
});
