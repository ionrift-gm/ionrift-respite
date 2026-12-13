/**
 * DecisionTreeResolver
 * Handles interactive decision tree events during the Events phase.
 *
 * Decision trees present the GM with a prompt and 2+ options.
 * Each option has a group DC check. Success/failure leads to
 * narrative + effects, or branches into a deeper sub-tree.
 *
 * Max depth: 2 (primary choice + secondary choice on failure).
 *
 * This resolver does NOT roll dice. It produces structured states
 * that the UI renders, and the roll results come in from players
 * (or GM fallback) via the socket system.
 */

import { pickBestSkill, getSkillMod } from "../../ui/rollRequest/RollRequestManager.js";
import { MODULE_ID } from "../../../data/moduleId.js";
import { isPf2eSystem, evaluatePf2eSaveDegree } from "../../camp/gear/Pf2eComfortRules.js";
import {
    resolvePf2eEventDC,
    evaluatePf2eGroupOutcome,
    resolveSkillDisplayName,
    getNatD20FromRoll
} from "./Pf2eEventRules.js";
import { getPartyActors } from "../../party/partyActors.js";

function cloneAndScaleTreeOptions(options, pf2e, levelSources, adapter) {
    if (!Array.isArray(options)) return [];
    return options.map(opt => {
        const cloned = structuredClone(opt);
        if (pf2e && cloned.check && cloned.check.dc != null && cloned.check.authoredDc == null) {
            cloned.check.authoredDc = cloned.check.dc;
            cloned.check.dc = resolvePf2eEventDC(cloned.check.dc, levelSources, adapter);
        }
        if (cloned.onFailure?.options) {
            cloned.onFailure.options = cloneAndScaleTreeOptions(cloned.onFailure.options, pf2e, levelSources, adapter);
        }
        return cloned;
    });
}

export class DecisionTreeResolver {

    /**
     * Evaluates whether an event is a decision tree type.
     * @param {Object} event - Event from the event data.
     * @returns {boolean}
     */
    static isDecisionTree(event) {
        return event.mechanical?.type === "decision_tree";
    }

    /**
     * Picks read-aloud copy and whether the decision question is a separate line.
     * Depth 0: gmPrompt (scene) first; prompt follows when it differs from the scene.
     * Deeper branches: the branch prompt is the read-aloud.
     * @param {{ gmPrompt?: string, description?: string }} eventFields
     * @param {{ prompt?: string, description?: string }} treeFields
     * @param {number} [depth]
     * @returns {{ readAloud: string, showDecisionPrompt: boolean }}
     */
    static computeNarrationFields(eventFields, treeFields, depth = 0) {
        const prompt = (treeFields.prompt ?? "").trim();
        const gmPrompt = (eventFields.gmPrompt ?? "").trim();
        const description = (eventFields.description ?? treeFields.description ?? "").trim();

        if (depth > 0) {
            const readAloud = description || prompt || "";
            const showDecisionPrompt = !!(description && prompt && description !== prompt);
            return { readAloud, showDecisionPrompt };
        }

        const readAloud = gmPrompt || prompt || description || "";
        const showDecisionPrompt = !!(gmPrompt && prompt && gmPrompt !== prompt);
        return { readAloud, showDecisionPrompt };
    }

