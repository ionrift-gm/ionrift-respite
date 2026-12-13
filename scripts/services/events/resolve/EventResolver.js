import { MODULE_ID } from "../../../data/moduleId.js";
import { Logger } from "../../../utils/Logger.js";
import { getPartyActors } from "../../party/partyActors.js";
import { postGmRollAndSettle } from "../../../utils/gmRollMessage.js";
import { isPf2eSystem } from "../../camp/gear/Pf2eComfortRules.js";
import { resolvePf2eEventDC } from "./Pf2eEventRules.js";
import { TerrainRegistry } from "./TerrainRegistry.js";

/**
 * EventResolver
 * Pool-based event selection during the Events phase.
 * Events are selected by terrain tag, tier, and sentiment using weighted random.
 * Tables provide rollFormula and noEventThreshold for DC calculation only.
 */
export class EventResolver {

    constructor() {
        /** @type {Map<string, Object>} Event tables keyed by terrain tag (for DC/threshold). */
        this.tables = new Map();
        /** @type {Map<string, Object>} Individual events keyed by ID. */
        this.events = new Map();
    }

    /**
     * Loads event table and event definitions from JSON data.
     * Filters by enabled packs if available.
     * @param {Object[]} tableData - Array of event table schemas.
     * @param {Object[]} eventData - Array of event schemas.
     */
    load(tableData, eventData) {
        for (const table of tableData) {
            this.tables.set(table.terrainTag, table);
        }

        // Check enabled packs (if setting exists)
        let enabledPacks = null;
        try {
            enabledPacks = game.settings.get(MODULE_ID, "enabledPacks");
        } catch (e) { /* setting may not exist yet */ }

        let selection = null;
        try {
            selection = game.settings.get(MODULE_ID, "eventPoolSelection");
        } catch (e) { /* setting may not exist yet */ }

        for (const event of eventData) {
            // Filter by pack if pack registry is active
            if (enabledPacks && event.pack && enabledPacks[event.pack] === false) {
                continue;
            }
            // Opt-in pool: only events explicitly selected are eligible
            if (selection && !selection[event.id]) {
                continue;
            }
            this.events.set(event.id, event);
        }
    }

