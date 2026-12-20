import { Logger } from "../../../utils/Logger.js";
import { HitDieModifiers } from "./HitDieModifiers.js";
import { MODULE_ID } from "../../../data/moduleId.js";
import {
    postRollAndSettle,
    settleAfter
} from "/modules/ionrift-library/scripts/services/rolls/DiceSettle.js";

/** World setting: homebrew max-face Hit Dice on short rests. */
const MAX_VALUE_HD_KEY = "maxValueHitDice";

/**
 * Normalize a Hit Die denomination string or number to "dN" (e.g. "d8", "d10").
 * Returns null for empty, zero, or invalid values.
 * @param {string|number|null|undefined} raw
 * @returns {string|null}
 */
function normalizeDenomination(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === "number") {
        return Number.isFinite(raw) && raw > 0 ? `d${Math.floor(raw)}` : null;
    }
    const str = String(raw).trim().toLowerCase();
    if (!str) return null;
    const match = str.match(/^d?(\d+)$/);
    if (!match) return null;
    const faces = parseInt(match[1], 10);
    return faces > 0 ? `d${faces}` : null;
}

/**
 * Pure and controller service for Hit Dice information, spending, and healing modifier resolution.
 * Shared between ShortRestApp and BivouacApp.
 */
export class HitDiceService {

    /**
     * Backward-compatible alias for getHitDiceInfo.
     * @param {Actor} actor
     * @returns {{ remaining: number, max: number, die: number, pools: Array<object>, hasMultiplePools: boolean, hdPoolSummary: string }}
     */
    static getActorHitDiceData(actor) {
        return this.getHitDiceInfo(actor);
    }

    /**
     * Inspects native dnd5e HitDice (system.attributes.hd with classes/bySize) first,
     * falling back to class items and legacy attributes for other systems or mocks.
     *
     * @param {Actor} actor
     * @returns {{
     *   remaining: number,
     *   max: number,
     *   die: number,
     *   pools: Array<{ denomination: string, die: number, remaining: number, max: number, classes: string[] }>,
     *   hasMultiplePools: boolean,
     *   hdPoolSummary: string
     * }}
     */
    static getHitDiceInfo(actor) {
        if (!actor) {
            return { remaining: 0, max: 0, die: 8, pools: [], hasMultiplePools: false, hdPoolSummary: "" };
        }

        const nativeHd = actor.system?.attributes?.hd;
        const hasNativeClasses = nativeHd?.classes && (nativeHd.classes instanceof Set ? nativeHd.classes.size > 0 : Array.isArray(nativeHd.classes) && nativeHd.classes.length > 0);
        const hasNativeBySize = nativeHd?.bySize && typeof nativeHd.bySize === "object" && Object.keys(nativeHd.bySize).length > 0;

        /** @type {Map<string, { denomination: string, die: number, remaining: number, max: number, classes: string[], _maxLevel: number }>} */
        const poolMap = new Map();
        let topClassDie = null;
        let topClassLevel = -1;

        const addClassItem = (cls) => {
            const denom = normalizeDenomination(cls?.system?.hd?.denomination ?? cls?.system?.hitDice) ?? "d8";
            const die = parseInt(denom.slice(1), 10) || 8;
            const max = Number(cls?.system?.hd?.max ?? cls?.system?.levels ?? 0) || 0;
            const used = Number(cls?.system?.hitDiceUsed ?? cls?.system?.hd?.spent ?? 0) || 0;
            const remaining = typeof cls?.system?.hd?.value === "number"
                ? Math.max(0, cls.system.hd.value)
                : Math.max(0, max - used);
            const clsName = cls?.name ?? "";

            if (max > topClassLevel) {
                topClassLevel = max;
                topClassDie = die;
            }

            if (!poolMap.has(denom)) {
                poolMap.set(denom, { denomination: denom, die, remaining: 0, max: 0, classes: [], _maxLevel: 0 });
            }
            const pool = poolMap.get(denom);
            pool.max += max;
            pool.remaining += remaining;
            if (max > pool._maxLevel) pool._maxLevel = max;
            if (clsName) pool.classes.push(clsName);
        };

        if (hasNativeClasses) {
            for (const cls of nativeHd.classes) addClassItem(cls);
        }

        if (hasNativeBySize) {
            for (const [rawDenom, rawRem] of Object.entries(nativeHd.bySize)) {
                const denom = normalizeDenomination(rawDenom);
                if (!denom) continue;
                const die = parseInt(denom.slice(1), 10) || 8;
                const rem = Math.max(0, Number(rawRem) || 0);
                if (!poolMap.has(denom)) {
                    poolMap.set(denom, { denomination: denom, die, remaining: rem, max: rem, classes: [], _maxLevel: 0 });
                } else {
                    const pool = poolMap.get(denom);
                    pool.remaining = rem;
                    if (pool.max < rem) pool.max = rem;
                }
            }
        }

        if (!poolMap.size) {
            const classItems = actor.items?.filter(i => i.type === "class") ?? [];
            for (const cls of classItems) addClassItem(cls);
        }

        if (poolMap.size) {
            const sortedPools = [...poolMap.values()].sort((a, b) => b.die - a.die);
            const pools = sortedPools.map(({ _maxLevel, ...rest }) => rest);
            const totalMax = pools.reduce((sum, p) => sum + p.max, 0);
            const totalRemaining = pools.reduce((sum, p) => sum + p.remaining, 0);

            const topPool = topClassDie ? pools.find(p => p.die === topClassDie) : null;
            const firstAvailable = pools.find(p => p.remaining > 0);
            const primaryDie = (topPool && topPool.remaining > 0)
                ? topPool.die
                : (firstAvailable?.die ?? topPool?.die ?? pools[0]?.die ?? 8);

            const hasMultiplePools = pools.length > 1;
            const hdPoolSummary = hasMultiplePools
                ? pools.map(p => `${p.remaining}/${p.max} ${p.denomination}`).join(" · ")
                : "";

            return {
                remaining: Math.max(0, totalRemaining),
                max: totalMax,
                die: primaryDie,
                pools,
                hasMultiplePools,
                hdPoolSummary,
            };
        }

        // Fallback: no class items (legacy or unusual actor)
        if (nativeHd && typeof nativeHd.value === "number") {
            return {
                remaining: nativeHd.value,
                max: nativeHd.max ?? 0,
                die: 8,
                pools: [],
                hasMultiplePools: false,
                hdPoolSummary: ""
            };
        }
        const level = actor.system?.details?.level ?? 0;
        const spent = nativeHd?.spent ?? 0;
        return {
            remaining: Math.max(0, level - spent),
            max: level,
            die: 8,
            pools: [],
            hasMultiplePools: false,
            hdPoolSummary: ""
        };
    }

