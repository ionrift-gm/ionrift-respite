import { RestFlowEngine, readTerrainBaseDc } from "../../../../services/rest/flow/RestFlowEngine.js";
import { TerrainRegistry } from "../../../../services/events/resolve/TerrainRegistry.js";
import { ResourceSink } from "../../../../services/rest/recovery/ResourceSink.js";
import { ConditionAdvisory } from "../../../../services/rest/recovery/ConditionAdvisory.js";
import { MealPhaseHandler } from "../../../../services/meal/phase/MealPhaseHandler.js";
import { clearDeprivationExhaustionFloors } from "../../../../services/meal/phase/MealExhaustionGuard.js";
import { CampfireTokenLinker } from "../../../../services/camp/fire/CampfireTokenLinker.js";
import {
    deactivateStationLayer,
    isStationLayerActive,
    refreshStationEmptyNoticeFade,
    refreshStationPortraitsFromChoices
} from "../../../../services/camp/props/StationInteractionLayer.js";
import { closeOpenStationDialog } from "../../../camp/StationActivityDialog.js";
import { DowntimeLedgerApp } from "../../../downtime/DowntimeLedgerApp.js";
import { CampGearScanner } from "../../../../services/camp/gear/CampGearScanner.js";
import { getEquippedRestArmor } from "../../../../services/camp/gear/RestArmorHelper.js";
import { isPf2eSystem, evaluatePf2eSaveDegree } from "../../../../services/camp/gear/Pf2eComfortRules.js";
import { resolvePf2eEventDC, resolveSkillDisplayName } from "../../../../services/events/resolve/Pf2eEventRules.js";
import { emitRestSessionStarted } from "../../../../services/rest/session/RestSessionSync.js";
import { WEATHER_TABLE, SKILL_NAMES, COMFORT_RANK, RANK_TO_KEY } from "../../../../data/RestConstants.js";
import {
    executePlayerRoll,
    pickBestSkill
} from "../../../../services/ui/rollRequest/RollRequestManager.js";
import { buildRollTargetLabel } from "../../../../services/ui/rollRequest/RollRequestView.js";
import { isTrailerFilmingMode as _isTrailerFilmingMode } from "../layout/RestWindowLayout.js";
import {
    setActiveRestData,
    registerActiveRestApp
} from "../../../../module.js";
import {
    emitRestStarted,
    emitPhaseChanged,
    emitSubmissionUpdate,
    emitCopySpellProposal,
    emitActivityChoice,
    emitEventRollRequest,
    emitTreeRollResult
} from "../../../../services/socket/SocketController.js";
import { getPartyActors } from "../../../../services/party/partyActors.js";
import { ItemClassifier } from "../../../../services/party/ItemClassifier.js";
import { MODULE_ID } from "../../../../data/moduleId.js";

export class RestFlowActions {
    constructor(app) {
        this._app = app;
    }

    async evaluateLockCount(countSpec, poolSize) {
        if (poolSize === 0) return 0;
        if (countSpec == null) return Math.min(1, poolSize);
        if (typeof countSpec === "number") return Math.max(0, Math.min(Math.floor(countSpec), poolSize));
        const s = String(countSpec).trim();
        if (/^\d+$/.test(s)) return Math.max(0, Math.min(parseInt(s, 10), poolSize));
        try {
            const roll = await new Roll(s).evaluate();
            return Math.max(0, Math.min(Math.floor(roll.total), poolSize));
        } catch (e) {
            return Math.min(1, poolSize);
        }
    }

    pickRandomN(pool, n) {
        if (n <= 0 || pool.length === 0) return [];
        if (n >= pool.length) return [...pool];
        const shuffled = [...pool];
        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        return shuffled.slice(0, n);
    }

