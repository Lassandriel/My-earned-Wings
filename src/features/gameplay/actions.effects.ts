import { LOG_COLOR, invalidateCaches } from '../../core/constants';
import { activateHome } from '../housing/housing.logic';
import {
  GameState,
  ActionDefinition,
  ResourceId,
  FlagId,
  GameEffect,
  ActionId,
  NPCDefinition,
  ItemDefinition,
} from '../../types/game';

/**
 * Built-in effect handlers for the action system.
 *
 * Pulled out of actions.logic.ts so the main file can focus on
 * action-execution flow. The handlers themselves are pure-ish — each takes
 * the live game state plus the typed effect payload, mutates state, and
 * calls back into the injected services via `svc()`.
 *
 * To add a new effect:
 *   1. Add the variant to GameEffect in types/game.ts
 *   2. Register it in registerBuiltinEffects() below
 *   3. (Optional) Add a unit test in actions.logic.test.ts
 *
 * Custom-execute handlers (per-action TS bridges declared in YAML via
 * `customExecute: <handler>`) live in src/features/gameplay/custom-handlers.ts
 * instead — those are content-specific, not engine built-ins.
 */
export interface EffectDeps {
  content: GameState['content'];
  resource: GameState['resource'];
  titles: GameState['titles'];
  addLog: GameState['addLog'];
  playSound: GameState['playSound'];
  t: GameState['t'];
}

/** Strongly-typed wrapper around effectHandlers[type] = handler */
export type RegisterEffect = <T extends GameEffect['type']>(
  type: T,
  handler: (game: GameState, effect: Extract<GameEffect, { type: T }>) => void,
) => void;

/**
 * Wires the built-in effect handlers onto the registry passed in. Called
 * once at boot from actions.logic.ts after the service container is
 * primed.
 */
