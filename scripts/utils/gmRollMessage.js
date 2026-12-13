import { settleAfter } from "/modules/ionrift-library/scripts/services/rolls/DiceSettle.js";

/**
 * Returns the Roll#toMessage options needed to keep a roll GM-private across
 * Foundry V12-V14. In V14, passing only `whisper` without `messageMode` causes
 * Roll#toMessage -> ChatMessage#applyMode("public") to clear `whisper`.
 * @returns {{ messageMode: string } | { rollMode: string }}
 */
export function getGmRollMessageOptions() {
    if (globalThis.CONFIG?.ChatMessage?.modes || Number(globalThis.game?.release?.generation) >= 14) {
        return { messageMode: "gm" };
    }
    return { rollMode: globalThis.CONST?.DICE_ROLL_MODES?.PRIVATE ?? "gmroll" };
}

/**
 * Posts a GM-only roll to chat and waits for Dice So Nice (when active) to settle.
 * @param {Roll} roll
 * @param {object} messageData
 * @param {number} [timeoutMs=5000]
 * @returns {Promise<ChatMessage|null>}
 */
export function postGmRollAndSettle(roll, messageData, timeoutMs = 5000) {
    return settleAfter(() => roll.toMessage(messageData, getGmRollMessageOptions()), timeoutMs);
}