    async onBeginRest(_event, _target) {
        const app = this._app;

        const form = app.element.querySelector("form");
        const formData = Object.fromEntries(new FormData(form));

        const restType = formData.restType ?? "long";
        const isGritty = (app._restVariant ?? "normal") === "gritty";

        if (restType === "short") {
            await app._launchShortRestFromSetup();
            return;
        }

        if (isGritty && restType === "long") {
            deactivateStationLayer();
            const terrainTag = formData.terrain ?? app._selectedTerrain ?? "forest";
            game.settings.set(MODULE_ID, "lastTerrain", terrainTag);
            const isSafeHaven = !!(formData.safeRestSpot || app._effectiveSafeRestSpot?.() || terrainTag === "tavern");
            const haven = isSafeHaven ? "civilized" : "wilderness";
            await app._loadTerrainEvents(terrainTag);
            const dangerDC = readTerrainBaseDc(app._eventResolver, terrainTag);

            const weather = formData.weather ?? app._selectedWeather ?? app._resolveSetupWeather?.(terrainTag) ?? "clear";
            const activeShelters = Object.entries(app._shelterOverrides ?? {})
                .filter(([, v]) => v)
                .map(([id]) => id);

            if (activeShelters.length === 0 && !isSafeHaven) {
                const party = getPartyActors();
                const hasTent = party.some(a => CampGearScanner.scanActor(a).hasTent);
                if (hasTent) activeShelters.push("tent");
            }

            const fireLevel = (formData.fireLevel && formData.fireLevel !== "unlit")
                ? formData.fireLevel
                : (app._fireLevel && app._fireLevel !== "unlit" ? app._fireLevel : null);

            const campScanData = CampGearScanner.scan(
                TerrainRegistry.get(terrainTag)?.comfort ?? "rough",
                fireLevel ?? "campfire",
                activeShelters.find(s => ["tiny_hut", "magnificent_mansion"].includes(s)) ?? null,
                TerrainRegistry.get(terrainTag)?.comfortReason ?? "",
                TerrainRegistry.get(terrainTag)?.label ?? terrainTag,
                0,
                isSafeHaven
            );
            const campComfort = isSafeHaven ? "safe" : (campScanData?.campComfort ?? "rough");

            await app.close({});
            game.settings.set(MODULE_ID, "activeRest", {}).catch(() => {});
            new DowntimeLedgerApp({
                terrainTag,
                haven,
                dangerDC,
                weather,
                campComfort,
                activeShelters,
                campScanData,
                fireLevel
            }).render({ force: true });
            emitRestSessionStarted("downtime", {
                terrainTag,
                haven,
                dangerDC,
                weather,
                campComfort,
                activeShelters,
                campScanData,
                fireLevel
            });
            return;
        }

        // A normal rest is one night. A week of travel is the gritty ledger.
        app._daysSinceLastRest = 1;

        const terrainTag = formData.terrain ?? app._selectedTerrain ?? "forest";
        app._selectedTerrain = terrainTag;
        game.settings.set(MODULE_ID, "lastTerrain", terrainTag);
        await app._loadTerrainEvents(terrainTag);

        const activeShelters = Object.entries(app._shelterOverrides ?? {})
            .filter(([, v]) => v)
            .map(([id]) => id);
        let shelterComfortFloor = null;
        let shelterEncounterMod = 0;
        const SHELTER_EFFECTS = {
            tent: { comfortFloor: null, encounterMod: 2 },
            tiny_hut: { comfortFloor: "sheltered", encounterMod: 5 },
            rope_trick: { comfortFloor: null, encounterMod: 5 },
            magnificent_mansion: { comfortFloor: "safe", encounterMod: 99 }
        };
        const comfortRank = COMFORT_RANK;
        for (const id of activeShelters) {
            const effect = SHELTER_EFFECTS[id];
            if (!effect) continue;
            shelterEncounterMod = Math.max(shelterEncounterMod, effect.encounterMod);
            if (effect.comfortFloor && (COMFORT_RANK[effect.comfortFloor] ?? 0) > (COMFORT_RANK[shelterComfortFloor] ?? -1)) {
                shelterComfortFloor = effect.comfortFloor;
            }
        }

        const terrainDefaults = TerrainRegistry.getDefaults(terrainTag);

        let effectiveComfort = app._selectedComfort ?? formData.comfort ?? terrainDefaults.comfort ?? "sheltered";
        if (shelterComfortFloor && (COMFORT_RANK[shelterComfortFloor] ?? 0) > (COMFORT_RANK[effectiveComfort] ?? 0)) {
            effectiveComfort = shelterComfortFloor;
        }

        app._selectedWeather = app._resolveSetupWeather(terrainTag, formData.weather);
        game.settings.set(MODULE_ID, "lastWeather", app._selectedWeather);
        const weather = app._selectedWeather;
        const wx = WEATHER_TABLE[weather] ?? WEATHER_TABLE.clear;
        const hasTentActive = activeShelters.includes("tent");
        const hasHutActive = activeShelters.some(s => ["tiny_hut", "magnificent_mansion"].includes(s));

        let weatherPenalty = wx.comfortPenalty;
        let weatherCancelled = false;
        if (hasHutActive) {
            weatherPenalty = 0;
            weatherCancelled = true;
        } else if (hasTentActive) {
            if (wx.tentCancels) {
                weatherPenalty = 0;
                weatherCancelled = true;
            } else if (wx.tentReduces) {
                weatherPenalty = Math.max(0, weatherPenalty - 1);
            }
        }

        if (weatherPenalty > 0) {
            let rank = COMFORT_RANK[effectiveComfort] ?? 2;
            rank = Math.max(0, rank - weatherPenalty);
            effectiveComfort = RANK_TO_KEY[rank];
        }

        const weatherEncounterMod = weatherCancelled ? 0 : (wx.encounterDC ?? 0);

        const safeRestSpot = !!(formData.safeRestSpot === "on" || formData.safeRestSpot === true || formData.safeRestSpot === "1")
            || terrainTag === "tavern";
        try {
            await game.settings.set(MODULE_ID, "safeRestSpot", safeRestSpot);
        } catch (e) {

            console.warn(`${MODULE_ID} | Could not persist safeRestSpot`, e);
        }

        app._applyTavernTotmOverrideForRestStart(terrainTag);

        app._engine = new RestFlowEngine({
            restType: formData.restType ?? "long",
            terrainTag,
            comfort: effectiveComfort,
            safeRestSpot
        });
        app._engine.shelterEncounterMod = shelterEncounterMod;
        app._engine._encounterBreakdown = {
            shelter: shelterEncounterMod,
            weather: weatherEncounterMod,
            weatherName: weather
        };
        app._engine.gmEncounterAdj = app._engine.gmEncounterAdj ?? 0;
        app._engine.activeShelters = activeShelters;
        app._engine.weather = weather;
        const terrainTable = app._eventResolver?.tables?.get(terrainTag);
        app._engine._baseDC = terrainTable?.noEventThreshold ?? 15;
        app._engine.setup();

        if (safeRestSpot || activeShelters.includes("magnificent_mansion")) {
            if (safeRestSpot) {
                app._engine.comfort = "safe";
                app._engine.shelterEncounterMod = 0;
                app._engine._encounterBreakdown = {
                    shelter: 0,
                    weather: 0,
                    defenses: 0,
                    travelMishap: 0,
                    weatherName: weather
                };
                app._engine.gmEncounterAdj = 0;
            }
            app._engine.fireRollModifier = 0;
            app._engine.fireLevel = "campfire";
            app._fireLevel = "campfire";
        }

        const restPayload = {
            restId: `rest_${Date.now()}`,
            terrainTag: app._engine.terrainTag,
            comfort: app._engine.comfort,
            restType: app._engine.restType,
            safeRestSpot: app._engine.safeRestSpot,
            tavernTotmOverride: !!app._tavernTotmOverride,
            activities: app._activities ?? [],
            recipes: Object.fromEntries(app._craftingEngine.recipes)
        };

        app._restId = restPayload.restId;

        // Unified Rest Cockpit: Rest begins directly at Activity / Planning phase with Hearth ceremony embedded
        app._phase = "activity";
        app._campStep2Entered = true;
        app._campToActivityDone = true;
        app._applyLoseActivityTravelLocks();
        app._applyAutoOtherWhenSoleActivity();

        restPayload.phase = app._phase;

        setActiveRestData(restPayload);
        if (app._isGM) registerActiveRestApp(app);

        emitRestStarted(restPayload);

        app._restLedger.clear();
        app._restLedger.add({
            phase: "setup", category: "terrain", icon: "fas fa-mountain",
            summary: `Terrain: ${app._terrainLabel ?? terrainTag}`
        });
        app._restLedger.add({
            phase: "setup", category: "weather", icon: "fas fa-cloud-sun",
            summary: `Weather: ${weather}`,
            detail: [
                weatherPenalty > 0 ? `Comfort penalty: ${weatherPenalty}` : "",
                weatherEncounterMod > 0 ? `Night check +${weatherEncounterMod}` : ""
            ].filter(Boolean).join(". ")
        });
        if (activeShelters.length > 0) {
            app._restLedger.add({
                phase: "setup", category: "shelter", icon: "fas fa-campground",
                summary: `Shelter: ${activeShelters.join(", ")}`,
                detail: shelterEncounterMod > 0 ? `Night check -${shelterEncounterMod}` : ""
            });
        }
        app._restLedger.add({
            phase: "setup", category: "comfort", icon: "fas fa-bed",
            summary: `Comfort: ${effectiveComfort}`,
            detail: safeRestSpot ? game.i18n.localize("ionrift-respite.restFlow.safeRestSpotDefault") : ""
        });
        app._refreshLedgerApp();

        ui.notifications.info(game.i18n.localize("ionrift-respite.restFlow.restPhaseStartedInfo"));

        // Campfire token: ensure hidden at rest start (fire not lit yet).
        // Trailer filming keeps a pre-placed canvas token; hiding it here made the pit vanish on resume.
        if (!_isTrailerFilmingMode() || !CampfireTokenLinker.hasCampfireToken()) {
            CampfireTokenLinker.setLightState(false);
        }
        app._eventsRolled = false;
        app._triggeredEvents = [];
        app._earlyResults = new Map();
        app._disasterChoice = null;
        app._activeTreeState = null;
        app._clearDetectMagicScanSession();

        // between sessions but expires when a new long rest begins.
        await MealPhaseHandler.cleanupWellFedEffects(getPartyActors());
        // Mirror Well Fed timing for rest-event conditions: anything tagged
        // "until next rest" clears at the start of the next rest. This is the
        // DAE-independent reaper; DAE special durations are a redundant backup.
        await ConditionAdvisory.cleanupRestConditions(getPartyActors());
        await clearDeprivationExhaustionFloors(getPartyActors());
        await app._saveRestState();

        if (!app._isTotM) {
            app._activateCanvasStationLayer();
        }

        emitPhaseChanged(app._phase, {
            campStatus: app._campStatus,
            fireLevel: app._fireLevel ?? "unlit",
            fireLitBy: app._fireLitBy ?? null,
            coldCampDecided: app._coldCampDecided ?? false,
            makeCampStagedWood: []
        });

        app.render({ force: true });
    }