    /**
     * Finds the denomination string (e.g. "d8", "d10") for actor.rollHitDie().
     * Honors preferredDenom when that pool has remaining dice; otherwise prefers
     * native dnd5e largestAvailable or the first pool with remaining dice.
     *
     * @param {Actor} actor
     * @param {string|number|null} [preferredDenom=null]
     * @returns {string}
     */
    static getHdDenomination(actor, preferredDenom = null) {
        if (!actor) return "d8";
        const preferred = normalizeDenomination(preferredDenom);
        const info = this.getHitDiceInfo(actor);

        if (info.pools.length) {
            if (preferred) {
                const match = info.pools.find(p => p.denomination === preferred);
                if (match && match.remaining > 0) return match.denomination;
            }
            if (info.remaining > 0) {
                const nativeLargest = normalizeDenomination(actor.system?.attributes?.hd?.largestAvailable);
                if (nativeLargest) {
                    const largestMatch = info.pools.find(p => p.denomination === nativeLargest && p.remaining > 0);
                    if (largestMatch) return largestMatch.denomination;
                }
                const firstAvail = info.pools.find(p => p.remaining > 0);
                if (firstAvail) return firstAvail.denomination;
            }
            return preferred ?? info.pools[0].denomination;
        }

        const hd = actor.system?.attributes?.hd;
        if (typeof hd === "string") return normalizeDenomination(hd) ?? "d8";
        return preferred ?? "d8";
    }

