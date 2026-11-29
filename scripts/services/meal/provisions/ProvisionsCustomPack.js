/**
 * World compendium for GM homebrew provisions (forage, hunt, reagents, outputs).
 * Lives under the Ionrift Custom sidebar folder; not overwritten by module updates.
 */

import { MODULE_ID } from "../../../data/moduleId.js";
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
        await ProvisionsCustomPack.pruneLegacySeededFuel(pack);
        return pack;
    }

    /**
     * Remove previously auto-seeded Kindling/Firewood rows from the custom pack
     * so Respite Custom Items stays strictly for GM homebrew provisions.
     * Only deletes rows stamped with the internal cacheEligible auto-seed flag.
     * @param {CompendiumCollection|null} [pack]
     */
    static async pruneLegacySeededFuel(pack = null) {
        if (!game?.user?.isGM) return;
        const target = pack ?? game?.packs?.get?.(PROVISIONS_CUSTOM_PACK_ID);
        if (
            !target
            || target.locked
            || typeof target.getIndex !== "function"
            || typeof Item === "undefined"
            || typeof Item.deleteDocuments !== "function"
        ) {
            return;
        }
        try {
            const index = await target.getIndex({ fields: ["name", "flags"] });
            const entries = Array.isArray(index) ? index : Array.from(index?.values?.() ?? index ?? []);
            const ids = entries
                .filter(entry => {
                    const rf = entry?.flags?.[MODULE_ID];
                    return rf?.cacheEligible === true && ["kindling", "firewood"].includes(rf?.itemRef);
                })
                .map(entry => entry._id ?? entry.id)
                .filter(Boolean);
            if (ids.length > 0) {
                await Item.deleteDocuments(ids, { pack: target.collection });
            }
        } catch {
            // Non-fatal if pack is locked or mock environment lacks Item document deletion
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
