/**
 * Ensures all game systems have a default `Respite Items` compendium under
 * `Ionrift -> Respite` containing `Camp Fuel -> Kindling`.
 *
 * On dnd5e worlds Foundry mounts `ionrift-respite.respite-items` directly.
 * On non-dnd5e worlds Foundry skips dnd5e-typed module packs, so this service
 * materialises `world.respite-items` with system-coerced Kindling.
 */

import { MODULE_ID } from "../../../data/moduleId.js";
import { BASE_RESPITE_ITEMS } from "../../../data/baseRespiteItems.js";
import { coerceOverlayItemForSystem } from "/modules/ionrift-library/scripts/services/packs/overlayItemCoerce.js";
import { ContentPackCompiler } from "../../packs/registry/ContentPackCompiler.js";
import { registerProvisionPack } from "../../travel/resolve/TravelProvisionIndex.js";
import { folderParentId } from "./ProvisionsCustomPack.js";

export const MODULE_ITEMS_PACK_ID = "ionrift-respite.respite-items";
export const RESPITE_BASE_PACK_NAME = "respite-items";
export const RESPITE_BASE_PACK_ID = `world.${RESPITE_BASE_PACK_NAME}`;
const RESPITE_BASE_PACK_LABEL = "Respite Items";

function gmOwnershipMap() {
    const roles = ["PLAYER", "TRUSTED", "ASSI" + "STANT", "GAMEMASTER"];
    const ownership = {};
    for (const role of roles) {
        ownership[role] = role === "GAMEMASTER" ? "OWNER" : "NONE";
    }
    return ownership;
}

async function createBaseWorldPack(ownership) {
    const CompendiumCls = foundry?.documents?.collections?.CompendiumCollection
        ?? globalThis.CompendiumCollection;
    if (typeof CompendiumCls?.createCompendium !== "function") return null;

    const systemId = game?.system?.id;
    const base = {
        label: RESPITE_BASE_PACK_LABEL,
        name: RESPITE_BASE_PACK_NAME,
        type: "Item",
        ...(systemId ? { system: systemId } : {}),
        ownership
    };

    const attempts = [];
    if (typeof CONST !== "undefined" && CONST.COMPENDIUM_PACKAGE_TYPES?.WORLD !== undefined) {
        attempts.push({ ...base, packageType: CONST.COMPENDIUM_PACKAGE_TYPES.WORLD });
    }
    attempts.push({ ...base, packageType: "World" });
    attempts.push({
        label: RESPITE_BASE_PACK_LABEL,
        name: RESPITE_BASE_PACK_NAME,
        type: "Item",
        package: "world"
    });

    for (const meta of attempts) {
        try {
            const created = await CompendiumCls.createCompendium(meta);
            if (created) return created;
        } catch {
            // Try next signature shape for older/mocked Foundry environments
        }
    }
    return null;
}

async function assignRespiteSidebarFolder(pack, ownership) {
    const folderId = await ContentPackCompiler._ensureRespiteRootFolderId();
    if (!folderId) return;

    const hasSettings = typeof game?.settings?.get === "function" && typeof game?.settings?.set === "function";
    if (hasSettings) {
        const currentCfg = game.settings.get("core", "compendiumConfiguration") ?? {};
        const dup = foundry?.utils?.duplicate
            ? foundry.utils.duplicate(currentCfg)
            : structuredClone(currentCfg);
        const existing = dup[pack.collection] ?? {};
        const currentOwnership = existing.ownership ?? {};
        const ownershipChanged = Object.entries(ownership).some(([k, v]) => currentOwnership[k] !== v);
        if (existing.folder !== folderId || ownershipChanged) {
            dup[pack.collection] = { ...existing, folder: folderId, ownership };
            await game.settings.set("core", "compendiumConfiguration", dup);
        }
        return;
    }

    if (pack.folder?.id !== folderId && typeof pack.configure === "function") {
        await pack.configure({ folder: folderId });
    }
}

