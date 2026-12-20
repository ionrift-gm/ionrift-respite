/**
 * Rest Dock Context builder.
 *
 * Produces the `restDock` context consumed by `templates/partials/rest-dock.hbs`.
 * One caller (DowntimeLedgerApp): the gritty long rest's identity card and
 * switcher. See REST_UI_REUNIFICATION_PLAN.md, Phase 1b.
 *
 * Not tied to any Foundry app class. Callers pass in:
 *   - `party`:     array of Foundry Actor documents
 *   - `selectedId`: the currently focused character (string id)
 *   - `personalScan`: the per-character comfort / kit summary (the object
 *                    RestPrepareContext exposes as `campPersonalSelected`).
 *                    Shape is duck-typed here so DowntimeLedgerApp can pass
 *                    its own equivalent without a compat shim.
 *   - `finishedActorIds`: Set<string> of actor ids marked Ready. Optional.
 *   - `characterState`: Map<string, {hasStarvationRisk?, hasDehydrationRisk?,
 *                       statusLabel?}>. Optional per-actor status for the
 *                       switcher's warning glyphs and tooltips.
     *   - `isGM`: caller's GM flag. Optional; defaults to game.user.isGM.
     *   - `comfortFlashing`: true when this actor's personal comfort just changed.
     */

import {
    isPf2eSystem,
    getPf2eFortitudeSaveDC,
    formatPf2eBenefitSummary
} from "../services/camp/gear/Pf2eComfortRules.js";

const KIT_ITEMS = [
    {
        key: "bedroll",
        icon: "fas fa-bed",
        get label() { return game.i18n.localize("ionrift-respite.restDock.kit.bedroll.label"); },
        get labelMissing() { return game.i18n.localize("ionrift-respite.restDock.kit.bedroll.labelMissing"); },
        get shortLabel() { return game.i18n.localize("ionrift-respite.restDock.kit.bedroll.shortLabel"); }
    },
    {
        key: "tent",
        icon: "fas fa-campground",
        get label() { return game.i18n.localize("ionrift-respite.restDock.kit.tent.label"); },
        get labelMissing() { return game.i18n.localize("ionrift-respite.restDock.kit.tent.labelMissing"); },
        get shortLabel() { return game.i18n.localize("ionrift-respite.restDock.kit.tent.shortLabel"); }
    },
    {
        key: "messKit",
        icon: "fas fa-utensils",
        get label() { return game.i18n.localize("ionrift-respite.restDock.kit.messKit.label"); },
        get labelMissing() { return game.i18n.localize("ionrift-respite.restDock.kit.messKit.labelMissing"); },
        get shortLabel() { return game.i18n.localize("ionrift-respite.restDock.kit.messKit.shortLabel"); }
    }
];

const COMFORT_FALLBACK_BENEFIT = {
    get safe() { return game.i18n.localize("ionrift-respite.restDock.benefit.safe"); },
    get sheltered() { return game.i18n.localize("ionrift-respite.restDock.benefit.sheltered"); },
    get rough() { return game.i18n.localize("ionrift-respite.restDock.benefit.rough"); },
    get exposed() { return game.i18n.localize("ionrift-respite.restDock.benefit.exposed"); }
};

export class RestDockContext {

