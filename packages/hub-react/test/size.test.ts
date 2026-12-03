// @vitest-environment node
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

// The package entry, bundled the way an adopter's bundler would see it: React, React DOM and the kit stay outside (they are
// peers), everything else of ours is in. Minified and gzipped, what a first load fetches must stay under 75 KB. The budget was 60 KB, a guess made before the screens existed; it is a staff-only tool on the
// adopter's admin route, raised at Task 6 (to 72 KB) so guidance copy is never cut to fit, and again to 84 KB: raised at 7d for the Steps and ladder settings screen (owner-approved feature, 2026-11-10), and to 96 KB at 7i: raised at 7i for the Reporting settings section (owner-approved, 2026-11-10).
// Lowered to 75 KB at 0.1.3 (hardening): Terms, Blocked, Rule gaps, Audit, Guide, the Steps and ladder and Reporting settings and All
// actions are now loaded when first opened (React.lazy). What the budget guards is the entry plus every chunk it imports statically
// (code the entry shares with the lazy screens is fetched up front, so it counts), gzipped as one stream: 93,041 bytes before, 72,829
// after (-22%; 75 KB is the new size plus about 5%). The lazy-only chunks are another 29,610 bytes gzipped (summed per file), fetched
// one screen at a time. The entry file on its own is 49,057 (it is also held, to 52 KB, so shared code cannot be moved out of it to
// pass). The bundle is built with splitting on, as an adopter's bundler splits at a dynamic import().

const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url));
// Raised to 77 KB at 0.1.7 (AI levels 1 and 2), approved by the maintainer: every AI module is lazy and an install with the AI off
// loads none of it, but the hub carries the plug-in points (case slots and form gating, queue hooks and chip mounts, the client
// methods and loaders, the Settings > AI entry): about 1.5 KB gzipped, 76,425 -> 77,959. The AI itself is about 13 KB of lazy chunks.
// Raised to 82 KB at 0.1.8 (flood control and signals): the maintainer's rule for this release is to raise budgets generously rather than trim. The first
// load gains the plug-in points only (the queue's conduct seam, the Advanced settings entry and the lazy parts); the pace and signal panels and the Person
// page's signal lines are chunks loaded when opened: 77,959 -> about 79,100.
// Raised to 88 KB at 0.1.9 (appeals and names), by the owner's rule to raise generously and never trim code for bytes: the first load gains the wire types and
// client methods, the hidden-name helpers (`displayName`, the Show control), the Appeals switch and route plumbing, and Person's appeal entries: 79,100 -> about
// 83,300. The appeal card, the appeals list, the Appeals screen and the Settings panels are chunks loaded when used.
// Raised to 92 KB at 0.2.0 (names and "What the player sees"), by the same rule: the first load gains the form's `rename` field and its row and off-hint in the
// decision bar, the client types, the op builders and the lazy wrapper, about 2 KB over the 88 KB it had reached (measured 90,661 gzipped). The panel, its hooks and its words are one lazy chunk.
// Raised to 96 KB at 0.2.0 (privacy requests and legal hold), by the same rule: the first load gains the six audit labels, the wire types and client methods, the Person and
// case plug-in points and the lazy wrappers, about 1.5 KB over the 92 KB it had reached (measured 94,498 gzipped before the raise). The Person page's Data requests, the erase
// dialog, the Privacy requests panel, the case's hold dialogs and all their words (`privacy/i18n.ts`) are lazy chunks.
// Raised to 112 KB at 0.2.0 (the urgent lane, the desk, the careful view and rooms), by the same rule: the first load gains the urgent chip and pin, the case menu and strip, the
// staff-workflow row word, filter and Overview line, the second look's line and form, the care reader and the words of all of it (the English catalog is eager): about 6 KB over the
// 96 KB it had reached (measured 102,330 gzipped after the desk). The "What to do" panel, the thread, Insights, the Safety, Desk and Rooms panels and the careful view's panel are lazy.
// Raised to 124 KB at 0.4.0 (game records, 2026-12-03), by the same rule: the first load gains the case's two game facts (the Game record link and the Activity check in plain words), the Simple card's
// one-tap dismissal when the record shows they were playing, the routes, the Games rail and More entries, the wire types, the evidence label, and the words of all of it (the English catalog is eager): 114,136 -> 118,096
// gzipped (about 4 KB), over a first load that had 0.5 KB of room left. The Game record, the Games lookup, the Person page's Recent games and every seat, vote and timeline part are lazy chunks.
// Lowered from 124 to 120 KB at the 0.4.0 final review (2026-12-03): the first load measured 118,563 bytes gzipped, so the 124 KB left 6 KB of room nobody had asked for. 120 KB keeps 2.3 KB.
const BUDGET = 120 * 1024;
const ENTRY_BUDGET = 52 * 1024;

