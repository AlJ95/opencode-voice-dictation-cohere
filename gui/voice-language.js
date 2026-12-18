"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveVoiceLanguage = resolveVoiceLanguage;
exports.matchesLanguage = matchesLanguage;
exports.voicesForLanguage = voicesForLanguage;
exports.onlyVoicesForLanguage = onlyVoicesForLanguage;
exports.firstVoiceForLanguage = firstVoiceForLanguage;
/** Resolves `auto` to the app locale, then keeps only the base language (`es-ES` → `es`). */
function resolveVoiceLanguage(locale, fallback) {
    const value = locale && locale !== "auto" ? locale : fallback;
    const base = value?.split("-")[0]?.trim().toLowerCase();
    return base && base.length > 0 ? base : "es";
}
/** Whether a voice locale (`ru-RU`) belongs to the requested base language (`ru`). */
function matchesLanguage(locale, language) {
    const base = language.toLowerCase();
    if (!base)
        return true;
    const value = locale?.replace(/_/g, "-").toLowerCase();
    return value === base || (value?.startsWith(`${base}-`) ?? false);
}
/** Returns the voices for `language`, or every voice when that language has none. */
function voicesForLanguage(voices, language) {
    const matching = voices.filter((voice) => matchesLanguage(voice.locale, language));
    return matching.length > 0 ? matching : [...voices];
}
/** Returns only the voices for `language`; empty when the system has none. */
function onlyVoicesForLanguage(voices, language) {
    return voices.filter((voice) => matchesLanguage(voice.locale, language));
}
/** Returns the first voice for `language`, or undefined when there is none. */
function firstVoiceForLanguage(voices, language) {
    return voices.find((voice) => matchesLanguage(voice.locale, language));
}
