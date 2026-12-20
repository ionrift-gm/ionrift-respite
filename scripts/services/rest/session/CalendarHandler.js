/**
 * CalendarHandler
 * Centralizes all calendar interactions behind a stable adapter interface.
 * Supports Simple Calendar, Calendaria (by 3 Death Saves),
 * and Simple Timekeeping (by TheRipper93).
 * Additional providers can be added by extending detection and API mapping.
 */

import { MODULE_ID } from "../../../data/moduleId.js";

/** Check if either Simple Calendar variant is active */
function _isSimpleCalendarActive() {
    return (game.modules.get("foundryvtt-simple-calendar")?.active
         || game.modules.get("foundryvtt-simple-calendar-reborn")?.active)
        && typeof SimpleCalendar !== "undefined";
}

/** Check if Calendaria is active */
function _isCalendariaActive() {
    return game.modules.get("calendaria")?.active
        && typeof CALENDARIA !== "undefined";
}

export class CalendarHandler {

    /**
     * Returns true if a supported calendar module or core Foundry game.time is active.
     * @returns {boolean}
     */
    static isAvailable() {
        if (_isSimpleCalendarActive()) {
            return true;
        }
        if (_isCalendariaActive()) {
            return true;
        }
        if (game.modules.get("simple-timekeeping")?.active) {
            return true;
        }
        if (typeof game !== "undefined" && game.time) {
            return true;
        }
        return false;
    }

    /**
     * Advances in-game world time based on rest type and variant.
     * Normal: long = 8h, short = 1h.
     * Gritty: long = 7d (168h), short = 8h.
     * Epic:   long = 1h, short = 1min (rounds to 0h, skipped).
     * @param {string} [restType="long"]
     * @returns {Promise<void>}
     */
    static async advanceRestTime(restType = "long") {
        if (!game.user?.isGM) return;
        const variant = game.ionrift?.respite?.adapter?.getRestVariant?.() ?? "normal";
        let minutes;
        if (restType === "short") {
            minutes = variant === "gritty" ? 480 : variant === "epic" ? 1 : 60;
        } else {
            minutes = variant === "gritty" ? 10_080 : variant === "epic" ? 60 : 480;
        }
        if (minutes <= 0) return;
        try {
            if (_isCalendariaActive() && typeof CALENDARIA.api.advanceTime === "function") {
                const hours = Math.floor(minutes / 60);
                const mins = minutes % 60;
                await CALENDARIA.api.advanceTime({ hour: hours, ...(mins > 0 ? { minute: mins } : {}) });
                return;
            }
            const seconds = minutes * 60;
            if (typeof game.time?.advance === "function") {
                await game.time.advance(seconds);
            }
        } catch (e) {
            console.warn(`${MODULE_ID} | CalendarHandler.advanceRestTime failed:`, e);
        }
    }

    /**
     * Returns a string date key for the current in-game date, or null if unavailable.
     * @returns {string|null} e.g. "1-3-15" (year-month-day)
     */
    static getCurrentDate() {
        try {
            if (_isSimpleCalendarActive()) {
                const dt = SimpleCalendar.api.currentDateTime();
                return `${dt.year}-${dt.month}-${dt.day}`;
            }
            if (_isCalendariaActive()) {
                const dt = CALENDARIA.api.getCurrentDateTime();
                return `${dt.year}-${dt.month}-${dt.day}`;
            }
            if (game.modules.get("simple-timekeeping")?.active && game.time?.components) {
                const tc = game.time.components;
                return `${tc.year}-${tc.month}-${tc.day}`;
            }
            if (game.time?.components) {
                const tc = game.time.components;
                return `${tc.year}-${tc.month}-${tc.day}`;
            }
        } catch (e) {
            console.warn(`${MODULE_ID} | CalendarHandler.getCurrentDate failed:`, e);
        }
        return null;
    }

    /**
     * Returns an end-user-readable formatted date string, or null if unavailable.
     * Used for chat messages and UI display.
     * @returns {string|null}
     */
    static getFormattedDate() {
        try {
            if (_isSimpleCalendarActive()) {
                const dt = SimpleCalendar.api.currentDateTime();
                const monthName = SimpleCalendar.api.getCurrentMonth?.()?.name;
                if (monthName) {
                    return `Day ${dt.day + 1} of ${monthName}, Year ${dt.year}`;
                }
                return `Day ${dt.day + 1}, Month ${dt.month + 1}, Year ${dt.year}`;
            }
            if (_isCalendariaActive()) {
                if (typeof CALENDARIA.api.formatDate === "function") {
                    return CALENDARIA.api.formatDate(null, "dateLong");
                }
                // Calendaria uses 1-indexed month/day - no +1 needed
                const dt = CALENDARIA.api.getCurrentDateTime();
                return `Day ${dt.day}, Month ${dt.month}, Year ${dt.year}`;
            }
            if (game.modules.get("simple-timekeeping")?.active && game.time?.components) {
                const tc = game.time.components;
                return `Day ${tc.day + 1}, Month ${tc.month + 1}, Year ${tc.year}`;
            }
            if (game.time?.components) {
                const tc = game.time.components;
                return `Day ${tc.day + 1}, Month ${tc.month + 1}, Year ${tc.year}`;
            }
        } catch (e) {
            console.warn(`${MODULE_ID} | CalendarHandler.getFormattedDate failed:`, e);
        }
        return null;
    }

