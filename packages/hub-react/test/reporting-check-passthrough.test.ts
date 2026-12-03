import { describe, expect, it } from 'vitest';
import { defaultReporting } from '@chatwarden/core';
import type { ReportingSettings, ResolvedReporting } from '@chatwarden/core';
import { reportingDirty, reportingDraftOf, reportingLayer } from '../src/policy/reporting.js';

// 0.4.0: a reason's `check` (the activity check) is not edited on the Reporting screen, but a reasons list replaces the whole list, so a save must carry it through: dropping it would switch off a custom
// reason's check, and a deliberate `afk` `check: null` would come back as the built-in's `activity`.

const base = defaultReporting();
const withReasons = (extra: ResolvedReporting['reasons']): ResolvedReporting => ({ ...base, reasons: [...base.reasons, ...extra] });
const reason = (id: string, check?: 'activity' | null) => ({ ...base.reasons.find((r) => r.id === 'harassment')!, id, label: id, ...(check === undefined ? {} : { check }) });
const edit = (d: ReturnType<typeof reportingDraftOf>) => ({ ...d, reasons: d.reasons.map((r) => (r.id === 'harassment' ? { ...r, label: 'Edited label' } : r)) });
const sent = (layer: ReportingSettings | null) => Object.fromEntries((layer?.reasons ?? []).map((r) => [r.id, r]));

describe('a reason check survives the Reporting screen', () => {
  it('the draft holds the check of each reason (afk has activity by default, others none)', () => {
    const d = reportingDraftOf(withReasons([reason('rage_quit', 'activity')]));
    expect(d.reasons.find((r) => r.id === 'afk')?.check).toBe('activity');
    expect(d.reasons.find((r) => r.id === 'rage_quit')?.check).toBe('activity');
    expect(d.reasons.find((r) => r.id === 'harassment')).not.toHaveProperty('check');
  });

  it('an unchanged draft is not dirty and sends no layer, a check or not', () => {
    const eff = withReasons([reason('rage_quit', 'activity'), reason('quiet', null)]);
    const d = reportingDraftOf(eff);
    expect(reportingDirty(d, eff)).toBe(false);
    expect(reportingLayer(d, eff)).toBeNull();
  });

  it('editing another reason sends the list whole, each reason with the check it had', () => {
    const eff = withReasons([reason('rage_quit', 'activity'), reason('quiet', null)]);
    const layer = reportingLayer(edit(reportingDraftOf(eff)), eff);
    const byId = sent(layer);
    expect(byId['afk']?.check).toBe('activity');
    expect(byId['rage_quit']?.check).toBe('activity');
    expect(byId['quiet']?.check).toBeNull();
    expect(byId['harassment']).not.toHaveProperty('check');
    expect(byId['harassment']?.label).toBe('Edited label');
  });

  it('an afk with its check deliberately off stays off through a save (null, not the default)', () => {
    const eff: ResolvedReporting = { ...base, reasons: base.reasons.map((r) => (r.id === 'afk' ? { ...r, check: null } : r)) };
    const layer = reportingLayer(edit(reportingDraftOf(eff)), eff);
    expect(sent(layer)['afk']?.check).toBeNull();
  });

  it('a reason the layer differs on only by its check is dirty', () => {
    const eff = withReasons([reason('rage_quit', 'activity')]);
    const d = reportingDraftOf(eff);
    const off = { ...d, reasons: d.reasons.map((r) => (r.id === 'rage_quit' ? { ...r, check: null } : r)) };
    expect(reportingDirty(off, eff)).toBe(true);
  });

  it('the draft of an older server (no check anywhere) sends none and is unchanged', () => {
    const old: ResolvedReporting = { ...base, reasons: base.reasons.map((r) => {
        const { check: _check, ...rest } = r;
        void _check;
        return rest;
      }),
    };
    const d = reportingDraftOf(old);
    expect(reportingLayer(d, old)).toBeNull();
    for (const r of Object.values(sent(reportingLayer(edit(d), old)))) expect(r).not.toHaveProperty('check');
  });
});
