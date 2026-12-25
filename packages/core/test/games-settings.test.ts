import { describe, expect, it } from 'vitest';
import {
  GAME_BLIP_MS_DEFAULT,
  GAME_KINDS_MAX,
  GAME_MIN_PEOPLE_DEFAULT,
  GAME_REASONS_MAX,
  gameKindOf,
  gameReasonLabel,
  isGameId,
  isGameReason,
  isGameRef,
  resolveGames,
} from '../src/games.js';
import { applyPolicyLayer, resolveProfile } from '../src/profile.js';
import { ProfileError } from '../src/profileError.js';

// The `games` section of the profile (0.4.0): minPeople, blipMs, signals, and the code-only kinds and reasons. Validated like `signals`: every error names the field and never echoes a
// value, and every lookup of an adopter's id reads own properties only. Synthetic words only.

const throwsAt = (fn: () => unknown, path: string): void => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ProfileError);
    expect((err as ProfileError).path).toBe(path);
    return;
  }
  throw new Error(`expected a ProfileError at ${path}`);
};

describe('defaults', () => {
  it('a profile with no games section gets minPeople 2, blipMs 15 s, no kinds, no reasons, signals on', () => {
    expect(resolveGames(undefined)).toEqual({ minPeople: 2, blipMs: 15_000, idleMs: 60_000, supportIdleMs: 180_000, minCheckMs: 300_000, settleMs: 210_000, kinds: {}, reasons: {}, signals: true });
    expect(GAME_MIN_PEOPLE_DEFAULT).toBe(2);
    expect(GAME_BLIP_MS_DEFAULT).toBe(15_000);
  });

  it('an empty section is the same as none', () => {
    expect(resolveGames({})).toEqual(resolveGames(undefined));
  });

  it('resolving a resolved section gives the same value', () => {
    const once = resolveGames({ minPeople: 3, blipMs: 0, signals: false, kinds: { muted: { label: '{seat} was muted' } }, reasons: { abuse: 'Abusive chat' } });
    expect(resolveGames(once as never)).toEqual(once);
  });

  it('shares nothing with the input', () => {
    const input = { kinds: { muted: { label: 'Muted' } } };
    const out = resolveGames(input);
    input.kinds.muted.label = 'changed';
    expect(gameKindOf(out.kinds, 'muted')?.label).toBe('Muted');
  });
});

describe('minPeople', () => {
  it.each([1, 2, 7, 20])('accepts %i', (n) => expect(resolveGames({ minPeople: n }).minPeople).toBe(n));
  it.each([0, 21, -1, 1.5, Number.NaN, Infinity, '2', null, true, [2]])('refuses %j', (v) => throwsAt(() => resolveGames({ minPeople: v as never }), 'games.minPeople'));
});

describe('blipMs', () => {
  it.each([0, 1, 15_000, 119_999, 120_000])('accepts %i', (n) => expect(resolveGames({ blipMs: n }).blipMs).toBe(n));
  it.each([-1, 120_001, 0.5, Number.NaN, Infinity, '15000', null, false])('refuses %j', (v) => throwsAt(() => resolveGames({ blipMs: v as never }), 'games.blipMs'));
});

describe('signals', () => {
  it('is true or false', () => {
    expect(resolveGames({ signals: false }).signals).toBe(false);
    expect(resolveGames({ signals: true }).signals).toBe(true);
  });
  it.each([0, 1, 'true', null, {}])('refuses %j', (v) => throwsAt(() => resolveGames({ signals: v as never }), 'games.signals'));
});

describe('the section itself', () => {
  it.each([null, 5, 'x', [], [1]])('refuses %j', (v) => throwsAt(() => resolveGames(v as never), 'games'));
  it('refuses a key that is not a setting, naming it', () => {
    throwsAt(() => resolveGames({ minPlayers: 2 } as never), 'games.minPlayers');
  });
  it('refuses an object with a strange prototype', () => {
    class Odd {
      minPeople = 2;
    }
    throwsAt(() => resolveGames(new Odd() as never), 'games');
  });
});

