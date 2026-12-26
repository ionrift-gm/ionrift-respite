import { MODULE_ID } from "../../../data/moduleId.js";
import { ItemClassifier } from "../../party/ItemClassifier.js";
import { consumeItem } from "../../meal/inventory/MealItemConsumer.js";
import { getItemAvailableUnits } from "../../meal/inventory/MealInventoryHelpers.js";
import { scanEligibleChefs } from "../../meal/buffs/ChefFeat.js";
import { getActorMealNeeds } from "../../meal/phase/MealContextBuilder.js";
import { buildMealNeedReason } from "../../meal/phase/MealNeedReason.js";
import { buildWaterOptions } from "../../meal/phase/MealOptionBuilder.js";
import { dehydrationOutcome } from "../../meal/phase/DehydrationCheck.js";
import { TerrainRegistry } from "../../events/resolve/TerrainRegistry.js";

/** Terrains where passive wild foraging (e.g. Outlander Wanderer) cannot gather forage. */
export const INELIGIBLE_FORAGE_TERRAINS = Object.freeze(new Set([
    "dungeon", "underdark", "urban", "barren", "astral", "abyss", "wasteland"
]));

/**
 * Sustenance and food priority engine for Gritty Realism rests (Bivouac and Downtime).
 * Centralises Outlander trait detection, Chef feat volunteering, Protected Shelf consumption,
 * and daily starvation accounting.
 */
export class SustenanceEngine {

    /**
     * Checks if any party member possesses the Outlander background or Wanderer feature,
     * and evaluates whether the current terrain allows passive foraging.
     *
     * @param {Actor[]} partyActors
     * @param {string} [terrainTag]
     * @returns {{ isEligible: boolean, hasOutlander: boolean, outlanderActor: Actor|null, shieldedCount: number, label: string }}
     */
    static scanOutlander(partyActors = [], terrainTag = "") {
        const cleanTerrain = String(terrainTag ?? "").toLowerCase().trim();
        const terrainBlocked = INELIGIBLE_FORAGE_TERRAINS.has(cleanTerrain);

        let outlanderActor = null;
        for (const actor of partyActors) {
            if (!actor?.items) continue;

            const hasActorFlag = actor.getFlag?.(MODULE_ID, "hasOutlander") === true
                || actor.flags?.[MODULE_ID]?.hasOutlander === true;
            const bg = actor.system?.details?.background ?? "";
            const bgProbe = typeof bg === "string"
                ? bg.toLowerCase()
                : `${bg?.identifier ?? ""} ${bg?.name ?? ""}`.toLowerCase();
            const isOutlanderBg = bgProbe.includes("outlander");

            const hasWandererFeat = actor.items.some(i => {
                if (i.type !== "feat" && i.type !== "feature" && i.type !== "background") return false;
                const probe = `${i.flags?.[MODULE_ID]?.featureKey ?? ""} ${i.flags?.[MODULE_ID]?.itemRef ?? ""} ${i.system?.identifier ?? ""} ${i.system?.slug ?? ""} ${i._stats?.compendiumSource ?? ""} ${i.name ?? ""}`
                    .toLowerCase()
                    .replace(/[-_]/g, " ");
                return probe.includes("outlander") || probe.includes("wanderer") || probe.includes("natural explorer");
            });

            if (hasActorFlag || isOutlanderBg || hasWandererFeat) {
                outlanderActor = actor;
                break;
            }
        }

        const hasOutlander = !!outlanderActor;
        const isEligible = hasOutlander && !terrainBlocked;

        return {
            isEligible,
            hasOutlander,
            outlanderActor,
            shieldedCount: isEligible ? 6 : 0,
            label: isEligible ? `Outlander (Wanderer: ${outlanderActor?.name})` : "Outlander (Inactive)"
        };
    }

    /**
     * Scans for eligible chefs in the party, accounting for whether camp stance permits cooking.
     *
     * @param {Actor[]} partyActors
     * @param {string} [campStance="warm"]
     * @returns {{ eligible: boolean, chefs: Array<{ actorId: string, chefName: string, mealCapacity: number }>, leadChef: object|null, cookingDisabled: boolean }}
     */
    static getChefStatus(partyActors = [], campStance = "warm") {
        const cookingDisabled = campStance === "cold_dark";
        const chefs = scanEligibleChefs(partyActors);

        return {
            eligible: chefs.length > 0 && !cookingDisabled,
            chefs,
            leadChef: chefs[0] ?? null,
            cookingDisabled
        };
    }

