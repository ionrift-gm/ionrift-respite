/**
 * World compendium for GM homebrew provisions (forage, hunt, reagents, outputs).
 * Lives under the Ionrift Custom sidebar folder; not overwritten by module updates.
 */

import { MODULE_ID } from "../../../data/moduleId.js";
import { BASE_RESPITE_ITEMS } from "../../../data/baseRespiteItems.js";
import { coerceOverlayItemForSystem } from "/modules/ionrift-library/scripts/services/packs/overlayItemCoerce.js";
const PACK_NAME = "ionrift-respite-custom";
const PACK_LABEL = "Respite Custom Items";
const SIDEBAR_FOLDER_NAME = "Ionrift Custom";

/** Top-level and terrain folders created on first GM setup. */
const PROVISION_FOLDER_TREE = {
    "Camp Fuel": [],
    Forage: ["Forest", "Desert", "Swamp", "Mountain", "Arctic", "Wilderness"],
    Hunting: [],
    Reagents: [],
    "Cooking Outputs": [],
    "Brewing Outputs": []
};

export const PROVISIONS_CUSTOM_PACK_ID = `world.${PACK_NAME}`;

/**
 * @param {Folder} folder
 * @returns {string|null}
 */
export function folderParentId(folder) {
    if (!folder) return null;
    const parent = folder.folder ?? folder.parent;
    if (!parent) return null;
    if (typeof parent === "string") return parent;
    return parent.id ?? null;
}

export class ProvisionsCustomPack {

    static get PACK_ID() {
        return PROVISIONS_CUSTOM_PACK_ID;
    }

    /**
     * Ensure world custom pack exists under Ionrift Custom sidebar folder.
     * @returns {Promise<CompendiumCollection|null>}
     */
    static async ensurePack() {
        if (!game.user?.isGM) {
            return game.packs.get(PROVISIONS_CUSTOM_PACK_ID) ?? null;
        }

        let pack = game.packs.get(PROVISIONS_CUSTOM_PACK_ID);
        if (!pack) {
            pack = await CompendiumCollection.createCompendium({
                type: "Item",
                label: PACK_LABEL,
                name: PACK_NAME,
                package: "world"
            });
        }

        let sidebarFolder = game.folders.find(
            folder => folder.type === "Compendium" && (folder.flags?.[MODULE_ID]?.folderKey === "ionrift-custom" || folder.name === SIDEBAR_FOLDER_NAME)
        );
        if (!sidebarFolder) {
            sidebarFolder = await Folder.create({
                name: SIDEBAR_FOLDER_NAME,
                type: "Compendium",
                sorting: "a",
                flags: { [MODULE_ID]: { folderKey: "ionrift-custom" } }
            });
        }
        if (pack.folder?.id !== sidebarFolder.id) {
            await pack.configure({ folder: sidebarFolder.id });
        }

        await ProvisionsCustomPack._ensureFolderTree(pack);
        await ProvisionsCustomPack._ensureCampFuelDefaults(pack);
        return pack;
    }

    /**
     * Auto-seeds system-appropriate Kindling and Firewood into the Camp Fuel folder
     * when not already present (especially on non-dnd5e worlds where the base
     * dnd5e-typed respite-items pack is unmounted).
     * @param {CompendiumCollection} pack
     */
    static async _ensureCampFuelDefaults(pack) {
        if (!pack || typeof pack.getIndex !== "function" || typeof Item === "undefined" || typeof Item.createDocuments !== "function") {
            return;
        }
        try {
            const campFuelFolder = await ProvisionsCustomPack._ensureItemFolder(pack, "Camp Fuel", null);
            if (!campFuelFolder?.id) return;

            const index = await pack.getIndex({ fields: ["name", "folder", "flags"] });
            const entries = Array.isArray(index) ? index : Array.from(index?.values?.() ?? index ?? []);

            const hasFuelItem = (refKey, expectedName) => entries.some(entry => {
                const rf = entry?.flags?.[MODULE_ID] ?? {};
                const nameLow = String(entry?.name ?? "").toLowerCase().trim();
                return rf.itemRef === refKey || rf.firewoodType === refKey || nameLow === expectedName;
            });

            const systemId = (typeof game !== "undefined" ? game?.system?.id : null) ?? "";
            const isForeignSystem = Boolean(systemId && systemId !== "dnd5e");
            const toSeed = [];

            for (const [refKey, expectedName] of [["kindling", "kindling"], ["firewood", "firewood"]]) {
                if (hasFuelItem(refKey, expectedName)) continue;
                const template = BASE_RESPITE_ITEMS[refKey];
                if (!template) continue;
                const clone = foundry?.utils?.deepClone
                    ? foundry.utils.deepClone(template)
                    : structuredClone(template);
                const coerced = isForeignSystem
                    ? (coerceOverlayItemForSystem(clone, { systemId }) ?? clone)
                    : clone;
                coerced.folder = campFuelFolder.id;
                toSeed.push(coerced);
            }

            if (toSeed.length > 0) {
                const minting = typeof game !== "undefined" ? game?.ionrift?.library?.minting : null;
                if (minting?.guardAll) {
                    minting.guardAll(toSeed, { moduleId: MODULE_ID, mode: "create" });
                }
                await Item.createDocuments(toSeed, { pack: pack.collection });
            }
        } catch {
            // Non-fatal if pack is locked or mock environment lacks Item document creation
        }
    }

    /**
     * @param {CompendiumCollection} pack
     */
    static async _ensureFolderTree(pack) {
        for (const [rootName, children] of Object.entries(PROVISION_FOLDER_TREE)) {
            const rootFolder = await ProvisionsCustomPack._ensureItemFolder(pack, rootName, null);
            for (const childName of children) {
                await ProvisionsCustomPack._ensureItemFolder(pack, childName, rootFolder.id);
            }
        }
    }

    /**
     * @param {CompendiumCollection} pack
     * @param {string} name
     * @param {string|null} parentId
     */
    static _toFolderKey(name) {
        return String(name ?? "").toLowerCase().trim().replace(/\s+/g, "-");
    }

    static async _ensureItemFolder(pack, name, parentId, folderKey = null) {
        const key = folderKey ?? ProvisionsCustomPack._toFolderKey(name);
        const match = pack.folders.find(folder => {
            const sameParent = parentId
                ? folderParentId(folder) === parentId
                : !folderParentId(folder);
            if (!sameParent) return false;
            const fKey = folder.flags?.[MODULE_ID]?.folderKey ?? folder.getFlag?.(MODULE_ID, "folderKey");
            return (key && fKey === key) || folder.name === name;
        });
        if (match) return match;
        return Folder.create(
            {
                name,
                type: "Item",
                folder: parentId ?? null,
                flags: { [MODULE_ID]: { folderKey: key } }
            },
            { pack: pack.collection }
        );
    }

    /**
     * @param {CompendiumCollection} pack
     * @param {string} folderName - e.g. Cooking Outputs
     * @param {string} [folderKey] - e.g. cooking-outputs
     * @returns {Promise<Folder|null>}
     */
    static async ensureOutputFolder(pack, folderName, folderKey = null) {
        if (!pack) return null;
        return ProvisionsCustomPack._ensureItemFolder(pack, folderName, null, folderKey);
    }
}
