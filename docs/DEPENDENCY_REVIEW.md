# Upstream Dependency and License Review

**Project:** NEXORA  
**Upstream:** `fellarrusto/cloudflare-telegram-bot`  
**Reviewed commit:** `43f8936393ec4bbc06a9e7fb3e267eed766a3541`  
**Review date:** 2026-12-03  
**Status:** HOLD — inventory and advisory triage only

## 1. Scope and method

This review parses the two committed npm lockfiles from the pinned upstream commit. It is a static inventory and advisory triage, not a local install, `npm audit`, OSV scan, SBOM validation, build, or penetration test.

- Root `package-lock.json`: lockfile v3, 107 package entries (excluding the root package).
- `ui/package-lock.json`: lockfile v3, 130 package entries (excluding the root package).
- Total: 237 locked package entries across the two independent dependency trees.
- Root direct dependencies: Hono.
- Root development dependencies: Cloudflare Workers Types, TypeScript, Wrangler.
- UI direct dependency: Vue.
- UI development dependencies: Tailwind Vite plugin, Vue Vite plugin, Tailwind CSS, TypeScript, Vite, Vue TypeScript checker.

Package counts are inventory counts, not vulnerability counts.

## 2. Notable locked versions

| Component | Locked version | Review |
|---|---:|---|
| hono | 4.12.26 | Below 4.13.16; affected by the wildcard middleware routing advisory described below. Verify exploitability against the exact route composition and add regression tests before adoption. |
| wrangler | 3.114.17 | Exact patched Wrangler 3 release for GHSA-36p8-mvp6-cv38. Keep at or above the patched version if remaining on Wrangler 3; do not downgrade. |
| vite | 5.4.21 | Legacy 5.x line; current advisory sources report multiple later-disclosed issues and no maintained 5.x security update. Upgrade planning is required before using the dev server or build pipeline. |
| vue | 3.5.38 | No specific Vue advisory is asserted by this inventory; still require a fresh scanner run at the selected release. |
| tailwindcss | 4.3.1 | No specific Tailwind advisory is asserted by this inventory; still require a fresh scanner run. |
| typescript | 5.9.3 | Locked in both dependency trees; validate compatibility after framework upgrades. |
| @cloudflare/workers-types | 4.20260617.1 | Locked version satisfies the broad declared range; verify compatibility with selected Wrangler/runtime versions. |

## 3. Advisory triage

### DEP-001 — Hono wildcard middleware routing advisory

- **Severity:** High pending exploitability verification
- **Locked version:** `hono@4.12.26`
- **Advisory:** [GHSA-h7mg-cq63-vhpq](https://github.com/honojs/hono/security/advisories/GHSA-h7mg-cq63-vhpq) / CVE-2026-126358
- **Affected range:** Hono >=4.1.4 and <4.13.16
- **Patched version:** 4.13.16
- **Why this matters here:** The admin router registers wildcard middleware with `admin.use("*", ...)`, then the application mounts that router under `/api/admin`. The advisory describes cases where RegExpRouter can skip wildcard middleware for certain route-pattern combinations and encoded line terminators. This source pattern warrants a targeted regression test; do not assume every request is exploitable solely from the version number.
- **Required action:** Upgrade to a currently supported patched Hono release after compatibility review. Add route tests proving every admin endpoint, including encoded and alternate path forms, remains behind authentication. Consider explicit route-level guards and deny-by-default middleware.
- **Gate:** No adoption until tests prove unauthenticated requests cannot reach any admin handler.

### DEP-002 — Wrangler Pages deploy command injection (patched lockfile version)

- **Severity:** High advisory; locked version is patched
- **Locked version:** `wrangler@3.114.17`
- **Advisory:** [GHSA-36p8-mvp6-cv38](https://github.com/cloudflare/workers-sdk/security/advisories/GHSA-36p8-mvp6-cv38) / CVE-2026-0933
- **Affected Wrangler 3 range:** 3.0.0 through 3.114.16
- **Patched Wrangler 3 version:** 3.114.17
- **Assessment:** The lockfile pins the first patched Wrangler 3 release. The advisory concerns `wrangler pages deploy` and attacker-controlled `--commit-hash`; the template's documented deploy command is `wrangler deploy`, not `wrangler pages deploy`. This is not a finding that the pinned version is vulnerable.
- **Required action:** Preserve the lockfile pin or move to a supported patched Wrangler release. Do not feed untrusted commit hashes into deployment commands. Review CI/deployment scripts before adoption.

### DEP-003 — Vite 5.4.21 legacy dependency line

- **Severity:** High supply-chain maintenance concern; exact exploitability depends on how the dev server is exposed
- **Locked version:** `vite@5.4.21`
- **Evidence:** The UI lockfile pins Vite 5.4.21. Current advisory tracking identifies multiple later-disclosed issues affecting this legacy release line, including dev-server file disclosure / command-execution classes in specific configurations. The dev server is a development tool, but exposure to untrusted networks or CI increases risk.
- **Required action:** Move to a maintained Vite line after reviewing Vue plugin compatibility, Node support, Cloudflare build behavior, and lockfile reproducibility. Do not expose `vite dev` to public/untrusted networks. Add CI build and typecheck tests.
- **Important limitation:** This document does not claim that a particular Vite exploit is reachable in the production Worker. A fresh package scanner and configuration-specific review are required.

## 4. License inventory observations

The root lockfile includes MIT, Apache-2.0, ISC, BSD, Unlicense, and LGPL-3.0-or-later license metadata. The UI lockfile includes MIT, Apache-2.0, ISC, BSD, and MPL-2.0 metadata. In particular:

- Root lockfile: 8 package entries identify LGPL-3.0-or-later (plus combined license expressions).
- UI lockfile: 12 package entries identify MPL-2.0.
- Upstream application license is MIT, Copyright (c) 2026 Filippo Leonelli.

These counts are package metadata observations, not legal conclusions. Before redistributing a derived application, generate a complete third-party notices/SBOM report, verify license expressions against package metadata, and retain upstream MIT notices for any reused upstream source. Review LGPL/MPL obligations with counsel if distribution or modification triggers them.

## 5. Required reproducible dependency gate

Before adopting any code:

1. Create a clean isolated checkout at the pinned commit.
2. Run `npm ci` at the root and `npm ci` in `ui/` only in an isolated disposable environment.
3. Run supported vulnerability scanners against both lockfiles; save machine-readable output and timestamps.
4. Generate an SBOM (CycloneDX or SPDX) for both dependency trees.
5. Review direct and transitive advisories, reachability, exploit preconditions, and patched versions.
6. Upgrade Hono and Vite on a dedicated branch; retain the patched Wrangler floor.
7. Run typecheck, UI build, unit/integration tests, and route-auth regression tests.
8. Review all license expressions and produce third-party notices.
9. Hash and retain lockfiles, scanner reports, SBOMs, build logs, and test reports.

## 6. Current conclusion

Dependency adoption is **not approved**. Hono requires a security upgrade and middleware regression tests; Vite requires a maintained-line upgrade and isolated validation; Wrangler is already pinned at the cited patched 3.x release. No packages were installed, no scanner was run, and no application code or production Worker was changed.
