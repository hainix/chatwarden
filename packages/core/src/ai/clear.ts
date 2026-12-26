import type { AIRead } from './types.js';

// When two reads agree that a report shows nothing to act on (automatic settling, design 2026-12-25 ruling 4). Pure. The mirror of `confirmAgrees`: there both reads must find the breach before anything
// is done to a player; here both must find none before a report is closed without a person.

const MILD: readonly string[] = ['banter', 'rude'];

/** The case's own read says, and not with low confidence, that nothing breaks a rule. A model that is right is often only "medium" sure of a negative; the second read is what looks for the breach. */
export function readsClear(read: AIRead, injection: boolean): boolean {
  const rec = read.recommendation;
  return !injection && !read.injectionSuspected && read.confidence !== 'low' && rec !== null && rec.verdict === 'no_action' && MILD.includes(rec.severity) && MILD.includes(read.severity);
}

/** The second reader, asked to look for the breach, found none either. */
export function challengeClears(read: AIRead, injection: boolean): boolean {
  const rec = read.recommendation;
  return !injection && !read.injectionSuspected && read.confidence !== 'low' && rec !== null && rec.verdict === 'no_action' && MILD.includes(rec.severity);
}
