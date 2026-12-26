/**
 * Uses up the food and water a player planned for a Downtime week.
 * Characters nobody edited have no plan and keep the automatic fill.
 */

import { MODULE_ID } from "../../data/moduleId.js";
import { clonePours, pourCount } from "../meal/phase/SustenanceEditPlan.js";
import { consumeItem } from "../meal/inventory/MealItemConsumer.js";

const DEPARTURE_DAY_INDEX = 6;

/**
 * @param {{ food?: object, water?: object }|null} edits Player edits by day index
 * @param {{ food?: object[], water?: object[] }|null} shown The week as last drawn, edits included
 * @returns {{ food: { index: number, itemId: string|null }[], water: object[]|null }|null}
 */
export function planFromEdits(edits, shown) {
    if (!edits || !shown) return null;
    const food = Object.entries(edits.food ?? {})
        .map(([key, edit]) => ({ index: Number(key), itemId: edit?.itemId ?? null }))
        .filter(({ index }) => shown.food?.[index]?.editable);
    const hasWaterEdits = Object.keys(edits.water ?? {}).length > 0;
    const water = hasWaterEdits
        ? (shown.water ?? []).map(day => ({ need: day.need ?? 0, isOpen: !!day.editable, pours: clonePours(day.pours) }))
        : null;
    return food.length || water ? { food, water } : null;
}

function quenchesThirst(item) {
    const flags = item?.flags?.[MODULE_ID] ?? {};
    return flags.satiatesWater === true || (Array.isArray(flags.satiates) && flags.satiates.includes("water"));
}

/**
 * Eat the chosen days. Emptied days are missed meals. What a chosen item cannot
 * cover goes back to the automatic fill.
 * @returns {Promise<{ missedDays: number, unitsLeft: number, eaten: number, waterCredit: number }>}
 */
export async function eatPlannedFood(actor, plan, { days, unitsPerDay, isDepartureFed = false }) {
    const planned = (plan?.food ?? []).filter(({ index }) => !(isDepartureFed && index === DEPARTURE_DAY_INDEX));
    const missedDays = Math.min(days, planned.filter(day => !day.itemId).length);
    const chosen = planned.filter(day => day.itemId).slice(0, days - missedDays);
    let eaten = 0;
    let waterCredit = 0;
    for (const { itemId } of chosen) {
        const item = actor.items?.get?.(itemId);
        const isWatery = quenchesThirst(item);
        const taken = await consumeItem(actor, itemId, unitsPerDay);
        eaten += taken;
        if (isWatery) waterCredit += taken;
    }
    return { missedDays, unitsLeft: ((days - missedDays) * unitsPerDay) - eaten, eaten, waterCredit };
}

/**
 * Drink exactly what was poured into each day.
 * Pours without an item are already covered, by moist food or the send-off drink.
 * @returns {Promise<{ needed: number, fulfilled: number, shortDays: number }>}
 */
export async function drinkPlannedWater(actor, days) {
    let needed = 0;
    let fulfilled = 0;
    let shortDays = 0;
    for (const { need, isOpen, pours } of days) {
        if (need <= 0 || (!isOpen && !pourCount(pours))) continue;
        let filled = 0;
        for (const pour of pours) {
            filled += pour.itemId ? await consumeItem(actor, pour.itemId, pour.pints) : pour.pints;
        }
        needed += need;
        fulfilled += Math.min(filled, need);
        if (filled < need) shortDays += 1;
    }
    return { needed, fulfilled, shortDays };
}
