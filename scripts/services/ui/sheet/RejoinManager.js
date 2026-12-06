import { MODULE_ID } from "../../../data/moduleId.js";
import { getPartyActors } from "../../party/partyActors.js";

export const RESPITE_BOTTOM_BAR_IDS = Object.freeze([
    "respite-rejoin-bar",
    "respite-short-rest-rejoin-bar",
    "respite-prep-bar",
    "respite-gm-rest-bar",
    "respite-gm-short-rest-bar"
]);

const BASE_BOTTOM_PX = 18;
const HOTBAR_GAP_PX = 12;
const HOTBAR_SETTLE_DELAY_MS = 280;

let _resizeBound = false;
let _hooksBound = false;
let _hotbarObserver = null;
let _observedHotbarEl = null;
let _hotbarSettleTimer = null;

function _isElementHidden(el) {
    if (!el || typeof window === "undefined") return false;
    const style = window.getComputedStyle?.(el);
    return Boolean(
        style && (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0)
    );
}

/**
 * Compute vertical offset above Foundry's `#hotbar` when expanded and visible.
 * @returns {number}
 */
export function getRespiteBarBottomOffset() {
    if (typeof document === "undefined" || typeof window === "undefined") return BASE_BOTTOM_PX;
    if (globalThis.ui?.hotbar?.collapsed === true) return BASE_BOTTOM_PX;

    const hotbar = document.getElementById?.("hotbar");
    if (!hotbar || hotbar.classList?.contains?.("collapsed")) return BASE_BOTTOM_PX;

    if (typeof hotbar.querySelector === "function") {
        const actionBar = hotbar.querySelector("#action-bar");
        if (actionBar) {
            if (actionBar.classList?.contains?.("collapsed") || _isElementHidden(actionBar)) {
                return BASE_BOTTOM_PX;
            }
            const actionRect = actionBar.getBoundingClientRect?.();
            if (actionRect && (actionRect.width <= 0 || actionRect.height <= 0)) {
                return BASE_BOTTOM_PX;
            }
        }
    }

    if (_isElementHidden(hotbar)) return BASE_BOTTOM_PX;

    const rect = hotbar.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return BASE_BOTTOM_PX;
    if ((window.innerWidth || 0) > 300 && rect.width < 80) return BASE_BOTTOM_PX;

    const distanceFromBottom = (window.innerHeight || 0) - rect.top;
    if (!Number.isFinite(distanceFromBottom) || distanceFromBottom <= 0) return BASE_BOTTOM_PX;

    return Math.max(BASE_BOTTOM_PX, Math.round(distanceFromBottom + HOTBAR_GAP_PX));
}

function notifyRespiteBarChanged(extra = {}) {
    try {
        globalThis.Hooks?.callAll?.("ionrift.respiteBottomBarChanged", extra);
    } catch { /* ignore */ }
}

function _teardownHotbarWatchers() {
    if (_hotbarSettleTimer) {
        clearTimeout(_hotbarSettleTimer);
        _hotbarSettleTimer = null;
    }
    if (_hotbarObserver) {
        try { _hotbarObserver.disconnect(); } catch { /* ignore */ }
        _hotbarObserver = null;
    }
    _observedHotbarEl = null;
}

function _scheduleHotbarReposition() {
    repositionRespiteBars();
    if (_hotbarSettleTimer) clearTimeout(_hotbarSettleTimer);
    _hotbarSettleTimer = setTimeout(() => {
        _hotbarSettleTimer = null;
        repositionRespiteBars();
    }, HOTBAR_SETTLE_DELAY_MS);
}

