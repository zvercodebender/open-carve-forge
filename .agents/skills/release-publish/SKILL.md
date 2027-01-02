---
name: release-publish
description: Prepare, verify, tag, and publish a semantic version release (vX.Y.Z) to GitHub Pages via .github/workflows/deploy-pages.yml.
---

# Release & GitHub Pages Publish Skill

Run this workflow whenever cutting a new semantic version release (`vMAJOR.MINOR.PATCH`) for OpenCarveForge:

## 1. Pre-Release Readiness Check
- Confirm you are on `main` with a clean working tree (`git status`) and all feature branches merged.
- Verify `docs-sync` and `cam-ts-qa` have already been satisfied for all commits since the previous tag (`git log $(git describe --tags --abbrev=0)..HEAD --oneline`).
- Confirm [docs/ROADMAP.md](../../../docs/ROADMAP.md) accurately reflects completed vs. remaining features for this release.

## 2. Synchronize Package Version Before Tagging
Keep npm metadata and local version fallbacks aligned with the SemVer tag **before** creating the tag (omit the leading `v` in JSON files):
- Update `"version"` in `package.json` to `X.Y.Z`.
- Update both top-level `"version"` and `packages[""].version` in `package-lock.json` to `X.Y.Z`.
- Update the fallback version strings in `vite.config.ts` and `src/cam/post/grbl.ts` to `'vX.Y.Z'`.
- Confirm `public/sitemap.xml` and `README.md` links remain accurate (`https://zvercodebender.github.io/open-carve-forge/`).

## 3. Run the Full Verification Gate
Execute locally before committing or tagging:

```bash
npm run typecheck && npm test && npm run build
```

Verify that:
- TypeScript compiles with zero errors.
- All Vitest suites (including GRBL G-code safety and `.ocf` persistence tests) pass.
- `dist/` builds cleanly and includes `favicon.svg`, `og-preview.png`, `robots.txt`, and `sitemap.xml`.

## 4. Commit Version Bump, Tag, and Push
`.github/workflows/deploy-pages.yml` deploys GitHub Pages **only** on push of a valid SemVer tag matching `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$` (or manual `workflow_dispatch`), and injects `VITE_APP_VERSION=<tag>` so the UI badge and G-code header display `vX.Y.Z` (local builds fall back to `v<package.json version>`).

1. Commit the version bump on `main`:
   ```bash
   git add package.json package-lock.json
   git commit -m "chore: bump version to X.Y.Z"
   ```
2. Create an annotated SemVer tag on that commit:
   ```bash
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   ```
3. Push `main` and the tag together (only when explicitly requested by the user):
   ```bash
   git push origin main vX.Y.Z
   ```

## 5. Post-Publish Verification Notes
- GitHub repository **Settings → Environments → `github-pages`** must allow `v*` as a **Tag** deployment rule (not a Branch rule), and **Settings → Pages → Source** must be set to **GitHub Actions**.
- Confirm the `Deploy to GitHub Pages` workflow succeeds and that `https://zvercodebender.github.io/open-carve-forge/` displays the new `vX.Y.Z` version badge in the UI.
