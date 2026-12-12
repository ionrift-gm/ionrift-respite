export const INN_LODGING_BASE_GP = Object.freeze({
    tavern_flophouse: 0.2,
    tavern_modest: 0.5,
    tavern_fine: 2.0,
    tavern_luxury: 4.0
});

const INN_LODGING_LABELS = Object.freeze({
    tavern_flophouse: "Flophouse Lodging",
    tavern_modest: "Modest Inn Lodging",
    tavern_fine: "Fine Inn Lodging",
    tavern_luxury: "Luxury Suite Lodging"
});

export class EconomySinkBridge {

    static isEconomyActive() {
        return Boolean(globalThis.game?.modules?.get?.("ionrift-economy")?.active);
    }

    static _getEconomyApi() {
        if (!this.isEconomyActive()) return null;
        return globalThis.game?.ionrift?.economy
            ?? globalThis.game?.modules?.get?.("ionrift-economy")?.api
            ?? null;
    }

    static resolveServiceCostGp(baseGp, category = "downtime") {
        const cleanBase = Math.max(0, Number(baseGp) || 0);
        const api = this._getEconomyApi();
        if (typeof api?.getServiceCost === "function") {
            const res = api.getServiceCost(cleanBase, { category });
            if (Number.isFinite(res?.gp)) return res.gp;
        }
        return cleanBase;
    }

    static getInnLodgingCost(tavernGrade = "tavern_modest") {
        const baseGp = INN_LODGING_BASE_GP[tavernGrade] ?? INN_LODGING_BASE_GP.tavern_modest;
        const api = this._getEconomyApi();
        if (typeof api?.getServiceCost === "function") {
            const res = api.getServiceCost(baseGp, { category: "lodging" });
            return {
                tavernGrade,
                baseGp,
                gp: res.gp,
                formatted: res.formatted,
                multiplier: res.multiplier
            };
        }
        return {
            tavernGrade,
            baseGp,
            gp: baseGp,
            formatted: `${baseGp} gp`,
            multiplier: 1.0
        };
    }

    static async chargeInnLodging({
        tavernGrade = "tavern_modest",
        actors = null,
        targetMode = "partyEach",
        postChat = true
    } = {}) {
        if (!globalThis.game?.user?.isGM) {
            return { ok: false, reason: "gm-only" };
        }
        const baseGp = INN_LODGING_BASE_GP[tavernGrade] ?? INN_LODGING_BASE_GP.tavern_modest;
        const label = INN_LODGING_LABELS[tavernGrade] ?? INN_LODGING_LABELS.tavern_modest;
        const api = this._getEconomyApi();

        if (typeof api?.chargeService === "function") {
            return api.chargeService({
                category: "lodging",
                baseGp,
                label,
                targetMode,
                actors,
                deduct: true,
                postChat
            });
        }

        const adapter = globalThis.game?.ionrift?.respite?.adapter;
        const party = Array.isArray(actors) && actors.length > 0
            ? actors
            : Array.from(globalThis.game?.actors ?? []).filter((a) => a?.hasPlayerOwner && a?.type === "character");
        const paid = [];
        for (const actor of party) {
            if (adapter?.deductCurrency) {
                await adapter.deductCurrency(actor, baseGp);
            } else if (typeof actor.update === "function") {
                const cur = actor.system?.currency?.gp ?? 0;
                await actor.update({ "system.currency.gp": Math.max(0, cur - baseGp) });
            }
            paid.push({ actorId: actor.id, name: actor.name, gp: baseGp, formatted: `${baseGp} gp` });
        }
        return { ok: true, label, cost: { gp: baseGp, formatted: `${baseGp} gp` }, paid, unpaid: [] };
    }
}
