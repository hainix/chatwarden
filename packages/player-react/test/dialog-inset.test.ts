// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The dialog leaves room for a host header (0.4.0, Moxgate: a site header pinned above every dialog hid the top of a tall warning on a phone). The scrim
// pads its top by --cw-inset-top, so a page that keeps a fixed bar over its dialogs sets that one property and every kit dialog (notices, report, appeal) clears it.

const css = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8');
const scrim = /\.cw-player \.cw-scrim \{([^}]*)\}/.exec(css)?.[1] ?? '';

describe('the scrim', () => {
  it('pads its top by --cw-inset-top (its private default is 0px), plus the usual gap', () => {
    expect(scrim).toMatch(/padding-top:\s*calc\(var\(--cw-inset-top,\s*var\(--cwd-inset-top\)\)\s*\+\s*var\(--cw-space-3/);
    expect(css).toMatch(/--cwd-inset-top:\s*0px;/);
  });

  it('keeps the usual gap on the other three sides', () => {
    expect(scrim).toMatch(/padding:\s*var\(--cw-space-3/);
    expect(scrim.indexOf('padding:')).toBeLessThan(scrim.indexOf('padding-top:'));
  });

  it('the dialog still fits what is left: it scrolls inside it, never under the header', () => {
    const dialog = /\.cw-player \.cw-dialog \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(dialog).toMatch(/max-height:\s*100%/);
    expect(dialog).toMatch(/overflow-y:\s*auto/);
  });
});