    /**
     * Evaluates an actor's inventory and selects the best candidate food according to the
     * Protected Shelf hierarchy:
     * 1. Expiring perishable food (spoils within 1 day)
     * 2. Plain rations / hardtack
     * 3. Bulk / raw foraged food
     * 4. Unbuffed cooked food
     * (Items with active buffs, Chef treats, or magical properties are PROTECTED and ignored)
     *
     * @param {Actor} actor
     * @param {Set<string>} [exclude] Item ids already set aside
     * @returns {{ item: Item|null, isProtected: boolean, isStarving: boolean }}
     */
    static getProtectedShelfCandidate(actor, exclude = new Set()) {
        if (!actor?.items) return { item: null, isProtected: false, isStarving: true };

        const items = actor.items.filter(i => {
            if (exclude.has(i.id)) return false;
            if (!ItemClassifier.isFood(i, actor)) return false;
            if (ItemClassifier.isSpoiled(i)) return false;

            // Protected Shelf: Skip buff-granting meals, magic food, chef treats
            const flags = i.flags?.[MODULE_ID] ?? {};
            if (flags.chefTreat || flags.buff || flags.wellFedBuff) return false;
            if (flags.magicFood || i.system?.properties?.has?.("mgc") || i.system?.magical) return false;

            return getItemAvailableUnits(i) > 0;
        });

        if (!items.length) {
            return { item: null, isProtected: false, isStarving: true };
        }

        // 1. Spoilage priority: expiring within 1 day
        const expiring = items.find(i => {
            const daysLeft = i.flags?.[MODULE_ID]?.spoilage?.daysRemaining;
            return typeof daysLeft === "number" && daysLeft <= 1;
        });
        if (expiring) return { item: expiring, isProtected: false, isStarving: false };

        // 2. Plain rations / hardtack
        const ration = items.find(i => {
            const ref = String(i.flags?.[MODULE_ID]?.itemRef ?? i.system?.identifier ?? "").toLowerCase().replace(/[-_]/g, " ");
            if (ref && (ref.includes("ration") || ref.includes("hardtack") || ref.includes("iron ration"))) return true;
            const name = (i.name ?? "").toLowerCase();
            return name.includes("ration") || name.includes("hardtack") || name.includes("iron ration");
        });
        if (ration) return { item: ration, isProtected: false, isStarving: false };

        // 3. Raw/bulk forage
        const raw = items.find(i => {
            const fTag = i.flags?.[MODULE_ID]?.foodTag;
            const cat = i.flags?.[MODULE_ID]?.category;
            if (fTag === "meat" || fTag === "plant" || cat === "forage" || cat === "hunting") return true;
            const ref = String(i.flags?.[MODULE_ID]?.itemRef ?? i.system?.identifier ?? "").toLowerCase().replace(/[-_]/g, " ");
            if (ref && (ref.includes("berry") || ref.includes("meat") || ref.includes("nut") || ref.includes("root"))) return true;
            const name = (i.name ?? "").toLowerCase();
            return name.includes("berry") || name.includes("meat") || name.includes("nut") || name.includes("root");
        });
        if (raw) return { item: raw, isProtected: false, isStarving: false };

        // 4. Default to first unbuffed food item
        return { item: items[0], isProtected: false, isStarving: false };
    }

    /** One night's food and water for this actor, terrain and traits included. */
    static getBivouacNeeds(actor, terrainTag = null) {
        const mealRules = TerrainRegistry.getDefaults(terrainTag)?.mealRules ?? {};
        const needs = getActorMealNeeds(actor, mealRules);
        return { food: needs.foodPerDay, water: needs.waterPerDay, reason: buildMealNeedReason(needs, mealRules) };
    }

    /**
     * Which food covers one night: the chosen item first, then the protected shelf order.
     * The Bivouac card shows this plan and the rest consumes it.
     *
     * @param {Actor} actor
     * @param {number} need Rations required
     * @param {string|null} [selectedItemId]
     * @returns {{ item: Item|null, draws: Array<{ item: Item, take: number }>, covered: number }}
     */
    static planBivouacFood(actor, need, selectedItemId = null) {
        const draws = [];
        const tried = new Set();
        let covered = 0;
        let item = selectedItemId ? (actor?.items?.get?.(selectedItemId) ?? null) : null;
        item ??= this.getProtectedShelfCandidate(actor).item;
        while (item && covered < need) {
            tried.add(item.id);
            const take = Math.min(getItemAvailableUnits(item), need - covered);
            if (take > 0) draws.push({ item, take });
            covered += take;
            item = this.getProtectedShelfCandidate(actor, tried).item;
        }
        return { item: draws[0]?.item ?? null, draws, covered };
    }

