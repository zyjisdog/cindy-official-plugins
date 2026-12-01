import { describe, expect, it } from './harness.js';
import { billingSummary, estimateSavedTokens, modelStats, normalizeStats, preview, emptyStats } from '../usage-stats';

describe('usage statistics and billing', () => {
  it('keeps anonymous share payload free of model names and reports unknown prices', () => {
    const stats = normalizeStats({ ...emptyStats(), code: 'TF-TEST-CODE', enabled: true });
    const m = modelStats(stats, 'claude-opus-4-6');
    m.requestChars = 100_000; m.savedChars = 50_000; m.actualInputTokens = 12_000; m.actualOutputTokens = 500;
    const shared = JSON.stringify(preview(stats));
    expect(shared).toContain('TF-TEST-CODE');
    expect(shared).not.toContain('claude-opus-4-6');
    expect(billingSummary(stats).models['claude-opus-4-6'].actualInputTokens).toBe(12_000);
    expect(estimateSavedTokens(m)).toBeGreaterThan(0);
  });

  it('keeps saved-token estimates separate from actual provider usage', () => {
    const stats = normalizeStats(emptyStats());
    const m = modelStats(stats, 'unknown');
    m.savedChars = 40_000; m.requestChars = 100_000;
    expect(billingSummary(stats).models.unknown.actualCostUsd).toBeNull();
    expect(billingSummary(stats).models.unknown.estimation).toBe('character-estimate');
  });
});
