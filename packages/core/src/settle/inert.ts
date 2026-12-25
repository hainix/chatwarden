import type { SettleFacade, SettleResult } from './service.js';

const off = (): SettleResult => ({ ok: false, error: 'unavailable' });

/** `cw.settle` for a kit that sets up no lane, or whose store cannot keep one. Apart from the service, so a build that settles nothing leaves it out. */
export const INERT_SETTLE: SettleFacade = Object.freeze({
  status: () => ({ available: false, lanes: [], sampleShare: 0 }),
  set: off,
  pause: off,
  resume: off,
  of: () => null,
  reopen: () => false,
  defers: () => false,
  sweep: () => Promise.resolve(),
  close: () => {},
});