function _ensureHotbarWatchers() {
    if (!_resizeBound && typeof window !== "undefined" && typeof window.addEventListener === "function") {
        _resizeBound = true;
        window.addEventListener("resize", () => repositionRespiteBars());
    }

    if (!_hooksBound && typeof globalThis.Hooks?.on === "function") {
        _hooksBound = true;
        globalThis.Hooks.on("renderHotbar", () => _scheduleHotbarReposition());
        globalThis.Hooks.on("collapseHotbar", () => _scheduleHotbarReposition());
        globalThis.Hooks.on("canvasReady", () => _scheduleHotbarReposition());
    }

    if (typeof document === "undefined" || typeof MutationObserver !== "function") return;
    const hotbar = document.getElementById?.("hotbar");
    if (!hotbar) {
        if (_hotbarObserver) {
            try { _hotbarObserver.disconnect(); } catch { /* ignore */ }
            _hotbarObserver = null;
            _observedHotbarEl = null;
        }
        return;
    }
    if (_observedHotbarEl === hotbar && _hotbarObserver) return;

    if (_hotbarObserver) {
        try { _hotbarObserver.disconnect(); } catch { /* ignore */ }
    }
    try {
        _hotbarObserver = new MutationObserver(() => _scheduleHotbarReposition());
        _hotbarObserver.observe(hotbar, {
            attributes: true,
            childList: true,
            subtree: true,
            attributeFilter: ["class", "style", "hidden", "aria-expanded"]
        });
        _observedHotbarEl = hotbar;
    } catch {
        _hotbarObserver = null;
        _observedHotbarEl = null;
    }
}

/**
 * Reposition any mounted Respite bottom bar above `#hotbar` and notify listeners if bottom changed.
 * @returns {number}
 */
export function repositionRespiteBars() {
    const offset = getRespiteBarBottomOffset();
    if (typeof document === "undefined") return offset;

    const targetBottom = `${offset}px`;
    let anyMounted = false;
    let changed = false;

    for (const id of RESPITE_BOTTOM_BAR_IDS) {
        const bar = document.getElementById?.(id);
        if (!bar) continue;
        anyMounted = true;
        if (bar.style && bar.style.bottom !== targetBottom) {
            bar.style.bottom = targetBottom;
            changed = true;
        }
    }

    if (anyMounted) {
        _ensureHotbarWatchers();
    } else {
        _teardownHotbarWatchers();
    }

    if (changed) {
        notifyRespiteBarChanged({ active: anyMounted, bottom: offset });
    }
    return offset;
}

function _removeBarById(id, { silent = false } = {}) {
    const el = document.getElementById?.(id);
    if (!el) return false;
    el.remove();
    if (!silent) {
        repositionRespiteBars();
        notifyRespiteBarChanged({ active: false, id });
    }
    return true;
}

/**
 * Shows a persistent rejoin notification when the player closes the rest window.
 * @param {object} [app] - Active player rest app for phase/progress info.
 * @param {function} rejoinFn - Callback to rejoin the rest.
 */
