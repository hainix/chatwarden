import { safeWarn } from './log.js';
import type { GameRuntime } from './gameService.js';
import type { Logger } from './types.js';

/**
 * What `cw.games` is when the store cannot keep games (it lacks the seven game methods): `start` answers null, `note` and `end` false, the reads are empty, and the first call says so once
 * (`chatwarden.games_store_unsupported`). The real service (`./gameService.js`) is loaded only for a store that can keep games, so a page that never records one does not carry it.
 */
export function createInertGames(logger: Logger | undefined): GameRuntime {
  let said = false;
  const say = (): void => {
    if (said) return;
    said = true;
    safeWarn(logger, 'chatwarden.games_store_unsupported');
  };
  return {
    start: () => (say(), null),
    note: () => (say(), false),
    end: () => (say(), false),
    current: () => (say(), null),
    get: () => (say(), null),
    list: () => (say(), []),
    forgetRoom: () => undefined,
  };
}