async function bundle() {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/*', '@chatwarden/*'],
    // Split, as an adopter's bundler splits at a dynamic `import()`: the settings and admin screens are their own chunks, loaded when
    // first opened. The entry is the file `src/index.ts` produced; the rest are the chunks it loads on demand.
    splitting: true,
    outdir: fileURLToPath(new URL('../.size-out', import.meta.url)),
    entryNames: 'entry',
    chunkNames: 'chunk-[name]-[hash]',
    metafile: true,
    logLevel: 'silent',
  });
  const outputs = result.outputFiles.map((o) => ({
    name: o.path.split(/[\\/]/).pop() ?? '',
    text: o.text,
    bytes: o.contents.byteLength,
    gzip: gzipSync(o.contents, { level: 9 }).byteLength,
  }));
  const out = outputs.find((o) => o.name === 'entry.js');
  const meta = Object.entries(result.metafile.outputs);
  const entryMeta = meta.find(([, o]) => o.entryPoint?.endsWith('src/index.ts') === true)?.[1];
  if (out === undefined || entryMeta === undefined) throw new Error('esbuild produced no entry');
  // What a browser must fetch before the entry runs: the entry and every chunk reached by a static `import ... from`, followed all the
  // way down. A dynamic `import()` (a screen loaded on demand) is not part of it. Rollup and webpack fold the shared code into fewer
  // files, but the bytes are the same.
  const outputOf = (key: string) => meta.find(([k]) => k === key)?.[1];
  const eagerNames = new Set<string>();
  const visit = (key: string): void => {
    const name = key.split('/').pop() ?? key;
    if (eagerNames.has(name)) return;
    eagerNames.add(name);
    for (const imp of outputOf(key)?.imports ?? []) if (imp.kind === 'import-statement' && !imp.external) visit(imp.path);
  };
  visit(meta.find(([, o]) => o === entryMeta)?.[0] ?? '');
  const eager = outputs.filter((o) => eagerNames.has(o.name));
  const eagerBytes = eager.reduce((n, o) => n + o.bytes, 0);
  // One stream, gzipped as it would be if it were one file: the honest first-load figure.
  const eagerGzip = gzipSync(Buffer.concat(eager.map((o) => Buffer.from(o.text))), { level: 9 }).byteLength;
  const lazyGzip = outputs.filter((o) => !eagerNames.has(o.name)).reduce((n, o) => n + o.gzip, 0);
  return {
    text: out.text,
    bytes: out.bytes,
    gzip: out.gzip,
    /** The entry, the chunks it imports statically (all of them eager), and the chunks loaded on demand. */
    eager: { files: eager.length, bytes: eagerBytes, gzip: eagerGzip },
    lazyGzip,
    lazyFiles: outputs.length - eager.length,
    /** The entry and every chunk. */
    all: outputs,
    /** The source files the entry itself carries. */
    entryInputs: Object.keys(entryMeta.inputs),
    /** The source files of everything a first load fetches: the entry and every chunk it imports statically (shared code moves between them). */
    eagerInputs: [...new Set(meta.filter(([k]) => eagerNames.has(k.split('/').pop() ?? k)).flatMap(([, o]) => Object.keys(o.inputs)))],
    /** The source file each on-demand chunk starts from (each dynamic `import()`). */
    chunkRoots: meta.flatMap(([, o]) => (o.entryPoint !== undefined && !o.entryPoint.endsWith('src/index.ts') ? [o.entryPoint] : [])),
    inputs: Object.keys(result.metafile.inputs),
  };
}

