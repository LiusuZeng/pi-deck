# Dependency remediation for #270

Audit observation: 2026-12-05. Baseline:
`0f205d11bc4829eca787706451d01eec918648c4`.

A fresh baseline install reproduced 14 affected packages (1 critical, 11 high,
2 moderate), covering 72 distinct advisory IDs in that audit snapshot. These are
not 72 demonstrated application exploits. After the focused updates below,
a fresh `npm ci` and `npm audit --json` reported **zero known advisories**.
This is a point-in-time dependency result, not a security clearance or release
acceptance. Protected exact-head and resulting-main CI must be verified
separately; see [#270](https://github.com/LiusuZeng/pi-deck/issues/270) for the final
merge disposition. Those CI gates remain pending when this audit record is prepared.

## Updated graph

Only five direct dependency pins change. The remaining affected packages update
through their existing compatible parent ranges; there are no overrides,
`--force`, or `--legacy-peer-deps` exceptions.

| Package          | Before | After  | Dependency path / exposure                                    |
| ---------------- | ------ | ------ | ------------------------------------------------------------- |
| electron         | 42.5.0 | 43.9.1 | Desktop runtime, despite devDependency classification         |
| zod              | 4.4.3  | 4.6.7  | Production IPC, persisted documents and Pi message validation |
| concurrently     | 10.0.3 | 10.1.0 | Development launcher                                          |
| shell-quote      | 1.8.4  | 1.12.0 | concurrently command parsing/quoting                          |
| vite             | 8.1.0  | 8.4.1  | Development server and renderer build                         |
| vitest           | 4.1.9  | 4.1.12 | Test runner                                                   |
| @vitest/mocker   | 4.1.9  | 4.1.12 | Vitest mock handling                                          |
| axios            | 1.18.1 | 1.22.0 | wait-on development-server health check                       |
| follow-redirects | 1.16.0 | 1.16.3 | wait-on → axios                                               |
| joi              | 18.2.3 | 18.3.2 | wait-on options validation                                    |
| postcss          | 8.5.15 | 8.5.34 | Vite CSS processing                                           |
| nanoid           | 3.3.15 | 3.3.20 | PostCSS                                                       |
| source-map-js    | 1.2.1  | 1.3.0  | PostCSS and jsdom → css-tree                                  |
| undici           | 7.28.0 | 7.30.5 | Electron download tooling and jsdom                           |

Vite's Rolldown/Lightning CSS platform packages, Vitest's companion packages and
concurrently's declared support dependencies move with their parent versions.
Unrelated direct dependencies are unchanged.

## Supported runtime choice and reachable surfaces

Electron 42.11.18 is outside the baseline advisory ranges, but its
[official release](https://github.com/electron/electron/releases/tag/v42.11.18)
explicitly marks 42.x end-of-support. Electron's
[support policy](https://www.electronjs.org/docs/latest/tutorial/electron-timelines#version-support-policy)
covers the latest three stable majors: 43, 44 and 45 at this observation.
[43.9.1](https://github.com/electron/electron/releases/tag/v43.9.1) is the smallest
supported-major upgrade, rather than an unnecessary move to 45.
It includes the 43.x mitigation for compromised eMudhra intermediate certificates
([GHSA-jr5w-w6x2-84p9](https://github.com/advisories/GHSA-jr5w-w6x2-84p9)) and the
other Electron findings in the baseline audit.

`src/main/security.ts` and window setup in `src/main/main.ts` enforce sandboxing,
context isolation, disabled Node integration, CSP, denied popups and restricted
navigation/external URL schemes. No application custom-protocol or webview use
was found. These restrictions reduce some attack paths but do not substitute for
Chromium, preload-code-cache or TLS fixes. No permission-policy or IPC redesign
is included in this dependency patch.

Zod's constrained-collection memory-exhaustion advisory
([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)) is fixed
from 4.6.6; this patch pins 4.6.7. Main-process IPC (`registerValidatedIpc`),
workflow-store loading and Pi/provider message parsing reach Zod. Existing schema
collection limits did not make the old implementation safe. Updating Zod does
not place global size limits on every provider payload or JSON parse.

The critical shell-quote finding
([GHSA-pqg4-j6r4-53mv](https://github.com/advisories/GHSA-pqg4-j6r4-53mv)) and parse
complexity finding
([GHSA-395f-4hp3-45gv](https://github.com/advisories/GHSA-395f-4hp3-45gv)) are removed
through concurrently's fixed dependency. `dev:app` supplies fixed command strings;
no application user/provider-content route into shell-quote was identified.
This limits the demonstrated exposure, not the need to patch it.

The remaining paths are build, installation and development/test tooling, not
imports in the shipped renderer/main bundle. The development server uses loopback;
local/browser-origin threats and downloaded input still matter. All reported
paths were updated rather than waived as unreachable.

## Reproduction and evidence

The operator retained before/after audit JSON, advisory IDs/ranges, dependency
paths, registry integrity metadata and official Electron release records.
Fresh installation used Node 22.23.5 and npm 10.9.9. A private npm 11.21.3 generated
the v3 lockfile after npm 10's optional-peer resolver failed with `null.edgesOut`;
normal npm 10 `ci` then succeeded without exceptions. Global tools and CI were
not changed. Typecheck and package formatting also passed locally.

SHA-256 identities:

- Updated `package-lock.json`: `d1eca6532c4d21f41ba8b7750783cf8bcb6d5107fd2b63eeae35b4f12449bbf4`
- Before audit JSON: `1b5239f68a1dd09fe8b685c3f59166868e5f0edd53ae93ab21f9023406918eba`
- After fresh-install audit JSON: `422ce3fe47a1fcf3c64935b514be85fd4371e9157d79fe04be80e3d9be8e2939`

Reproduce against the committed lockfile with `npm ci`, `npm ls --all`, and
`npm audit --json`. New advisories can change later audit results. A new release
still requires the complete [release checklist](../release-checklist.md), including
exact-candidate Electron and authenticated Pi acceptance. Historical v0.6.6
records, tag and assets are unchanged.