describe('kinds', () => {
  it('declares a kind with a label', () => {
    const r = resolveGames({ kinds: { muted: { label: '{seat} was muted by the table' }, wave_sent: { label: 'A wave' } } });
    expect(Object.keys(r.kinds)).toEqual(['muted', 'wave_sent']);
    expect(gameKindOf(r.kinds, 'muted')).toEqual({ label: '{seat} was muted by the table' });
  });

  it.each(['a', 'a'.repeat(40), 'x1', 'x_y'])('accepts the id %s', (id) => expect(() => resolveGames({ kinds: { [id]: { label: 'Ok' } } })).not.toThrow());
  it.each(['', 'A', '1a', 'a'.repeat(41), 'a-b', 'a b', '_a', 'é'])('refuses the id %j, naming the kinds object', (id) => {
    throwsAt(() => resolveGames({ kinds: { [id]: { label: 'Ok' } } }), 'games.kinds');
  });

  it('at most 40 kinds', () => {
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, { label: 'Ok' }]));
    expect(GAME_KINDS_MAX).toBe(40);
    expect(() => resolveGames({ kinds: many(40) })).not.toThrow();
    throwsAt(() => resolveGames({ kinds: many(41) }), 'games.kinds');
  });

  it.each([null, [], 'x', 3])('kinds must be an object, not %j', (v) => throwsAt(() => resolveGames({ kinds: v as never }), 'games.kinds'));
  it.each([null, 'Muted', [], 4])('a kind must be an object, not %j', (v) => throwsAt(() => resolveGames({ kinds: { muted: v as never } }), 'games.kinds.muted'));
  it('a kind may hold only a label', () => {
    throwsAt(() => resolveGames({ kinds: { muted: { label: 'Ok', polarity: 'negative' } as never } }), 'games.kinds.muted.polarity');
  });

  describe('the label', () => {
    it.each(['x', 'x'.repeat(80), '{seat} left', '{by} kicked {seat}', 'A {seat} and {seat} again', 'Plain words', 'with ünïcödé'])('accepts %j', (label) => {
      expect(() => resolveGames({ kinds: { muted: { label } } })).not.toThrow();
    });
    it.each([
      ['empty', ''],
      ['blank', '   '],
      ['81 characters', 'x'.repeat(81)],
      ['markup', '<b>Muted</b>'],
      ['an angle bracket', 'a > b'],
      ['a newline', 'two\nlines'],
      ['a control character', 'bell\u0007'],
      ['a line separator', 'a b'],
      ['an unknown placeholder', '{who} left'],
      ['a half placeholder', '{seat left'],
      ['a closing brace', 'seat} left'],
      ['a placeholder with a space', '{ seat } left'],
      ['a number', 7],
      ['null', null],
      ['undefined', undefined],
    ])('refuses %s', (_name, label) => {
      throwsAt(() => resolveGames({ kinds: { muted: { label: label as never } } }), 'games.kinds.muted.label');
    });
  });

  it('own properties only: constructor, toString and __proto__ are never found unless declared', () => {
    const r = resolveGames({ kinds: { muted: { label: 'Muted' } } });
    for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) expect(gameKindOf(r.kinds, id), id).toBeUndefined();
    expect(gameKindOf(r.kinds, 5 as never)).toBeUndefined();
  });

  it('a declared id that looks like an object member is found, and only then', () => {
    const r = resolveGames({ kinds: { constructor: { label: 'Mine' } } });
    expect(gameKindOf(r.kinds, 'constructor')).toEqual({ label: 'Mine' });
    expect(gameKindOf(r.kinds, 'toString')).toBeUndefined();
  });

  it('a __proto__ key from JSON is a plain own key and cannot be declared (not a slug start)', () => {
    const parsed = JSON.parse('{"kinds":{"__proto__":{"label":"x"}}}') as never;
    throwsAt(() => resolveGames(parsed), 'games.kinds');
  });
});

