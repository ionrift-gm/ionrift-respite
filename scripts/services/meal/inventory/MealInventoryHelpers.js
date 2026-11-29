/**
 * Cross-system container/inventory helpers for the Meal phase.
 * Handles DnD5e and PF2e container shapes and waterskin-style roll-up.
 */

import { ItemClassifier } from "../../party/ItemClassifier.js";
import { MODULE_ID, CONTAINER_ITEM_TYPES, MEAL_DEFAULTS } from "./MealConstants.js";

/**
 * Default pint capacity for an equipment-typed water vessel (such as PF2e's
 * Waterskin, which holds 1 day's worth of water and has no native `system.uses` field).
 */
export const EQUIPMENT_WATER_VESSEL_PINTS = MEAL_DEFAULTS.waterPerDay;

/**
 * Resolve charge/use tracking for an item.
 * - Native `item.system.uses` (DnD5e v5 `spent/max`, legacy or PF2e consumable `value/max`)
 * - Flag-backed `item.flags[MODULE_ID].uses` or default 8-pint capacity for
 *   equipment-typed water vessels (PF2e Waterskin: `type: "equipment"`, 1 day's water).
 *
 * @param {Item|object} item
 * @returns {{ max: number, current: number, spent: number, isV5: boolean, isFlagBacked: boolean }|null}
 */
export function getEffectiveItemUses(item) {
    if (!item) return null;
    const sysUses = item.system?.uses;
    const sysMax = sysUses && Number(sysUses.max) > 0 ? Number(sysUses.max) : 0;
    if (sysMax > 0) {
        const isV5 = ("spent" in sysUses);
        const rawCurrent = isV5
            ? (sysMax - (Number(sysUses.spent) || 0))
            : sysUses.value;
        const current = (rawCurrent !== null && rawCurrent !== undefined)
            ? Math.max(0, Number(rawCurrent) || 0)
            : sysMax;
        return {
            max: sysMax,
            current,
            spent: Math.max(0, sysMax - current),
            isV5,
            isFlagBacked: false
        };
    }

    if (ItemClassifier.isEquipmentWaterVessel(item) || ItemClassifier.isReusableWaterVessel(item)) {
        const modFlags = item.flags?.[MODULE_ID] ?? {};
        const flagUses = modFlags.uses;
        const max = Number(flagUses?.max) > 0 ? Number(flagUses.max) : EQUIPMENT_WATER_VESSEL_PINTS;
        const rawVal = (modFlags.waterPints !== null && modFlags.waterPints !== undefined)
            ? modFlags.waterPints
            : flagUses?.value;
        const current = (rawVal !== null && rawVal !== undefined)
            ? Math.max(0, Number(rawVal) || 0)
            : max;
        return {
            max,
            current,
            spent: Math.max(0, max - current),
            isV5: false,
            isFlagBacked: true
        };
    }

    return null;
}

/**
 * Total available portions/units across an item stack, accounting for multi-use
 * charges (such as PF2e 7-use Rations or 4/8-pint Waterskins).
 *
 * @param {Item|object} item
 * @returns {number}
 */
export function getItemAvailableUnits(item) {
    const qty = item?.system?.quantity ?? 1;
    if (qty <= 0) return 0;
    const uses = getEffectiveItemUses(item);
    if (!uses || uses.max <= 0) return qty;
    if (uses.max === 1) {
        return qty > 1 ? qty : Math.min(qty, uses.current);
    }
    return uses.current + Math.max(0, qty - 1) * uses.max;
}

/**
 * Get the ID of the container an item lives inside, if any.
 * DnD5e 5.x: item.system.container (string)
 * PF2e 8.x:  item.system.containerId (string or { value: string })
 * @param {Item} item
 * @returns {string|null}
 */
export function getContainerParentId(item) {
    if (!item) return null;

    const dnd = item.system?.container;
    if (typeof dnd === "string" && dnd) return dnd;
    if (dnd && typeof dnd === "object") {
        const id = dnd.id ?? dnd._id ?? dnd.value;
        if (typeof id === "string" && id) return id;
    }

    const pf2 = item.system?.containerId;
    if (typeof pf2 === "string" && pf2) return pf2;
    if (pf2 && typeof pf2 === "object") {
        const id = pf2.value ?? pf2.id ?? pf2._id;
        if (typeof id === "string" && id) return id;
    }

    try {
        const container = item.container;
        if (container?.id) return container.id;
    } catch { /* Item5e getter unavailable in tests */ }

    return null;
}

/**
 * Flatten embedded inventory items. All contained items remain on actor.items;
 * this avoids relying on collection-specific iterators.
 * @param {Actor} actor
 * @returns {Item[]}
 */
export function iterInventoryItems(actor) {
    return actor?.items ? [...actor.items] : [];
}

export function isContainerType(item) {
    return CONTAINER_ITEM_TYPES.has(item.type);
}

/**
 * Build a Set of item IDs that are container-type items in this actor's
 * inventory. Used to identify children via getContainerParentId.
 * @param {Iterable<Item>} items
 * @returns {Set<string>}
 */
export function collectContainerIds(items) {
    const ids = new Set();
    for (const item of items) {
        if (isContainerType(item)) ids.add(item.id);
    }
    return ids;
}

/**
 * Container IDs whose contents are rolled up on the parent water entry
 * (waterskin-style containers, not mundane backpacks).
 * @param {Iterable<Item>} items
 * @param {Actor} actor
 * @returns {Set<string>}
 */
export function collectWaterSourceContainerIds(items, actor) {
    const containerIds = collectContainerIds(items);
    const waterContainerIds = new Set();
    for (const item of items) {
        if (!isContainerType(item)) continue;
        if (!containerIds.has(item.id)) continue;
        const flaggedWater = item.flags?.[MODULE_ID]?.resourceType === "water";
        if (flaggedWater || ItemClassifier.isWater(item, actor)) {
            waterContainerIds.add(item.id);
        }
    }
    return waterContainerIds;
}
