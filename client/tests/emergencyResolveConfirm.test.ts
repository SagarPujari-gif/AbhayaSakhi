import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const RESOLVE_CONFIRM_WINDOW_MS = 2000;

function evaluateResolveClick(state: {
  armedAtMs: number | null;
  nowMs: number;
  isResolving: boolean;
}): { shouldCallApi: boolean; nextArmedAtMs: number | null } {
  if (state.isResolving) {
    return { shouldCallApi: false, nextArmedAtMs: null };
  }
  if (state.armedAtMs === null || state.nowMs - state.armedAtMs > RESOLVE_CONFIRM_WINDOW_MS) {
    return { shouldCallApi: false, nextArmedAtMs: state.nowMs };
  }
  return { shouldCallApi: true, nextArmedAtMs: null };
}

describe('Mark Emergency Resolved — 2-Second Double-Click Confirmation', () => {
  it('first click alone does not call API and arms 2s window', () => {
    const r1 = evaluateResolveClick({ armedAtMs: null, nowMs: 1000, isResolving: false });
    assert.equal(r1.shouldCallApi, false);
    assert.equal(r1.nextArmedAtMs, 1000);
  });

  it('second click within 2 seconds calls API once', () => {
    const r1 = evaluateResolveClick({ armedAtMs: null, nowMs: 1000, isResolving: false });
    const r2 = evaluateResolveClick({ armedAtMs: r1.nextArmedAtMs, nowMs: 2500, isResolving: false });
    assert.equal(r2.shouldCallApi, true);
    assert.equal(r2.nextArmedAtMs, null);
  });

  it('second click after 2 seconds does not call API and resets window', () => {
    const r1 = evaluateResolveClick({ armedAtMs: null, nowMs: 1000, isResolving: false });
    const rLate = evaluateResolveClick({ armedAtMs: r1.nextArmedAtMs, nowMs: 3200, isResolving: false });
    assert.equal(rLate.shouldCallApi, false);
    assert.equal(rLate.nextArmedAtMs, 3200);
  });

  it('rapid repeated click while resolving does not duplicate API call', () => {
    const rDup = evaluateResolveClick({ armedAtMs: 1000, nowMs: 1200, isResolving: true });
    assert.equal(rDup.shouldCallApi, false);
  });
});