describe('bundle size', () => {
  it('the code a first load fetches (the entry and the chunks it imports statically) is under budget, gzipped', async () => {
    const { eager, gzip, bytes, lazyGzip, lazyFiles } = await bundle();
    console.log(
      `hub-react eager: ${eager.files} files, ${eager.bytes} bytes minified, ${eager.gzip} bytes gzipped (budget ${BUDGET}); entry file alone ${bytes} / ${gzip} gzipped; ${lazyFiles} lazy chunks ${lazyGzip} gzipped`,
    );
    expect(eager.gzip).toBeLessThan(BUDGET);
    expect(gzip).toBeLessThan(ENTRY_BUDGET);
    expect(bytes).toBeGreaterThan(5_000);
  });

  it('the screens loaded on demand are worth having: they are a real share of what the hub holds', async () => {
    const { eager, lazyGzip } = await bundle();
    // If this fell to nothing, the split would be doing no work (or the closure above would be measuring the wrong files).
    expect(lazyGzip).toBeGreaterThan(15 * 1024);
    expect(eager.gzip).toBeGreaterThan(30 * 1024);
  });

  it('the Chat filters panel is its own lazy chunk: a first load carries none of its cards, tools or draft model (only the words, the types, the client calls and the queue chip)', async () => {
    const { eagerInputs, chunkRoots } = await bundle();
    expect(chunkRoots.some((r) => r.endsWith('screens/FilterSettings.tsx'))).toBe(true);
    expect(eagerInputs.filter((i) => ['src/filters/', 'screens/FilterSettings', 'policy/filters.ts'].some((part) => i.includes(part)))).toEqual([]);
  });

  it('the privacy and legal-hold parts are their own lazy chunks: a first load carries none of their dialogs, panel or words (only the types, the client calls and the plug-in points)', async () => {
    const { eagerInputs, chunkRoots } = await bundle();
    for (const root of ['person/Privacy.tsx', 'screens/PrivacySettings.tsx', 'case/Hold.tsx']) expect(chunkRoots.some((r) => r.endsWith(root)), root).toBe(true);
    expect(eagerInputs.filter((i) => ['person/Privacy', 'person/ErasePreview', 'screens/PrivacySettings', 'case/Hold', 'privacy/i18n', 'privacy/download'].some((part) => i.includes(part)))).toEqual([]);
  });

  it('the Spanish and Portuguese catalogues are lazy chunks: each is its own chunk, and a first load carries none of their words (the budgets above are unchanged)', async () => {
    const { eagerInputs, entryInputs, chunkRoots, text } = await bundle();
    for (const root of ['locales/es.ts', 'locales/pt.ts']) expect(chunkRoots.some((r) => r.endsWith(root)), root).toBe(true);
    expect(eagerInputs.filter((i) => /src\/locales\/(es|pt)\.ts$/.test(i))).toEqual([]);
    expect(entryInputs.filter((i) => /src\/locales\/(es|pt)\.ts$/.test(i))).toEqual([]);
    // Only the matching and loading code (a few hundred bytes) is in the first load, not a word of either language.
    expect(text).not.toMatch(/Resumen|Regla de la comunidad|Regra da comunidade/);
  });

  it('bundles none of React, React DOM or the kit', async () => {
    const { inputs } = await bundle();
    expect(inputs.filter((i) => /node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(i))).toEqual([]);
    expect(inputs.filter((i) => /@chatwarden|packages[\\/](core|http|store-memory|matcher)[\\/]/.test(i))).toEqual([]);
  });

  it('imports only what the peers provide: React, and the kit core for the ladder table', async () => {
    const { all } = await bundle();
    // 0.2.0: and the shared notice words and plan, `@chatwarden/core/notice-copy` (pure functions; the panel is a lazy chunk that draws them).
    const peers = new Set(['react', 'react/jsx-runtime', '@chatwarden/core', '@chatwarden/core/notice-copy']);
    // `import ... from "x"` only: a catalog phrase that happens to end in "from" is not an import. A `./chunk-...` import is the bundle's own.
    const importsOf = (text: string): string[] => [...text.matchAll(/\bimport\b[^;"]*?\bfrom\s*"([^"]+)"/g)].map((m) => m[1] as string).filter((i) => !i.startsWith('./'));
    // The entry and its chunks together use all three (which file holds the kit import moves with how the bundler splits shared code); none reaches for
    // anything outside them.
    expect(new Set(all.flatMap((o) => importsOf(o.text)))).toEqual(peers);
    for (const out of all) for (const i of importsOf(out.text)) expect(peers, `${out.name} imports ${i}`).toContain(i);
  });

  it('contains no Node builtin and no eval', async () => {
    const { all } = await bundle();
    for (const out of all) {
      expect(out.text, out.name).not.toMatch(/from\s*"node:/);
      expect(out.text, out.name).not.toMatch(/\beval\(|new Function\(/);
    }
  });

  it('keeps the sweep disclosure, the shortcut sheet and the command bar out of the entry: each is a chunk of its own', async () => {
    const { entryInputs, chunkRoots } = await bundle();
    for (const file of ['case/BulkDismiss.tsx', 'shell/ShortcutSheet.tsx', 'shell/CommandBar.tsx']) {
      expect(entryInputs.filter((i) => i.endsWith(`src/${file}`)), `${file} is in the entry`).toEqual([]);
      expect(chunkRoots.filter((i) => i.endsWith(`src/${file}`)), `${file} has no chunk`).toHaveLength(1);
    }
  });

  it('with the AI off the first load carries none of the AI: every piece of it is a chunk loaded when the hub learns the AI is on', async () => {
    const { entryInputs, eagerInputs, chunkRoots } = await bundle();
    // The strip, the pieces drawn inside the always-present parts (chip, tick, decision bar header, Simple card), the AI's part of the case, the
    // queue's ranking and the pre-fill's code are chunks of their own ...
    for (const file of ['case/AiStrip.tsx', 'case/AiParts.tsx', 'ai/core.ts']) {
      expect(entryInputs.filter((i) => i.endsWith(`src/${file}`)), `${file} is in the entry`).toEqual([]);
      expect(chunkRoots.filter((i) => i.endsWith(`src/${file}`)), `${file} has no chunk`).toHaveLength(1);
    }
    // ... and no module of the AI rides in the first load: not the menu, the case controller, the ranking, the pre-fill, the hide state, the words, the
    // shortcut sheet's level, nor the AI settings screen. Only `ai/load.ts` (the fetch) and `case/AiRead.tsx` (the slot that mounts the strip) are the first
    // load's. The first load is the entry AND the chunks it imports statically: code can sit in either, so both are walked.
    for (const i of entryInputs) expect(eagerInputs, `the walk lost ${i}`).toContain(i);
    const inFirstLoad = eagerInputs.filter((i) => /src\/(ai|case\/Ai|screens\/AiSettings)/.test(i));
    expect(inFirstLoad.map((i) => i.slice(i.indexOf('src/'))).sort()).toEqual(['src/ai/load.ts', 'src/case/AiRead.tsx']);
  });

  it('keeps the settings and admin screens out of the entry: each is a chunk of its own', async () => {
    const { entryInputs, chunkRoots } = await bundle();
    const lazy = ['Terms', 'Blocked', 'Gaps', 'Audit', 'Guide', 'Actions', 'LadderSettings', 'ReportingSettings', 'AiSettings', 'AdvancedSettings', 'PaceSettings', 'SignalSettings', 'AppealSettings', 'NameSettings'];
    for (const name of lazy) {
      expect(entryInputs.filter((i) => i.endsWith(`src/screens/${name}.tsx`)), `${name} is in the entry`).toEqual([]);
      expect(chunkRoots.filter((i) => i.endsWith(`src/screens/${name}.tsx`)), `${name} has no chunk`).toHaveLength(1);
    }
    // And the screens every moderator opens first stay in it.
    for (const name of ['Overview', 'Reports', 'Report', 'Person', 'SimpleHome', 'Settings']) {
      expect(entryInputs.filter((i) => i.endsWith(`src/screens/${name}.tsx`)), `${name} is not in the entry`).toHaveLength(1);
    }
  });

  it('keeps the Person page signal lines out of the entry: a chunk of its own, loaded when a record has counts', async () => {
    const { entryInputs, eagerInputs, chunkRoots } = await bundle();
    expect(entryInputs.filter((i) => i.endsWith('src/person/SignalLines.tsx'))).toEqual([]);
    expect(eagerInputs.filter((i) => i.endsWith('src/person/SignalLines.tsx'))).toEqual([]);
    expect(chunkRoots.filter((i) => i.endsWith('src/person/SignalLines.tsx'))).toHaveLength(1);
  });

  it('keeps the "What the player sees" panel, its hooks and its words out of the first load: one chunk, loaded when an action first shows it (0.2.0)', async () => {
    const { entryInputs, eagerInputs, chunkRoots } = await bundle();
    for (const file of ['preview/PlayerPreview.tsx', 'preview/usePreview.ts', 'preview/effects.ts']) {
      expect(entryInputs.filter((i) => i.endsWith(`src/${file}`)), `${file} is in the entry`).toEqual([]);
      expect(eagerInputs.filter((i) => i.endsWith(`src/${file}`)), `${file} is in the first load`).toEqual([]);
    }
    expect(chunkRoots.filter((i) => i.endsWith('src/preview/PlayerPreview.tsx'))).toHaveLength(1);
    // The one thing of the preview that is eager is the small op builders (types only from core).
    expect(eagerInputs.filter((i) => /src\/preview\//.test(i)).map((i) => i.slice(i.indexOf('src/'))).sort()).toEqual(['src/preview/ops.ts']);
  });

  it('keeps the appeal card, the appeals list and the Appeals screen out of the first load: each a chunk of its own, loaded when appeals are used (0.1.9)', async () => {
    const { entryInputs, eagerInputs, chunkRoots } = await bundle();
    for (const file of ['case/AppealCard.tsx', 'appeals/AppealList.tsx', 'screens/Appeals.tsx']) {
      expect(entryInputs.filter((i) => i.endsWith(`src/${file}`)), `${file} is in the entry`).toEqual([]);
      expect(eagerInputs.filter((i) => i.endsWith(`src/${file}`)), `${file} is in the first load`).toEqual([]);
      expect(chunkRoots.filter((i) => i.endsWith(`src/${file}`)), `${file} has no chunk`).toHaveLength(1);
    }
  });

  it('keeps the Community list section and the Share disclosure out of the first load: each a chunk of its own, loaded when used (K7)', async () => {
    const { entryInputs, eagerInputs, chunkRoots } = await bundle();
    for (const file of ['settings/Community.tsx', 'terms/ShareTerm.tsx']) {
      expect(entryInputs.filter((i) => i.endsWith(`src/${file}`)), `${file} is in the entry`).toEqual([]);
      expect(eagerInputs.filter((i) => i.endsWith(`src/${file}`)), `${file} is in the first load`).toEqual([]);
      expect(chunkRoots.filter((i) => i.endsWith(`src/${file}`)), `${file} has no chunk`).toHaveLength(1);
    }
  });

  it('the stylesheet is small too', async () => {
    const { readFile } = await import('node:fs/promises');
    const css = await readFile(fileURLToPath(new URL('../src/styles.css', import.meta.url)));
    const gzip = gzipSync(css, { level: 9 }).byteLength;
    console.log(`hub-react styles.css: ${css.byteLength} bytes, ${gzip} bytes gzipped`);
    // Design v2 (the shell, the windows, the toasts, the team view): 10 KB gzipped, up from 7. The case pane (transcript, decision
    // bar, context pane, phone sheet) takes it to 12. The last five screens (Terms, Blocked, Rule gaps, Audit and the Guide: their
    // tables, forms, the dry-run list and the guide's document typography) take it to 14 (76 KB raw, see static.test.ts).
    // And 15 KB at 7d: raised at 7d for the Steps and ladder settings screen (owner-approved feature, 2026-11-10).
    // And 18 KB at 7j: every one of the 960 token reads now carries its private default, `var(--cw-x, var(--cwd-x))`, which is what lets a
    // page theme the hub from any element above it (owner-approved, 2026-11-10): +20 KB raw, about +1 KB gzipped. The fallbacks are not
    // folded away at build time: that is the transform this task removed from the element.
    // And 20 KB at 0.2.0 (the "What the player sees" panel, its notice box and its lines): about +0.9 KB gzipped over the 18 KB it had reached.
    // And 21 KB at 0.2.2 (the principles, team notes and AI-standard editors, the first-run panel, the evidence-kind words and the field warning line): 20 KB had been reached to the byte.
    expect(gzip).toBeLessThan(21 * 1024);
  });
});
