import { MODULE_ID } from "../../data/moduleId.js";

/**
 * Single-responsibility detector for whether a character needs to sleep (and
 * therefore requires a bedroll for comfortable rest).
 *
 * Priority order:
 * 1. Explicit GM override flag: `flags["ionrift-respite"].doesNotSleep` (`true` | `false`).
 * 2. Native condition immunity to `"sleeping"` (`system.traits.ci.value`).
 * 3. Native creature type `"construct"` or `"undead"`.
 * 4. Sleepless feature/ancestry-feature items (strictly excluding `spell` items).
 * 5. Species/race/ancestry name fallback (explicitly excluding Half-Elf).
 */

const SLEEPLESS_FEATURE_PATTERNS = [
    { pattern: /\bastral\s+trance\b/i, reason: "Astral Trance" },
    { pattern: /\btrance\b/i, reason: "Trance" },
    { pattern: /\bsentry'?s\s+rest\b/i, reason: "Sentry's Rest" },
    { pattern: /\bconstructed\s+resilience\b/i, reason: "Sentry's Rest" },
    { pattern: /\bmechanical\s+nature\b/i, reason: "Sentry's Rest" },
    { pattern: /\bliving\s+construct\b/i, reason: "Sentry's Rest" },
    { pattern: /\bdeathless\s+nature\b/i, reason: "Deathless Nature" },
    { pattern: /\bundead\s+nature\b/i, reason: "Undead Nature" },
    { pattern: /\bforsaken\s+resilience\b/i, reason: "Undead Nature" },
    { pattern: /\bsleepless\s+revitalization\b/i, reason: "Sleepless" },
    { pattern: /\bsleepless\b/i, reason: "Sleepless" },
    { pattern: /\baspect\s+of\s+the\s+moon\b/i, reason: "Aspect of the Moon" },
    { pattern: /\bautomaton\s+core\b/i, reason: "Automaton Core" }
];

const FEATURE_ITEM_TYPES = new Set(["feat", "heritage", "ancestryfeature"]);
const RACE_ITEM_TYPES = new Set(["race", "species", "ancestry", "heritage"]);

const HALF_ELF_PATTERN = /\bhalf[-\s]?elf\b|\bhalf[-\s]?elven\b/i;

const SLEEPLESS_SPECIES_PATTERNS = [
    { pattern: /\b(elf|elven|eladrin|drow|shadar[-\s]?kai|pallid)\b/i, reason: "Trance", excludeHalfElf: true },
    { pattern: /\bforsaken\b/i, reason: "Forsaken" },
    { pattern: /\bwarforged\b/i, reason: "Warforged" },
    { pattern: /\bautognome\b/i, reason: "Autognome" },
    { pattern: /\breborn\b/i, reason: "Reborn" },
    { pattern: /\bthri[-\s]?kreen\b/i, reason: "Sleepless" },
    { pattern: /\bautomaton\b/i, reason: "Automaton" },
    { pattern: /\bskeleton\b/i, reason: "Undead" }
];

function readRespiteFlag(doc, key) {
    if (!doc) return undefined;
    if (typeof doc.getFlag === "function") {
        try {
            const val = doc.getFlag(MODULE_ID, key);
            if (val !== undefined) return val;
        } catch { /* fall through */ }
    }
    return doc.flags?.[MODULE_ID]?.[key];
}

function normalizeText(raw) {
    return String(raw ?? "")
        .toLowerCase()
        .replace(/[-_]+/g, " ")
        .replace(/[’']/g, "'")
        .replace(/\s+/g, " ")
        .trim();
}

function toIterableItems(actor) {
    if (!actor?.items) return [];
    if (Array.isArray(actor.items)) return actor.items;
    return Array.from(actor.items);
}

function hasSleepingConditionImmunity(actor) {
    const ci = actor?.system?.traits?.ci?.value;
    if (!ci) return false;
    if (ci instanceof Set) return ci.has("sleeping");
    if (Array.isArray(ci)) return ci.some(v => String(v).toLowerCase() === "sleeping");
    return false;
}

function detectCreatureTypeReason(actor) {
    const dndType = String(actor?.system?.details?.type?.value ?? "").toLowerCase().trim();
    if (dndType === "construct") return "Construct";
    if (dndType === "undead") return "Undead";

    const pf2eTraits = actor?.system?.traits?.value;
    if (Array.isArray(pf2eTraits)) {
        const lower = pf2eTraits.map(t => String(t).toLowerCase().trim());
        if (lower.includes("construct")) return "Construct";
        if (lower.includes("undead")) return "Undead";
    } else if (pf2eTraits instanceof Set) {
        if (pf2eTraits.has("construct")) return "Construct";
        if (pf2eTraits.has("undead")) return "Undead";
    }
    return null;
}

function detectFeatureReason(actor) {
    const items = toIterableItems(actor);
    for (const item of items) {
        const type = String(item?.type ?? "").toLowerCase();
        if (!FEATURE_ITEM_TYPES.has(type)) continue;

        const candidates = [
            normalizeText(item.name),
            normalizeText(item.system?.identifier),
            normalizeText(item.system?.slug)
        ].filter(Boolean);

        for (const text of candidates) {
            for (const entry of SLEEPLESS_FEATURE_PATTERNS) {
                if (entry.pattern.test(text)) return entry.reason;
            }
        }
    }
    return null;
}

function collectSpeciesStrings(actor) {
    const out = [];
    const raceDetail = actor?.system?.details?.race;
    if (typeof raceDetail === "string") {
        out.push(raceDetail);
    } else if (raceDetail && typeof raceDetail === "object") {
        if (raceDetail.name) out.push(raceDetail.name);
        if (raceDetail.system?.identifier) out.push(raceDetail.system.identifier);
        if (raceDetail.system?.slug) out.push(raceDetail.system.slug);
    }

    const ancestryDetail = actor?.system?.details?.ancestry;
    if (typeof ancestryDetail === "string") {
        out.push(ancestryDetail);
    } else if (ancestryDetail && typeof ancestryDetail === "object") {
        if (ancestryDetail.name) out.push(ancestryDetail.name);
        if (ancestryDetail.system?.identifier) out.push(ancestryDetail.system.identifier);
        if (ancestryDetail.system?.slug) out.push(ancestryDetail.system.slug);
    }

    for (const item of toIterableItems(actor)) {
        const type = String(item?.type ?? "").toLowerCase();
        if (!RACE_ITEM_TYPES.has(type)) continue;
        if (item.name) out.push(item.name);
        if (item.system?.identifier) out.push(item.system.identifier);
        if (item.system?.slug) out.push(item.system.slug);
    }

    return out.map(normalizeText).filter(Boolean);
}

function detectSpeciesReason(actor) {
    const speciesStrings = collectSpeciesStrings(actor);
    if (!speciesStrings.length) return null;

    const isHalfElf = speciesStrings.some(s => HALF_ELF_PATTERN.test(s));

    for (const text of speciesStrings) {
        for (const entry of SLEEPLESS_SPECIES_PATTERNS) {
            if (entry.excludeHalfElf && isHalfElf) continue;
            if (entry.pattern.test(text)) return entry.reason;
        }
    }
    return null;
}

/**
 * Returns the auto-detected sleepless reason for an actor, ignoring any GM override flag.
 * @param {Actor|object|null|undefined} actor
 * @returns {string|null}
 */
export function getAutoDetectedSleepReason(actor) {
    if (!actor) return null;
    if (hasSleepingConditionImmunity(actor)) return "Sleep Immunity";
    const typeReason = detectCreatureTypeReason(actor);
    if (typeReason) return typeReason;
    const featReason = detectFeatureReason(actor);
    if (featReason) return featReason;
    return detectSpeciesReason(actor);
}

/**
 * Evaluates whether an actor is exempt from sleeping (and bedroll requirements).
 * Honors explicit GM flag override `flags["ionrift-respite"].doesNotSleep`.
 *
 * @param {Actor|object|null|undefined} actor
 * @returns {{ exempt: boolean, reason: string|null, isAutoDetected: boolean, override: boolean|null }}
 */
export function getSleepExemption(actor) {
    if (!actor) {
        return { exempt: false, reason: null, isAutoDetected: false, override: null };
    }
    const autoReason = getAutoDetectedSleepReason(actor);
    const isAutoDetected = Boolean(autoReason);
    const flag = readRespiteFlag(actor, "doesNotSleep");

    if (flag === true) {
        return {
            exempt: true,
            reason: autoReason ?? "GM override",
            isAutoDetected,
            override: true
        };
    }
    if (flag === false) {
        return {
            exempt: false,
            reason: null,
            isAutoDetected,
            override: false
        };
    }
    return {
        exempt: isAutoDetected,
        reason: autoReason,
        isAutoDetected,
        override: null
    };
}

/**
 * Convenience predicate returning true when the actor skips sleeping and bedrolls.
 * @param {Actor|object|null|undefined} actor
 * @returns {boolean}
 */
export function doesActorSkipSleep(actor) {
    return getSleepExemption(actor).exempt;
}