    /**
     * Returns the current in-game time-of-day and day length, or null if unavailable.
     * @returns {{ hour: number, minute: number, hoursPerDay: number, minutesPerHour: number }|null}
     */
    static getCurrentTimeOfDay() {
        try {
            if (_isSimpleCalendarActive()) {
                const dt = SimpleCalendar.api.currentDateTime();
                const calTime = SimpleCalendar.api.getCurrentCalendar?.()?.time;
                return {
                    hour: Number(dt?.hour ?? 0),
                    minute: Number(dt?.minute ?? 0),
                    hoursPerDay: Number(calTime?.hoursInDay ?? 24) || 24,
                    minutesPerHour: Number(calTime?.minutesInHour ?? 60) || 60
                };
            }
            if (_isCalendariaActive()) {
                const dt = CALENDARIA.api.getCurrentDateTime();
                const cal = CALENDARIA.api.getActiveCalendar?.();
                return {
                    hour: Number(dt?.hour ?? 0),
                    minute: Number(dt?.minute ?? 0),
                    hoursPerDay: Number(cal?.days?.hoursPerDay ?? 24) || 24,
                    minutesPerHour: Number(cal?.days?.minutesPerHour ?? 60) || 60
                };
            }
            if (game.time?.components) {
                const tc = game.time.components;
                const days = game.time?.calendar?.days;
                return {
                    hour: Number(tc.hour ?? 0),
                    minute: Number(tc.minute ?? 0),
                    hoursPerDay: Number(days?.hoursPerDay ?? 24) || 24,
                    minutesPerHour: Number(days?.minutesPerHour ?? 60) || 60
                };
            }
            if (typeof game.time?.worldTime === "number") {
                const daySeconds = ((game.time.worldTime % 86400) + 86400) % 86400;
                return {
                    hour: Math.floor(daySeconds / 3600),
                    minute: Math.floor((daySeconds % 3600) / 60),
                    hoursPerDay: 24,
                    minutesPerHour: 60
                };
            }
        } catch (e) {
            console.warn(`${MODULE_ID} | CalendarHandler.getCurrentTimeOfDay failed:`, e);
        }
        return null;
    }

    /**
     * Checks if the party has already rested on the current in-game day.
     * @returns {boolean} true if a rest has already been recorded today.
     */
    static hasRestedToday() {
        if (!this.isAvailable()) return false;
        try {
            const today = this.getCurrentDate();
            if (!today) return false;
            const lastRest = game.settings.get(MODULE_ID, "lastRestDate");
            return lastRest === today;
        } catch (e) {
            console.warn(`${MODULE_ID} | CalendarHandler.hasRestedToday failed:`, e);
            return false;
        }
    }

    /**
     * Returns whether long resting is gated by the daily cooldown and the
     * formatted in-game time remaining until the next calendar day.
     *
     * @returns {{ locked: boolean, remainingMinutes: number|null, hours?: number, minutes?: number, formatted: string }}
     */
    static getRestCooldownStatus() {
        if (!this.hasRestedToday()) {
            return { locked: false, remainingMinutes: 0, formatted: "" };
        }
        const tod = this.getCurrentTimeOfDay();
        if (!tod) {
            return { locked: true, remainingMinutes: null, formatted: "" };
        }
        const totalDayMinutes = tod.hoursPerDay * tod.minutesPerHour;
        const rawElapsed = (tod.hour * tod.minutesPerHour) + tod.minute;
        const elapsedMinutes = Math.max(0, Math.min(totalDayMinutes, rawElapsed));
        const remainingMinutes = Math.max(1, totalDayMinutes - elapsedMinutes);
        const hours = Math.floor(remainingMinutes / tod.minutesPerHour);
        const minutes = remainingMinutes % tod.minutesPerHour;

        let formatted;
        if (hours > 0 && minutes > 0) {
            formatted = typeof game.i18n?.format === "function"
                ? game.i18n.format("ionrift-respite.calendar.cooldownHoursMinutes", { hours, minutes })
                : `${hours}h ${minutes}m`;
        } else if (hours > 0) {
            formatted = typeof game.i18n?.format === "function"
                ? game.i18n.format("ionrift-respite.calendar.cooldownHours", { hours })
                : `${hours}h`;
        } else {
            formatted = typeof game.i18n?.format === "function"
                ? game.i18n.format("ionrift-respite.calendar.cooldownMinutes", { minutes })
                : `${minutes}m`;
        }

        return { locked: true, remainingMinutes, hours, minutes, formatted };
    }

    /**
     * Records the current date as the last rest date, gating the next long rest.
     *
     * @param {object} [options]
     * @param {boolean} [options.announce=true] - Post the generic "Rest Complete"
     *   card. Flows that already post their own summary pass false.
     * @returns {Promise<void>}
     */
    static async recordRestDate({ announce = true } = {}) {
        if (!this.isAvailable()) return;
        try {
            const dateKey = this.getCurrentDate();
            if (!dateKey) return;

            await game.settings.set(MODULE_ID, "lastRestDate", dateKey);
            if (!announce) return;

            const formatted = this.getFormattedDate();
            const dateDisplay = formatted ?? dateKey;
            await ChatMessage.create({
                content: `<p><i class="fas fa-campground"></i> <strong>${game.i18n.localize("ionrift-respite.calendar.restComplete")}</strong></p>
                          <p>${game.i18n.format("ionrift-respite.calendar.partyRests", { date: dateDisplay })}</p>`,
                speaker: { alias: "Respite" },
                flags: { [MODULE_ID]: { type: "calendarRest" } }
            });
        } catch (e) {
            console.warn(`${MODULE_ID} | CalendarHandler.recordRestDate failed:`, e);
        }
    }
}