    /**
     * Creates the initial tree state for a decision tree event.
     * This is the starting point that the GM UI will render.
     * @param {Object} event - The full event object.
     * @param {string[]} targetIds - Character IDs involved.
     * @returns {Object} Tree state object.
     */
    static createTreeState(event, targetIds) {
        const tree = event.mechanical;
        const adapter = globalThis.game?.ionrift?.respite?.adapter ?? null;
        const pf2e = isPf2eSystem(adapter);
        let levelSources = [];
        if (pf2e) {
            const targetActors = (targetIds ?? [])
                .map(id => globalThis.game?.actors?.get?.(id))
                .filter(Boolean);
            levelSources = targetActors.length > 0
                ? targetActors
                : (typeof globalThis.game?.actors?.filter === "function" ? getPartyActors() : []);
        }
        const scaledOptions = cloneAndScaleTreeOptions(tree.options, pf2e, levelSources, adapter);
        const narration = DecisionTreeResolver.computeNarrationFields(event, tree, 0);
        return {
            eventId: event.id,
            eventName: event.name,
            description: event.description ?? "",
            gmPrompt: event.gmPrompt ?? "",
            checkContext: event.checkContext ?? null,
            prompt: tree.prompt,
            readAloud: narration.readAloud,
            showDecisionPrompt: narration.showDecisionPrompt,
            options: scaledOptions,
            stallPenalty: tree.stallPenalty ? structuredClone(tree.stallPenalty) : null,
            hasStallPenalty: !!tree.stallPenalty,
            stalled: false,
            gmGuidance: event.gmGuidance ?? "",
            targetIds,
            depth: 0,
            maxDepth: tree.maxDepth ?? 2,
            history: [],
            lastStepOutcome: null,
            stallConsequence: null,
            stallConsequenceTags: [],
            resolved: false,
            finalEffects: [],
            finalNarrative: "",
            // Roll tracking (new)
            treeDcAdj: 0,
            awaitingRolls: false,
            pendingChoice: null,
            pendingRolls: [],
            resolvedRolls: []
        };
    }

    /**
     * Extracts the immediate per-roll consequence beat and toll tags from a
     * decision tree branch outcome (onSuccess or onFailure).
     * Uses authored `consequence` and `consequenceTags` when present, with
     * automatic fallback for legacy decision trees.
     *
     * @param {Object} outcomeNode - The onSuccess or onFailure branch object.
     * @param {boolean} isSuccess - Whether the group check passed.
     * @returns {{ narrative: string, consequence: string, consequenceTags: string[] }}
     */
    static extractStepConsequence(outcomeNode, isSuccess) {
        if (!outcomeNode) {
            return { narrative: "", consequence: "", consequenceTags: [] };
        }
        const narrative = (outcomeNode.narrative ?? "").trim();
        const consequence = (outcomeNode.consequence ?? narrative ?? "").trim();

        let consequenceTags = Array.isArray(outcomeNode.consequenceTags)
            ? outcomeNode.consequenceTags.filter(Boolean)
            : [];

        if (!consequenceTags.length) {
            const derived = new Set();
            for (const eff of outcomeNode.effects ?? []) {
                const t = eff?.type;
                if (t === "supply_loss" || t === "consume_resource") derived.add("Supplies Lost");
                else if (t === "item_at_risk") derived.add("Gear at Risk");
                else if (t === "consume_gold") derived.add("Coin Lost");
                else if (t === "damage" || t === "apply_injury") derived.add("Injury");
                else if (t === "condition" || t === "apply_condition") {
                    const cond = (eff.condition ?? "").toLowerCase();
                    const pf2e = isPf2eSystem();
                    if (cond === "exhaustion") derived.add(pf2e ? "Fatigued" : "Exhaustion");
                    else if (cond === "poisoned") derived.add(pf2e ? "Sickened" : "Poisoned");
                    else derived.add("Condition");
                } else if (t === "reduce_recovery" || t === "prevent_long_rest") {
                    derived.add("Rest Disrupted");
                }
            }
            if (!derived.size) {
                if (!isSuccess && Array.isArray(outcomeNode.options) && outcomeNode.options.length > 0) {
                    derived.add("Situation Worsens");
                    derived.add("Supplies at Risk");
                } else if (isSuccess) {
                    derived.add("No Losses");
                }
            }
            consequenceTags = Array.from(derived);
        }

        return { narrative, consequence, consequenceTags };
    }

    /**
     * Phase 1: Prepares a choice for rolling without resolving it.
     * Returns the check parameters so the caller can request player rolls.
     *
     * @param {Object} treeState - Current tree state.
     * @param {string} choiceId - The option.id the GM selected.
     * @returns {{ option: Object, check: Object, targetIds: string[], skills: string[] } | null}
     */
    static prepareChoice(treeState, choiceId) {
        const option = treeState.options.find(o => o.id === choiceId);
        if (!option) {
            console.warn(`${MODULE_ID} | Decision tree: option "${choiceId}" not found.`);
            return null;
        }

        const check = option.check ?? {};
        const skills = check.skills ?? [];

        return {
            option,
            check,
            targetIds: treeState.targetIds,
            skills,
            dc: check.dc ?? 12,
            choiceId,
            choiceLabel: option.label
        };
    }