export function showRejoinNotification(app, rejoinFn) {
    _removeBarById("respite-rejoin-bar", { silent: true });
    const el = document.createElement("div");
    el.id = "respite-rejoin-bar";
    const awaitingCombat = app?._awaitingCombat;
    const phaseLabel = awaitingCombat ? game.i18n.localize("ionrift-respite.rejoin.awaitingCombat") : (app?._phase ? game.i18n.format("ionrift-respite.rejoin.phaseLabel", { phase: app._phase }) : game.i18n.localize("ionrift-respite.rejoin.active"));
    const isActivity = app?._phase === "activity";
    const partySize = isActivity ? (getPartyActors().length || 0) : 0;
    const activitiesResolved = isActivity ? (app?._characterChoices?.size ?? 0) : 0;
    const trackFood = isActivity && game.settings.get(MODULE_ID, "trackFood");
    const membersReady = isActivity ? (() => {
        let count = 0;
        const actors = getPartyActors();
        for (const a of actors) {
            const hasActivity = app?._characterChoices?.has(a.id);
            const hasRations = !trackFood || (app?._activityMealRationsSubmitted?.has(a.id));
            if (hasActivity && hasRations) count++;
        }
        return count;
    })() : 0;
    const allDone = isActivity && partySize > 0 && membersReady >= partySize;

    // Check if the current viewer has submitted (any owned actor)
    const viewerDone = isActivity ? getPartyActors().some(a => {
        const owned = (a.ownership?.[game.user.id] ?? 0) >= CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
        if (!owned) return false;
        const hasActivity = app?._characterChoices?.has(a.id);
        const hasRations = !trackFood || (app?._activityMealRationsSubmitted?.has(a.id));
        return hasActivity && hasRations;
    }) : false;

    const progressHtml = isActivity
        ? (viewerDone
            ? `<span class="respite-bar-progress"><i class="fas fa-users"></i> ${game.i18n.format("ionrift-respite.rejoin.partyMembersReady", { ready: membersReady, total: partySize })}</span>`
            : `<span class="respite-bar-progress respite-bar-advisory"><i class="fas fa-hand-pointer"></i> ${trackFood ? game.i18n.localize("ionrift-respite.rejoin.chooseActivityAndRations") : game.i18n.localize("ionrift-respite.rejoin.chooseActivity")}</span>`)
        : "";
    el.innerHTML = `
        <i class="fas fa-campground"></i>
        <span>${game.i18n.format("ionrift-respite.rejoin.restInProgressWithPhase", { phase: phaseLabel })}</span>
        ${progressHtml}
        <button type="button" id="respite-rejoin-btn"${allDone ? ' class="respite-resume-ready"' : ""}>${awaitingCombat ? game.i18n.localize("ionrift-respite.rejoin.btnView") : game.i18n.localize("ionrift-respite.rejoin.btnResume")}</button>
    `;
    el.querySelector("#respite-rejoin-btn").addEventListener("click", () => {
        removeRejoinNotification();
        if (app && !app.rendered) {
            app.render({ force: true });
        } else {
            rejoinFn();
        }
    });
    document.body.appendChild(el);
    const bottom = repositionRespiteBars();
    notifyRespiteBarChanged({ active: true, id: el.id, bottom });
}

/**
 * Removes the rejoin notification bar.
 */
export function removeRejoinNotification() {
    _removeBarById("respite-rejoin-bar");
}

/**
 * Shows a persistent rejoin notification when the player's short rest window
 * is closed but the short rest is still active.
 * @param {function} rejoinFn - Callback to rejoin the short rest.
 */
export function showShortRestRejoinNotification(rejoinFn) {
    _removeBarById("respite-short-rest-rejoin-bar", { silent: true });
    const el = document.createElement("div");
    el.id = "respite-short-rest-rejoin-bar";
    el.innerHTML = `
        <i class="fas fa-mug-hot"></i>
        <span>${game.i18n.localize("ionrift-respite.rejoin.shortRestInProgressDesc")}</span>
        <button type="button" id="respite-short-rest-rejoin-btn">${game.i18n.localize("ionrift-respite.rejoin.btnRejoin")}</button>
    `;
    el.querySelector("#respite-short-rest-rejoin-btn").addEventListener("click", () => {
        rejoinFn();
    });
    document.body.appendChild(el);
    const bottom = repositionRespiteBars();
    notifyRespiteBarChanged({ active: true, id: el.id, bottom });
}

/**
 * Removes the short rest rejoin notification bar.
 */
export function removeShortRestRejoinNotification() {
    _removeBarById("respite-short-rest-rejoin-bar");
}

/**
 * Shows a "preparing rest" notification when the GM opens the setup wizard.
 */
export function showPrepNotification() {
    _removeBarById("respite-prep-bar", { silent: true });
    const el = document.createElement("div");
    el.id = "respite-prep-bar";
    el.innerHTML = `
        <i class="fas fa-campground"></i>
        <span>${game.i18n.localize("ionrift-respite.rejoin.gmPreparingRest")}</span>
    `;
    document.body.appendChild(el);
    const bottom = repositionRespiteBars();
    notifyRespiteBarChanged({ active: true, id: el.id, bottom });
}

/**
 * Removes the prep notification bar.
 */
export function removePrepNotification() {
    _removeBarById("respite-prep-bar");
}