    async onSubmitActivities(_event, _target) {
        const app = this._app;

        if ((app._fireLevel ?? "unlit") === "unlit" && !app._coldCampDecided && !app._engine?.safeRestSpot) {
            const proceedWithCold = await game.ionrift?.library?.confirm({
                title: game.i18n.localize("ionrift-respite.restFlow.noFireTitle"),
                content: game.i18n.localize("ionrift-respite.restFlow.coldCampComfortContent"),
                yesLabel: game.i18n.localize("ionrift-respite.restFlow.coldCampBtn"),
                noLabel: game.i18n.localize("ionrift-respite.restFlow.lightFireBtn"),
                yesIcon: "fas fa-moon",
                noIcon: "fas fa-arrow-left",
                defaultYes: false
            });
            if (!proceedWithCold) return;
            await app._campCeremony.decideColdCamp();
        }

        await closeOpenStationDialog();
        app._tearDownStationLayerCanvas();
        if (app._phase === "activity") {
            void app._detectMagic?.cleanupCastArtifactsOnPhaseExit(getPartyActors());
        }
        for (const [characterId, activityId] of app._characterChoices) {
            const followUpValue = app._gmFollowUps?.get(characterId) ?? app._getFollowUpForCharacter(characterId);
            app._engine.registerChoice(characterId, activityId, { followUpValue });
            const actor = game.actors.get(characterId);
            if (actor) {
                try {
                    const pen = actor.getFlag(MODULE_ID, "travelMishapPenalty");
                    if (pen === "lose_activity") {
                        await actor.unsetFlag(MODULE_ID, "travelMishapPenalty");
                    } else if (pen === "activity_disadvantage" && activityId === "act_other") {
                        await actor.unsetFlag(MODULE_ID, "travelMishapPenalty");
                    }
                } catch { /* noop */ }
            }
        }

        for (const [characterId, activityId] of app._characterChoices) {
            const actor = game.actors.get(characterId);
            const act = app._activities?.find(a => a.id === activityId);
            app._restLedger.add({
                phase: "activity", category: "activity",
                icon: "fas fa-hammer",
                actor: characterId,
                actorName: actor?.name ?? characterId,
                summary: act?.name ?? activityId
            });
        }
        app._refreshLedgerApp();

        const isGrittyShort = app._engine.restType === "short"
            && (app._restVariant ?? "normal") === "gritty";
        if (app._engine.restType === "short" && !isGrittyShort) {
            app._triggeredEvents = [];
            app._eventsRolled = true;
            await app._resolve.onResolveEvents(null, null);
            return;
        }

        const trackFood = game.settings.get(MODULE_ID, "trackFood");
        const terrainTag = app._engine?.terrainTag ?? "forest";
        const terrainMealRules = TerrainRegistry.getDefaults(terrainTag)?.mealRules ?? {};
        const hasMealRules = terrainMealRules.waterPerDay > 0 || terrainMealRules.foodPerDay > 0;
        const partyActors = getPartyActors();
        const partyNeedsSustenance = partyActors.length === 0
            || partyActors.some(a => ItemClassifier.participatesInSustenance(a));

        if (trackFood && hasMealRules && partyNeedsSustenance) {
            // Sustenance is already assigned in this panel. Consume it and enter night.
            app._mealChoices = app._mealChoices ?? new Map();
            app._daysSinceLastRest = app._daysSinceLastRest ?? 1;
            await app._autoProcessRations();
            await app._applyBeddingDown();
            // Meal and drink buffs pause here when someone has one.
            await app._mealBuffs.continueAfterMeals();
            return;
        }

        await app._applyBeddingDown();
        // Reflection phase skipped (v2.1); advance straight to events.
        await app._advanceToEvents();
    }

