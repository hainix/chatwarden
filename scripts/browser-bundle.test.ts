// Proof that the kit runs in a browser: core + matcher (with the synthetic pack) + store-memory are bundled by esbuild for
// `platform: 'browser'`, built from the packages' dist through their package exports exactly as a consumer's bundler would,
// and the result runs in a vm context that has only browser-like globals (no process, Buffer, require or module).
//
// Needs the packages built (`npm run build`; CI's check job builds in `check:pack` before `npm test`).
//
// Two builds of the same entry (scripts/browser-entry.ts, same options, no externals):
//   - ESM, unminified: the shipped shape. Scanned for Node specifiers, and the guarded `process.getBuiltinModule` lookup.
//   - IIFE (global name `CW`), minified: what runs in the vm, and what the size is measured on. An ES module would need
//     `vm.SourceTextModule`, which needs `node --experimental-vm-modules` on the vitest worker (a repo-wide config change
//     for one test); a classic script runs cleanly on Node 22.13 and 24 with no flag and is the same code in a different wrapper.
//
// The signal service (core/src/signalService.ts and signalCounts.ts, with the in-memory store's signal methods) is server-only too, and is left out
// the same way: the kit loads the service with a dynamic `import()` only for a store that keeps signals (an in-memory store has the methods only
// through `withMemorySignals`), and the plugin keeps that import, its names in `export * as core` and `withMemorySignals` out of the size build.
// The declarations (profile.signals validation) and the pacer stay in: the profile and the chat path need them.
//
// The game record service (core/src/gameService.ts, `cw.games`) is server-only the same way: the kit loads it with a dynamic `import()` only for a store that has the game methods (both
// bundled stores do, so the in-memory store loads it on a server), and the size build leaves that import out: `cw.games` is then the inert answer (core/src/gameInert.ts). The settings
// (core/src/games.ts, the profile's `games` section) stay in: the profile validates with them.
//
// The AI module (core/src/ai, the fake adapter, the hub's ranking) is SERVER-ONLY: a page that shows the hub or runs the kit with no AI does not
// carry it. So the size build leaves it out the way an adopter's bundler would: the kit loads the AI service with a dynamic `import()` only when
// it is given an adapter, and the hub loads its ranking the same way; the plugin below keeps those (and the actor, `aiActor/service`, which the kit loads only when the code asks for acting) as dynamic imports outside the bundle, and
// leaves the AI module's names out of `export * as core`. The same entry is built a second time WITH the AI module in it (no plugin), to prove
// that module is still browser-safe: no Node import, and it runs in the bare context. The size budget is measured on the first build only.
import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { build, type BuildOptions, type Metafile, type Plugin } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeHasher } from '@chatwarden/core';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENTRY = fileURLToPath(new URL('./browser-entry.ts', import.meta.url));
const CHAT_ENTRY = fileURLToPath(new URL('./browser-entry-chat.ts', import.meta.url));
// 103 KB: the bundle measured 98.0 KB gzip once the matcher stopped carrying obscenity (it was 104.2 KB with the English word list in it); the
// headroom is about 5 KB for the hub controller work that shares this entry. Not raised for the AI: the server-only AI module is not in this build.
// The chat box's server side (`@chatwarden/http/chat`) is browser-SAFE but not something a page ships by default, so it is NOT in this entry and
// not in this size: it has its own entry (`browser-entry-chat.ts`), bundled below only to prove it stays free of Node imports and runs in a bare context.
// Raised to 125 KB at 0.1.8 on the maintainer's instruction ("size doesn't really matter, up the limit generously"): the slow-mode pacer runs
// on every chat line (~2.4 KB) and signals validation and glue add ~3.8 KB (109.1 KB measured). The signal service itself still loads only for a
// store that keeps signals. This guard now catches large accidental growth (a word list or a server module leaking in), not small features.
// Raised to 140 KB for K4b: `@chatwarden/store-memory/testing` (the test kit, a dev-only module a page does not ship) is in this entry so the same bundle proves it
// is browser-safe and runs in the bare context; it measured 126.6 KB gzip with it (about 7 KB of it the kit, the scripted chat and the word stubs). The guard still
// catches large accidental growth, not small features.
// Raised to 160 KB at 0.2.0: the chat filters (the link, personal-info, ratio and phrase scanners, the engine and the settings) are imported statically
// by the chat path and add about 13 KB gzip (design note on filters, Ruling 25). If this guard trips again because of them, the engine can be split
// behind an `import()` loaded when `filters` is first set (the signals precedent); that was not needed to stay under this budget.
// Raised to 176 KB at 0.2.0 (privacy and legal hold): the store contract grows by the export, the erase and the hold in the in-memory store (about 2 KB gzip),
// and core carries the privacy registry, the canonical JSON and the bundle (about 4 KB). With the dist rebuilt, the hub's own strings (the Chat filters panel
// words) already put the entry near 161 KB, so this is the generous raise the release asks for; the guard still catches large accidental growth. The bundle
// builder and the registry could load behind an `import()` the way the signal service does, if a later theme needs the room.
// Raised to 192 KB at 0.2.0 (the urgent lane and the desk): the memory store gains the urgent, hand-off, comment and day-count methods, and core carries the desk, safety and room
// settings, the case workflow and the comment service (about 4 KB gzip together; the bundle measured 180.5 KB just before this raise). Still a guard against large accidental growth.
// Raised to 224 KB at 0.2.0 (rooms, names and languages): the chat path gains phrase books and the phrase-only room, the names path gains reserved names (the skeleton and the whole-word comparison)
// and report entities, and the matcher gains the unspaced-script path (the runs, the clusters and the segmenter glue, about 3 KB gzip); the bundle measured 197.3 KB gzip just before this raise.
// Still a guard against large accidental growth, not small features.
// Raised to 232 KB at 0.4.0 (game records): the 0.3.0 build measured 223.7 KB gzip, 0.3 KB under the old budget. The profile's `games` section (validation and the id grammars), the inert
// `cw.games`, the game outcome words and the privacy registry's new category add about 2.5 KB gzip with the game service left out of the build (measured by bundling core and the in-memory
// store from source, with and without them); the service itself would add about 5 KB more, which is why it is left out like the signal service. Still a guard against large accidental growth.
// Raised to 248 KB at the 0.4.0 final review (2026-12-03), by the owner's rule (2026-11-12: "size doesn't really matter. just up the limit generously"): measured 233.6 KB gzip from the built
// packages (the hub's English catalog, with the game screens' words, is part of it: about 140 KB of source). The game service is still left out of the build (checked below: it is a dynamic import,
// not an input); the growth is words, wire types and the activity check's small reads.
const SIZE_BUDGET_GZIP = 248 * 1024;

/**
 * The browser build without the server-only AI module, as a bundler that splits at `import()` gives a page that never passes an adapter:
 * `export * as core` leaves out the AI module's names (the kit's index re-exports them from `./ai/*`), and the two places that load AI code on
 * demand (the kit's AI service, the hub's ranking) are dynamic imports left out of the bundle. The inert facade (`./ai/inert`, a few lines) stays.
 */