    /**
     * Rolls a single Hit Die for the actor, applies modifiers (Durable, Periapt, Max-Value homebrew),
     * and adjusts HP if needed.
     *
     * @param {Actor} actor
     * @param {{ denomination?: string|number|null }|string} [options={}]
     * @returns {Promise<{
     *   roll: Roll|null,
     *   rollTotal: number,
     *   adjustedTotal: number,
     *   die: number,
     *   denomination: string,
     *   conMod: number,
     *   annotations: string[]
     * }|null>}
     */
    static async spendHitDie(actor, options = {}) {
        if (!actor) return null;

        const requestedRaw = typeof options === "string" ? options : options?.denomination;
        const requestedDenom = normalizeDenomination(requestedRaw);

        const hdData = this.getHitDiceInfo(actor);
        if (hdData.remaining <= 0) {
            ui.notifications?.warn?.(game.i18n.format("ionrift-respite.hitDice.noHitDiceRemaining", { name: actor.name }));
            return null;
        }

        if (hdData.pools.length && requestedDenom) {
            const reqPool = hdData.pools.find(p => p.denomination === requestedDenom);
            if (reqPool && reqPool.max > 0 && reqPool.remaining <= 0) {
                ui.notifications?.warn?.(game.i18n.format("ionrift-respite.hitDice.noHitDiceRemaining", { name: `${actor.name} (${requestedDenom})` }));
                return null;
            }
        }

        const hp = actor.system?.attributes?.hp ?? {};
        const hpBefore = hp.value ?? 0;
        const hpMax = hp.effectiveMax ?? hp.max ?? 0;

        const denom = this.getHdDenomination(actor, requestedDenom);
        const spentDie = parseInt(String(denom).replace(/^d/i, ""), 10) || hdData.die;

        let roll;
        try {
            // modifyHitPoints: false keeps the system from writing HP before the die settles.
            roll = await settleAfter(() => actor.rollHitDie(
                { denomination: denom, modifyHitPoints: false },
                { configure: false }
            ));
        } catch (e) {
            Logger.warn(`rollHitDie failed, trying legacy:`, e);
            try {
                roll = await settleAfter(() => actor.rollHitDie({ dialog: false }));
            } catch (e2) {
                console.error(`${MODULE_ID} | rollHitDie failed entirely:`, e2);
                ui.notifications?.error?.(game.i18n.localize("ionrift-respite.hitDice.rollFailed"));
                return null;
            }
        }

        if (!roll) return null;

        const singleRoll = Array.isArray(roll) ? roll[0] : roll;
        const rollTotal = Number(singleRoll?.total) || 0;

        const conMod = actor.system?.abilities?.con?.mod ?? 0;
        const modifiers = HitDieModifiers.scan(actor);

        let rawDie = rollTotal - conMod;
        const maxHdEnabled = !!game.settings?.get?.(MODULE_ID, MAX_VALUE_HD_KEY);
        const maxOverride = HitDieModifiers.applyMaxValueOverride(maxHdEnabled, rawDie, spentDie);
        rawDie = maxOverride.rawDie;
        const { adjustedTotal, annotations } = HitDieModifiers.modifyRoll(rawDie, conMod, modifiers);
        const mergedAnnotations = [...maxOverride.annotations, ...annotations];

        await HitDiceService.#commitHealing(actor, hpBefore, adjustedTotal, hpMax);

        return {
            roll: singleRoll,
            rollTotal,
            adjustedTotal,
            die: spentDie,
            denomination: denom,
            conMod,
            annotations: mergedAnnotations
        };
    }