    /**
     * Phase 2: Resolves a choice using collected roll results.
     * Called after all player rolls are in (or GM used "Roll for them").
     *
     * @param {Object} treeState - Current tree state.
     * @param {string} choiceId - The option.id that was chosen.
     * @param {{ success: boolean, rolls: Object[], passCount: number, failCount: number, groupAverage: number }} checkResult
     * @returns {Object} Updated tree state.
     */
    static resolveWithResults(treeState, choiceId, checkResult) {
        const option = treeState.options.find(o => o.id === choiceId);
        if (!option) return treeState;

        // Clear roll tracking
        const state = {
            ...treeState,
            awaitingRolls: false,
            pendingChoice: null,
            pendingRolls: [],
            resolvedRolls: checkResult.rolls ?? []
        };

        const outcomeNode = checkResult.success ? option.onSuccess : option.onFailure;
        const stepBeat = this.extractStepConsequence(outcomeNode, !!checkResult.success);

        // Record in history with per-roll consequence beat
        const historyEntry = {
            depth: treeState.depth,
            choiceId: option.id,
            choiceLabel: option.label,
            check: option.check,
            result: checkResult,
            narrative: stepBeat.narrative,
            consequence: stepBeat.consequence,
            consequenceTags: stepBeat.consequenceTags
        };
        state.history = [...(treeState.history ?? []), historyEntry];
        state.lastStepOutcome = {
            type: "roll",
            depth: treeState.depth,
            choiceId: option.id,
            choiceLabel: option.label,
            success: !!checkResult.success,
            passCount: checkResult.passCount,
            totalRolls: (checkResult.rolls ?? []).length,
            groupAverage: checkResult.groupAverage,
            dc: option.check?.dc ?? treeState.pendingDC ?? 12,
            narrative: stepBeat.narrative,
            consequence: stepBeat.consequence,
            consequenceTags: stepBeat.consequenceTags
        };

        if (checkResult.success) {
            return this._resolveOutcome(state, option.onSuccess);
        } else {
            const failure = option.onFailure;
            if (failure.options && treeState.depth < treeState.maxDepth) {
                const branchNarrative = (failure.narrative ?? "").trim();
                const branchPrompt = (failure.prompt ?? failure.narrative ?? "").trim();
                const hasSeparatePrompt = !!(branchNarrative && branchPrompt && branchNarrative !== branchPrompt);
                const adj = state.treeDcAdj ?? 0;
                const nextOptions = adj !== 0
                    ? failure.options.map(opt => (opt.check
                        ? { ...opt, check: { ...opt.check, dc: Math.max(1, opt.check.dc + adj) } }
                        : opt))
                    : failure.options;
                return {
                    ...state,
                    depth: treeState.depth + 1,
                    treeDcAdj: adj,
                    prompt: branchPrompt,
                    options: nextOptions,
                    description: branchNarrative,
                    readAloud: branchNarrative || branchPrompt || treeState.readAloud,
                    showDecisionPrompt: hasSeparatePrompt
                };
            } else {
                return this._resolveOutcome(state, failure);
            }
        }
    }

    /**
     * Legacy: Resolves a choice with immediate GM rolls.
     * Kept for backwards compatibility with Force Pass/Fail overrides.
     *
     * @param {Object} treeState - Current tree state.
     * @param {string} choiceId - The option.id the GM selected.
     * @param {string} [forceOutcome] - "success" or "failure" to skip rolling.
     * @returns {Object} Updated tree state.
     */
    static async resolveChoice(treeState, choiceId, forceOutcome) {
        const option = treeState.options.find(o => o.id === choiceId);
        if (!option) {
            console.warn(`${MODULE_ID} | Decision tree: option "${choiceId}" not found.`);
            return treeState;
        }

        let checkResult;
        if (forceOutcome === "success") {
            checkResult = { success: true, rolls: [], passCount: 0, failCount: 0, groupAverage: 0 };
        } else if (forceOutcome === "failure") {
            checkResult = { success: false, rolls: [], passCount: 0, failCount: 0, groupAverage: 0 };
        } else {
            // Legacy: auto-roll (used only as fallback, not the normal flow)
            checkResult = await this._rollGroupCheck(option.check, treeState.targetIds);
        }

        return this.resolveWithResults(treeState, choiceId, checkResult);
    }