export function registerBuiltinEffects(
  registerEffect: RegisterEffect,
  svc: () => EffectDeps,
): void {
  registerEffect('setFlag', (game, { flag, value }) => {
    game.flags[flag] = value;
    invalidateCaches(svc());

    // Update active producers if the flag corresponds to a producer action
    const action = svc().content.get(flag as string, 'actions') as ActionDefinition | null;
    if (action && action.passiveProduction) {
      if (value && !game.activeProducers.includes(flag as ActionId)) {
        game.activeProducers.push(flag as ActionId);
      } else if (!value) {
        game.activeProducers = game.activeProducers.filter((id) => id !== flag);
      }
    }
  });

  registerEffect('unlockNPC', (game, { id }) => {
    if (!game.unlockedNPCs.includes(id)) {
      game.unlockedNPCs = [...game.unlockedNPCs, id];
      const npc = svc().content.get<NPCDefinition>(id, 'npcs');
      const name = npc ? svc().t(npc.nameKey) : id;
      svc().addLog('reward_unlock_npc', 'logs', LOG_COLOR.notable, { name });
    }
  });

  registerEffect('unlockRecipe', (game, { id }) => {
    if (!game.unlockedRecipes.includes(id)) {
      game.unlockedRecipes = [...game.unlockedRecipes, id];
      const actionDef = svc().content.get<ActionDefinition>(id, 'actions');
      const title = actionDef?.title ? svc().t(actionDef.title, 'actions') : id;
      svc().addLog('reward_unlock_recipe', 'logs', LOG_COLOR.notable, { title });
    }
  });

  registerEffect('unlockItem', (game, { id }) => {
    if (!game.discoveredItems.includes(id)) {
      game.discoveredItems = [...game.discoveredItems, id];
      const item = svc().content.get<ItemDefinition>(id, 'items');
      const title = item ? svc().t(item.title, 'items') : id;
      svc().addLog('reward_unlock_item', 'logs', LOG_COLOR.notable, { title });
    }
    game.flags[id as FlagId] = true;
    invalidateCaches(svc());
  });

  registerEffect('modifyLimit', (game, { resource, amount }) => {
    const resId = resource as ResourceId;
    if (game.stats[resId] !== undefined || resId === 'energy' || resId === 'magic') {
      const maxKey = 'max' + resId.charAt(0).toUpperCase() + resId.slice(1);
      game.stats[maxKey] = (game.stats[maxKey] || 0) + amount;
    } else {
      game.limits[resId] = (game.limits[resId] || 0) + amount;
    }
    invalidateCaches(svc());
  });

  registerEffect('addBuff', (game, { buffId, override }) => {
    const baseBuff = svc().content.get<{
      duration: number;
      title: string;
      desc: string;
      [key: string]: unknown;
    }>(buffId, 'buffs');
    if (!baseBuff) return;
    const finalBuff = { ...baseBuff, ...override };
    game.activeBuffs[buffId] = {
      ...finalBuff,
      id: buffId,
      title: (finalBuff.title as string) || buffId,
      desc: (finalBuff.desc as string) || '',
      remaining: (finalBuff.duration as number) || 0,
      total: (finalBuff.duration as number) || 0,
    };
    invalidateCaches(svc());
  });

  registerEffect('setObjective', (game, { id }) => {
    game.currentObjective = id;
  });

  registerEffect('playSound', (_game, { id }) => {
    svc().playSound(id);
  });

  registerEffect('log', (_game, { logKey, color, params }) => {
    svc().addLog(logKey, 'logs', color, params);
  });

  registerEffect('modifyResource', (game, { resource, amount }) => {
    svc().resource.add(game, resource, amount);
  });

  // Counters tally per-action usage automatically (actions.logic.ts
  // bumps counters[actionId] on success). This effect lets a step
  // consume those tallies — used by tribute-style quest steps that
  // demand "you've brewed N of these AND they're spent on me now".
  // Floors at 0 so negative tally can't accidentally happen.
  registerEffect('modifyCounter', (game, { counter, amount }) => {
    if (!game.counters) (game as any).counters = {};
    const next = ((game.counters as Record<string, number>)[counter] || 0) + (amount as number);
    (game.counters as Record<string, number>)[counter] = Math.max(0, next);
  });

  // Build/move-into-home effect. Routes through activateHome so building a
  // new home parks the current home's furniture, registers ownership, and
  // restores the new home's (empty) loadout — keeping the
  // multiple-homes-one-active model consistent.
  registerEffect('setHome', (game, { id }) => {
    activateHome(game, id);
    invalidateCaches(svc());
  });

  registerEffect('unlockTitle', (game, { id }) => {
    svc().titles.unlockTitle(game, id);
    invalidateCaches(svc());
  });

  // Bumps an NPC's maxProgress so a later step that's been authored
  // statically (but currently unreachable because npc.maxProgress <
  // step count) becomes reachable. The pattern: NPC ships with
  // maxProgress = N covering the initial arc. The action's `steps`
  // array contains N + M entries where the last M are future beats.
  // When the player achieves something elsewhere, the achieving
  // action's onSuccess fires `extendNPCArc { npcId, by: 1 }`, which
  // bumps the NPC's max from N to N+1, surfacing the next beat with
  // no spoiler before the achievement.
  //
  // The bump is recorded in state, not in the registry. Two reasons:
  // content.get() rebuilds an NPC object on every lookup (it spreads
  // type defaults over the registry entry), so a mutation of what it
  // returns lands on a throwaway copy; and the registry is rebuilt from
  // generated content on every boot, so even a successful mutation would
  // not survive a reload. content.get() adds npcArcBonus back on top when
  // handing an NPC out, so the engine still reads the effective
  // `npc.maxProgress` live every render, and Alpine picks the change up
  // on the next render because the surrounding action click already
  // triggers UI sync.
  registerEffect('extendNPCArc', (game, { npcId, by }) => {
    const delta = typeof by === 'number' ? by : 1;
    if (delta <= 0) return;
    // Guard against a typo'd id silently inflating a bonus for an NPC
    // that doesn't exist. `silent` keeps content.get from warning twice.
    if (!svc().content.get<NPCDefinition>(npcId, 'npcs', true)) return;
    if (!game.npcArcBonus) game.npcArcBonus = {};
    game.npcArcBonus[npcId] = (game.npcArcBonus[npcId] || 0) + delta;
  });

  // Raises the shadow-slot cap. Each addon's culminating beat (Sariel's
  // teaching, Elian's experiment, …) grants +1, so a player who finishes
  // N chapters can run N shadows in parallel. Default +1 if `by` omitted.
  registerEffect('grantShadowSlot', (game, { by }) => {
    const delta = typeof by === 'number' ? by : 1;
    if (delta <= 0) return;
    game.shadowSlots = (game.shadowSlots || 0) + delta;
  });
}