    /**
     * Build the `restDock` context.
     *
     * @param {object}          options
     * @param {Actor[]}         options.party
     * @param {string|null}     options.selectedId
     * @param {object|null}     [options.personalScan]
     * @param {Set<string>}     [options.finishedActorIds]
     * @param {boolean}         [options.isGM]
     * @param {boolean}         [options.comfortFlashing]
     * @returns {{ selected: object|null, companions: object[] }}
     */
    static buildDockContext({
        party = [],
        selectedId = null,
        personalScan = null,
        finishedActorIds = new Set(),
        characterState = new Map(),
        isGM = (typeof game !== "undefined" ? Boolean(game.user?.isGM) : false),
        comfortFlashing = false,
        comfortEnabled = true
    } = {}) {
        if (!party.length) return { selected: null, companions: [] };

        const selectedActor = selectedId
            ? party.find(a => a.id === selectedId) ?? party[0]
            : party[0];

        const selected = this.#buildSelected(selectedActor, personalScan, isGM, comfortFlashing, comfortEnabled);
        const companions = party
            .filter(a => a && a.id !== selectedActor.id)
            .map(a => this.#buildCompanion(a, selectedId, finishedActorIds, characterState, isGM, comfortEnabled));

        return { selected, companions };
    }

    /**
     * True only when the same actor's personal comfort changed since the last call.
     * The first sighting of an actor does not flash, and switching actors does not flash.
     * @param {Map<string, string|null>} memory
     * @param {string|null|undefined} actorId
     * @param {string|null|undefined} comfort
     * @returns {boolean}
     */
    static noteComfortFlash(memory, actorId, comfort) {
        if (!(memory instanceof Map) || !actorId) return false;
        const next = comfort ?? null;
        const had = memory.has(actorId);
        const prev = memory.get(actorId);
        memory.set(actorId, next);
        return had && prev !== next;
    }

    static #buildSelected(actor, personalScan, isGM, comfortFlashing = false, comfortEnabled = true) {
        if (!actor) return null;

        if (!comfortEnabled) {
            const isSelfCard = !isGM && Boolean(actor.isOwner);
            return {
                id: actor.id,
                name: actor.name,
                img: actor.img || "icons/svg/mystery-man.svg",
                kit: [],
                hideComfortKit: true,
                comfortTier: null,
                comfortLabel: "",
                comfortTooltip: "",
                comfortFlashing: false,
                recoveryBenefit: "",
                recoveryBenefitText: "",
                recoveryHazard: null,
                recoveryTooltip: "",
                isSelfCard
            };
        }

        const kit = KIT_ITEMS.map(item => {
            const isBedrollExempt = item.key === "bedroll" && Boolean(personalScan?.bedrollExempt);
            const present = Boolean(personalScan?.[`has${cap(item.key)}`]) || isBedrollExempt;
            const waived = Boolean(personalScan?.[`${item.key}Waived`]);
            const tooltip = personalScan?.[`${item.key}Tooltip`] ?? "";
            const label = isBedrollExempt
                ? game.i18n.localize("ionrift-respite.restDock.kit.bedroll.labelExempt")
                : (present ? item.label : item.labelMissing);
            const shortLabel = isBedrollExempt
                ? game.i18n.localize("ionrift-respite.restDock.kit.bedroll.shortLabelExempt")
                : item.shortLabel;
            return {
                key: item.key,
                icon: isBedrollExempt ? "fas fa-moon" : item.icon,
                label,
                shortLabel,
                present,
                waived: waived || isBedrollExempt,
                exempt: isBedrollExempt,
                tooltip
            };
        });

        const comfortTier   = personalScan?.personalComfort ?? null;
        const comfortLabel  = personalScan?.personalComfortLabel
            ?? (comfortTier ? `${cap(comfortTier)} Rest` : "");
        const recoveryBenefit = personalScan?.recovery?.benefitSummary
            ?? COMFORT_FALLBACK_BENEFIT[comfortTier]
            ?? "";
        const recoveryTooltip = personalScan?.recoveryTooltip ?? "";

        const pf2e = isPf2eSystem();

        // Decouple positive recovery perks from the exhaustion hazard
        let recoveryBenefitText;
        if (pf2e) {
            const pf2eTier = comfortTier === "exposed" ? "hostile" : (comfortTier ?? "sheltered");
            recoveryBenefitText = formatPf2eBenefitSummary({
                personalComfort: pf2eTier,
                multiplier: personalScan?.recovery?.pf2eHpMultiplier ?? null,
                includeSave: false
            });
        } else {
            const hpFraction = personalScan?.recovery?.hpFraction ?? 1.0;
            const hpText = hpFraction < 1.0 ? `${Math.round(hpFraction * 100)}% HP` : "Full HP";
            const isAlreadyFull = personalScan?.recovery?.isAlreadyFull ?? false;
            const hdRecovered = personalScan?.recovery?.hdRecovered;
            let hdText = "Max HD";
            if (!isAlreadyFull) {
                if (comfortTier === "rough") hdText = "−1 HD Pen";
                else if (comfortTier === "hostile" || comfortTier === "exposed") hdText = "−2 HD Pen";
                else if (hdRecovered !== undefined) hdText = `+${hdRecovered} HD`;
                else hdText = "Normal HD";
            }
            recoveryBenefitText = `${hpText} · ${hdText}`;
        }

        // Explicit mechanical hazard if exhaustion save is required
        const actorLevel = Math.max(1, Number(actor?.system?.details?.level?.value ?? actor?.system?.details?.level) || 1);
        const exhaustionDC = personalScan?.recovery?.exhaustionDC ?? (
            pf2e
                ? getPf2eFortitudeSaveDC(comfortTier === "exposed" ? "hostile" : comfortTier, actorLevel)
                : (comfortTier === "rough" ? 10 : (comfortTier === "hostile" || comfortTier === "exposed" ? 15 : null))
        );

        let recoveryHazard = null;
        if (exhaustionDC) {
            const saveBonus = personalScan?.recovery?.exhaustionSaveBonus ?? 0;
            const hasAdvantage = Boolean(
                personalScan?.recovery?.exhaustionAdvantage
                ?? (!pf2e && personalScan?.hasMessKit)
            );
            const severity = (comfortTier === "hostile" || comfortTier === "exposed" || (!pf2e && exhaustionDC >= 15)) ? "danger" : "warning";
            const icon = severity === "danger" ? "fa-skull" : "fa-dice-d20";
            const label = game.i18n.format(pf2e
                ? "ionrift-respite.restDock.hazard.labelPf2e"
                : "ionrift-respite.restDock.hazard.label", { dc: exhaustionDC });

            const tipLines = pf2e
                ? [
                    game.i18n.format("ionrift-respite.restDock.hazard.tipSavePf2e", { dc: exhaustionDC }),
                    game.i18n.localize(comfortTier === "hostile" || comfortTier === "exposed"
                        ? "ionrift-respite.restDock.hazard.tipFailureHostilePf2e"
                        : "ionrift-respite.restDock.hazard.tipFailurePf2e"),
                    (saveBonus > 0 || personalScan?.hasMessKit)
                        ? game.i18n.format("ionrift-respite.restDock.hazard.tipMessKitBonusPf2e", { bonus: saveBonus || 2 })
                        : game.i18n.localize("ionrift-respite.restDock.hazard.tipStraight"),
                    game.i18n.localize("ionrift-respite.restDock.hazard.tipClick")
                ]
                : [
                    game.i18n.format("ionrift-respite.restDock.hazard.tipSave", { dc: exhaustionDC }),
                    game.i18n.localize("ionrift-respite.restDock.hazard.tipFailure"),
                    hasAdvantage ? game.i18n.localize("ionrift-respite.restDock.hazard.tipAdvantage") : game.i18n.localize("ionrift-respite.restDock.hazard.tipStraight"),
                    game.i18n.localize("ionrift-respite.restDock.hazard.tipClick")
                ];
            const hazardTooltip = `<strong>${game.i18n.format(pf2e ? "ionrift-respite.restDock.hazard.titlePf2e" : "ionrift-respite.restDock.hazard.title", { dc: exhaustionDC })}</strong><ul style='margin:4px 0 0 16px;padding:0;'>${tipLines.map(l => `<li>${l}</li>`).join("")}</ul>`;

            recoveryHazard = {
                dc: exhaustionDC,
                label,
                severity,
                icon,
                hasAdvantage: hasAdvantage || saveBonus > 0,
                tooltip: hazardTooltip
            };
        }

        // Dedicated Personal Comfort tooltip informing user of their personal comfort level and factors
        const comfortTipLines = [
            game.i18n.format("ionrift-respite.restDock.comfort.personalLevel", { level: comfortLabel })
        ];
        const hasBedroll = Boolean(personalScan?.hasBedroll);
        const bedrollWaived = Boolean(personalScan?.bedrollWaived);
        const bedrollExempt = Boolean(personalScan?.bedrollExempt);
        if (bedrollExempt) {
            comfortTipLines.push(game.i18n.format("ionrift-respite.restDock.comfort.bedrollExempt", {
                reason: personalScan?.bedrollExemptReason || game.i18n.localize("ionrift-respite.sleep.defaultReason")
            }));
        } else if (hasBedroll) {
            comfortTipLines.push(bedrollWaived ? game.i18n.localize("ionrift-respite.restDock.comfort.bedrollWaived") : game.i18n.localize("ionrift-respite.restDock.comfort.bedroll"));
        } else {
            comfortTipLines.push(game.i18n.localize("ionrift-respite.restDock.comfort.noBedroll"));
        }
        const hasTent = Boolean(personalScan?.hasTent);
        if (hasTent) {
            comfortTipLines.push(
                personalScan?.tentShared && personalScan?.tentCarrierNames
                    ? game.i18n.format("ionrift-respite.restDock.comfort.tentShared", { names: personalScan.tentCarrierNames })
                    : game.i18n.localize("ionrift-respite.restDock.comfort.tentCamp")
            );
        }
        if (comfortTier === "sheltered" || comfortTier === "safe") {
            comfortTipLines.push(game.i18n.localize("ionrift-respite.restDock.comfort.shelteredSleep"));
        }
        const comfortTooltip = personalScan?.comfortTooltip ?? bulletTip(`${actor.name}: ${comfortLabel}`, comfortTipLines);

        const isSelfCard = !isGM && Boolean(actor.isOwner);

        return {
            id: actor.id,
            name: actor.name,
            img: actor.img || "icons/svg/mystery-man.svg",
            kit,
            comfortTier,
            comfortLabel,
            comfortTooltip,
            comfortFlashing: Boolean(comfortFlashing),
            recoveryBenefit,
            recoveryBenefitText,
            recoveryHazard,
            recoveryTooltip,
            isSelfCard
        };
    }