    /**
     * Rolls for events during a rest.
     * @param {string} terrainTag
     * @param {Object[]} watchRoster - Characters on watch.
     * @param {number} effectiveDC - Final encounter DC (all modifiers baked in).
     * @returns {Object[]} Array of triggered event results.
     */
    async roll(terrainTag, watchRoster = [], effectiveDC = 15) {
        const table = this.tables.get(terrainTag);
        if (!table) {
            // No table for this terrain - check if we have any events at all
            const hasEvents = [...this.events.values()].some(e => e.terrainTags?.includes(terrainTag));
            if (!hasEvents) return [];
        }

        const results = [];
        const hasWatch = watchRoster.length > 0;

        const rollFormula = table?.rollFormula ?? "1d20";
        const roll = await new Roll(rollFormula).evaluate();
        const rawDie = roll.total;
        const terrainLabel = TerrainRegistry.get(terrainTag)?.label ?? terrainTag;

        Logger.log(`[Respite:EventResolver] roll - terrain=${terrainTag}, rawDie=${rawDie}, effectiveDC=${effectiveDC}, passesThreshold=${rawDie >= effectiveDC}`);

        if (rawDie === 1) {
            await postGmRollAndSettle(roll, {
                speaker: { alias: "Night Watch" },
                flavor: game.i18n.format("ionrift-respite.eventResolver.flavorNat1", {
                    terrain: terrainLabel,
                    dc: effectiveDC
                }),
                whisper: game.users.filter(u => u.isGM).map(u => u.id)
            });

            // Exclude already picked events
            const existingIds = results.map(r => r.id).filter(Boolean);

            const buildOption = (evt) => {
                if (!evt) return null;
                return this._buildResult(evt, watchRoster, {
                    rollTotal: rawDie,
                    result: "triggered"
                });
            };

            // 1. Primary: Decision tree disaster event
            const treeEvent = this._pickFromPool(terrainTag, {
                tier: "disaster",
                hasWatch,
                excludeIds: existingIds
            });

            // 2. Fallback A: Combat encounter (normal tier, negative sentiment)
            const encounterEvent = this._pickFromPool(terrainTag, {
                tier: "normal",
                category: "encounter",
                hasWatch,
                excludeIds: [...existingIds, treeEvent?.id].filter(Boolean)
            });

            // 3. Fallback B: Two normal negative/positive events (no decision trees)
            const allExclude = [...existingIds, treeEvent?.id, encounterEvent?.id].filter(Boolean);
            const normal1 = this._pickFromPool(terrainTag, {
                tier: "normal",
                sentiment: "negative",
                skipDecisionTrees: true,
                hasWatch,
                excludeIds: allExclude
            });
            const allExclude2 = [...allExclude, normal1?.id].filter(Boolean);
            const normal2 = this._pickFromPool(terrainTag, {
                tier: "normal",
                sentiment: "positive",
                skipDecisionTrees: true,
                hasWatch,
                excludeIds: allExclude2
            }) ?? this._pickFromPool(terrainTag, {
                tier: "normal",
                sentiment: "negative",
                skipDecisionTrees: true,
                hasWatch,
                excludeIds: allExclude2
            });

            // Return disaster choice for the GM to resolve
            results.disasterChoice = {
                tree: treeEvent ? buildOption(treeEvent) : null,
                encounter: encounterEvent ? buildOption(encounterEvent) : null,
                normals: [normal1, normal2].filter(Boolean).map(buildOption)
            };
            return results;
        }

        if (rawDie >= effectiveDC) {
            await postGmRollAndSettle(roll, {
                speaker: { alias: "Night Watch" },
                flavor: game.i18n.format("ionrift-respite.eventResolver.flavorQuiet", {
                    terrain: terrainLabel,
                    dc: effectiveDC,
                    roll: rawDie
                }),
                whisper: game.users.filter(u => u.isGM).map(u => u.id)
            });
            return results;
        }

        const existingIds = results.map(r => r.id).filter(Boolean);
        const event = this._pickFromPool(terrainTag, {
            tier: "normal",
            hasWatch,
            excludeIds: existingIds
        });

        if (!event) {
            // Pool exhausted or all packs disabled for this terrain
            console.warn(`[Respite:EventResolver] No events available for terrain "${terrainTag}". Check Content Packs settings.`);
            await postGmRollAndSettle(roll, {
                speaker: { alias: "Night Watch" },
                flavor: game.i18n.format("ionrift-respite.eventResolver.flavorPoolEmpty", {
                    terrain: terrainLabel,
                    dc: effectiveDC
                }),
                whisper: game.users.filter(u => u.isGM).map(u => u.id)
            });
            return results;
        }

        // Post event roll to chat (GM only)
        await postGmRollAndSettle(roll, {
            speaker: { alias: "Night Watch" },
            flavor: game.i18n.format("ionrift-respite.eventResolver.flavorTriggered", {
                terrain: terrainLabel,
                dc: effectiveDC,
                name: event.name
            }),
            whisper: game.users.filter(u => u.isGM).map(u => u.id)
        });

        results.push(this._buildResult(event, watchRoster, {
            rollTotal: rawDie,
            result: "triggered"
        }));

        return results;
    }

    /**
     * Picks a random event from the pool matching the given criteria.
     * Uses weighted random selection based on each event's weight field.
     *
     * Recency tracking:
     * - disasterHistory: array of previously picked disaster event IDs.
     *   Events in this list are excluded. If ALL matching disasters are in
     *   the history (full cycle), the filter resets and any may be picked.
     *   Cap: 20 entries (oldest are dropped).
     * - eventHistory: array of previously picked standard event IDs.
     *   Events in the most recent 4 entries are excluded. If ALL matching
     *   events are in the window, the filter resets.
     *
     * @param {string} terrainTag
     * @param {Object} filters
     * @param {string} [filters.tier] - Required tier (normal, disaster).
     * @param {string} [filters.sentiment] - Required sentiment (negative, positive, neutral).
     * @param {string} [filters.category] - Required category (encounter, complication, etc.).
     * @param {boolean} [filters.hasWatch=true] - Whether watch roster has members.
     * @param {boolean} [filters.skipDecisionTrees=false] - Exclude decision_tree events.
     * @param {string[]} [filters.excludeIds=[]] - Event IDs to exclude.
     * @param {string[]} [filters.disasterHistory=[]] - Previously picked disaster IDs.
     * @param {string[]} [filters.eventHistory=[]] - Previously picked standard event IDs.
     * @returns {Object|null}
     */
    _pickFromPool(terrainTag, filters = {}) {
        const {
            tier, sentiment, category,
            hasWatch = true,
            skipDecisionTrees = false,
            excludeIds = [],
            disasterHistory = [],
            eventHistory = []
        } = filters;

        // Build base candidate pool
        const candidates = [];
        for (const event of this.events.values()) {
            if (!event.terrainTags?.includes(terrainTag)) continue;
            if (tier && event.tier !== tier) continue;
            if (sentiment && event.sentiment !== sentiment) continue;
            if (category && event.category !== category) continue;
            if (excludeIds.includes(event.id)) continue;
            if (event.watchTarget === "watch" && !hasWatch) continue;
            if (skipDecisionTrees && event.mechanical?.type === "decision_tree") continue;
            candidates.push(event);
        }

        if (candidates.length === 0) return null;

        // Apply recency filter based on tier
        let filtered = candidates;

        if (tier === "disaster" && disasterHistory.length > 0) {
            // Disaster recency: exclude all IDs in history (capped at 20)
            const history = disasterHistory.slice(-20);
            const historySet = new Set(history);
            filtered = candidates.filter(e => !historySet.has(e.id));
            // Full-cycle reset: if every candidate was seen, allow all
            if (filtered.length === 0) filtered = candidates;
        } else if (tier !== "disaster" && eventHistory.length > 0) {
            // Standard event recency: exclude IDs in last 4 entries
            const recentWindow = eventHistory.slice(-4);
            const recentSet = new Set(recentWindow);
            filtered = candidates.filter(e => !recentSet.has(e.id));
            // Full-cycle reset: if every candidate was in the window, allow all
            if (filtered.length === 0) filtered = candidates;
        }

        return this._weightedRandom(filtered);
    }