const LEFT_OUT = 'ai-left-out';
const withoutServerOnlyAi: Plugin = {
  name: 'without-server-only-ai',
  setup(b) {
    b.onLoad({ filter: /packages[\\/]core[\\/]dist[\\/]src[\\/]index\.js$/ }, (args) => ({
      contents: readFileSync(args.path, 'utf8')
        .replaceAll(/^export\s*(?:\*|\{[^}]*\})\s*from\s*['"]\.\/ai\/(?!inert\.js)[^'"]*['"];?[ \t]*$/gm, '')
        // The signal service and its counting: their names are left out of `export * as core` like the AI's.
        .replaceAll(/^export\s*(?:\*|\{[^}]*\})\s*from\s*['"]\.\/signal(?:Service|Counts)\.js['"];?[ \t]*$/gm, ''),
      loader: 'js',
      resolveDir: dirname(args.path),
    }));
    // `withMemoryAi`, `withMemorySignals`, `withMemoryAppeals`, `withMemoryLinks` and `withMemoryNames` are the in-memory store's opt-in methods: their names are left out of `export * as storeMemory`.
    b.onLoad({ filter: /packages[\\/]store-memory[\\/]dist[\\/]src[\\/]index\.js$/ }, (args) => ({
      contents: readFileSync(args.path, 'utf8').replaceAll(/^export\s*\{[^}]*\}\s*from\s*['"]\.\/memory(?:Ai|Appeals|Links|Names|Signals)\.js['"];?[ \t]*$/gm, ''),
      loader: 'js',
      resolveDir: dirname(args.path),
    }));
    // The two places that load AI code on demand are left out: the import() resolves to an empty stub (a bundler that splits would make it a
    // chunk nobody asks for; a stub keeps this one a single script that runs in the vm, with no `require` shim).
    b.onResolve({ filter: /^\.\/(?:ai\/(?:service|rank)|aiActor\/service|signalService|gameService|settle\/service)\.js$/ }, (args) => (args.kind === 'dynamic-import' ? { path: args.path, namespace: LEFT_OUT } : undefined));
    b.onLoad({ filter: /.*/, namespace: LEFT_OUT }, () => ({ contents: 'export const leftOut = true;', loader: 'js' }));
  },
};

const common: BuildOptions = {
  entryPoints: [ENTRY],
  bundle: true,
  platform: 'browser',
  write: false,
  logLevel: 'silent',
  absWorkingDir: ROOT,
  metafile: true,
  // Nothing is external: a Node builtin that slipped in must fail the build, not be left as a dangling import.
  external: [],
};

let esm = '';
let iife = '';
let metafile: Metafile;
// The same entry with the AI module in it (no plugin), for the safety checks only.
let aiEsm = '';
let aiIife = '';
let aiMetafile: Metafile;
// The same entry plus the chat server side (`@chatwarden/http/chat`), for the safety checks only.
let chatEsm = '';
let chatIife = '';
let chatMetafile: Metafile;

beforeAll(async () => {
  for (const pkg of ['core', 'matcher', 'store-memory', 'http']) {
    if (!existsSync(`${ROOT}packages/${pkg}/dist/src/index.js`)) throw new Error(`packages/${pkg} is not built: run \`npm run build\` first`);
  }
  if (!existsSync(`${ROOT}packages/hub-react/dist/src/headless/index.js`)) throw new Error('packages/hub-react is not built: run `npm run build` first');
  const a = await build({ ...common, format: 'esm', plugins: [withoutServerOnlyAi] });
  esm = a.outputFiles[0]!.text;
  const b = await build({ ...common, format: 'iife', globalName: 'CW', minify: true, plugins: [withoutServerOnlyAi] });
  iife = b.outputFiles[0]!.text;
  metafile = b.metafile;
  const c = await build({ ...common, format: 'esm' });
  aiEsm = c.outputFiles[0]!.text;
  const d = await build({ ...common, format: 'iife', globalName: 'CW', minify: true });
  aiIife = d.outputFiles[0]!.text;
  aiMetafile = d.metafile;
  const e = await build({ ...common, entryPoints: [CHAT_ENTRY], format: 'esm' });
  chatEsm = e.outputFiles[0]!.text;
  const f = await build({ ...common, entryPoints: [CHAT_ENTRY], format: 'iife', globalName: 'CW', minify: true });
  chatIife = f.outputFiles[0]!.text;
  chatMetafile = f.metafile;
}, 60_000);

describe('browser bundle: static scan', () => {
  it('resolved the workspace packages through their built dist', () => {
    const inputs = Object.keys(metafile.inputs);
    for (const pkg of ['core', 'matcher', 'store-memory', 'http']) {
      expect(inputs.some((p) => p.replaceAll('\\', '/').startsWith(`packages/${pkg}/dist/src/`))).toBe(true);
    }
    expect(inputs.some((p) => p.replaceAll('\\', '/').startsWith('packages/matcher/dist/src/fixtures/'))).toBe(true);
    expect(inputs).toContain('scripts/browser-entry.ts'); // the entry itself
  });

  it('bundles @chatwarden/hub-react/headless from its own entry, and no React, no .tsx, no stylesheet', () => {
    const inputs = Object.keys(metafile.inputs).map((p) => p.replaceAll('\\', '/'));
    expect(inputs).toContain('packages/hub-react/dist/src/headless/index.js');
    expect(inputs).toContain('packages/hub-react/dist/src/headless/controller.js');
    // The React hub is not in it: nothing from the entry's own file, none of its components, and no React package at all.
    for (const reactSide of ['index', 'Hub', 'context', 'controllerContext', 'hooks', 'toasts', 'decisions', 'cases', 'liveQueue']) {
      expect(inputs, reactSide).not.toContain(`packages/hub-react/dist/src/${reactSide}.js`);
    }
    expect(inputs.filter((p) => /node_modules\/(react|react-dom|scheduler)\//.test(p))).toEqual([]);
    expect(inputs.filter((p) => /\.(tsx|css)$/.test(p))).toEqual([]);
  });

  it('bundles @chatwarden/http/admin from its own entry, and none of the Node-side http modules', () => {
    const inputs = Object.keys(metafile.inputs).map((p) => p.replaceAll('\\', '/'));
    expect(inputs).toContain('packages/http/dist/src/admin-entry.js');
    expect(inputs).toContain('packages/http/dist/src/admin/index.js');
    for (const nodeSide of ['index', 'player', 'express', 'webhooks/in', 'webhooks/out', 'webhooks/sign', 'webhooks/fingerprint']) {
      expect(inputs, nodeSide).not.toContain(`packages/http/dist/src/${nodeSide}.js`);
    }
  });

  it('bundles @chatwarden/http/fetch from its own file, with the router it serves, and none of the Node-side http modules', () => {
    const inputs = Object.keys(metafile.inputs).map((p) => p.replaceAll('\\', '/'));
    for (const file of ['fetch', 'router', 'errors', 'body']) expect(inputs, file).toContain(`packages/http/dist/src/${file}.js`);
    for (const nodeSide of ['index', 'player', 'express', 'health', 'webhooks/in', 'webhooks/out', 'webhooks/sign', 'webhooks/fingerprint']) {
      expect(inputs, nodeSide).not.toContain(`packages/http/dist/src/${nodeSide}.js`);
    }
  });

  it('the fetch adapter has no node: import and no reference to the Node globals of its own', () => {
    const adapter = readFileSync(`${ROOT}packages/http/dist/src/fetch.js`, 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '');
    expect(adapter).not.toMatch(/\bfrom\s*["']node:/);
    expect(adapter).not.toMatch(/\bimport\s*\(/);
    expect(adapter).not.toMatch(/\b(?:Buffer|process|require)\b/);
  });

  it('bundles @chatwarden/store-memory/testing from its own files, with no Node-side module and no test runner', () => {
    const inputs = Object.keys(metafile.inputs).map((p) => p.replaceAll('\\', '/'));
    for (const file of ['index', 'kit', 'room', 'script', 'clock', 'duration', 'words']) expect(inputs, file).toContain(`packages/store-memory/dist/src/testing/${file}.js`);
    expect(inputs.filter((p) => /node_modules\/(vitest|jest|@vitest|chai|mocha)\//.test(p))).toEqual([]);
  });

  it('the test kit has no node: import and no reference to the Node globals of its own', () => {
    for (const file of ['index', 'kit', 'room', 'script', 'clock', 'duration', 'words']) {
      const code = readFileSync(`${ROOT}packages/store-memory/dist/src/testing/${file}.js`, 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '');
      expect(code, file).not.toMatch(/\bfrom\s*["']node:/);
      expect(code, file).not.toMatch(/\bimport\s*\(/);
      expect(code, file).not.toMatch(/\b(?:Buffer|process|require)\b/);
    }
  });

  it('the size entry does not carry the chat server side', () => {
    const inputs = Object.keys(metafile.inputs).map((p) => p.replaceAll('\\', '/'));
    expect(inputs.some((p) => p.startsWith('packages/http/dist/src/chat/'))).toBe(false);
  });

  it('bundles @chatwarden/http/chat from its own entry, and none of the Node-side http modules', () => {
    const inputs = Object.keys(chatMetafile.inputs).map((p) => p.replaceAll('\\', '/'));
    for (const file of ['chat/index', 'chat/broadcaster', 'chat/routes', 'chat/sse', 'chat/wire', 'chat/history', 'chat/random', 'limiter']) {
      expect(inputs, file).toContain(`packages/http/dist/src/${file}.js`);
    }
    for (const nodeSide of ['index', 'player', 'express', 'health', 'webhooks/in', 'webhooks/out', 'webhooks/sign', 'webhooks/fingerprint']) {
      expect(inputs, nodeSide).not.toContain(`packages/http/dist/src/${nodeSide}.js`);
    }
  });

  it('bundles @chatwarden/http/service too (the /v1 routes, keys, idempotency), and neither the Node bridge nor the process', () => {
    const inputs = Object.keys(chatMetafile.inputs).map((p) => p.replaceAll('\\', '/'));
    for (const file of ['service/index', 'service/wrap', 'service/auth', 'service/contract', 'service/idempotency', 'service/digest', 'service/routes', 'service/openapi', 'service/refusal', 'service/client']) {
      expect(inputs, file).toContain(`packages/http/dist/src/${file}.js`);
    }
    for (const nodeSide of ['service/node', 'service/serve', 'cli/serve']) expect(inputs, nodeSide).not.toContain(`packages/http/dist/src/${nodeSide}.js`);
  });

  it('chat entry: has no node: import or export specifier', () => {
    expect(chatEsm).not.toMatch(/\b(?:from|import)\s*\(?\s*["']node:/);
    expect(chatEsm).not.toMatch(/\bexport\s*\*?\s*(?:\{[^}]*\}\s*)?from\s*["']node:/);
  });

  it('chat entry: has no require, in either build', () => {
    expect(chatEsm).not.toMatch(/\brequire\b/);
    expect(chatIife).not.toMatch(/\brequire\b/);
  });

  it('chat entry: mentions node: only as the argument of the guarded process.getBuiltinModule lookup', () => {
    const leftover = chatEsm.replaceAll(/\?\.getBuiltinModule\?\.\(\s*["']node:crypto["']\s*\)/g, '');
    expect(leftover).not.toContain('node:');
    expect(chatIife.replaceAll(/\?\.getBuiltinModule\?\.\(\s*["']node:crypto["']\s*\)/g, '')).not.toContain('node:');
  });

  it('chat entry: only ever calls getBuiltinModule through optional chaining, inside a try', () => {
    const calls = [...chatEsm.matchAll(/getBuiltinModule/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const m of calls) {
      expect(chatEsm.slice(m.index! - 2, m.index! + 'getBuiltinModule?.('.length)).toBe('?.getBuiltinModule?.(');
    }
    const at = chatEsm.indexOf('getBuiltinModule');
    const before = chatEsm.slice(Math.max(0, at - 600), at);
    expect(before.lastIndexOf('try')).toBeGreaterThan(before.lastIndexOf('}\n'));
  });

  it('chat entry: has no bare reference to process, Buffer or module outside the guarded lookup', () => {
    const code = chatEsm.replaceAll(/\/\/.*$/gm, '').replaceAll(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/\bBuffer\b/);
    expect(code).not.toMatch(/\bmodule\.exports\b/);
    // The one reference is `globalThis.process`, read into a local that is then only used as `proc?.getBuiltinModule?.(...)`.
    const procRefs = [...code.matchAll(/\bprocess\b/g)].filter((m) => !code.slice(m.index! - 11).startsWith('globalThis.process'));
    expect(procRefs.map((m) => code.slice(m.index! - 40, m.index! + 40))).toEqual([]);
  });
});

// Node-free, with and without the AI module: the build the size is measured on, and the same entry with the server-only module in it.
describe.each([
  ['size build', () => ({ esm, iife })],
  ['build with the AI module', () => ({ esm: aiEsm, iife: aiIife })],
] as const)('browser bundle: %s is free of Node', (_label, get) => {
  it('has no node: import or export specifier', () => {
    const { esm } = get();
    expect(esm).not.toMatch(/\b(?:from|import)\s*\(?\s*["']node:/);
    expect(esm).not.toMatch(/\bexport\s*\*?\s*(?:\{[^}]*\}\s*)?from\s*["']node:/);
  });

  it('has no require, in either build', () => {
    const { esm, iife } = get();
    expect(esm).not.toMatch(/\brequire\b/);
    expect(iife).not.toMatch(/\brequire\b/);
  });

  it('mentions node: only as the argument of the guarded process.getBuiltinModule lookup', () => {
    const { esm, iife } = get();
    const leftover = esm.replaceAll(/\?\.getBuiltinModule\?\.\(\s*["']node:crypto["']\s*\)/g, '');
    expect(leftover).not.toContain('node:');
    expect(iife.replaceAll(/\?\.getBuiltinModule\?\.\(\s*["']node:crypto["']\s*\)/g, '')).not.toContain('node:');
  });

  it('only ever calls getBuiltinModule through optional chaining, inside a try', () => {
    const { esm } = get();
    const calls = [...esm.matchAll(/getBuiltinModule/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const m of calls) {
      expect(esm.slice(m.index! - 2, m.index! + 'getBuiltinModule?.('.length)).toBe('?.getBuiltinModule?.(');
    }
    const at = esm.indexOf('getBuiltinModule');
    const before = esm.slice(Math.max(0, at - 600), at);
    expect(before.lastIndexOf('try')).toBeGreaterThan(before.lastIndexOf('}\n'));
  });

  it('has no bare reference to process, Buffer or module outside the guarded lookup', () => {
    const { esm } = get();
    const code = esm.replaceAll(/\/\/.*$/gm, '').replaceAll(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/\bBuffer\b/);
    expect(code).not.toMatch(/\bmodule\.exports\b/);
    // The one reference is `globalThis.process`, read into a local that is then only used as `proc?.getBuiltinModule?.(...)`.
    const procRefs = [...code.matchAll(/\bprocess\b/g)].filter((m) => !code.slice(m.index! - 11).startsWith('globalThis.process'));
    expect(procRefs.map((m) => code.slice(m.index! - 40, m.index! + 40))).toEqual([]);
  });
});

// The matcher builds its own word list from the term pack. obscenity's ready-made English list (a real slur list) must never ride along
// into a page. The markers are NOT slurs: export names of obscenity's English preset module, and a few harmless words from its
// whitelist, so they can only come from that module being in the bundle. `preset module still holds the markers` guards the test
// itself: if obscenity renames or drops one, this fails instead of the absence checks passing for nothing.
const PRESET_MARKERS = ['englishDataset', 'englishRecommendedTransformers', 'englishRecommendedBlacklistMatcherTransformers', 'analagous', 'dickory', 'benedick', 'cockney'];

describe('browser bundle: no third-party word list', () => {
  it('the preset module still holds the markers (guard for the checks below)', () => {
    const entry = createRequire(import.meta.url).resolve('obscenity');
    const preset = readFileSync(entry.replace(/index\.js$/, 'preset/english.js'), 'utf8');
    for (const marker of PRESET_MARKERS) expect(preset, marker).toContain(marker);
  });

  it('bundles no file of obscenity, and in particular not its English preset', () => {
    const inputs = Object.keys(metafile.inputs).map((p) => p.replaceAll('\\', '/'));
    expect(inputs.filter((p) => /node_modules\/obscenity\//.test(p))).toEqual([]);
    expect(inputs.filter((p) => /preset\/english/.test(p))).toEqual([]);
  });

  it.each(PRESET_MARKERS)('has no trace of %s, in either build', (marker) => {
    // A boolean, so a failure never prints the bundle (which, while the list is in it, holds the list).
    expect(esm.includes(marker)).toBe(false);
    expect(iife.includes(marker)).toBe(false);
  });
});

describe('browser bundle: size', () => {
  it('is under the landing-page budget (gzip, minified)', () => {
    const gz = gzipSync(iife, { level: 9 }).length;
    const raw = Buffer.byteLength(iife);
    console.log(`browser bundle: ${(raw / 1024).toFixed(1)} KB minified, ${(gz / 1024).toFixed(1)} KB gzip`);
    if (gz > SIZE_BUDGET_GZIP) {
      const top = Object.entries(Object.values(metafile.outputs)[0]!.inputs)
        .map(([file, v]) => [file, v.bytesInOutput] as const)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 12)
        .map(([f, n]) => `${n} ${f}`);
      throw new Error(
        `bundle is ${gz} bytes gzip, over ${SIZE_BUDGET_GZIP}. If the chat filter engine is what tipped it, split it behind a dynamic import() loaded when filters is first set ` +
          `(Ruling 25 of the filters design); otherwise a large module leaked in. Top contributors:\n${top.join('\n')}`,
      );
    }
    expect(gz).toBeLessThanOrEqual(SIZE_BUDGET_GZIP);
  });
});

// The AI module is server-only (design: the adapter runs on the server), so the hub's browser bundle must not hold any of it. The markers are
// names that live only in the AI module: the prompt builder, the output schema and the scripted fake adapter.
const AI_MARKERS = ['buildAIInput', 'AI_OUTPUT_SCHEMA', 'createFakeModerationAI'];
// And the in-memory store's AI methods, which are opt-in (`withMemoryAi`) so a bundle that never calls it does not carry them.
const MEMORY_AI_MARKERS = ['withMemoryAi', 'reserveAiRead', 'aiTeachableCount', 'listAiRetries', 'withMemoryAppeals', 'withMemoryLinks', 'withMemoryNames', 'UNIQUE constraint failed: kit_blocked_names.id'];
// Three small PURE text helpers of the folder are in the kit's own build, because the policy state screens what reaches the AI prompt (the moderation principles,
// 0.2.2): the injection tripwire, the text cleaner and the principles block. None holds a marker, an adapter, the prompt builder or a store call. The service, the prompt builder,
// the validator, the fake and the ranking are still left out.
const PURE_AI_HELPERS = ['injection', 'redact', 'principles'];
const inputsOf = (m: Metafile): string[] => Object.keys(m.inputs).map((p) => p.replaceAll('\\', '/'));

describe('browser bundle: the server-only AI module', () => {
  it('the browser bundle holds no AI module', () => {
    for (const marker of AI_MARKERS) {
      // Booleans, so a failure never prints the bundle.
      expect(esm.includes(marker), `${marker} in the ESM build`).toBe(false);
      expect(iife.includes(marker), `${marker} in the IIFE build`).toBe(false);
    }
    for (const marker of MEMORY_AI_MARKERS) {
      expect(esm.includes(marker), `${marker} in the ESM build`).toBe(false);
      expect(iife.includes(marker), `${marker} in the IIFE build`).toBe(false);
    }
    const inputs = inputsOf(metafile);
    // (The test kit under src/testing is in the entry too, and is not the AI's business: it is left out of this list.)
    expect(inputs.filter((p) => /packages\/store-memory\/dist\/src\/(?!testing\/)/.test(p)).sort()).toEqual(['packages/store-memory/dist/src/index.js', 'packages/store-memory/dist/src/memoryStore.js']);
    // Only the inert facade (a few lines) and the pure text helpers are there: nothing of the service, the worker, the prompt, the validator, the fake or the ranking.
    expect(inputs.filter((p) => /packages\/core\/dist\/src\/ai\//.test(p)).sort()).toEqual(['inert', ...PURE_AI_HELPERS].sort().map((f) => `packages/core/dist/src/ai/${f}.js`));
    expect(inputs.filter((p) => /packages\/hub-react\/dist\/src\/ai\//.test(p))).toEqual([]);
    expect(Object.keys(metafile.outputs)).toHaveLength(1);
  });

  it('is loaded on demand: the kit reaches its service through a dynamic import() only, never a static one', () => {
    const imports = (file: string) => metafile.inputs[file]?.imports ?? [];
    const toService = imports('packages/core/dist/src/chatwarden.js').filter((i) => i.path.endsWith('/ai/service.js'));
    expect(toService).toMatchObject([{ path: `${LEFT_OUT}:./ai/service.js`, kind: 'dynamic-import', original: './ai/service.js' }]);
    // And nothing else in the build imports the service or reaches into the folder, however it is loaded.
    const all = Object.entries(metafile.inputs).flatMap(([file, v]) => v.imports.map((i) => ({ file, ...i })));
    expect(all.filter((i) => !new RegExp(`/ai/(?:inert|${PURE_AI_HELPERS.join('|')})\\.js$`).test(i.path) && /\/ai\//.test(i.path) && i.kind !== 'dynamic-import')).toEqual([]);
    expect(esm).not.toMatch(/\bfrom\s*["']\.\/ai\/service\.js["']/);
    // A page that never passes an adapter never reaches the import: the inert facade answers (the scenarios below).
  });

  it('the guard is not vacuous: the same entry built WITH the AI module holds every marker and the module files', () => {
    for (const marker of AI_MARKERS) {
      expect(aiEsm.includes(marker), `${marker} in the ESM build with the AI module`).toBe(true);
      expect(aiIife.includes(marker), `${marker} in the IIFE build with the AI module`).toBe(true);
    }
    const inputs = inputsOf(aiMetafile);
    for (const file of ['service', 'worker', 'prompt', 'schema', 'validate', 'fake', 'ceilings']) {
      expect(inputs, file).toContain(`packages/core/dist/src/ai/${file}.js`);
    }
    expect(inputs).toContain('packages/hub-react/dist/src/ai/rank.js');
    expect(inputs).toContain('packages/store-memory/dist/src/memoryAi.js');
    for (const marker of MEMORY_AI_MARKERS) expect(aiEsm.includes(marker), `${marker} in the ESM build with the AI module`).toBe(true);
  });

  it('is browser-safe: the build with the AI module imports no Node module (the scans above run on it too)', () => {
    expect(inputsOf(aiMetafile).filter((p) => /packages\/core\/dist\/src\/ai\//.test(p)).length).toBeGreaterThan(10);
    for (const input of Object.values(aiMetafile.inputs)) {
      for (const imp of input.imports) expect(imp.external === true || imp.path.startsWith('node:'), imp.path).toBe(false);
    }
  });

  it('runs in the bare context with the fake adapter: a report gets a read, with no Node global', async () => {
    const ctx = browserContext();
    run(ctx, aiIife);
    const out = JSON.parse(await run<Promise<string>>(ctx, AI_SCENARIO)) as { level: number; ok: boolean; hasRead: boolean; calls: number; summary: string | null };
    expect(out).toMatchObject({ level: 1, ok: true, hasRead: true, calls: 1 });
    expect(typeof out.summary).toBe('string');
  });

  it('the size build runs the same scenario with no adapter: the AI is off and nothing is loaded', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const out = JSON.parse(await run<Promise<string>>(ctx, AI_OFF_SCENARIO)) as { level: number; available: boolean; read: unknown };
    expect(out).toEqual({ level: 0, available: false, read: null });
  });
});

// The game record service is server-only like the signal service, so the size build must not hold it. The markers are log event names only the service writes.
const GAME_MARKERS = ['chatwarden.game_failed', 'chatwarden.game_signal_failed'];

describe('browser bundle: the server-only game record service', () => {
  it('the size build holds no game service, only the inert answer and the settings', () => {
    for (const marker of GAME_MARKERS) {
      // Booleans, so a failure never prints the bundle.
      expect(esm.includes(marker), `${marker} in the ESM build`).toBe(false);
      expect(iife.includes(marker), `${marker} in the IIFE build`).toBe(false);
    }
    const inputs = inputsOf(metafile);
    expect(inputs).not.toContain('packages/core/dist/src/gameService.js');
    expect(inputs).toContain('packages/core/dist/src/gameInert.js');
    expect(inputs).toContain('packages/core/dist/src/games.js');
  });

  it('is loaded on demand: the kit reaches the service through a dynamic import() only, and nothing else imports it', () => {
    const imports = (file: string) => metafile.inputs[file]?.imports ?? [];
    const toService = imports('packages/core/dist/src/chatwarden.js').filter((i) => i.path.endsWith('/gameService.js'));
    expect(toService).toMatchObject([{ path: `${LEFT_OUT}:./gameService.js`, kind: 'dynamic-import', original: './gameService.js' }]);
    const all = Object.entries(metafile.inputs).flatMap(([file, v]) => v.imports.map((i) => ({ file, ...i })));
    expect(all.filter((i) => /\/gameService\.js$/.test(i.path) && i.kind !== 'dynamic-import')).toEqual([]);
    expect(esm).not.toMatch(/\bfrom\s*["']\.\/gameService\.js["']/);
  });

  it('the guard is not vacuous: the same entry built WITH the service holds the markers and the module file', () => {
    for (const marker of GAME_MARKERS) {
      expect(aiEsm.includes(marker), `${marker} in the ESM build with the game service`).toBe(true);
      expect(aiIife.includes(marker), `${marker} in the IIFE build with the game service`).toBe(true);
    }
    expect(inputsOf(aiMetafile)).toContain('packages/core/dist/src/gameService.js');
  });

  it('with the service left out the kit still runs: cw.games answers as if there were no games', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const out = JSON.parse(await run<Promise<string>>(ctx, GAMES_INERT_SCENARIO)) as { started: unknown; noted: boolean; list: unknown[] };
    expect(out).toEqual({ started: null, noted: false, list: [] });
  });
});

// The signal service is server-only like the AI, so the size build must not hold any of it. The markers live only in the service and the
// in-memory store's opt-in methods (log event names the service writes, and the opt-in function's name).
const SIGNAL_MARKERS = ['chatwarden.signal_refused', 'chatwarden.signal_age_failed', 'withMemorySignals'];
const SIGNAL_RUNTIME_FILES = ['signalService', 'signalCounts'];

describe('browser bundle: the server-only signal machinery', () => {
  it('the size build holds no signal service, no counting and no in-memory signal methods', () => {
    for (const marker of SIGNAL_MARKERS) {
      // Booleans, so a failure never prints the bundle.
      expect(esm.includes(marker), `${marker} in the ESM build`).toBe(false);
      expect(iife.includes(marker), `${marker} in the IIFE build`).toBe(false);
    }
    const inputs = inputsOf(metafile);
    for (const file of SIGNAL_RUNTIME_FILES) expect(inputs, file).not.toContain(`packages/core/dist/src/${file}.js`);
    expect(inputs).not.toContain('packages/store-memory/dist/src/memorySignals.js');
    // The two reads that stay are the inert answer and the declarations the profile validates with.
    expect(inputs).toContain('packages/core/dist/src/signalInert.js');
    expect(inputs).toContain('packages/core/dist/src/signals.js');
  });

  it('is loaded on demand: the kit reaches the service through a dynamic import() only, and nothing else imports it', () => {
    const imports = (file: string) => metafile.inputs[file]?.imports ?? [];
    const toService = imports('packages/core/dist/src/chatwarden.js').filter((i) => i.path.endsWith('/signalService.js'));
    expect(toService).toMatchObject([{ path: `${LEFT_OUT}:./signalService.js`, kind: 'dynamic-import', original: './signalService.js' }]);
    const all = Object.entries(metafile.inputs).flatMap(([file, v]) => v.imports.map((i) => ({ file, ...i })));
    expect(all.filter((i) => /\/signal(?:Service|Counts)\.js$/.test(i.path) && i.kind !== 'dynamic-import')).toEqual([]);
    expect(esm).not.toMatch(/\bfrom\s*["']\.\/signal(?:Service|Counts)\.js["']/);
  });

  it('the pacer stays in the chat path: slow mode, burst and repeat refusal are in the size build', () => {
    const inputs = inputsOf(metafile);
    expect(inputs).toContain('packages/core/dist/src/pace.js');
    expect(inputs).toContain('packages/core/dist/src/pacing.js');
  });

  it('the guard is not vacuous: the same entry built WITH the signal machinery holds every marker and the module files', () => {
    for (const marker of SIGNAL_MARKERS) {
      expect(aiEsm.includes(marker), `${marker} in the ESM build with the signal machinery`).toBe(true);
      expect(aiIife.includes(marker), `${marker} in the IIFE build with the signal machinery`).toBe(true);
    }
    const inputs = inputsOf(aiMetafile);
    for (const file of SIGNAL_RUNTIME_FILES) expect(inputs, file).toContain(`packages/core/dist/src/${file}.js`);
    expect(inputs).toContain('packages/store-memory/dist/src/memorySignals.js');
  });

  it('is browser-safe: the build with the signal machinery imports no Node module (the scans above run on it too)', () => {
    for (const input of Object.values(aiMetafile.inputs)) {
      for (const imp of input.imports) expect(imp.external === true || imp.path.startsWith('node:'), imp.path).toBe(false);
    }
  });

  it('runs in the bare context: slow mode refuses a line, and a signal is recorded and counted, with the machinery in', async () => {
    const ctx = browserContext();
    run(ctx, aiIife);
    const out = JSON.parse(await run<Promise<string>>(ctx, SIGNAL_SCENARIO)) as { recorded: boolean; counts: Array<{ kind: string; distinct: number }>; refused: unknown };
    expect(out.recorded).toBe(true);
    expect(out.counts).toMatchObject([{ kind: 'muted_by_player', distinct: 1 }]);
    expect(out.refused).toEqual({ refuse: { reason: 'slow_mode', retryAfterMs: expect.any(Number) } });
  });

  it('the size build runs with no signal store: pacing refuses a line, cw.signals is inert and says so once, nothing is loaded', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const out = JSON.parse(await run<Promise<string>>(ctx, SIGNAL_OFF_SCENARIO)) as { refused: unknown; recorded: boolean; counts: unknown[]; boosted: number; kinds: string[]; logs: string[] };
    expect(out.refused).toEqual({ refuse: { reason: 'slow_mode', retryAfterMs: expect.any(Number) } });
    expect(out).toMatchObject({ recorded: false, counts: [], boosted: 0, kinds: ['flood_triggered', 'vote_removed', 'removal_vote_failed', 'host_removed'] });
    expect(out.logs.filter((l) => l === 'chatwarden.signals_store_unsupported')).toHaveLength(1);
  });
});

/** A fresh context with browser-like globals only. */
function browserContext(): Record<string, unknown> {
  const logs: string[] = [];
  const sandbox = {
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    URL,
    console: { log: (...a: unknown[]) => logs.push(a.join(' ')), warn: (...a: unknown[]) => logs.push(a.join(' ')), error: (...a: unknown[]) => logs.push(a.join(' ')) },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    structuredClone,
    // What a browser has and the AI module's calls under a deadline need.
    AbortController,
    // The Fetch API a browser has: what `@chatwarden/http/fetch` is built on.
    Request,
    Response,
    Headers,
    ReadableStream,
    ByteLengthQueuingStrategy,
  };
  return createContext(sandbox) as Record<string, unknown>;
}

const run = <T>(ctx: Record<string, unknown>, code: string): T => runInContext(code, ctx, { filename: 'browser-bundle-test.js' }) as T;

// The scenario, run inside the context against the bundle's global `CW`. Returns JSON text so nothing crosses the realm
// boundary by reference.
const SCENARIO = `(async () => {
  const { createChatwarden, makeHasher } = CW.core;
  const { LiveTerms } = CW.matcher;
  const { syntheticTermPack, MemoryTermStore } = CW.fixtures;
  const { MemoryStore } = CW.storeMemory;
  const R = 'room';
  const clock = { now: () => Date.now() };
  const terms = new LiveTerms({ store: new MemoryTermStore(), pack: syntheticTermPack(), clock, logger: { warn() {} } });
  await terms.load();
  const out = {};
  // No hasher override, no process: the pure-JS HMAC path.
  const cw = await createChatwarden({ store: new MemoryStore(), secret: 'browser-secret', platform: { identify: (ctx) => ctx }, matcher: terms, clock });
  const alice = { clientKey: 'key-alice', ip: '198.51.100.1' };
  const bob = { clientKey: 'key-bob', ip: '198.51.100.2' };
  const carol = { clientKey: 'key-carol', ip: '198.51.100.3' };
  cw.rooms.seat(R, 'a', alice, 'Alice');
  cw.rooms.seat(R, 'b', bob, 'Bob');
  cw.rooms.seat(R, 'c', carol, 'Carol');
  out.seated = [cw.rooms.subjectAt(R, 'a'), cw.rooms.subjectAt(R, 'b'), cw.rooms.subjectAt(R, 'c')].every((s) => typeof s === 'string' && /^s_/.test(s));
  const clean = cw.chat.accept(R, 'a', 'hello there');
  out.clean = clean.deliver ? clean.deliver.text : null;
  out.refused = cw.chat.accept(R, 'a', 'you zorbak');
  cw.chat.accept(R, 'b', 'bob line');
  const res = await cw.reports.submit({ roomId: R, reporterSeat: 'b', targetSeat: 'a', category: 'harassment' });
  out.reported = res.ok;
  const report = cw.reports.get(res.reportId);
  const own = report.excerpt.filter((l) => l.seatId === 'a').map((l) => l.lineId);
  const subject = cw.rooms.subjectAt(R, 'a');
  const decided = await cw.decide({
    reportId: res.reportId,
    verdict: 'upheld',
    actor: 'mod@example.test',
    reason: 'private reason text',
    actions: [{ subject, kind: 'warning', durationMs: null, rule: 2, lineIds: own }],
  });
  out.decided = decided.ok;
  const pending = cw.notices.pending(alice);
  out.pending = pending.map((n) => ({ id: n.id, kind: n.kind, rule: n.rule, mustAcknowledge: n.mustAcknowledge, excerpt: n.excerpt.map((l) => l.text) }));
  out.warningPending = cw.notices.pendingWarning(alice);
  out.ackOther = cw.notices.ack(bob, pending[0].id);
  out.ack = cw.notices.ack(alice, pending[0].id);
  out.after = cw.notices.pending(alice).length;
  out.warningAfter = cw.notices.pendingWarning(alice);
  const h = makeHasher('browser-secret');
  out.hashes = ['', 'key-alice', 'x'.repeat(200), 'h\\u00e9llo \\u{1F600}'].map((s) => [h.clientKey(s), h.ip(s)]);
  return JSON.stringify(out);
})()`;

// The staff API, run in the context through `CW.httpAdmin`: the same routes the hub talks to, over the in-memory store.
const ADMIN_SCENARIO = `(async () => {
  const { createChatwarden } = CW.core;
  const { MemoryStore } = CW.storeMemory;
  const { adminRoutes, createRouter } = CW.httpAdmin;
  const R = 'room';
  const clock = { now: () => Date.now() };
  const cw = await createChatwarden({ store: new MemoryStore(), secret: 'admin-secret', platform: { identify: (ctx) => ctx }, clock });
  cw.rooms.seat(R, 'a', { clientKey: 'key-alice', ip: '198.51.100.1' }, 'Alice');
  cw.rooms.seat(R, 'b', { clientKey: 'key-bob', ip: '198.51.100.2' }, 'Bob');
  cw.chat.accept(R, 'a', 'hello there');
  const res = await cw.reports.submit({ roomId: R, reporterSeat: 'b', targetSeat: 'a', category: 'harassment' });
  const handle = createRouter(adminRoutes(cw, { authorize: (req) => (req.headers['x-role'] ? { actor: 'demo-mod', role: req.headers['x-role'] } : null) }));
  const call = async (method, path, role, body, raw) => {
    const rawBody = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body);
    const r = await handle({ method, path, query: {}, headers: role ? { 'x-role': role } : {}, body: undefined, ...(rawBody === undefined ? {} : { rawBody }) });
    return { status: r.status, body: r.body };
  };
  const out = { noBuffer: typeof Buffer };
  out.me = await call('GET', '/me', 'owner');
  out.meMod = await call('GET', '/me', 'moderator');
  out.anon = await call('GET', '/me', null);
  out.reports = await call('GET', '/reports', 'moderator');
  const report = cw.reports.get(res.reportId);
  const own = report.excerpt.filter((l) => l.seatId === 'a').map((l) => l.lineId);
  const decision = { verdict: 'upheld', reason: 'r', actions: [{ subject: cw.rooms.subjectAt(R, 'a'), kind: 'warning', durationMs: null, rule: 2, lineIds: own }] };
  out.decided = await call('POST', '/reports/' + res.reportId + '/decide', 'moderator', decision);
  out.replay = await call('POST', '/reports/' + res.reportId + '/decide', 'moderator', decision);
  const pad = (filler) => '{"pad":"' + filler + '"}';
  const bytes = (s) => new TextEncoder().encode(s).length;
  const atLimit = pad('x'.repeat(65536 - 10));
  const overAscii = pad('x'.repeat(65536 - 10 + 1));
  const overEuro = pad('\\u20ac'.repeat(21842) + 'x');
  const overAstral = pad('\\u{1F600}'.repeat(16381) + 'xxx');
  if (bytes(atLimit) !== 65536 || bytes(overAscii) !== 65537 || bytes(overEuro) !== 65537 || bytes(overAstral) !== 65537) throw new Error('bad fixture');
  const status = async (raw) => (await call('POST', '/sanctions', 'owner', undefined, raw)).status;
  out.atLimit = await status(atLimit);
  out.overAscii = await status(overAscii);
  out.overEuro = await status(overEuro);
  out.overAstral = await status(overAstral);
  out.audit = await call('GET', '/audit', 'senior');
  return JSON.stringify(out);
})()`;

// The chat box's server side, run in the context through `CW.httpChat`: the real broadcaster and routes over the in-memory store,
// with no Buffer and no process. A player speaks, another hears it, a blocked line is refused to its author only.
const CHAT_SCENARIO = `(async () => {
  const { createChatwarden } = CW.core;
  const { LiveTerms } = CW.matcher;
  const { syntheticTermPack, MemoryTermStore } = CW.fixtures;
  const { MemoryStore } = CW.storeMemory;
  const { createRoomBroadcaster, chatRoutes, encodeFrame } = CW.httpChat;
  const { createRouter } = CW.httpAdmin;
  const clock = { now: () => Date.now() };
  const terms = new LiveTerms({ store: new MemoryTermStore(), pack: syntheticTermPack(), clock, logger: { warn() {} } });
  await terms.load();
  const cw = await createChatwarden({ store: new MemoryStore(), secret: 'chat-secret', platform: { identify: (ctx) => ctx }, matcher: terms, clock });
  const chat = createRoomBroadcaster(cw, { logger: { warn() {} } });
  const out = { buffer: typeof Buffer, process: typeof process };
  const sessionOf = (name) => {
    const s = chat.session('room', { clientKey: 'key-' + name + '-aaaaaaaa', ip: '198.51.100.1' }, { name });
    if (s.refused) throw new Error('refused ' + s.refused.reason);
    return s;
  };
  const alice = sessionOf('Alice');
  const bob = sessionOf('Bob');
  const heard = [];
  bob.open({ write: (frame) => { heard.push(encodeFrame(frame)); } });
  out.hello = heard[0].split('\\n')[0];
  out.sent = alice.send({ text: 'hello there' }).ok;
  out.refused = alice.send({ text: 'you zorbak' });
  out.heardLines = heard.slice(1).map((f) => JSON.parse(f.split('\\n')[1].slice(6)).line.text);
  out.leak = heard.join('').includes('zorbak');
  out.stats = chat.stats();
  // the routes, through a router, with no HTTP server at all
  const handle = createRouter(chatRoutes(cw, chat, { identify: (req) => ({ clientKey: req.headers['x-key'] }), join: () => ({ name: 'Carol' }) }));
  const res = await handle({ method: 'POST', path: '/rooms/room/lines', query: {}, headers: { 'x-key': 'key-carol-aaaaaaaa', 'content-type': 'application/json' }, body: undefined, rawBody: '{"text":"from the routes"}' });
  out.route = { status: res.status, ok: res.body.ok, text: res.body.line && res.body.line.text };
  const form = await handle({ method: 'POST', path: '/rooms/room/lines', query: {}, headers: { 'x-key': 'key-carol-aaaaaaaa', 'content-type': 'text/plain' }, body: undefined, rawBody: '{"text":"cross site"}' });
  out.form = form.status;
  chat.close();
  return JSON.stringify(out);
})()`;

// The headless hub controller, run in the context through `CW.hubHeadless`: no document, no window, no navigator. The staff client
// talks to the real routes in the page; the controller loads the queue, takes a case, and holds and undoes a decision.
const HUB_SCENARIO = `(async () => {
  const { createChatwarden } = CW.core;
  const { MemoryStore } = CW.storeMemory;
  const { adminRoutes, createRouter } = CW.httpAdmin;
  const { createHubClient, createHubController, routerTransport } = CW.hubHeadless;
  const R = 'room';
  const clock = { now: () => Date.now() };
  const cw = await createChatwarden({ store: new MemoryStore(), secret: 'hub-secret', platform: { identify: (ctx) => ctx }, clock });
  cw.rooms.seat(R, 'a', { clientKey: 'key-alice', ip: '198.51.100.1' }, 'Alice');
  cw.rooms.seat(R, 'b', { clientKey: 'key-bob', ip: '198.51.100.2' }, 'Bob');
  cw.chat.accept(R, 'a', 'hello there');
  const res = await cw.reports.submit({ roomId: R, reporterSeat: 'b', targetSeat: 'a', category: 'harassment' });
  const handle = createRouter(adminRoutes(cw, { authorize: () => ({ actor: 'demo-mod', role: 'moderator' }) }));
  const controller = createHubController({ client: createHubClient(routerTransport(handle)) });
  const out = { document: typeof document, window: typeof window, navigator: typeof navigator };
  const started = await controller.start();
  out.started = started.ok && started.value.actor;
  const queue = controller.queue.getSnapshot();
  out.status = queue.status;
  out.cases = queue.groups.length;
  out.connection = queue.connection;
  await controller.open(res.reportId);
  out.claimedBy = controller.queue.getSnapshot().groups[0].claim && controller.queue.getSnapshot().groups[0].claim.by;
  const outcome = controller.decide({ reportId: res.reportId, person: queue.groups[0].person, input: { verdict: 'no_action', reason: 'r', actions: [] } });
  out.held = controller.decisions.entry(res.reportId).state.status;
  out.toast = controller.toasts.getSnapshot().map((t) => t.text);
  controller.undo(res.reportId);
  out.outcome = await outcome;
  controller.dispose();
  controller.dispose();
  out.disposed = controller.disposed;
  out.open = (await cw.reports.get(res.reportId)).status;
  return JSON.stringify(out);
})()`;

// The AI module in the bare context: the kit with the scripted fake adapter at level 1, a report filed, the read made after the ack.
const AI_SCENARIO = `(async () => {
  const { createChatwarden, createFakeModerationAI } = CW.core;
  const { MemoryStore, withMemoryAi } = CW.storeMemory;
  const R = 'room';
  const clock = { now: () => Date.now() };
  const adapter = createFakeModerationAI([]);
  const cw = await createChatwarden({ store: withMemoryAi(new MemoryStore()), secret: 'ai-secret', platform: { identify: (ctx) => ctx }, clock, retention: false, ai: { adapter }, overrides: { ai: { level: 1 } } });
  cw.rooms.seat(R, 'a', { clientKey: 'key-alice', ip: '198.51.100.1' }, 'Alice');
  cw.rooms.seat(R, 'b', { clientKey: 'key-bob', ip: '198.51.100.2' }, 'Bob');
  cw.chat.accept(R, 'a', 'hello there');
  cw.chat.accept(R, 'a', 'you are trash');
  const res = await cw.reports.submit({ roomId: R, reporterSeat: 'b', targetSeat: 'a', category: 'harassment' });
  await cw.ai.idle();
  const read = cw.ai.read(res.reportId);
  const out = { level: cw.ai.level(), ok: res.ok === true, hasRead: read !== null, calls: adapter.callCount, summary: read === null ? null : read.summary };
  cw.close();
  return JSON.stringify(out);
})()`;

// The same kit with no adapter: the inert facade, and no AI code needed.
const AI_OFF_SCENARIO = `(async () => {
  const { createChatwarden } = CW.core;
  const { MemoryStore } = CW.storeMemory;
  const clock = { now: () => Date.now() };
  const cw = await createChatwarden({ store: new MemoryStore(), secret: 'ai-off', platform: { identify: (ctx) => ctx }, clock, retention: false });
  const out = { level: cw.ai.level(), available: cw.ai.status().available, read: cw.ai.read('nope') };
  cw.close();
  return JSON.stringify(out);
})()`;

// A kit with slow mode on, the in-memory store given the signal methods, and one declared kind: a line is refused by the pacer, a signal is
// recorded and counted. Run on the build WITH the signal machinery.
const SIGNAL_SCENARIO = `(async () => {
  const { createChatwarden } = CW.core;
  const { MemoryStore, withMemorySignals } = CW.storeMemory;
  const clock = { t: 1800000000000, now() { return this.t; } };
  const cw = await createChatwarden({
    store: withMemorySignals(new MemoryStore()), secret: 'sig-secret', platform: { identify: (ctx) => ctx }, clock, retention: false,
    overrides: { pace: { slowModeMs: 5000 }, signals: { kinds: { muted_by_player: { label: 'Muted by other players', polarity: 'negative' } } } },
  });
  cw.rooms.seat('room', 'a', { clientKey: 'key-a' }, 'A');
  cw.rooms.seat('room', 'b', { clientKey: 'key-b' }, 'B');
  const subject = cw.rooms.subjectAt('room', 'a');
  cw.chat.accept('room', 'a', 'first line');
  const refused = cw.chat.accept('room', 'a', 'second line');
  const recorded = cw.signals.record({ kind: 'muted_by_player', subject, by: { clientKey: 'key-b' } });
  const out = { recorded, counts: cw.signals.counts(subject).map((c) => ({ kind: c.kind, distinct: c.distinct })), refused };
  cw.close();
  return JSON.stringify(out);
})()`;

// `cw.games` on the size build (the game service left out): the kit runs, and a game is simply not recorded.
const GAMES_INERT_SCENARIO = `(async () => {
  const { createChatwarden } = CW.core;
  const { MemoryStore } = CW.storeMemory;
  const clock = { t: 1800000000000, now() { return this.t; } };
  const cw = await createChatwarden({ store: new MemoryStore(), secret: 'games-off', platform: { identify: (ctx) => ctx }, clock, retention: false, logger: { warn: () => undefined } });
  cw.rooms.seat('room', 'a', { clientKey: 'key-a' }, 'A');
  cw.rooms.seat('room', 'b', { clientKey: 'key-b' }, 'B');
  const out = {
    started: cw.games.start('room'),
    noted: cw.games.note('room', { kind: 'disconnected', seat: 'a' }),
    list: cw.games.list({}),
  };
  cw.rooms.close('room');
  cw.close();
  return JSON.stringify(out);
})()`;

// The same pacing over a store with no signal methods (a plain in-memory store), on the size build: the pacer works, `cw.signals` is inert.
const SIGNAL_OFF_SCENARIO = `(async () => {
  const { createChatwarden } = CW.core;
  const { MemoryStore } = CW.storeMemory;
  const logs = [];
  const clock = { t: 1800000000000, now() { return this.t; } };
  const cw = await createChatwarden({
    store: new MemoryStore(), secret: 'sig-off', platform: { identify: (ctx) => ctx }, clock, retention: false, logger: { warn: (e) => logs.push(e) },
    overrides: { pace: { slowModeMs: 5000 } },
  });
  cw.rooms.seat('room', 'a', { clientKey: 'key-a' }, 'A');
  const subject = cw.rooms.subjectAt('room', 'a');
  cw.chat.accept('room', 'a', 'first line');
  const refused = cw.chat.accept('room', 'a', 'second line');
  const out = {
    refused,
    recorded: (cw.signals.record({ kind: 'flood_triggered', subject }), cw.signals.record({ kind: 'flood_triggered', subject })),
    counts: cw.signals.counts(subject),
    boosted: cw.signals.boosted([subject]).size,
    kinds: cw.signals.kinds().map((k) => k.kind),
    logs,
  };
  cw.close();
  return JSON.stringify(out);
})()`;

// `@chatwarden/http/fetch` in the bare context: route tables behind a Request and a Response, a body read and a stream, with no Node anywhere.
const FETCH_SCENARIO = `(async () => {
  const { toFetch } = CW.httpFetch;
  const table = {
    'GET /hello/:name': (req, params) => ({ status: 200, body: { hi: params.name, x: req.query.x } }),
    'POST /echo': (req) => ({ status: 200, body: req.rawBody }),
    'GET /stream': () => ({ status: 200, body: undefined, stream: { start(sink) { sink.write('data: 1\\n\\n'); sink.end(); return () => {}; } } }),
  };
  const handler = toFetch({ '/api': table }, { prefix: '/kit', unmatched: 'pass' });
  const a = await handler(new Request('http://game.invalid/kit/api/hello/zorbak?x=1'));
  const b = await handler(new Request('http://game.invalid/kit/api/echo', { method: 'POST', body: 'h\\u00e9llo' }));
  const c = await handler(new Request('http://game.invalid/kit/api/stream'));
  const d = await handler(new Request('http://game.invalid/elsewhere'));
  const e = await handler(new Request('http://game.invalid/kit/api/nothing'));
  return JSON.stringify({ a: await a.json(), b: await b.text(), c: await c.text(), cType: c.headers.get('content-type'), d, e: e.status });
})()`;

// `@chatwarden/store-memory/testing` in the bare context: a kit, a script with a blocked word, an automatic timeout and a suggestion, with no Node anywhere.
const TESTING_SCENARIO = `(async () => {
  const { createTestKit, expectOutcomes } = CW.storeMemoryTesting;
  const kit = await createTestKit({ blocked: ['zorbak'] });
  const run = await kit.play([
    { player: 'tarvo', say: 'good game', expect: 'delivered' },
    { player: 'fenrisk', say: 'you zorbak', expect: 'refused:blocked' },
    { wait: '10s' },
    { player: 'fenrisk', say: 'zorbak zorbak', expect: 'refused:blocked' },
    { wait: '10s' },
    { player: 'fenrisk', say: 'zorbak', expect: 'refused:blocked' },
    { player: 'fenrisk', say: 'hello', expect: 'refused:restricted' },
  ]);
  expectOutcomes(run, ['delivered', 'refused:blocked', 'refused:blocked', 'refused:blocked', 'refused:restricted']);
  let mismatch = '';
  try { expectOutcomes(run, ['delivered']); } catch (e) { mismatch = e.name; }
  return JSON.stringify({ outcomes: run.outcomes, auto: run.events.some((e) => e.type === 'auto.restricted'), mismatch, now: kit.clock.now() });
})()`;

describe('browser bundle: runs in a context with no Node globals', () => {
  it('runs the test kit: a script, a blocked word, an automatic timeout and a plain-error assertion', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const out = JSON.parse(await run<Promise<string>>(ctx, TESTING_SCENARIO)) as Record<string, unknown>;
    expect(out).toEqual({ outcomes: ['delivered', 'refused:blocked', 'refused:blocked', 'refused:blocked', 'refused:restricted'], auto: true, mismatch: 'ScriptMismatch', now: 1_800_000_020_000 });
  });

  it('serves a Request with toFetch: a route, a body, a stream, a pass and a 404', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const out = JSON.parse(await run<Promise<string>>(ctx, FETCH_SCENARIO)) as Record<string, unknown>;
    expect(out).toEqual({ a: { hi: 'zorbak', x: '1' }, b: 'héllo', c: 'data: 1\n\n', cType: 'text/event-stream; charset=utf-8', d: null, e: 404 });
  });

  it('the context really is bare', () => {
    const ctx = browserContext();
    expect(run(ctx, `[typeof process, typeof Buffer, typeof require, typeof module, typeof exports, typeof global, typeof setImmediate].join()`)).toBe(
      'undefined,undefined,undefined,undefined,undefined,undefined,undefined',
    );
    expect(run(ctx, `typeof crypto.getRandomValues + typeof TextEncoder + typeof URL`)).toBe('functionfunctionfunction');
  });

  it('loads the bundle with only browser globals', () => {
    const ctx = browserContext();
    run(ctx, iife);
    expect(run(ctx, `Object.keys(CW).sort().join()`)).toBe('core,fixtures,httpAdmin,httpFetch,hubHeadless,matcher,storeMemory,storeMemoryTesting');
    expect(run(ctx, `typeof CW.core.createChatwarden + typeof CW.matcher.LiveTerms + typeof CW.storeMemory.MemoryStore`)).toBe('functionfunctionfunction');
  });

  it('runs seat, chat, refusal, report, decide, notice and ack end to end', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const out = JSON.parse(await run<Promise<string>>(ctx, SCENARIO)) as {
      seated: boolean;
      clean: string | null;
      refused: unknown;
      reported: boolean;
      decided: boolean;
      pending: { id: string; kind: string; rule: number; mustAcknowledge: boolean; excerpt: string[] }[];
      warningPending: boolean;
      ackOther: boolean;
      ack: boolean;
      after: number;
      warningAfter: boolean;
    };
    expect(out.seated).toBe(true);
    expect(out.clean).toBe('hello there');
    expect(out.refused).toEqual({ refuse: { reason: 'blocked', rule: 1 } });
    expect(out.reported).toBe(true);
    expect(out.decided).toBe(true);
    expect(out.pending).toHaveLength(1);
    const [notice] = out.pending;
    expect(notice).toMatchObject({ kind: 'warning', rule: 2, mustAcknowledge: true });
    // The excerpt shows the target their own lines with the slur masked, never the word itself.
    expect(notice!.excerpt).toEqual(['hello there', 'you ******']);
    expect(JSON.stringify(out)).not.toContain('zorbak');
    expect(JSON.stringify(out)).not.toContain('private reason text');
    expect(out.warningPending).toBe(true);
    expect(out.ackOther).toBe(false);
    expect(out.ack).toBe(true);
    expect(out.after).toBe(0);
    expect(out.warningAfter).toBe(false);
  });

  it('runs the staff API (@chatwarden/http/admin) in the context: /me, a decision, and the byte cap with no Buffer', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const out = JSON.parse(await run<Promise<string>>(ctx, ADMIN_SCENARIO)) as {
      me: { status: number; body: { actor: string; role: string; can: Record<string, boolean> } };
      meMod: { body: { can: Record<string, boolean> } };
      anon: { status: number; body: unknown };
      reports: { status: number; body: { items: { id: string }[] } };
      decided: { status: number };
      replay: { status: number; body: { ok: boolean; replay: boolean } };
      atLimit: number;
      overAscii: number;
      overEuro: number;
      overAstral: number;
      noBuffer: string;
      audit: { status: number; body: { items: { action: string }[] } };
    };
    expect(out.noBuffer).toBe('undefined');
    expect(out.me.status).toBe(200);
    expect(out.me.body.actor).toBe('demo-mod');
    expect(out.me.body.role).toBe('owner');
    expect(Object.values(out.me.body.can).every((v) => v === true)).toBe(true);
    expect(out.meMod.body.can['audit.read']).toBe(false);
    expect(out.meMod.body.can['reports.decide']).toBe(true);
    expect(out.anon.status).toBe(401);
    expect(out.reports.status).toBe(200);
    expect(out.reports.body.items).toHaveLength(1);
    expect(out.decided.status).toBe(200);
    // The same decision again is a harmless replay, not a second sanction.
    expect(out.replay.status).toBe(200);
    expect(out.replay.body).toMatchObject({ ok: true, replay: true });
    // 65536 bytes is allowed (it fails later as a bad body, 400); 65537 is 413, whatever the characters.
    expect(out.atLimit).toBe(400);
    expect([out.overAscii, out.overEuro, out.overAstral]).toEqual([413, 413, 413]);
    expect(out.audit.status).toBe(200);
    expect(out.audit.body.items.length).toBeGreaterThan(0);
  });

  it('runs the chat broadcaster and routes (@chatwarden/http/chat) in the context: a send, a refusal to its author only, a cross-site post refused, no Buffer', async () => {
    const ctx = browserContext();
    run(ctx, chatIife);
    const out = JSON.parse(await run<Promise<string>>(ctx, CHAT_SCENARIO)) as Record<string, unknown>;
    expect([out.buffer, out.process]).toEqual(['undefined', 'undefined']);
    expect(out.hello).toBe('event: hello');
    expect(out.sent).toBe(true);
    expect(out.refused).toEqual({ ok: false, refused: { reason: 'blocked', rule: 1 } });
    expect(out.heardLines).toEqual(['hello there']);
    expect(out.leak).toBe(false);
    expect(out.stats).toEqual({ rooms: 1, members: 2, streams: 1 });
    expect(out.route).toEqual({ status: 200, ok: true, text: 'from the routes' });
    expect(out.form).toBe(400);
  });

  it('runs the headless hub controller (@chatwarden/hub-react/headless) in the context: load, claim, hold, Undo, dispose, no DOM', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const out = JSON.parse(await run<Promise<string>>(ctx, HUB_SCENARIO)) as Record<string, unknown>;
    expect([out.document, out.window, out.navigator]).toEqual(['undefined', 'undefined', 'undefined']);
    expect(out).toMatchObject({ started: 'demo-mod', status: 'ready', cases: 1, connection: 'live', claimedBy: 'demo-mod', held: 'held', outcome: { status: 'undone' }, disposed: true, open: 'open' });
    expect(out.toast).toHaveLength(1);
    expect((out.toast as string[])[0]).toMatch(/^Sending the decision on .+ in 5 s\.$/);
  });

  it('computes the same identity hashes in the pure-JS path as the native path', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const out = JSON.parse(await run<Promise<string>>(ctx, SCENARIO)) as { hashes: [string, string][] };
    const native = makeHasher('browser-secret');
    const inputs = ['', 'key-alice', 'x'.repeat(200), 'héllo \u{1F600}'];
    expect(out.hashes).toEqual(inputs.map((s) => [native.clientKey(s), native.ip(s)]));
    expect(out.hashes.every(([a, b]) => /^[0-9a-f]{32}$/.test(a) && /^[0-9a-f]{32}$/.test(b) && a !== b)).toBe(true);
  });

  it('hashes long keys and long inputs the same in both paths', async () => {
    const ctx = browserContext();
    run(ctx, iife);
    const longKey = 'k'.repeat(300);
    const longInput = 'multi-block '.repeat(5_000);
    const inCtx = JSON.parse(
      run<string>(
        ctx,
        `(() => { const h = CW.core.makeHasher(${JSON.stringify(longKey)}); return JSON.stringify([h.clientKey(${JSON.stringify(longInput)}), h.ip(${JSON.stringify(longInput)})]); })()`,
      ),
    );
    const native = makeHasher(longKey);
    expect(inCtx).toEqual([native.clientKey(longInput), native.ip(longInput)]);
  });
});

// The shared term list (K7) is verified and loaded on the server. Nothing of it may ride into a page: not the verifier, the loader or the
// zip reader, and above all not a term, which the signed releases hold and the kit never ships (the 0.1.3 failure). The isomorphic subpath
// `@chatwarden/matcher/corpus` is for a CI job or a server; bundled ALONE it must still have no Node import and run in a bare context.
describe('browser bundle: the shared term list stays out of a page', () => {
  const isCorpus = (p: string): boolean => /packages\/matcher\/(?:dist\/)?src\/corpus\//.test(p.replaceAll('\\', '/'));
  const MARKERS = ['chatwarden-corpus', 'chatwarden-terms', 'corpus.refresh_failed'];

  it('the size build and the build with the AI module hold no input from the matcher corpus folder and none of its strings', () => {
    for (const meta of [metafile, aiMetafile, chatMetafile]) expect(Object.keys(meta.inputs).filter(isCorpus)).toEqual([]);
    for (const [name, code] of Object.entries({ esm, iife, aiEsm, aiIife, chatEsm, chatIife })) {
      for (const marker of MARKERS) expect(code.includes(marker), `${name} has ${marker}`).toBe(false);
    }
  });

  it('the matcher root entry does not import the corpus folder (a bundle of the root alone holds none of it)', async () => {
    const out = await build({ ...common, entryPoints: undefined, stdin: { contents: "export * from '@chatwarden/matcher';", resolveDir: ROOT, loader: 'ts' }, format: 'esm' });
    expect(Object.keys(out.metafile.inputs).filter(isCorpus)).toEqual([]);
    for (const marker of MARKERS) expect(out.outputFiles[0]!.text.includes(marker), marker).toBe(false);
  }, 60_000);

  it('the hub-react graph holds none of it either (the hub-element bundle is checked in its own package test, where it is built)', async () => {
    for (const entry of ['packages/hub-react/dist/src/index.js']) {
      if (!existsSync(`${ROOT}${entry}`)) throw new Error(`${entry} is not built: run \`npm run build\` first`);
      const out = await build({ ...common, entryPoints: [`${ROOT}${entry}`], format: 'esm' });
      expect(Object.keys(out.metafile.inputs).filter(isCorpus), entry).toEqual([]);
      for (const marker of MARKERS) expect(out.outputFiles[0]!.text.includes(marker), `${entry} has ${marker}`).toBe(false);
    }
  }, 120_000);

  describe('@chatwarden/matcher/corpus on its own', () => {
    let corpusEsm = '';
    let corpusIife = '';
    let corpusMeta: Metafile;
    beforeAll(async () => {
      const stdin = { contents: "export * from '@chatwarden/matcher/corpus';", resolveDir: ROOT, loader: 'ts' as const };
      const a = await build({ ...common, entryPoints: undefined, stdin, format: 'esm' });
      corpusEsm = a.outputFiles[0]!.text;
      const b = await build({ ...common, entryPoints: undefined, stdin, format: 'iife', globalName: 'Corpus', minify: true });
      corpusIife = b.outputFiles[0]!.text;
      corpusMeta = b.metafile;
    }, 60_000);

    it('was built from the matcher dist, with no node: specifier and no Node builtin, and without the node folder', () => {
      const inputs = Object.keys(corpusMeta.inputs).map((p) => p.replaceAll('\\', '/'));
      expect(inputs).toContain('packages/matcher/dist/src/corpus/index.js');
      expect(inputs).toContain('packages/matcher/dist/src/corpus/loader.js');
      expect(inputs.filter((p) => p.includes('/corpus/node/'))).toEqual([]);
      expect(corpusEsm).not.toMatch(/(?:from|import)\s*\(?\s*["']node:/);
      expect(corpusEsm).not.toMatch(/\brequire\s*\(/);
      expect(corpusIife).not.toMatch(/["']node:/);
    });

    it('runs verifySignature in the bare context: a good signature, a flipped bit, and a loader that reports offline', async () => {
      const pair = (await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as { privateKey: webcrypto.CryptoKey; publicKey: webcrypto.CryptoKey };
      const publicKey = Buffer.from(await webcrypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
      const payload = new TextEncoder().encode('{"an":"index"}');
      const prefix = new TextEncoder().encode('chatwarden-corpus/1\u0000index\u0000');
      const message = new Uint8Array([...prefix, ...payload]);
      const sig = Buffer.from(await webcrypto.subtle.sign('Ed25519', pair.privateKey, message)).toString('base64url');
      const ctx = browserContext();
      run(ctx, corpusIife);
      const script = (flip: boolean) => `(async () => {
        const bytes = new Uint8Array(${JSON.stringify([...payload])});
        ${flip ? 'bytes[3] ^= 1;' : ''}
        const keys = [{ id: 'k1', publicKey: ${JSON.stringify(publicKey)} }];
        const file = { schema: 'chatwarden-corpus-sig/1', alg: 'Ed25519', keyId: 'k1', sig: ${JSON.stringify(sig)} };
        try { return JSON.stringify(await Corpus.verifySignature('index', bytes, file, keys)); } catch (e) { return JSON.stringify({ code: e.code, stage: e.stage, name: e.name }); }
      })()`;
      expect(JSON.parse(await run<Promise<string>>(ctx, script(false)))).toEqual({ keyId: 'k1' });
      expect(JSON.parse(await run<Promise<string>>(ctx, script(true)))).toEqual({ code: 'bad_signature', stage: 'verify', name: 'CorpusError' });
      const loader = `(async () => {
        const files = new Map();
        const cache = { read: async (n) => files.get(n) ?? null, write: async (n, b) => { files.set(n, b); }, remove: async (n) => { files.delete(n); } };
        const l = Corpus.createCorpusLoader({ select: { languages: ['en'] }, cache, clock: { now: () => 1 }, follow: 'stable',
          keys: [{ id: 'k1', publicKey: ${JSON.stringify(publicKey)} }], fetch: async () => { throw new Error('no network here'); }, logger: { warn() {} } });
        const r = await l.refresh();
        return JSON.stringify({ state: r.status.state, code: r.status.lastError.code, stage: r.status.lastError.stage, pack: l.pack() });
      })()`;
      expect(JSON.parse(await run<Promise<string>>(ctx, loader))).toEqual({ state: 'none', code: 'offline', stage: 'index', pack: null });
    });

    it('the context really is bare, and the bundle read none of Node', () => {
      const ctx = browserContext();
      run(ctx, corpusIife);
      expect(run(ctx, 'typeof process + typeof Buffer + typeof require + typeof module')).toBe('undefinedundefinedundefinedundefined');
      expect(run(ctx, 'Object.keys(Corpus).includes("fileCache") || Object.keys(Corpus).includes("startCorpus")')).toBe(false);
    });
  });
});

// The K5 integrations (the Discord bot, Coop and EOS adapters in `@chatwarden/http`) use `node:crypto` and belong to a server. The size build, the build with the AI
// module and the chat server side must hold none of their files and none of their strings, and the root of `@chatwarden/http` must not pull them in.
describe('browser bundle: the K5 integrations stay out of a page', () => {
  const isIntegration = (p: string): boolean => /packages\/http\/(?:dist\/)?src\/(?:discord|coop|eos|internal\/(?:deliveryQueue|boundedText)\.)/.test(p.replaceAll('\\', '/'));
  const MARKERS = ['chatwarden.discord_bot', 'chatwarden.discord_followup', 'chatwarden.coop_failed', 'chatwarden.eos_failed', 'chatwarden.eos_report_skipped', 'cw1:dis:', 'X-API-KEY', 'sanctions/v1', 'player-reports/v1'];

  it('the size build, the build with the AI module and the chat build hold no file and no string of them', () => {
    for (const meta of [metafile, aiMetafile, chatMetafile]) expect(Object.keys(meta.inputs).filter(isIntegration)).toEqual([]);
    for (const [name, code] of Object.entries({ esm, iife, aiEsm, aiIife, chatEsm, chatIife })) {
      for (const marker of MARKERS) expect(code.includes(marker), `${name} has ${marker}`).toBe(false);
    }
  });

  it('the root of @chatwarden/http, bundled for Node with nothing external but the Node builtins, holds none of them either', async () => {
    const out = await build({
      ...common,
      entryPoints: undefined,
      stdin: { contents: "export * from '@chatwarden/http';", resolveDir: ROOT, loader: 'ts' },
      format: 'esm',
      platform: 'node',
      external: ['node:*', 'express'],
    });
    // The delivery queue is shared with `webhooksOut`, so the root holds it; nothing of the three adapters, or of the bounded reader only they use, may be there.
    expect(Object.keys(out.metafile.inputs).filter((p) => isIntegration(p) && !/deliveryQueue/.test(p))).toEqual([]);
    for (const marker of MARKERS) expect(out.outputFiles[0]!.text.includes(marker), marker).toBe(false);
  }, 60_000);

  it('the root and the chat build still import no node: module (the scans above run on these two)', () => {
    for (const [name, code] of Object.entries({ esm, iife, chatEsm, chatIife })) {
      expect(code, name).not.toMatch(/(?:from|import)\s*\(?\s*["']node:/);
    }
  });
});