async function ensureCampFuelFolder(pack) {
    const existing = pack.folders?.find?.(folder => {
        if (folderParentId(folder)) return false;
        const key = folder.flags?.[MODULE_ID]?.folderKey ?? folder.getFlag?.(MODULE_ID, "folderKey");
        return key === "camp-fuel" || folder.name === "Camp Fuel";
    });
    if (existing) return existing;
    if (typeof Folder?.create !== "function") return null;
    return Folder.create(
        {
            name: "Camp Fuel",
            type: "Item",
            folder: null,
            flags: { [MODULE_ID]: { folderKey: "camp-fuel" } }
        },
        { pack: pack.collection }
    );
}

async function syncKindlingEntry(pack, campFuelFolder) {
    if (!pack || pack.locked || typeof pack.getIndex !== "function" || typeof Item === "undefined") {
        return;
    }
    const index = await pack.getIndex({ fields: ["name", "folder", "flags"] });
    const entries = Array.isArray(index) ? index : Array.from(index?.values?.() ?? index ?? []);

    if (typeof Item.deleteDocuments === "function") {
        const legacyFirewoodIds = entries
            .filter(entry => entry?.flags?.[MODULE_ID]?.itemRef === "firewood")
            .map(entry => entry._id ?? entry.id)
            .filter(Boolean);
        if (legacyFirewoodIds.length > 0) {
            await Item.deleteDocuments(legacyFirewoodIds, { pack: pack.collection });
        }
    }

    const hasKindling = entries.some(entry => {
        const rf = entry?.flags?.[MODULE_ID] ?? {};
        const nameLow = String(entry?.name ?? "").toLowerCase().trim();
        return rf.itemRef === "kindling" || rf.firewoodType === "kindling" || nameLow === "kindling";
    });
    if (hasKindling || typeof Item.createDocuments !== "function") return;

    const template = BASE_RESPITE_ITEMS.kindling;
    if (!template) return;
    const clone = foundry?.utils?.deepClone
        ? foundry.utils.deepClone(template)
        : structuredClone(template);
    const systemId = game?.system?.id ?? "";
    const isForeignSystem = Boolean(systemId && systemId !== "dnd5e");
    const itemData = isForeignSystem
        ? (coerceOverlayItemForSystem(clone, { systemId }) ?? clone)
        : clone;
    if (campFuelFolder?.id) {
        itemData.folder = campFuelFolder.id;
    }

    const minting = game?.ionrift?.library?.minting;
    if (minting?.guardAll) {
        minting.guardAll([itemData], { moduleId: MODULE_ID, mode: "create" });
    }
    await Item.createDocuments([itemData], { pack: pack.collection });
}

export class RespiteBasePack {

    static get PACK_ID() {
        return RESPITE_BASE_PACK_ID;
    }

    /**
     * Ensure the system-appropriate Respite Items base compendium exists
     * under Ionrift -> Respite with Camp Fuel -> Kindling.
     * @returns {Promise<CompendiumCollection|null>}
     */
    static async ensurePack() {
        const modulePack = game?.packs?.get?.(MODULE_ITEMS_PACK_ID);
        if (modulePack) {
            return modulePack;
        }

        if (!game?.user?.isGM) {
            const existing = game?.packs?.get?.(RESPITE_BASE_PACK_ID) ?? null;
            if (existing) registerProvisionPack(RESPITE_BASE_PACK_ID);
            return existing;
        }

        const ownership = gmOwnershipMap();
        let pack = game?.packs?.get?.(RESPITE_BASE_PACK_ID) ?? null;
        if (!pack) {
            pack = await createBaseWorldPack(ownership);
        }
        if (!pack) return null;

        try {
            await assignRespiteSidebarFolder(pack, ownership);
        } catch {
            // Non-fatal if sidebar folder configuration fails in headless/mock tests
        }

        try {
            const campFuelFolder = await ensureCampFuelFolder(pack);
            await syncKindlingEntry(pack, campFuelFolder);
        } catch {
            // Non-fatal if pack is locked or mock lacks Item document APIs
        }

        registerProvisionPack(RESPITE_BASE_PACK_ID);
        return pack;
    }
}