    /**
     * Selects a random event weighted by each event's weight field.
     * @param {Object[]} candidates - Array of event objects.
     * @returns {Object} Selected event.
     */
    _weightedRandom(candidates) {
        const totalWeight = candidates.reduce((sum, e) => sum + (e.weight ?? 1), 0);
        let roll = Math.random() * totalWeight;
        for (const event of candidates) {
            roll -= (event.weight ?? 1);
            if (roll <= 0) return event;
        }
        return candidates[candidates.length - 1];
    }

    /**
     * Builds a standard event result object.
     * @param {Object} event
     * @param {Object[]} watchRoster
     * @param {Object} options
     * @returns {Object}
     */
    _buildResult(event, watchRoster, options = {}) {
        const targets = this._resolveTargets(event, watchRoster);
        const adapter = globalThis.game?.ionrift?.respite?.adapter ?? null;
        let mechanical = event.mechanical ? structuredClone(event.mechanical) : event.mechanical;
        if (isPf2eSystem(adapter) && mechanical?.type === "skill_check" && mechanical.dc != null && mechanical.authoredDc == null) {
            const targetActors = targets
                .map(id => globalThis.game?.actors?.get?.(id))
                .filter(Boolean);
            const levelSources = targetActors.length > 0 ? targetActors : getPartyActors();
            mechanical.authoredDc = mechanical.dc;
            mechanical.dc = resolvePf2eEventDC(mechanical.dc, levelSources, adapter);
        }
        return {
            id: event.id,
            name: event.name,
            category: event.category,
            description: event.description,
            gmPrompt: event.gmPrompt ?? null,
            checkContext: event.checkContext ?? null,
            gmGuidance: event.gmGuidance ?? null,
            mechanical,
            isDecisionTree: mechanical?.type === "decision_tree",
            targets,
            rollTotal: options.rollTotal ?? null,
            result: options.result ?? "triggered",
            narrative: (options.narrativePrefix ?? "") + event.description,
            items: mechanical?.onSuccess?.items ?? [],
            effects: mechanical?.onFailure?.effects ?? []
        };
    }

    /**
     * Builds a triggered-event result from a catalog event (manual pool pick).
     * @param {Object} event
     * @param {Object[]} watchRoster
     * @param {Object} [options]
     * @returns {Object}
     */
    buildManualResult(event, watchRoster, options = {}) {
        return this._buildResult(event, watchRoster, options);
    }

    /**
     * Determines which characters are targeted by an event.
     * @param {Object} event
     * @param {Object[]} watchRoster
     * @returns {string[]} Array of character IDs.
     */
    _resolveTargets(event, watchRoster) {
        if (event.mechanical?.targets === "watch") {
            return watchRoster.map(w => w.characterId);
        }
        if (event.mechanical?.targets === "all") {
            return getPartyActors().map(a => a.id);
        }
        // Default: target watchers if present, otherwise random party member
        if (watchRoster.length > 0) {
            return watchRoster.map(w => w.characterId);
        }
        const partyActors = getPartyActors();
        if (partyActors.length === 0) return [];
        const randomIndex = Math.floor(Math.random() * partyActors.length);
        return [partyActors[randomIndex].id];
    }
}
