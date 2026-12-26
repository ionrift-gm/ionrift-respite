/**
 * Why a character needs more or less food and water than usual.
 * Sources come from `needs.reasons`, which `getActorMealNeeds` listeners fill in.
 * Players see this, so a listener must only pass what the player may know.
 */

import { MEAL_DEFAULTS } from "../inventory/MealConstants.js";

const FALLBACK_ICON = "fas fa-heart-pulse";

/**
 * @param {object|null} needs Result of `getActorMealNeeds`
 * @param {object} [rules] Terrain meal rules used for those needs
 * @returns {{ food: boolean, water: boolean, img: string, icon: string, title: string, lines: string[] }|null}
 */
export function buildMealNeedReason(needs, rules = {}) {
    if (!needs || needs.exempt) return null;
    const usual = { food: MEAL_DEFAULTS.foodPerDay, water: MEAL_DEFAULTS.waterPerDay };
    const food = needs.foodPerDay !== usual.food;
    const water = needs.waterPerDay !== usual.water;
    if (!food && !water) return null;

    const sources = (needs.reasons ?? []).filter(source => source?.label);
    const isHarshTerrain = (rules.foodPerDay ?? usual.food) !== usual.food
        || (rules.waterPerDay ?? usual.water) !== usual.water;
    if (isHarshTerrain) sources.push({ label: game.i18n.localize("ionrift-respite.sustenanceDiegetic.need.terrain"), text: rules.note ?? "", icon: "fas fa-mountain-sun" });
    if (!sources.length) sources.push({ label: game.i18n.localize("ionrift-respite.sustenanceDiegetic.need.trait"), text: "" });

    const [first] = sources;
    const lines = sources.flatMap((source, index) => [index > 0 ? source.label : "", source.text ?? ""]).filter(Boolean);
    lines.push(game.i18n.format("ionrift-respite.sustenanceDiegetic.need.amounts", { food: needs.foodPerDay, water: needs.waterPerDay }));
    lines.push(game.i18n.format("ionrift-respite.sustenanceDiegetic.need.usual", { food: usual.food, water: usual.water }));
    return { food, water, img: first.img ?? "", icon: first.icon ?? FALLBACK_ICON, title: first.label, lines };
}
