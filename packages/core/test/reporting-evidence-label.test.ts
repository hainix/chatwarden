import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import { defaultReporting, fillReporting, REPORT_EVIDENCE_LABEL_DEFAULT, REPORT_EVIDENCE_LABEL_MAX, resolveReporting } from '../src/reporting.js';
import type { ResolvedReporting } from '../src/reporting.js';
import { applyPolicyLayer, defineProfile, PRESETS, ProfileError, resolveProfile, validateProfile } from '../src/profile.js';
import type { ModerationProfile, PolicyLayer } from '../src/profile.js';
import { gworld } from './gamesWorld.js';

// `reporting.evidenceLabel` (0.4.0): what staff call the evidence link ("Match or replay" by default, "Player logs" for a game that keeps logs). Plain text of 1 to 40 characters, in the
// code and the policy layer like `evidenceUrl`. Synthetic names only.

function failure(fn: () => unknown): ProfileError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ProfileError);
    return e as ProfileError;
  }
  throw new Error('expected a ProfileError, nothing was thrown');
}
const profile = (evidenceLabel: unknown): ModerationProfile => ({ ...PRESETS.standard, reporting: { evidenceLabel } }) as unknown as ModerationProfile;

describe('the default', () => {
  it('is "Match or replay"', () => {
    expect(REPORT_EVIDENCE_LABEL_DEFAULT).toBe('Match or replay');
    expect(REPORT_EVIDENCE_LABEL_MAX).toBe(40);
    expect(defaultReporting().evidenceLabel).toBe('Match or replay');
    expect(resolveReporting(undefined).evidenceLabel).toBe('Match or replay');
  });

  it('every preset and a profile that leaves reporting out resolve to it', () => {
    for (const name of Object.keys(PRESETS) as Array<keyof typeof PRESETS>) expect(resolveProfile(PRESETS[name]).reporting.evidenceLabel, name).toBe('Match or replay');
    expect(defineProfile(PRESETS.standard).reporting.evidenceLabel).toBe('Match or replay');
  });

  it('fillReporting fills a missing label and leaves a given one, and a wrong one as it is (the validator names it)', () => {
    expect((fillReporting({ flow: 'one_tap' }) as ResolvedReporting).evidenceLabel).toBe('Match or replay');
    expect((fillReporting({ evidenceLabel: 'Player logs' }) as ResolvedReporting).evidenceLabel).toBe('Player logs');
    expect((fillReporting({ evidenceLabel: 5 }) as { evidenceLabel: unknown }).evidenceLabel).toBe(5);
  });
});

describe('the profile', () => {
  it('a plain label of 1 to 40 characters is kept as given', () => {
    for (const ok of ['Player logs', 'a', 'x'.repeat(40), 'Match & replay', "Joueur's logs", 'Registro de partida', '日本語のログ']) {
      expect(defineProfile(profile(ok)).reporting.evidenceLabel, ok).toBe(ok);
    }
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['41 characters', 'x'.repeat(41)],
    ['markup', 'Player <b>logs</b>'],
    ['an angle bracket', 'Logs >'],
    ['a newline', 'Player\nlogs'],
    ['a tab', 'Player\tlogs'],
    ['a control character', 'Player\u0007logs'],
    ['a line separator', 'Player logs'],
    ['a direction control', 'Player‮logs'],
    ['a zero-width space', 'Player​logs'],
    ['a number', 5],
    ['null', null],
    ['an object', { label: 'x' }],
    ['a list', ['x']],
  ])('%s is refused with the path, and the value is never echoed', (_name, value) => {
    const err = failure(() => defineProfile(profile(value)));
    expect(err.path).toBe('profile.reporting.evidenceLabel');
    if (typeof value === 'string' && value.trim() !== '') expect(err.message).not.toContain(value);
  });

  it('an unknown key next to it is still refused with its own path', () => {
    const err = failure(() => defineProfile({ ...PRESETS.standard, reporting: { evidenceLabel: 'ok', evidenceName: 'x' } } as unknown as ModerationProfile));
    expect(err.path).toMatch(/^profile\.reporting/);
  });

  it('a resolved reporting passes validation again', () => {
    const p = defineProfile(profile('Player logs'));
    expect(() => validateProfile(p)).not.toThrow();
    expect(defineProfile(p).reporting.evidenceLabel).toBe('Player logs');
  });
});

describe('the policy layer', () => {
  it('a layer sets it', () => {
    const merged = applyPolicyLayer(PRESETS.standard, { reporting: { evidenceLabel: 'Player logs' } } as PolicyLayer);
    expect(merged.reporting.evidenceLabel).toBe('Player logs');
  });

  it('a layer that leaves it out keeps the default', () => {
    expect(applyPolicyLayer(PRESETS.standard, { reporting: { flow: 'reason_first' } } as PolicyLayer).reporting.evidenceLabel).toBe('Match or replay');
  });

  it('a bad one is refused with the layer path', () => {
    for (const bad of ['', 'x'.repeat(41), '<i>x</i>', 7]) {
      expect(failure(() => applyPolicyLayer(PRESETS.standard, { reporting: { evidenceLabel: bad } } as unknown as PolicyLayer)).path, String(bad)).toBe('layer.reporting.evidenceLabel');
    }
  });

  it('a running kit takes the label an owner sets through the policy', async () => {
    const w = await gworld({ overrides: { reporting: { evidenceLabel: 'Player logs' } } } as never, new MemoryStore());
    expect(w.cw.profile.reporting.evidenceLabel).toBe('Player logs');
    const d = await gworld();
    expect(d.cw.profile.reporting.evidenceLabel).toBe('Match or replay');
  });
});