    /**
     * Which drinks cover one night: the chosen or default source first, then any other carried water.
     *
     * @param {Actor} actor
     * @param {number} need Pints required
     * @param {string|null} [selectedItemId]
     * @returns {{ item: Item|null, draws: Array<{ item: Item, take: number }>, covered: number }}
     */
    static planBivouacWater(actor, need, selectedItemId = null) {
        const first = (selectedItemId ? actor?.items?.get?.(selectedItemId) : null) ?? this.getCandidateWater(actor);
        if (!first) return { item: null, draws: [], covered: 0 };
        const options = buildWaterOptions(actor);
        const pintsIn = (item) => options.find(o => o.itemId === item.id)?.totalPints ?? 0;
        // A vessel that holds its pints as separate items is drunk through those items.
        // With nothing inside it is empty and covers no water.
        const isOwnSource = options.some(o => o.itemId === first.id);
        const others = options
            .filter(o => o.itemId && o.itemId !== first.id)
            .map(o => actor.items?.get?.(o.itemId))
            .filter(Boolean);
        const draws = [];
        let covered = 0;
        for (const item of (isOwnSource || !others.length ? [first, ...others] : others)) {
            if (covered >= need) break;
            const take = Math.min(pintsIn(item), need - covered);
            if (take > 0) draws.push({ item, take });
            covered += take;
        }
        return { item: covered > 0 ? first : null, draws, covered };
    }

    static async _consumeDraws(actor, draws) {
        let consumed = 0;
        for (const { item, take } of draws) consumed += await consumeItem(actor, item.id, take);
        return consumed;
    }

    /**
     * Resolves single-day sustenance consumption for an actor during a Bivouac overnight rest.
     * Updates restsSinceFood tracking flag honestly.
     *
     * @param {Actor} actor
     * @param {object} [options]
     * @param {boolean} [options.isChefFed=false]
     * @param {boolean} [options.isOutlanderShielded=false]
     * @param {string} [options.selectedItemId=null]
     * @param {boolean} [options.isFasting=false] The player chose to eat nothing
     * @param {string} [options.terrainTag]
     * @returns {Promise<{
     *   ate: boolean,
     *   source: "outlander"|"chef"|"inventory"|"none",
     *   itemName: string,
     *   rationsDeducted: number,
     *   rationsNeeded: number,
     *   starving: boolean,
     *   restsSinceFood: number
     * }>}
     */
    static async resolveBivouacActorMeal(actor, {
        isChefFed = false,
        isOutlanderShielded = false,
        selectedItemId = null,
        isFasting = false,
        terrainTag = null
    } = {}) {
        if (!actor) {
            return { ate: false, source: "none", itemName: "", rationsDeducted: 0, rationsNeeded: 1, starving: true, restsSinceFood: 1 };
        }

        // Outlander shield overrides
        if (isOutlanderShielded) {
            await actor.setFlag(MODULE_ID, "restsSinceFood", 0);
            return {
                ate: true,
                source: "outlander",
                itemName: "Foraged Provisions",
                rationsDeducted: 0,
                rationsNeeded: 0,
                starving: false,
                restsSinceFood: 0
            };
        }

        // Chef Replenishing Meal overrides
        const settingVal = game.settings?.get?.(MODULE_ID, "chefTreatsProvideSustenance");
        const treatsProvideSustenance = typeof settingVal === "boolean" ? settingVal : true;
        if (isChefFed && treatsProvideSustenance) {
            await actor.setFlag(MODULE_ID, "restsSinceFood", 0);
            return {
                ate: true,
                source: "chef",
                itemName: "Chef's Replenishing Meal",
                rationsDeducted: 0,
                rationsNeeded: 0,
                starving: false,
                restsSinceFood: 0
            };
        }

        const needed = this.getBivouacNeeds(actor, terrainTag).food;
        if (needed <= 0) {
            await actor.setFlag(MODULE_ID, "restsSinceFood", 0);
            return {
                ate: false,
                source: "none",
                itemName: "",
                rationsDeducted: 0,
                rationsNeeded: 0,
                starving: false,
                restsSinceFood: 0
            };
        }

        // Personal inventory consumption
        const plan = isFasting ? { item: null, draws: [] } : this.planBivouacFood(actor, needed, selectedItemId);
        const itemName = plan.item?.name ?? "";
        const consumed = await this._consumeDraws(actor, plan.draws);
        if (consumed >= needed) {
            await actor.setFlag(MODULE_ID, "restsSinceFood", 0);
            return {
                ate: true,
                source: "inventory",
                itemName,
                rationsDeducted: consumed,
                rationsNeeded: needed,
                starving: false,
                restsSinceFood: 0
            };
        }

        // Too little food still counts as a day short, as it does in the Meal phase
        const currentRests = Number(actor.getFlag(MODULE_ID, "restsSinceFood") ?? 0);
        const newRests = currentRests + 1;
        await actor.setFlag(MODULE_ID, "restsSinceFood", newRests);

        return {
            ate: consumed > 0,
            source: consumed > 0 ? "inventory" : "none",
            itemName,
            rationsDeducted: consumed,
            rationsNeeded: needed,
            starving: true,
            restsSinceFood: newRests
        };
    }

