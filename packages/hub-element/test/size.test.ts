// @vitest-environment node
import { gzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM build script with JSDoc types; the package tsconfig does not cover build/
import { bundle } from '../build/build.mjs';

// The two scripts the package ships, built the way `npm run build` builds them, in memory. The budget is on the self-contained
// script, minified and gzipped.
//
// Why this much: the script bundles React and react-dom so a page needs nothing else (no import map, no bundler, no peer to install).
// Measured at 0.2.2 (the principles, team notes and AI standard editors, the first-run panel, the case disclosure and the evidence kind words, in en, es and pt): 1,529,286 bytes minified, 398,882 gzipped at level 9 (314,565 brotli); both budgets hold, with about 2.6% of headroom each, so the next hub screen will need the budgets raised.
// Measured at 0.2.1 (the appeal reason, cause and settings screens of the hub): 1,467,734 bytes minified, 382,494 gzipped at level 9 (302,931 brotli); both budgets hold.
// Measured on 2026-11-10 (with the third-party licence banners kept): 676,991 bytes minified, 183,555 bytes gzipped at level 9 (155,110 brotli). Of the raw bytes, hub-react is about 290 KB,
// react-dom and react about 220 KB, the hub's stylesheet about 100 KB and the part of core the hub uses about 20 KB. A team that already ships React should use
// @chatwarden/hub-react and pay for the hub alone. The budgets were the measured size plus about 6%; raising one is a decision.
// Raised at 7j to 760 KB raw and 200 KB gzipped: the script bundles hub-react, so the budget has to absorb hub-react's own growth;
// raised at 7j so normal hub growth doesn't break the element.

// Raised to 202 KB gzipped at 0.1.7, approved by the maintainer: the standalone bundle inlines every lazy chunk, so the AI hub
// (lazy in hub-react) counts here in full.
//
// Raised to 240 KB gzipped and 860 KB raw at 0.1.8 (the maintainer's standing rule: a size budget is raised generously with a comment, never trimmed for
// bytes). Measured 218,083 gzipped and 796,576 raw: the standalone bundle inlines every lazy chunk, so the Advanced screen (slow mode and flooding,
// signals), the Person page signal lines and the AI parts all count here in full, and the hub's stylesheet grew with them.
// Raised to 960 KB raw at 0.1.13 (AI levels 3 and 4, release 1): the standalone bundle inlines every lazy chunk, so the gate table and the Person page's "do not
// automate" part count in full, after the appeals and names screens of 0.1.9 had brought it to the old cap (measured 892,021 raw). The gzip budget holds.
// Raised to 264 KB gzipped at 0.2.0 (names and "What the player sees"): the standalone bundle inlines every lazy chunk, so the panel, its words and the shared
// notice code of core's notice-copy subpath count in full (measured 253,777 gzipped, 940,159 raw: the raw cap holds).
// Raised to 400 KB gzipped and 1.5 MB raw at 0.2.0 (Spanish and Portuguese): the standalone script inlines every lazy chunk, so both catalogues of the hub (about 2,260 words each, the hub, the AI parts and the
// privacy parts) count in full, whichever one a page uses: +74 KB gzipped, +312 KB raw (measured 377,273 gzipped, 1,446,564 raw). The script was already past the old caps before them (302,958 gzipped,
// 1,133,896 raw, measured with the catalogues left out): the urgent desk, the rooms, the privacy parts, the filters and the community list all landed since the last raise and this test was not run
// without a built hub. The module export, `dist/index.js`, is the same single file (no code splitting), so a page that wants one language and a small download uses `@chatwarden/hub-react` with its own bundler, where each catalogue is a lazy chunk.
// Raised to 440 KB gzipped at 0.4.0 (game records, 2026-12-03): the standalone script inlines every lazy chunk, so the Game record, the Games lookup, the Person page's Recent games, the case's activity-check words
// and their es and pt catalogues count in full (measured 415,297 gzipped, 1,594,127 raw: the raw cap goes from 1.5 MB to 1.75 MB), by the standing rule to raise a size budget generously with a comment, never to trim for bytes.
const BUDGET_GZIP = 440 * 1024;
const BUDGET_RAW = 1792 * 1024;

interface Built {
  standalone: { text: string; bytes: number; gzip: number };
  module: { text: string; bytes: number; gzip: number };
}

let built: Built;
beforeAll(async () => {
  const { standalone, module } = (await bundle()) as { standalone: Uint8Array; module: Uint8Array };
  const describeOne = (bytes: Uint8Array) => ({ text: Buffer.from(bytes).toString('utf8'), bytes: bytes.byteLength, gzip: gzipSync(bytes, { level: 9 }).byteLength });
  built = { standalone: describeOne(standalone), module: describeOne(module) };
  console.log(`hub-element standalone: ${built.standalone.bytes} bytes minified, ${built.standalone.gzip} bytes gzipped (budget ${BUDGET_GZIP} gzip, ${BUDGET_RAW} raw)`);
  console.log(`hub-element module:     ${built.module.bytes} bytes minified, ${built.module.gzip} bytes gzipped`);
}, 120_000);

describe('bundle size', () => {
  it('the self-contained script is under its gzip and raw budgets', () => {
    expect(built.standalone.gzip).toBeLessThan(BUDGET_GZIP);
    expect(built.standalone.bytes).toBeLessThan(BUDGET_RAW);
    // Not suspiciously small either: React, react-dom and the hub are really in there.
    expect(built.standalone.gzip).toBeGreaterThan(100 * 1024);
  });

  it('the module for bundlers is the same bundle without the registration, so about the same size', () => {
    expect(Math.abs(built.module.bytes - built.standalone.bytes)).toBeLessThan(2 * 1024);
    expect(built.module.gzip).toBeLessThan(BUDGET_GZIP);
  });
});

describe('what is in the scripts', () => {
  it.each(['standalone', 'module'] as const)('%s: imports nothing (it is self-contained), uses no Node builtin, no eval', (name) => {
    const { text } = built[name];
    expect(text).not.toMatch(/\bimport\b[^;"']*?\bfrom\s*["']/);
    expect(text).not.toMatch(/\bimport\s*["'][^"']+["']/);
    expect(text).not.toMatch(/\brequire\(\s*["']/);
    expect(text).not.toMatch(/["']node:[a-z]/);
    expect(text).not.toMatch(/\beval\(|new Function\(/);
  });

  it.each(['standalone', 'module'] as const)('%s: React is bundled, in its production build', (name) => {
    const { text } = built[name];
    expect(text).toContain('react.transitional.element');
    // The development build warns in prose; the production build does not carry that text.
    expect(text).not.toContain('Warning: ReactDOM.render');
    expect(text).not.toContain('Download the React DevTools');
  });

  it.each(['standalone', 'module'] as const)('%s: the hub CSS is inlined as a string, with the tokens on :host', (name) => {
    const { text } = built[name];
    expect(text).toContain('.cw-hub');
    expect(text).toContain(':host');
    expect(text).toContain('--cw-accent');
  });

  it('only the standalone registers the element', () => {
    expect(built.standalone.text).toMatch(/customElements\.define\(/);
    // The module has the define call inside defineChatwardenHub, which it never runs on load: the standalone is the same code
    // plus one call. Their difference is the point: the standalone is longer by that call.
    expect(built.standalone.bytes).toBeGreaterThanOrEqual(built.module.bytes);
  });
});
