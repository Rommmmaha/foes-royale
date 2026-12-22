// Guards volatile tuning numbers in the in-game Field guide against config drift.
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import { ARMOR_DEFS, FISTS, FISTS_SLOW_MS, FISTS_SLOW_MUL, GUNS, GUN_RARITY_TIERS, LOOT } from '../src/shared/config';

const html = fs.readFileSync('index.html', 'utf8');

describe('field guide tuning text', () => {
  test('fists, slow debuff, armor and gun rarity lines match config', () => {
    expect(html).toContain(`${FISTS.dmg} damage per jab every ${FISTS.cd} s`);
    expect(html).toContain(`${FISTS.range} px reach`);
    expect(html).toContain(`${Math.round((1 - FISTS_SLOW_MUL) * 100)}% slower`);
    expect(html).toContain(`${FISTS_SLOW_MS / 1000} s`);
    const tierLine = GUN_RARITY_TIERS
      .map((t) => `<b>${t.label} · ${t.chance}%</b> ${t.guns.map((id) => GUNS[id]!.name).join(', ')}`)
      .join(' · ');
    expect(html).toContain(tierLine);
    for (const kind of [LOOT.ARMOR_T1, LOOT.ARMOR_T2, LOOT.ARMOR_T3]) {
      const d = ARMOR_DEFS.find((x) => x.kind === kind)!;
      expect(html).toContain(`${d.name.replace(' Vest', '')} adds ${d.add}`);
    }
    expect(html).toContain('all stack up to 100 armor');
  });

  test('docs files referenced by the README exist', () => {
    const readme = fs.readFileSync('README.md', 'utf8');
    for (const doc of ['docs/gameplay.md', 'docs/architecture.md', 'docs/operations.md']) {
      expect(readme).toContain(doc);
      expect(fs.existsSync(doc)).toBe(true);
    }
  });
});
