// Small dependency-free base64 helpers. The GUI host is not a browser, so
// `btoa`/`atob` are not guaranteed to exist.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

function encode(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let out = ""
  for (let i = 0; i < input.length; i += 3) {
    const a = input[i]
    const b = i + 1 < input.length ? input[i + 1] : 0
    const c = i + 2 < input.length ? input[i + 2] : 0
    const triple = (a << 16) | (b << 8) | c
    out += ALPHABET[(triple >> 18) & 63]
    out += ALPHABET[(triple >> 12) & 63]
    out += i + 1 < input.length ? ALPHABET[(triple >> 6) & 63] : "="
    out += i + 2 < input.length ? ALPHABET[triple & 63] : "="
  }
  return out
}

function decode(text) {
  const clean = String(text).replace(/[^A-Za-z0-9+/=]/g, "")
  const lookup = new Int16Array(128).fill(-1)
  for (let i = 0; i < ALPHABET.length; i++) lookup[ALPHABET.charCodeAt(i)] = i

  let padding = 0
  if (clean.endsWith("==")) padding = 2
  else if (clean.endsWith("=")) padding = 1

  const length = (clean.length / 4) * 3 - padding
  const bytes = new Uint8Array(Math.max(0, length))
  let o = 0
  for (let i = 0; i < clean.length; i += 4) {
    const n1 = lookup[clean.charCodeAt(i)] ?? 0
    const n2 = lookup[clean.charCodeAt(i + 1)] ?? 0
    const n3 = clean[i + 2] === "=" ? 0 : (lookup[clean.charCodeAt(i + 2)] ?? 0)
    const n4 = clean[i + 3] === "=" ? 0 : (lookup[clean.charCodeAt(i + 3)] ?? 0)
    const triple = (n1 << 18) | (n2 << 12) | (n3 << 6) | n4
    if (o < bytes.length) bytes[o++] = (triple >> 16) & 255
    if (o < bytes.length) bytes[o++] = (triple >> 8) & 255
    if (o < bytes.length) bytes[o++] = triple & 255
  }
  return bytes
}

/** Encodes a JavaScript string as UTF-16LE base64, as PowerShell's -EncodedCommand expects. */
function encodeUtf16Le(text) {
  const value = String(text)
  const bytes = new Uint8Array(value.length * 2)
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    bytes[i * 2] = code & 255
    bytes[i * 2 + 1] = (code >> 8) & 255
  }
  return encode(bytes)
}

module.exports = { encode, decode, encodeUtf16Le }
