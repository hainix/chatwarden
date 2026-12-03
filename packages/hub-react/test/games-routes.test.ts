import { describe, expect, it } from 'vitest';
import { TABS, permissionFor } from '../src/nav.js';
import { buildPath, parseRoute, tabOf } from '../src/router.js';
import type { Route } from '../src/router.js';

// 0.4.0: the Game record (`#/games/:id`) and the Games lookup (`#/games?room=&person=&from=&to=`).

describe('the games routes', () => {
  it.each<[string, Route]>([
    ['/games', { name: 'games' }],
    ['/games/', { name: 'games' }],
    ['/games/match-7', { name: 'game', id: 'match-7' }],
    ['/games/Ab_1.2:3-x', { name: 'game', id: 'Ab_1.2:3-x' }],
    ['/games/Ab_1.2%3A3-x', { name: 'game', id: 'Ab_1.2:3-x' }],
    ['/games?room=lobby-3', { name: 'games', room: 'lobby-3' }],
    ['/games?person=p_0123456789', { name: 'games', person: 'p_0123456789' }],
    ['/games?from=2026-12-01&to=2026-12-03', { name: 'games', from: '2026-12-01', to: '2026-12-03' }],
    ['/games?room=r1&person=p_1&from=2026-12-01&to=2026-12-03', { name: 'games', room: 'r1', person: 'p_1', from: '2026-12-01', to: '2026-12-03' }],
  ])('parses %j', (path, route) => {
    expect(parseRoute(path)).toEqual(route);
  });

  it('a game id up to 128 characters of A-Za-z0-9_.:- is a route; longer, empty, all dots or with other characters is not', () => {
    expect(parseRoute(`/games/${'a'.repeat(128)}`).name).toBe('game');
    expect(parseRoute(`/games/${'a'.repeat(129)}`).name).toBe('notFound');
    for (const bad of ['..', '.', 'has space', 'a%2Fb', 'a%00b', 'a$b']) expect(parseRoute(`/games/${bad}`).name, bad).toBe('notFound');
    expect(parseRoute('/games/a/b').name).toBe('notFound');
  });

  it('a bad filter in the address is left out, never throws', () => {
    expect(parseRoute('/games?from=yesterday')).toEqual({ name: 'games' });
    expect(parseRoute('/games?from=2026-13-40')).toEqual({ name: 'games' });
    expect(parseRoute('/games?to=2026-02-30')).toEqual({ name: 'games' });
    expect(parseRoute('/games?person=has space')).toEqual({ name: 'games' });
    expect(parseRoute(`/games?person=${'a'.repeat(65)}`)).toEqual({ name: 'games' });
    expect(parseRoute('/games?room=')).toEqual({ name: 'games' });
    expect(parseRoute(`/games?room=${'r'.repeat(129)}`)).toEqual({ name: 'games' });
    expect(parseRoute('/games?room=a%00b')).toEqual({ name: 'games' });
    expect(() => parseRoute('/games?room=%E0%A4%A')).not.toThrow();
  });

  it('builds paths that parse back to the same route', () => {
    const routes: Route[] = [
      { name: 'games' },
      { name: 'game', id: 'Ab_1.2:3-x' },
      { name: 'games', room: 'lobby 3/a' },
      { name: 'games', person: 'p_1', from: '2026-12-01' },
      { name: 'games', room: 'r1', person: 'p_1', from: '2026-12-01', to: '2026-12-03' },
    ];
    for (const r of routes) expect(parseRoute(buildPath(r)), buildPath(r)).toEqual(r);
    expect(buildPath({ name: 'games' })).toBe('/games');
    expect(buildPath({ name: 'game', id: 'a:b' })).toBe('/games/a%3Ab');
  });
});

describe('what the games routes need', () => {
  it('both need games.view, and lie under the Games tab', () => {
    expect(permissionFor({ name: 'games' })).toBe('games.view');
    expect(permissionFor({ name: 'game', id: 'x' })).toBe('games.view');
    expect(tabOf({ name: 'games' })).toBe('games');
    expect(tabOf({ name: 'game', id: 'x' })).toBe('games');
  });

  it('the rail has a Games entry that needs games.view, before Audit', () => {
    const games = TABS.find((x) => x.tab === 'games');
    expect(games).toMatchObject({ route: { name: 'games' }, label: 'hub.nav.games', permission: 'games.view' });
    expect(TABS.findIndex((x) => x.tab === 'games')).toBe(TABS.findIndex((x) => x.tab === 'audit') - 1);
  });
});