    static #buildCompanion(actor, selectedId, finishedActorIds, characterState, isGM, comfortEnabled = true) {
        const state = characterState?.get?.(actor.id) ?? {};
        const warnings = [];
        const hasExhRisk = Boolean(comfortEnabled && state.hasExhaustionRisk);
        if (hasExhRisk) warnings.push(game.i18n.format("ionrift-respite.restDock.companion.exhaustionSave", { dc: state.exhaustionDC || 10 }));
        if (state.hasStarvationRisk) warnings.push(game.i18n.localize("ionrift-respite.restDock.companion.starvationRisk"));
        if (state.hasDehydrationRisk) warnings.push(game.i18n.localize("ionrift-respite.restDock.companion.dehydrationRisk"));
        const tooltipLines = [actor.name];
        if (state.statusLabel) tooltipLines.push(state.statusLabel);
        if (warnings.length) tooltipLines.push(...warnings);
        return {
            id: actor.id,
            name: (actor.name ?? "").split(" ")[0] || actor.name,
            img: actor.img || "icons/svg/mystery-man.svg",
            isSelected: selectedId ? actor.id === selectedId : false,
            isReady: finishedActorIds?.has?.(actor.id) ?? false,
            hasExhaustionRisk: hasExhRisk,
            exhaustionDC: state.exhaustionDC ?? null,
            hasStarvationRisk: Boolean(state.hasStarvationRisk),
            hasDehydrationRisk: Boolean(state.hasDehydrationRisk),
            statusLabel: state.statusLabel ?? "",
            tooltip: tooltipLines.join(" · "),
            canSelect: Boolean(isGM) || Boolean(actor.isOwner)
        };
    }
}

function cap(str) {
    return str ? str.charAt(0).toUpperCase() + str.slice(1) : str;
}

function bulletTip(title, lines) {
    const filtered = lines.filter(Boolean);
    if (!filtered.length) return title;
    return `<strong>${title}</strong><ul style='margin:4px 0 0 16px;padding:0;'>${filtered.map(l => `<li>${l}</li>`).join("")}</ul>`;
}
