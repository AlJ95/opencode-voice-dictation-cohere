const catalogs = require("./catalogs")
const { baseLanguage, uiLocale } = require("./languages")

/** Interpolates `{{name}}` placeholders. */
function format(template, params) {
  if (!params) return template
  return template.replace(/\{\{(\w+)\}\}/g, (match, name) => {
    const value = params[name]
    return value === undefined ? match : String(value)
  })
}

/** Translates from the plugin catalog, falling back to English and then the key. */
function translate(locale, key, params) {
  const english = catalogs.en || {}
  const table = catalogs[locale] || english
  return format(table[key] ?? english[key] ?? key, params)
}

/**
 * Returns a translator that follows the app language for `auto`, and the
 * plugin catalog for a forced language.
 */
function createTranslator(appLocale, locale) {
  return (key, params) => {
    const value = locale()
    let effective = value && value !== "auto" ? value : "auto"
    if (effective === "auto") {
      const fromApp = uiLocale(baseLanguage(appLocale()))
      effective = fromApp === "auto" ? "en" : fromApp
    }
    return translate(effective, key, params)
  }
}

module.exports = { translate, createTranslator }