    onActivityDetailConfirm(event, target) {
        const app = this._app;

        const characterId = app._selectedCharacterId;
        const activityId = app._activityDetailId;
        if (!characterId || !activityId) return;

        // Armor sleep penalty confirmation (gated by Xanathar's setting; skipped at a safe rest spot)
        if (!app._armorConfirmed && !app._effectiveSafeRestSpot()) {
            try {
                const armorRuleEnabled = game.settings.get(MODULE_ID, "armorDoffRule");
                if (armorRuleEnabled) {
                    const actor = game.actors.get(characterId);
                    const equippedArmor = getEquippedRestArmor(actor);
                    const activity = app._activities?.find(a => a.id === activityId);
                    if (equippedArmor && !activity?.armorSleepWaiver) {
                        const armorType = equippedArmor.weight ?? "heavy";
                        const pf2e = isPf2eSystem();
                        const overlay = document.createElement("div");
                        overlay.classList.add("ionrift-armor-modal-overlay");
                        overlay.innerHTML = `
                            <div class="ionrift-armor-modal">
                                <h3><i class="fas fa-shield-alt"></i> ${game.i18n.localize("ionrift-respite.restFlow.sleepingInArmorTitle")}</h3>
                                <p>${game.i18n.format("ionrift-respite.restFlow.wearingArmorPrompt", { name: actor.name, armor: equippedArmor.name, armorType })}</p>
                                <p>${game.i18n.localize(pf2e ? "ionrift-respite.restFlow.armorPenaltyDescPf2e" : "ionrift-respite.restFlow.armorPenaltyDesc")}</p>
                                <p>${game.i18n.localize("ionrift-respite.restFlow.confirmOrDoffPrompt")}</p>
                                <div class="ionrift-armor-modal-buttons">
                                    <button class="btn-armor-confirm"><i class="fas fa-check"></i> ${game.i18n.localize("ionrift-respite.restFlow.confirmBtn")}</button>
                                    <button class="btn-armor-cancel"><i class="fas fa-times"></i> ${game.i18n.localize("ionrift-respite.restFlow.goBackBtn")}</button>
                                </div>
                            </div>`;
                        document.body.appendChild(overlay);
                        overlay.querySelector(".btn-armor-confirm").addEventListener("click", () => {
                            overlay.remove();
                            app._armorConfirmed = true;
                            this.onActivityDetailConfirm(event, target);
                        });
                        overlay.querySelector(".btn-armor-cancel").addEventListener("click", () => {
                            overlay.remove();
                        });
                        return;
                    }
                }
            } catch (e) { /* setting may not exist */ }
        }
        app._armorConfirmed = false;

        if (app._isGM) {
            const actor = game.actors.get(characterId);
            const ownerUser = actor ? game.users.find(u => !u.isGM && actor.testUserPermission(u, "OWNER")) : null;
            const playerAlreadySubmitted = ownerUser && app._playerSubmissions?.has(ownerUser.id);
            if (playerAlreadySubmitted && !app._gmOverrides.has(characterId)) {
                ui.notifications.warn(game.i18n.format("ionrift-respite.restFlow.overridingPlayerChoiceWarn", { name: actor.name }));
            }
            // GM: override + broadcast
            app._gmOverrides.set(characterId, activityId);
            app._characterChoices.set(characterId, activityId);
            app._rebuildCharacterChoices();

            const submissions = {};
            for (const [charId, actId] of app._characterChoices) {
                const act = app._activities?.find(a => a.id === actId);
                submissions[charId] = {
                    activityId: actId,
                    activityName: act?.name ?? actId,
                    source: app._gmOverrides.has(charId) ? "gm" : "player"
                };
            }
            emitSubmissionUpdate(submissions);
        } else {
            // Player: submit + lock
            app._characterChoices.set(characterId, activityId);
            app._lockedCharacters = app._lockedCharacters ?? new Set();
            app._lockedCharacters.add(characterId);

            // Copy Spell: send proposal to GM instead of normal submission
            if (activityId === "act_scribe") {
                const actor = game.actors.get(characterId);
                // Read followUp value from the dropdown in the detail panel
                const followUpEl = app.element?.querySelector(".gm-followup-input");
                const followUpValue = followUpEl?.value ?? "1";
                const spellLevel = parseInt(followUpValue, 10) || 1;
                const cost = spellLevel * 50;
                const dc = 10 + spellLevel;

                emitCopySpellProposal({
                    actorId: characterId,
                    actorName: actor?.name ?? "Unknown",
                    spellLevel,
                    cost,
                    dc,
                    initiatedBy: game.user.name
                });

                // Show pending state
                app._earlyResults = app._earlyResults ?? new Map();
                app._earlyResults.set(characterId, {
                    source: "activity",
                    activityId,
                    result: "pending_approval",
                    narrative: `Level ${spellLevel} spell (${cost}gp, DC ${dc}). Awaiting transaction.`
                });

                if (actor) ui.notifications.info(game.i18n.format("ionrift-respite.restFlow.copySpellSubmittedInfo", { name: actor.name, level: spellLevel }));
            } else {
                const actor = game.actors.get(characterId);
                if (actor) ui.notifications.info(game.i18n.format("ionrift-respite.restFlow.activitySubmittedInfo", { name: actor.name }));
            }

            emitActivityChoice(
                    game.user.id,
                    Object.fromEntries(app._characterChoices),
                    null,
                    null,
                    app._earlyResults?.size ? Object.fromEntries(app._earlyResults) : null
                );
            app._saveRestState();
        }

        app._activityDetailId = null;
        if (app._phase === "activity" && isStationLayerActive()) {
            refreshStationEmptyNoticeFade(this);
            refreshStationPortraitsFromChoices(app._characterChoices, app._stationCanvasIdByCharacter);
            app._refreshStationOverlayMeals();
        }
        app.render();
    
    }