describe('reasons', () => {
  it('maps a reason code to the words the hub shows', () => {
    const r = resolveGames({ reasons: { abuse_chat: 'Abusive chat', afk: 'Away from keyboard' } });
    expect(gameReasonLabel(r.reasons, 'abuse_chat')).toBe('Abusive chat');
    expect(gameReasonLabel(r.reasons, 'afk')).toBe('Away from keyboard');
  });

  it('an undeclared code shows as the code with spaces', () => {
    const r = resolveGames({ reasons: { afk: 'Away' } });
    expect(gameReasonLabel(r.reasons, 'griefing_hard')).toBe('griefing hard');
    expect(gameReasonLabel(r.reasons, 'toString')).toBe('toString');
    expect(gameReasonLabel(r.reasons, 'constructor')).toBe('constructor');
    expect(gameReasonLabel({}, 'a_b_c')).toBe('a b c');
  });

  it.each(['a', 'a'.repeat(32), '0', 'a_1', '_'])('accepts the code %s', (code) => expect(() => resolveGames({ reasons: { [code]: 'Ok' } })).not.toThrow());
  it.each(['', 'A', 'a'.repeat(33), 'a-b', 'a b', 'é'])('refuses the code %j, naming the reasons object', (code) => {
    throwsAt(() => resolveGames({ reasons: { [code]: 'Ok' } }), 'games.reasons');
  });

  it('at most 100 reasons', () => {
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, 'Ok']));
    expect(GAME_REASONS_MAX).toBe(100);
    expect(() => resolveGames({ reasons: many(100) })).not.toThrow();
    throwsAt(() => resolveGames({ reasons: many(101) }), 'games.reasons');
  });

  it.each(['', '   ', 'x'.repeat(81), '<i>', 'a\nb', 7, null, {}])('refuses the label %j', (label) => {
    throwsAt(() => resolveGames({ reasons: { afk: label as never } }), 'games.reasons.afk');
  });
  it('a reason label takes no placeholders (it names a reason, not an event)', () => {
    throwsAt(() => resolveGames({ reasons: { afk: '{seat} away' } }), 'games.reasons.afk');
  });
  it.each([null, [], 'x'])('reasons must be an object, not %j', (v) => throwsAt(() => resolveGames({ reasons: v as never }), 'games.reasons'));
});

describe('no error echoes a value', () => {
  it('names the field and never the label, the id or the number', () => {
    const secrets: Array<() => unknown> = [
      () => resolveGames({ kinds: { zorbak: { label: '<vlemmo>' } } }),
      () => resolveGames({ kinds: { Quissel: { label: 'fine' } } }),
      () => resolveGames({ reasons: { drakkuun: 'x'.repeat(200) } }),
      () => resolveGames({ minPeople: 987_654 }),
      () => resolveGames({ fenrisk: 1 } as never),
    ];
    for (const run of secrets) {
      try {
        run();
        throw new Error('should have thrown');
      } catch (err) {
        const text = `${(err as Error).message} ${(err as ProfileError).path}`;
        expect(text).not.toMatch(/vlemmo|quissel|987654|x{50}/i);
      }
    }
  });
});

describe('the shared id grammars', () => {
  it('a game id is 1 to 128 of A-Za-z0-9_.:-', () => {
    for (const ok of ['a', 'A-b_c.d:e', 'x'.repeat(128), '0'.repeat(32)]) expect(isGameId(ok), ok).toBe(true);
    for (const bad of ['', 'x'.repeat(129), 'a b', 'a/b', 'é', 5, null, undefined, {}]) expect(isGameId(bad), String(bad)).toBe(false);
  });
  it('a seat or vote ref is 1 to 64 of the same alphabet', () => {
    for (const ok of ['p1', 'seat-2', 'x'.repeat(64), 'A.b:c_d-e']) expect(isGameRef(ok), ok).toBe(true);
    for (const bad of ['', 'x'.repeat(65), 'a b', 'a,b', 'é', 5, null, undefined]) expect(isGameRef(bad), String(bad)).toBe(false);
  });
  it('a reason code is ^[a-z0-9_]{1,32}$', () => {
    for (const ok of ['a', 'a_b', '9', 'x'.repeat(32), 'afk']) expect(isGameReason(ok), ok).toBe(true);
    for (const bad of ['', 'x'.repeat(33), 'A', 'a-b', 'a b', 'a\n', 5, null, undefined]) expect(isGameReason(bad), String(bad)).toBe(false);
  });
});

describe('in the profile', () => {
  it('a profile with no games section resolves the defaults', () => {
    expect(resolveProfile('standard').games).toEqual(resolveGames(undefined));
  });

  it('the code overrides set it, and the resolved section is frozen', () => {
    const p = resolveProfile('standard', { games: { minPeople: 3, kinds: { muted: { label: 'Muted' } } } });
    expect(p.games.minPeople).toBe(3);
    expect(gameKindOf(p.games.kinds, 'muted')).toEqual({ label: 'Muted' });
    expect(Object.isFrozen(p.games)).toBe(true);
    expect(Object.isFrozen(p.games.kinds)).toBe(true);
  });

  it('a bad section fails resolveProfile with the path', () => {
    throwsAt(() => resolveProfile('standard', { games: { minPeople: 0 } }), 'profile.games.minPeople');
    throwsAt(() => resolveProfile('standard', { games: { kinds: { Bad: { label: 'x' } } } }), 'profile.games.kinds');
  });

  it('the section is code-only: a stored policy layer may not touch it', () => {
    const base = resolveProfile('standard');
    throwsAt(() => applyPolicyLayer(base, { games: { minPeople: 3 } } as never), 'layer.games');
  });
});