/**
 * Shows a persistent GM indicator when the rest window is closed but a rest is still active.
 * @param {object} app - The active RestSetupApp instance.
 */
export function showGmRestIndicator(app) {
    if (!game.user?.isGM) return;
    _removeBarById("respite-gm-rest-bar", { silent: true });
    const el = document.createElement("div");
    el.id = "respite-gm-rest-bar";
    const awaitingCombat = app?._awaitingCombat;
    const phaseLabel = awaitingCombat ? game.i18n.localize("ionrift-respite.rejoin.awaitingCombat") : game.i18n.format("ionrift-respite.rejoin.phaseLabel", { phase: app?._phase ?? game.i18n.localize("ionrift-respite.rejoin.active") });
    const isActivity = app?._phase === "activity";
    const partySize = isActivity ? getPartyActors().length : 0;
    const activitiesResolved = isActivity ? (app?._characterChoices?.size ?? 0) : 0;
    const trackFood = isActivity && game.settings.get(MODULE_ID, "trackFood");
    // TotM: rations are collected in the dedicated meal phase, not the activity phase.
    // Mirror the allRationsSubmitted bypass used in the template context builder.
    const isTotM = isActivity && app._isTotM;
    const membersReady = isActivity ? (() => {
        let count = 0;
        const actors = getPartyActors();
        for (const a of actors) {
            const hasActivity = app?._characterChoices?.has(a.id);
            const hasRations = !trackFood || isTotM || (app?._activityMealRationsSubmitted?.has(a.id));
            if (hasActivity && hasRations) count++;
        }
        return count;
    })() : 0;
    const allDone = isActivity && partySize > 0 && membersReady >= partySize;
    const progressHtml = isActivity
        ? `<span class="respite-bar-progress"><i class="fas fa-users"></i> ${game.i18n.format("ionrift-respite.rejoin.partyMembersReady", { ready: membersReady, total: partySize })}</span>`
        : "";
    el.innerHTML = `
        <i class="fas fa-campground"></i>
        <span>${game.i18n.format("ionrift-respite.rejoin.restInProgressWithPhase", { phase: phaseLabel })}</span>
        ${progressHtml}
        <button type="button" id="respite-gm-resume-btn"${allDone ? ' class="respite-resume-ready"' : ""}>${awaitingCombat ? game.i18n.localize("ionrift-respite.rejoin.btnView") : game.i18n.localize("ionrift-respite.rejoin.btnResume")}</button>
    `;
    el.querySelector("#respite-gm-resume-btn").addEventListener("click", () => {
        removeGmRestIndicator();
        if (app) {
            app._canvasFocusedStationId = null;
            if (!app.rendered) app.render({ force: true });
        }
    });
    document.body.appendChild(el);
    const bottom = repositionRespiteBars();
    notifyRespiteBarChanged({ active: true, id: el.id, bottom });
}

/**
 * Removes the GM rest indicator bar.
 */
export function removeGmRestIndicator() {
    _removeBarById("respite-gm-rest-bar");
}

/**
 * Updates the task-count span in the existing GM rest indicator bar.
 * Call whenever _characterChoices or _activityMealRationsSubmitted changes.
 * Safe to call even if the bar isn't visible. No-ops cleanly.
 * @param {object} app - The active RestSetupApp instance.
 */
export function refreshGmRestIndicator(app) {
    const bar = document.getElementById("respite-gm-rest-bar");
    if (!bar) return;
    if (app?._phase !== "activity") {
        repositionRespiteBars();
        return;
    }
    const span = bar.querySelector(".respite-bar-progress");
    if (!span) {
        repositionRespiteBars();
        return;
    }
    const trackFood = game.settings.get(MODULE_ID, "trackFood");
    const isTotM = app._isTotM;
    const actors = getPartyActors();
    let membersReady = 0;
    for (const a of actors) {
        const hasActivity = app._characterChoices?.has(a.id);
        const hasRations = !trackFood || isTotM || (app._activityMealRationsSubmitted?.has(a.id));
        if (hasActivity && hasRations) membersReady++;
    }
    const partySize = actors.length;
    span.textContent = game.i18n.format("ionrift-respite.rejoin.partyMembersReady", { ready: membersReady, total: partySize });
    const btn = bar.querySelector("#respite-gm-resume-btn");
    if (btn) btn.classList.toggle("respite-resume-ready", partySize > 0 && membersReady >= partySize);
    const bottom = repositionRespiteBars();
    notifyRespiteBarChanged({ active: true, id: bar.id, bottom });
}