    /**
     * Applies Song of Rest bonus healing to an actor if eligible.
     *
     * @param {Actor} actor
     * @param {{ songDie: string, bardName: string }} songVolunteer
     * @returns {Promise<{ total: number, formula: string, bardName: string }|null>}
     */
    static async applySongBonus(actor, songVolunteer) {
        if (!actor || !songVolunteer?.songDie) return null;

        const songRoll = await HitDiceService.#showDieThenSettle(actor, songVolunteer.songDie, {
            speaker: ChatMessage.getSpeaker({ actor }),
            flavor: `<strong>${game.i18n.localize("ionrift-respite.hitDice.songOfRest")}</strong> (${songVolunteer.bardName})`
        });
        if (!songRoll) return null;
        if (songRoll.total > 0) await HitDiceService.#restoreHp(actor, songRoll.total);

        return {
            total: songRoll.total,
            formula: songRoll.formula,
            bardName: songVolunteer.bardName,
        };
    }

    /**
     * Applies Chef Feat Replenishing Meal bonus healing (+1d8) to an actor.
     *
     * @param {Actor} actor
     * @param {{ chefName: string }} chefVolunteer
     * @returns {Promise<{ total: number, formula: string, chefName: string }|null>}
     */
    static async applyChefBonus(actor, chefVolunteer) {
        if (!actor || !chefVolunteer) return null;

        const chefRoll = await HitDiceService.#showDieThenSettle(actor, "1d8", {
            speaker: ChatMessage.getSpeaker({ actor }),
            flavor: `<strong>${game.i18n.localize("ionrift-respite.hitDice.replenishingMeal")}</strong> (${chefVolunteer.chefName ?? game.i18n.localize("ionrift-respite.hitDice.chefDefault")})`
        });
        if (!chefRoll) return null;
        if (chefRoll.total > 0) await HitDiceService.#restoreHp(actor, chefRoll.total);

        return {
            total: chefRoll.total,
            formula: chefRoll.formula,
            chefName: chefVolunteer.chefName,
        };
    }

    /**
     * Applies Warm Camp healing bonus to an actor when spending a Hit Die.
     *
     * @param {Actor} actor
     * @param {string} warmthMode - "1" or "1d4"
     * @returns {Promise<{ total: number, formula: string }|null>}
     */
    static async applyWarmthBonus(actor, warmthMode) {
        if (!actor || !warmthMode || warmthMode === "none") return null;

        let total = 0;
        let formula = "";

        if (warmthMode === "1") {
            total = 1;
            formula = "1";
        } else if (warmthMode === "1d4") {
            const shown = await HitDiceService.#showDieThenSettle(actor, "1d4", {
                speaker: ChatMessage.getSpeaker({ actor }),
                flavor: `<strong>${game.i18n.localize("ionrift-respite.hitDice.warmCampfireHealing")}</strong>`,
                whisper: game.users.filter(u => u.isGM || actor.testUserPermission(u, "OWNER")).map(u => u.id)
            });
            if (!shown) return null;
            total = shown.total;
            formula = "1d4";
        } else {
            return null;
        }

        if (total > 0) await HitDiceService.#restoreHp(actor, total);

        return { total, formula };
    }

    /**
     * Post a bonus die and wait for it to settle before the caller writes HP.
     * @param {Actor} actor
     * @param {string} formula
     * @param {object} messageData
     * @returns {Promise<{ total: number, formula: string }|null>}
     */
    static async #showDieThenSettle(actor, formula, messageData) {
        const roll = await new Roll(formula).evaluate();
        try {
            await postRollAndSettle(roll, messageData);
        } catch (err) {
            Logger.warn(`${MODULE_ID} | Bonus die chat failed:`, err);
        }
        return { total: Number(roll.total) || 0, formula: roll.formula };
    }

    /**
     * Write the hit-die total once, after dice have settled.
     * If a legacy roll already wrote HP, only the remaining delta is applied.
     * @param {Actor} actor
     * @param {number} hpBefore
     * @param {number} adjustedTotal
     * @param {number} hpMax
     */
    static async #commitHealing(actor, hpBefore, adjustedTotal, hpMax) {
        const targetHp = Math.min(hpBefore + adjustedTotal, hpMax);
        const hpAdapter = game.ionrift?.respite?.adapter;
        const current = hpAdapter
            ? hpAdapter.getHP(actor).value
            : (actor.system?.attributes?.hp?.value ?? 0);
        if (targetHp === current) return;
        const hpDelta = targetHp - current;
        if (hpAdapter && hpDelta > 0) {
            await hpAdapter.applyHPRestore(actor, hpDelta);
        } else if (hpAdapter && hpDelta < 0) {
            await hpAdapter.applyHPDamage(actor, -hpDelta);
        } else {
            await actor.update({ "system.attributes.hp.value": targetHp });
        }
    }

    /**
     * @param {Actor} actor
     * @param {number} amount
     */
    static async #restoreHp(actor, amount) {
        if (!(amount > 0)) return;
        const hpAdapter = game.ionrift?.respite?.adapter;
        if (hpAdapter) {
            await hpAdapter.applyHPRestore(actor, amount);
            return;
        }
        const hpNow = actor.system?.attributes?.hp;
        if (!hpNow) return;
        const cap = hpNow.effectiveMax ?? hpNow.max ?? 0;
        const newHp = Math.min((hpNow.value ?? 0) + amount, cap);
        await actor.update({ "system.attributes.hp.value": newHp });
    }
}
