"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeTerms = normalizeTerms;
exports.mergeTerms = mergeTerms;
exports.buildWhisperPrompt = buildWhisperPrompt;
exports.buildHotwords = buildHotwords;
exports.termCount = termCount;
/**
 * Custom vocabulary for the Whisper engines.
 *
 * Whisper's initial prompt and faster-whisper's hotwords are hints, not a
 * guarantee: they bias the decoder toward the terms but the user still reviews
 * the transcript. Keep the list short, because both mechanisms have a small
 * token budget and a long list can hurt more than it helps.
 */
const MAX_TERMS = 60;
const MAX_CHARS = 900;
/** Splits on commas, semicolons and newlines, trims, deduplicates and caps. */
function normalizeTerms(input) {
    if (!input)
        return [];
    const seen = new Set();
    const terms = [];
    for (const raw of input.split(/[,;\n]+/)) {
        const term = raw.trim().replace(/\s+/g, " ");
        if (!term)
            continue;
        const key = term.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        terms.push(term);
        if (terms.length >= MAX_TERMS)
            break;
        if (terms.join(", ").length > MAX_CHARS) {
            terms.pop();
            break;
        }
    }
    return terms;
}
/** Combines several sources, with later sources adding new terms only. */
function mergeTerms(...inputs) {
    return normalizeTerms(inputs.filter(Boolean).join(", "));
}
function toTermInput(input) {
    if (typeof input === "string" || input === undefined)
        return input;
    return input.join(", ");
}
/** Natural-language prompt for whisper.cpp and WhisperX's initial_prompt. */
function buildWhisperPrompt(input) {
    const terms = normalizeTerms(toTermInput(input));
    if (terms.length === 0)
        return "";
    return `Glossary: ${terms.join(", ")}.`;
}
/** Comma-separated hotwords for faster-whisper. */
function buildHotwords(input) {
    const terms = normalizeTerms(toTermInput(input));
    return terms.join(", ");
}
function termCount(input) {
    return normalizeTerms(input).length;
}