    async onLockEventConsequence(event, target) {
        const app = this._app;

        if (!game.user.isGM) return;
        event.preventDefault?.();

        const eventIndex = parseInt(target.dataset.eventIndex);
        const effectIndex = parseInt(target.dataset.effectIndex);
        const te = app._triggeredEvents?.[eventIndex];
        if (!te || !te.mechanical) return;

        const TIER_MAP = { triumph: "onTriumph", success: "onSuccess", mixed: "onMixed", failure: "onFailure" };
        const tierKey = TIER_MAP[te.resolvedOutcome] ?? "onFailure";
        const block = te.mechanical[tierKey] ?? te.mechanical.onFailure ?? {};
        const effect = block.effects?.[effectIndex];
        if (!effect) return;

        if (effect.type === "damage") {
            // RecoveryHandler._resolveEventScopes, using the live watch roster.
            const party = getPartyActors();
            const allIds = party.map(a => a.id);
            const watchIds = new Set((app._engine?.watchRoster ?? []).map(w => w.characterId));
            const awakeIds = allIds.filter(id => watchIds.has(id));
            const sleepingIds = allIds.filter(id => !watchIds.has(id));
            const poolFor = (pool) => pool === "awake" ? (awakeIds.length ? awakeIds : allIds)
                : pool === "sleeping" ? (sleepingIds.length ? sleepingIds : allIds)
                    : allIds;

            const scope = effect.scope ?? "all";
            let targetIds = [];
            if (scope === "random" || scope === "randomTarget") {
                const spec = effect.randomTarget ?? {};
                const pool = poolFor(spec.pool ?? "all");
                const count = await this.evaluateLockCount(spec.count, pool.length);
                targetIds = this.pickRandomN(pool, count);
            } else if (scope === "failed") {
                targetIds = (te.resolvedRolls ?? [])
                    .filter(r => r && r.passed === false)
                    .map(r => r.characterId)
                    .filter(Boolean);
            } else {
                targetIds = allIds;
            }

            const lockedTargets = [];
            for (const id of targetIds) {
                const actor = game.actors.get(id);
                if (!actor) continue;
                let amount = 0;
                try {
                    const roll = await new Roll(effect.formula ?? effect.roll ?? "0").evaluate();
                    amount = roll.total;
                    await roll.toMessage({
                        speaker: { alias: te.name ?? "Rest Event" },
                        flavor: `<strong>${actor.name}</strong>: ${effect.formula ?? effect.roll ?? "?"} ${effect.damageType ?? ""} damage (applied after the rest)`,
                        whisper: game.users.filter(u => u.isGM).map(u => u.id)
                    });
                } catch (e) {

                    console.warn(`${MODULE_ID} | Failed to roll locked consequence damage:`, e);
                }
                lockedTargets.push({ id, name: actor.name, amount });
            }

            effect._resolvedTargetIds = targetIds;
            effect._lockedDamage = Object.fromEntries(lockedTargets.map(t => [t.id, t.amount]));
            effect._lockedTargets = lockedTargets;
            effect._locked = true;
        } else if (effect.type === "consume_resource") {
            // Roll and freeze the exact loss now so the locked breakdown is what
            // actually lands after the rest (no re-roll at resolution). The
            // abstract "supplies" resource expands into a composite proposal
            // (provisions + gear at risk); concrete keys (rations/water) stay
            // a simple bulk loss.
            const proposal = effect.resource === "supplies"
                ? await ResourceSink.proposeSuppliesLoss(effect, { characters: getPartyActors() })
                : await ResourceSink.proposeConsumeResource(effect, { characters: getPartyActors() });
            effect._lockedLoss = proposal;
            effect._locked = true;

            const parts = [];
            for (const grp of (proposal.provisionGroups ?? [])) {
                const lines = grp.entries
                    .map(e => `${e.actorName} &times;${e.lossQty}`)
                    .join(", ");
                parts.push(`<p><strong>${grp.total}</strong> ${grp.kind} lost: ${lines}</p>`);
            }
            if (proposal.gear?.length) {
                const gearLines = proposal.gear
                    .map(g => `${g.actorName}: ${g.itemName}${g.lossQty > 1 ? ` &times;${g.lossQty}` : ""}`)
                    .join("<br>");
                parts.push(`<p><strong>${game.i18n.localize("ionrift-respite.restFlow.gearLostFromPack")}</strong></p><p>${gearLines}</p>`);
            }
            if (parts.length) {
                await ChatMessage.create({
                    speaker: { alias: te.name ?? "Rest Event" },
                    whisper: game.users.filter(u => u.isGM).map(u => u.id),
                    content: `${parts.join("")}<p><em>${game.i18n.localize("ionrift-respite.restFlow.appliedAfterRest")}</em></p>`
                });
            }
        } else if (effect.type === "item_at_risk") {
            // Roll which specific items go missing now and freeze them to ids, so
            // the same items leave the packs at resolution regardless of inventory
            // churn. Re-invoking re-rolls the selection.
            const proposal = await ResourceSink._resolveItemAtRisk(effect, { characters: getPartyActors() });
            const lockedItems = (proposal.candidates ?? []).map(c => ({
                actorId: c.actor.id,
                actorName: c.actor.name,
                itemId: c.item.id,
                itemName: c.item.name,
                itemImg: c.item.img ?? "icons/svg/mystery-man.svg",
                currentQty: c.currentQty,
                lossQty: c.lossQty
            }));
            effect._lockedItems = lockedItems;
            effect._locked = true;

            if (lockedItems.length) {
                const lines = lockedItems
                    .map(i => `${i.actorName}: ${i.itemName}${i.lossQty > 1 ? ` &times;${i.lossQty}` : ""}`)
                    .join("<br>");
                await ChatMessage.create({
                    speaker: { alias: te.name ?? "Rest Event" },
                    whisper: game.users.filter(u => u.isGM).map(u => u.id),
                    content: `<p><strong>${game.i18n.localize("ionrift-respite.restFlow.takenFromPacksHeader")}</strong></p><p>${lines}</p><p><em>${game.i18n.localize("ionrift-respite.restFlow.appliedAfterRest")}</em></p>`
                });
            } else {
                await ChatMessage.create({
                    speaker: { alias: te.name ?? "Rest Event" },
                    whisper: game.users.filter(u => u.isGM).map(u => u.id),
                    content: `<p><em>${game.i18n.localize("ionrift-respite.restFlow.nothingWorthTaking")}</em></p>`
                });
            }
        } else if (effect.type === "consume_gold") {
            // Roll and freeze the coin taken now so the locked amount is what
            // leaves the purses at resolution. Re-invoking re-rolls it.
            const proposal = await ResourceSink.proposeGoldLoss(effect, { characters: getPartyActors() });
            effect._lockedGold = proposal;
            effect._locked = true;

            if (proposal.totalLoss > 0) {
                const lines = (proposal.breakdown ?? [])
                    .map(b => `${b.actorName}: &minus;${b.lossGp} gp`)
                    .join("<br>");
                await ChatMessage.create({
                    speaker: { alias: te.name ?? "Rest Event" },
                    whisper: game.users.filter(u => u.isGM).map(u => u.id),
                    content: `<p><strong>${game.i18n.format("ionrift-respite.restFlow.coinLiftedHeader", { total: proposal.totalLoss })}</strong></p><p>${lines}</p><p><em>${game.i18n.localize("ionrift-respite.restFlow.appliedAfterRest")}</em></p>`
                });
            } else {
                await ChatMessage.create({
                    speaker: { alias: te.name ?? "Rest Event" },
                    whisper: game.users.filter(u => u.isGM).map(u => u.id),
                    content: `<p><em>${game.i18n.localize("ionrift-respite.restFlow.noCoinToLift")}</em></p>`
                });
            }
        } else if (effect.type === "supply_loss") {
            // Roll and freeze how much of the supply pool is swept away now, so
            // the locked breakdown is what actually leaves the packs at
            // resolution. Re-invoking re-rolls it. Used by disaster outcomes.
            const proposal = await ResourceSink.proposeSupplyLoss(effect, { characters: getPartyActors() });
            effect._lockedSupply = proposal;
            effect._locked = true;

            if (proposal.totalLoss > 0) {
                const lines = (proposal.breakdown ?? [])
                    .map(b => `${b.actorName}: ${b.itemName ?? "supplies"}${b.lossQty > 1 ? ` &times;${b.lossQty}` : ""}`)
                    .join("<br>");
                await ChatMessage.create({
                    speaker: { alias: te.name ?? "Rest Event" },
                    whisper: game.users.filter(u => u.isGM).map(u => u.id),
                    content: `<p><strong>${game.i18n.localize("ionrift-respite.restFlow.lostToDisasterHeader")}</strong></p><p>${lines}</p><p><em>${game.i18n.localize("ionrift-respite.restFlow.appliedAfterRest")}</em></p>`
                });
            } else {
                await ChatMessage.create({
                    speaker: { alias: te.name ?? "Rest Event" },
                    whisper: game.users.filter(u => u.isGM).map(u => u.id),
                    content: `<p><em>${game.i18n.localize("ionrift-respite.restFlow.noSuppliesToLose")}</em></p>`
                });
            }
        } else {
            return;
        }

        await app._saveRestState();
        emitPhaseChanged("events", {
            triggeredEvents: app._triggeredEvents,
            activeTreeState: app._activeTreeState,
            eventsRolled: true,
            campStatus: app._campStatus
        });
        app.render();
    
    }

