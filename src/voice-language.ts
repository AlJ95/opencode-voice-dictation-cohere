export interface LanguageVoice {
  locale?: string
}

/** Resolves `auto` to the app locale, then keeps only the base language (`es-ES` → `es`). */
export function resolveVoiceLanguage(locale: string | undefined, fallback: string | undefined): string {
  const value = locale && locale !== "auto" ? locale : fallback
  const base = value?.split("-")[0]?.trim().toLowerCase()
  return base && base.length > 0 ? base : "es"
}

/** Whether a voice locale (`ru-RU`) belongs to the requested base language (`ru`). */
export function matchesLanguage(locale: string | undefined, language: string): boolean {
  const base = language.toLowerCase()
  if (!base) return true
  const value = locale?.replace(/_/g, "-").toLowerCase()
  return value === base || (value?.startsWith(`${base}-`) ?? false)
}

/** Returns the voices for `language`, or every voice when that language has none. */
export function voicesForLanguage<T extends LanguageVoice>(voices: readonly T[], language: string): T[] {
  const matching = voices.filter((voice) => matchesLanguage(voice.locale, language))
  return matching.length > 0 ? matching : [...voices]
}

/** Returns only the voices for `language`; empty when the system has none. */
export function onlyVoicesForLanguage<T extends LanguageVoice>(voices: readonly T[], language: string): T[] {
  return voices.filter((voice) => matchesLanguage(voice.locale, language))
}

/** Returns the first voice for `language`, or undefined when there is none. */
export function firstVoiceForLanguage<T extends LanguageVoice>(
  voices: readonly T[],
  language: string,
): T | undefined {
  return voices.find((voice) => matchesLanguage(voice.locale, language))
}