    /**
     * Finalizes the tree with an outcome.
     * @param {Object} treeState
     * @param {Object} outcome - { narrative, effects }
     * @returns {Object} Resolved tree state.
     */
    static _resolveOutcome(treeState, outcome) {
        return {
            ...treeState,
            resolved: true,
            finalNarrative: outcome.narrative,
            finalEffects: outcome.effects ?? []
        };
    }

    /**
     * Computes the group check result from collected rolls.
     * Average rule: group succeeds if average roll >= DC.
     *
     * @param {Object[]} rolls - Array of { actorId, total, passed, ... }
     * @param {number} dc - Difficulty class.
     * @returns {{ success: boolean, rolls: Object[], passCount: number, failCount: number, groupAverage: number }}
     */
    static computeGroupResult(rolls, dc) {
        if (isPf2eSystem()) {
            const pf2eOutcome = evaluatePf2eGroupOutcome(rolls, dc);
            return {
                success: pf2eOutcome.success,
                rolls,
                passCount: pf2eOutcome.passCount,
                failCount: pf2eOutcome.failCount,
                groupAverage: pf2eOutcome.groupAverage,
                points: pf2eOutcome.points,
                threshold: pf2eOutcome.threshold
            };
        }
        let passCount = 0;
        let failCount = 0;
        for (const r of rolls) {
            if (r.passed) passCount++;
            else failCount++;
        }
        const avg = rolls.length > 0
            ? rolls.reduce((sum, r) => sum + r.total, 0) / rolls.length
            : 0;
        const success = Math.round(avg) >= dc;
        return { success, rolls, passCount, failCount, groupAverage: Math.round(avg) };
    }

    /**
     * Legacy: Rolls a group DC check for all targets.
     * Kept as internal fallback. Normal flow uses player-driven rolls.
     * @private
     */
    static async _rollGroupCheck(check, targetIds) {
        if (!check || !targetIds.length) {
            return { success: true, rolls: [], passCount: 0, failCount: 0 };
        }

        const adapter = globalThis.game?.ionrift?.respite?.adapter ?? null;
        const pf2e = isPf2eSystem(adapter);
        const targetActors = targetIds
            .map(id => globalThis.game?.actors?.get?.(id))
            .filter(Boolean);
        const dc = (pf2e && check.authoredDc == null)
            ? resolvePf2eEventDC(check.dc ?? 12, targetActors, adapter)
            : (check.dc ?? 12);
        const skills = check.skills ?? [];
        const rolls = [];
        let passCount = 0;
        let failCount = 0;

        for (const actorId of targetIds) {
            const actor = game.actors.get(actorId);
            if (!actor) continue;

            const skill = pickBestSkill(actor, skills);
            const mod = getSkillMod(actor, skill);
            const rollExpr = mod >= 0 ? `1d20 + ${mod}` : `1d20 - ${Math.abs(mod)}`;
            const roll = await new Roll(rollExpr).evaluate();
            const natD20 = getNatD20FromRoll(roll);
            const passed = pf2e
                ? ["success", "critSuccess"].includes(evaluatePf2eSaveDegree(natD20, roll.total, dc))
                : (roll.total >= dc);

            if (passed) passCount++;
            else failCount++;

            rolls.push({
                actorId, actorName: actor.name, skill, mod,
                total: roll.total, natD20, dc, passed
            });

            const outcome = passed
                ? game.i18n.localize("ionrift-respite.decisionTree.outcomeSuccess")
                : game.i18n.localize("ionrift-respite.decisionTree.outcomeFailure");
            const skillLabel = pf2e
                ? resolveSkillDisplayName(skill, null, adapter)
                : skill.toUpperCase();
            await roll.toMessage({
                speaker: ChatMessage.getSpeaker({ actor }),
                flavor: game.i18n.format("ionrift-respite.decisionTree.checkFlavor", {
                    skill: skillLabel,
                    dc,
                    outcome
                })
            });
        }

        return this.computeGroupResult(rolls, dc);
    }
}