/**
 * Updates the task-count span in the existing player rejoin bar.
 * Call whenever _characterChoices changes on the player RSA.
 * @param {object} app - The active player RestSetupApp instance.
 */
export function refreshRejoinBar(app) {
    const bar = document.getElementById("respite-rejoin-bar");
    if (!bar) return;
    if (app?._phase !== "activity") {
        repositionRespiteBars();
        return;
    }
    const span = bar.querySelector(".respite-bar-progress");
    if (!span) {
        repositionRespiteBars();
        return;
    }
    const trackFood = game.settings.get(MODULE_ID, "trackFood");
    // TotM: rations collected in meal phase, not activity phase; bypass ration requirement.
    const isTotM = app._isTotM;
    const actors = getPartyActors();
    let membersReady = 0;
    for (const a of actors) {
        const hasActivity = app._characterChoices?.has(a.id);
        const hasRations = !trackFood || isTotM || (app._activityMealRationsSubmitted?.has(a.id));
        if (hasActivity && hasRations) membersReady++;
    }
    const partySize = actors.length;

    const viewerDone = actors.some(a => {
        const owned = (a.ownership?.[game.user.id] ?? 0) >= CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
        if (!owned) return false;
        return app._characterChoices?.has(a.id) && (!trackFood || isTotM || app._activityMealRationsSubmitted?.has(a.id));
    });

    if (viewerDone) {
        span.textContent = game.i18n.format("ionrift-respite.rejoin.partyMembersReady", { ready: membersReady, total: partySize });
        span.classList.remove("respite-bar-advisory");
    } else {
        span.textContent = (trackFood && !isTotM) ? game.i18n.localize("ionrift-respite.rejoin.chooseActivityAndRations") : game.i18n.localize("ionrift-respite.rejoin.chooseActivity");
        span.classList.add("respite-bar-advisory");
    }
    const btn = bar.querySelector("#respite-rejoin-btn");
    if (btn) btn.classList.toggle("respite-resume-ready", partySize > 0 && membersReady >= partySize);
    const bottom = repositionRespiteBars();
    notifyRespiteBarChanged({ active: true, id: bar.id, bottom });
}

/**
 * Shows a persistent GM indicator when the short rest window is closed but the rest persists.
 * @param {function} resumeFn - Callback to resume the GM short rest.
 */
export function showGmShortRestIndicator(resumeFn) {
    if (!game.user?.isGM) return;
    _removeBarById("respite-gm-short-rest-bar", { silent: true });
    const el = document.createElement("div");
    el.id = "respite-gm-short-rest-bar";
    el.innerHTML = `
        <i class="fas fa-mug-hot"></i>
        <span>${game.i18n.localize("ionrift-respite.rejoin.shortRestInProgress")}</span>
        <button type="button" id="respite-gm-short-rest-resume-btn">${game.i18n.localize("ionrift-respite.rejoin.btnResume")}</button>
    `;
    el.querySelector("#respite-gm-short-rest-resume-btn").addEventListener("click", () => {
        removeGmShortRestIndicator();
        resumeFn();
    });
    document.body.appendChild(el);
    const bottom = repositionRespiteBars();
    notifyRespiteBarChanged({ active: true, id: el.id, bottom });
}

/**
 * Removes the GM short rest indicator bar.
 */
export function removeGmShortRestIndicator() {
    _removeBarById("respite-gm-short-rest-bar");
}
