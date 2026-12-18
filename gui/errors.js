/**
 * RPC errors do not always arrive as `Error` instances: the bridge may deliver
 * a plain object. Extract the useful text so the UI shows the real cause (for
 * example, a missing ffmpeg) instead of a generic message.
 */
function errorMessage(cause, fallback) {
  if (cause instanceof Error && cause.message) return cause.message
  if (typeof cause === "string" && cause) return cause

  if (cause && typeof cause === "object") {
    for (const key of ["message", "error", "detail", "defect"]) {
      const found = cause[key]
      if (typeof found === "string" && found) return found
    }

    const data = cause.data
    if (data && typeof data === "object") {
      const message = data.message
      if (typeof message === "string" && message) return message
    }

    try {
      const json = JSON.stringify(cause)
      if (json && json !== "{}") return json
    } catch {
      return fallback
    }
  }

  return fallback
}

module.exports = { errorMessage }
