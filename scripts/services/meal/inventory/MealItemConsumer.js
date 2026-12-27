/**
 * Consume units of an inventory item for the Meal phase. Handles container
 * roll-up (waterskin-style), whole-unit drinks, charge-tracked bundles
 * (DnD5e legacy uses.value and v5+ uses.spent/max), and plain quantity items.
 */

import { ItemClassifier } from "../../party/ItemClassifier.js";
import { MODULE_ID } from "./MealConstants.js";
import {
    isContainerType,
    getContainerParentId,
    iterInventoryItems,
    getEffectiveItemUses
} from "./MealInventoryHelpers.js";

/**
 * Consume up to `amount` units of an item (decrement quantity or uses).
 * Returns the number of units actually consumed (handles partial supply).
 *
 * Supports both DnD5e legacy (uses.value writable) and v5+
 * (uses.spent/uses.max, where value = max - spent and is read-only).
 *
 * @param {Actor} actor
 * @param {string} itemId - Item ID to consume
 * @param {number} amount - Number of units to consume
 * @param {object} [opts]
 * @param {boolean} [opts.wholeUnit=false] - Skip charge tracking and
 *   decrement quantity directly. Waterskins should leave this off so a
 *   drink spends one charge, or one contained pint, and keeps the vessel.
 * @returns {number} Units actually consumed
 */
export async function consumeItem(actor, itemId, amount = 1, { wholeUnit = false } = {}) {
    const item = actor?.items?.get?.(itemId) ?? iterInventoryItems(actor).find(i => i.id === itemId);
    if (!item) return 0;
    if (ItemClassifier.isSpoiled(item)) return 0;

    // Container-type items (e.g. Waterskin as DnD5e container): consume
    // from the contained water items, not the container itself.
    if (isContainerType(item)) {
        let consumed = 0;
        let remaining = amount;
        const children = iterInventoryItems(actor).filter(
            c => getContainerParentId(c) === itemId && ItemClassifier.isWater(c, actor)
        );
        for (const child of children) {
            if (remaining <= 0) break;
            const cQty = child.system?.quantity ?? 1;
            const take = Math.min(remaining, cQty);
            if (cQty - take > 0) {
                await child.update({ "system.quantity": cQty - take });
            } else {
                await actor.deleteEmbeddedDocuments("Item", [child.id]);
            }
            consumed += take;
            remaining -= take;
        }
        return consumed;
    }

    const uses = getEffectiveItemUses(item);
    const qty = item.system?.quantity ?? 1;
    const hasNativeCharges = Boolean(uses && !uses.isFlagBacked && uses.max > 0);
    const keepEmptyVessel = ItemClassifier.isReusableWaterVessel(item)
        || (hasNativeCharges && item.system?.uses?.autoDestroy === false);
    let consumed = 0;

    if (wholeUnit) {
        consumed = Math.min(amount, qty);
        if (qty - consumed > 0) {
            await item.update({ "system.quantity": qty - consumed });
        } else if (keepEmptyVessel) {
            const maxPints = uses?.max ?? 8;
            const emptyUpdate = { "system.quantity": 1 };
            if (uses?.isFlagBacked || !item.system?.uses) {
                emptyUpdate[`flags.${MODULE_ID}.uses`] = { value: 0, max: maxPints };
                if (item.flags?.[MODULE_ID]?.waterPints !== undefined) {
                    emptyUpdate[`flags.${MODULE_ID}.waterPints`] = 0;
                }
            } else if (uses?.isV5) {
                emptyUpdate["system.uses.spent"] = maxPints;
            } else {
                emptyUpdate["system.uses.value"] = 0;
            }
            await item.update(emptyUpdate);
        } else {
            await actor.deleteEmbeddedDocuments("Item", [item.id]);
        }
        return consumed;
    }

    // Items with charges (rations bundles, waterskins, PF2e equipment waterskins, etc.)
    if (uses && uses.max > 0) {
        const currentCharges = uses.current;
        const totalAvailable = currentCharges + Math.max(0, qty - 1) * uses.max;

        if (totalAvailable <= 0) {
            if (!keepEmptyVessel) {
                await actor.deleteEmbeddedDocuments("Item", [item.id]);
            }
            return 0;
        }

        consumed = Math.min(amount, totalAvailable);
        const remainingTotal = totalAvailable - consumed;

        if (remainingTotal <= 0) {
            if (keepEmptyVessel) {
                const emptyUpdate = {};
                if (uses.isFlagBacked) {
                    emptyUpdate[`flags.${MODULE_ID}.uses`] = { value: 0, max: uses.max };
                    if (item.flags?.[MODULE_ID]?.waterPints !== undefined) {
                        emptyUpdate[`flags.${MODULE_ID}.waterPints`] = 0;
                    }
                } else if (uses.isV5) {
                    emptyUpdate["system.uses.spent"] = uses.max;
                } else {
                    emptyUpdate["system.uses.value"] = 0;
                }
                if (qty !== 1) {
                    emptyUpdate["system.quantity"] = 1;
                }
                await item.update(emptyUpdate);
                return consumed;
            }
            await actor.deleteEmbeddedDocuments("Item", [item.id]);
            return consumed;
        }

        const newQty = Math.ceil(remainingTotal / uses.max);
        const newCharges = remainingTotal - (newQty - 1) * uses.max;
        const chargeUpdate = {};

        if (uses.isFlagBacked) {
            chargeUpdate[`flags.${MODULE_ID}.uses`] = { value: newCharges, max: uses.max };
            if (item.flags?.[MODULE_ID]?.waterPints !== undefined) {
                chargeUpdate[`flags.${MODULE_ID}.waterPints`] = newCharges;
            }
        } else if (uses.isV5) {
            chargeUpdate["system.uses.spent"] = uses.max - newCharges;
        } else {
            chargeUpdate["system.uses.value"] = newCharges;
        }

        if (newQty !== qty) {
            chargeUpdate["system.quantity"] = newQty;
        }

        await item.update(chargeUpdate);
        return consumed;
    }

    // Items with only quantity (no uses system)
    consumed = Math.min(amount, qty);
    if (qty - consumed > 0) {
        await item.update({ "system.quantity": qty - consumed });
    } else if (keepEmptyVessel) {
        await item.update({
            "system.quantity": 1,
            [`flags.${MODULE_ID}.uses`]: { value: 0, max: 8 }
        });
    } else {
        await actor.deleteEmbeddedDocuments("Item", [item.id]);
    }
    return consumed;
}