    /**
     * Evaluates an actor's inventory and selects the best candidate drink/water item:
     * 1. Waterskins with remaining uses/charges
     * 2. Plain water items / rations
     * 3. Custom diet-appropriate drinks (e.g. oil for constructs)
     *
     * @param {Actor} actor
     * @returns {Item|null}
     */
    static getCandidateWater(actor) {
        if (!actor?.items) return null;
        const waters = (actor.items ?? []).filter(i => {
            if (!ItemClassifier.isWater(i, actor)) return false;
            if (ItemClassifier.isSpoiled(i)) return false;
            return getItemAvailableUnits(i) > 0;
        });
        if (!waters.length) return null;

        // 1. Prioritise waterskins
        const waterskin = waters.find(i => (i.name ?? "").toLowerCase().includes("waterskin"));
        if (waterskin) return waterskin;

        // 2. Plain water
        const plainWater = waters.find(i => (i.name ?? "").toLowerCase().includes("water"));
        if (plainWater) return plainWater;

        // 3. Fallback to first available drink
        return waters[0];
    }

    /**
     * Resolves single-day water consumption for an actor during a Bivouac overnight rest.
     * Updates restsSinceWater tracking flag honestly.
     *
     * @param {Actor} actor
     * @param {object} [options]
     * @param {boolean} [options.isOutlanderShielded=false]
     * @param {string} [options.selectedItemId=null]
     * @param {boolean} [options.isThirsting=false] The player chose to drink nothing
     * @param {string} [options.terrainTag]
     * @returns {Promise<{
     *   drank: boolean,
     *   source: "outlander"|"inventory"|"none",
     *   itemName: string,
     *   unitsDeducted: number,
     *   dehydrated: boolean,
     *   restsSinceWater: number,
     *   dehydrationSaveDC: number,
     *   dehydrationAutoFail: boolean
     * }>}
     */
    static async resolveBivouacActorWater(actor, {
        isOutlanderShielded = false,
        selectedItemId = null,
        isThirsting = false,
        terrainTag = null
    } = {}) {
        const clear = {
            dehydrationSaveDC: 0,
            dehydrationAutoFail: false
        };
        if (!actor) {
            return { drank: false, source: "none", itemName: "", unitsDeducted: 0, dehydrated: true, restsSinceWater: 1, ...clear, dehydrationAutoFail: true };
        }

        // Outlander shield covers fresh water for the camp
        if (isOutlanderShielded) {
            await actor.setFlag(MODULE_ID, "restsSinceWater", 0);
            return {
                drank: true,
                source: "outlander",
                itemName: "Fresh Spring Water",
                unitsDeducted: 0,
                dehydrated: false,
                restsSinceWater: 0,
                ...clear
            };
        }

        const needed = this.getBivouacNeeds(actor, terrainTag).water;
        if (needed <= 0) {
            await actor.setFlag(MODULE_ID, "restsSinceWater", 0);
            return {
                drank: false,
                source: "none",
                itemName: "",
                unitsDeducted: 0,
                dehydrated: false,
                restsSinceWater: 0,
                ...clear
            };
        }

        // Personal water consumption. One pint does not clear a gallon.
        const plan = isThirsting ? { item: null, draws: [] } : this.planBivouacWater(actor, needed, selectedItemId);
        const itemName = plan.item?.name ?? "";
        const consumed = await this._consumeDraws(actor, plan.draws);

        const band = dehydrationOutcome(consumed, needed);
        if (!band.dehydrationAutoFail && band.dehydrationSaveDC === 0) {
            await actor.setFlag(MODULE_ID, "restsSinceWater", 0);
            return {
                drank: true,
                source: consumed > 0 ? "inventory" : "none",
                itemName,
                unitsDeducted: consumed,
                dehydrated: false,
                restsSinceWater: 0,
                ...band
            };
        }

        const currentRests = Number(actor.getFlag(MODULE_ID, "restsSinceWater") ?? 0);
        const newRests = currentRests + 1;
        await actor.setFlag(MODULE_ID, "restsSinceWater", newRests);

        return {
            drank: consumed > 0,
            source: consumed > 0 ? "inventory" : "none",
            itemName,
            unitsDeducted: consumed,
            dehydrated: true,
            restsSinceWater: newRests,
            ...band
        };
    }
}