    async onResolveSkillCheck(event, target) {
        const app = this._app;

        if (!game.user.isGM) return;
        event.preventDefault?.();

        const eventIndex = parseInt(target.dataset.eventIndex ?? target.closest("[data-event-index]")?.dataset.eventIndex);
        const outcomeMode = target.dataset.outcome ?? target.closest("[data-outcome]")?.dataset.outcome ?? "auto";
        const triggeredEvent = app._triggeredEvents?.[eventIndex];
        if (!triggeredEvent || !triggeredEvent.mechanical) return;

        // Block if another event is currently awaiting rolls (prevent multi-event collision)
        const anotherAwaiting = (app._triggeredEvents ?? []).some(
            (e, i) => i !== eventIndex && e.awaitingRolls
        );
        if (anotherAwaiting) {
            ui.notifications.warn(game.i18n.localize("ionrift-respite.restFlow.resolveCurrentEventCheckWarn"));
            return;
        }

        const watchIds = triggeredEvent.targets ?? [];
        const targetActors = watchIds.length > 0
            ? watchIds.map(id => game.actors.get(id)).filter(Boolean)
            : getPartyActors();
        const pf2e = isPf2eSystem();
        if (pf2e && triggeredEvent.mechanical.dc != null && triggeredEvent.mechanical.authoredDc == null) {
            triggeredEvent.mechanical.authoredDc = triggeredEvent.mechanical.dc;
            triggeredEvent.mechanical.dc = resolvePf2eEventDC(triggeredEvent.mechanical.dc, targetActors);
        }
        const dc = triggeredEvent.mechanical.dc ?? 10;
        const skill = triggeredEvent.mechanical.skill ?? "sur";

        const skillKey = skill;

         let outcome = outcomeMode;

        if (outcomeMode === "auto") {
            // Instead of rolling here, broadcast a roll request to players
            const actors = targetActors;

            const pendingRolls = actors.map(a => a.id);
            triggeredEvent.awaitingRolls = true;
            triggeredEvent.pendingRolls = [...pendingRolls];
            triggeredEvent.resolvedRolls = [];

            const skillName = resolveSkillDisplayName(skill, SKILL_NAMES);

            emitEventRollRequest({
                    eventIndex,
                    skill: skillKey,
                    skillName,
                    dc,
                    targets: pendingRolls,
                    rollModes: triggeredEvent.rollModes ?? {},
                    eventTitle: triggeredEvent.title ?? "Event",
                    targetLabel: buildRollTargetLabel(triggeredEvent.mechanical)
                });

            // Also broadcast the updated event state so players see the pending UI
            emitPhaseChanged("events", {
                    triggeredEvents: app._triggeredEvents,
                    activeTreeState: app._activeTreeState,
                    eventsRolled: true,
                    campStatus: app._campStatus
                });

            await app._saveRestState();
            app.render();
            return; // Wait for player results via receiveRollResult
        }

        // Force Pass/Fail: resolve immediately. Clear any awaiting-roll state so
        // allEventChecksResolved flips true (Proceed unblocks) and players stop
        // showing roll buttons on the next broadcast.
        triggeredEvent.resolvedOutcome = outcome;
        triggeredEvent.awaitingRolls = false;
        triggeredEvent.pendingRolls = [];

        emitPhaseChanged("events", {
                triggeredEvents: app._triggeredEvents,
                activeTreeState: app._activeTreeState,
                eventsRolled: true,
                campStatus: app._campStatus
            });

        await app._saveRestState();
        app.render();
    
    }

