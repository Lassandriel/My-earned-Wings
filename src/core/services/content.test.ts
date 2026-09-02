import { describe, it, expect } from 'vitest';
import { createContentService } from './content';
import { GameState, Registries } from '../../types/game';

/**
 * Covers the read half of the `extendNPCArc` mechanism: the effect writes
 * a bump into `state.npcArcBonus`, and content.get() is what turns that
 * back into an effective `maxProgress` for every consumer (village.logic's
 * step gate, the progress bar, the tooltip).
 */
const makeRegistries = () =>
  ({
    npcs: {
      'npc-x': { id: 'npc-x', nameKey: 'ui_x', maxProgress: 4, progKey: 'act-npc-x' },
    },
    actions: { 'act-x': { id: 'act-x', maxProgress: 3 } },
    resources: {},
    items: {},
    buffs: {},
    homes: {},
    titles: {},
  }) as unknown as Registries;

const withBonus = (bonus: Record<string, number>) => {
  const svc = createContentService(makeRegistries());
  svc.bindState(() => ({ npcArcBonus: bonus }) as unknown as GameState);
  return svc;
};

describe('contentService.get() — NPC arc bonus', () => {
  it('returns the authored maxProgress when no state is bound', () => {
    const svc = createContentService(makeRegistries());
    expect(svc.get('npc-x', 'npcs').maxProgress).toBe(4);
  });

  it('returns the authored maxProgress when the NPC has no bonus', () => {
    expect(withBonus({}).get('npc-x', 'npcs').maxProgress).toBe(4);
  });

  it('adds the bonus on top of the authored value', () => {
    expect(withBonus({ 'npc-x': 3 }).get('npc-x', 'npcs').maxProgress).toBe(7);
  });

  it('applies the bonus once per lookup, not cumulatively', () => {
    const svc = withBonus({ 'npc-x': 3 });
    svc.get('npc-x', 'npcs');
    svc.get('npc-x', 'npcs');
    expect(svc.get('npc-x', 'npcs').maxProgress).toBe(7);
    // The registry entry itself must stay at the authored value, otherwise
    // a rebuild from generated content and a live session would disagree.
    expect((svc.registries.npcs as any)['npc-x'].maxProgress).toBe(4);
  });

  it('resolves the bonus through the accessor on every call', () => {
    const bonus: Record<string, number> = {};
    const svc = withBonus(bonus);
    expect(svc.get('npc-x', 'npcs').maxProgress).toBe(4);
    bonus['npc-x'] = 2; // as extendNPCArc would, mid-session
    expect(svc.get('npc-x', 'npcs').maxProgress).toBe(6);
  });

  it('leaves non-NPC registries alone', () => {
    expect(withBonus({ 'act-x': 5 }).get('act-x', 'actions').maxProgress).toBe(3);
  });

  it('survives a state that predates npcArcBonus', () => {
    const svc = createContentService(makeRegistries());
    svc.bindState(() => ({}) as unknown as GameState);
    expect(svc.get('npc-x', 'npcs').maxProgress).toBe(4);
  });
});