    async onRollTreeCheck(event, target) {
        const app = this._app;

        event.preventDefault?.();
        const characterId = target.dataset.characterId;
        const pending = app._pendingTreeRoll;
        if (!pending || !characterId) return;

        const actor = game.actors.get(characterId);
        if (!actor) return;

        if (!actor.isOwner) {
            ui.notifications.warn(game.i18n.localize("ionrift-respite.restFlow.doNotOwnCharacterWarn"));
            return;
        }

        // Already rolled?
        if (pending.rolledCharacters?.has(characterId)) return;

        const rollMode = pending.rollModes?.[characterId] ?? "normal";
        const dc = pending.dc;

        // Force outcomes: send a synthetic total without rolling dice
        if (rollMode === "force-pass" || rollMode === "force-fail") {
            const total = rollMode === "force-pass" ? dc : 0;
            if (!pending.rolledCharacters) pending.rolledCharacters = new Set();
            pending.rolledCharacters.add(characterId);
            if (!pending.rolledResults) pending.rolledResults = new Map();
            pending.rolledResults.set(characterId, { total, passed: rollMode === "force-pass" });
            emitTreeRollResult({
                    characterId,
                    characterName: actor.name,
                    total
                });
            ui.notifications.info(game.i18n.format("ionrift-respite.restFlow.autoRollAppliedInfo", {
            name: actor.name,
            mode: rollMode === "force-pass"
                ? game.i18n.localize("ionrift-respite.restFlow.autoSuccess")
                : game.i18n.localize("ionrift-respite.restFlow.autoFail")
        }));
            app.render();
            return;
        }

        const skill = pickBestSkill(actor, pending.skills);
        const pf2e = isPf2eSystem();
        const modeLabel = pf2e
            ? (rollMode === "advantage" ? " [+2 circumstance]" : rollMode === "disadvantage" ? " [-2 circumstance]" : "")
            : (rollMode === "advantage" ? " [Advantage]" : rollMode === "disadvantage" ? " [Disadvantage]" : "");
        const flavor = `<strong>${actor.name}</strong>: ${pending.eventName} (${pending.skillName}) DC ${dc}${modeLabel}`;
        const { total, natD20 } = await executePlayerRoll(actor, skill, dc, flavor, target, rollMode);
        const passed = pf2e
            ? ["success", "critSuccess"].includes(evaluatePf2eSaveDegree(natD20, total, dc))
            : (total >= dc);

        if (!pending.rolledCharacters) pending.rolledCharacters = new Set();
        pending.rolledCharacters.add(characterId);
        if (!pending.rolledResults) pending.rolledResults = new Map();
        pending.rolledResults.set(characterId, { total, passed });

        // Send result to GM
        emitTreeRollResult({
                    characterId,
                    characterName: actor.name,
                    total,
                    natD20
                });

        ui.notifications.info(game.i18n.format("ionrift-respite.restFlow.rolledForSkillInfo", {
            name: actor.name,
            total,
            skill: pending.skillName
        }));
        app.render();
    
    }
}
