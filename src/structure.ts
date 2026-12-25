import type { IncomingMessage } from 'node:http'

/** What a client sent, without a value: names with the type of each value, and the body's format and size. */
export interface Part {
  name: string
  encoding: number
  origin?: 1
  pairs?: { key: string; value: string }[]
  truncated?: boolean
  size?: number
}

const maxQuery = 8192
const maxPairs = 64

// The word itself is sent, so a profile learns that `page` is a number and notices when it is text.
function typeOf(value: unknown) {
  if (Array.isArray(value)) return 'list'
  if (typeof value !== 'string') return
  if (!value) return 'empty'
  if (value === 'true' || value === 'false') return 'boolean'
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return 'number'
  if (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) return 'uuid'
  return 'string'
}

// Clients choose query names too. Keep only what looks like a field name: no address, number, key or free text.
function fieldName(name: string) {
  const plain = /^[A-Za-z_$][\w$.:[\]-]{0,63}$/.test(name) && !/\d{5}|[\da-f]{16}/i.test(name)
  return plain && !(/[\w-]{20}/.test(name) && /\d/.test(name)) ? name : '{other}'
}

/** The parameters of a matched route, named by its template and never by the request. */
export function pathPart(template: string, params: Record<string, unknown> | null | undefined): Part | undefined {
  const pairs = []
  for (const [, key] of template.matchAll(/\[(?:\.{3})?([^[\].]+)\]/g)) {
    const value = params && Object.hasOwn(params, key) ? typeOf(params[key]) : undefined
    if (value) pairs.push({ key, value })
  }
  return pairs.length ? { name: 'path', encoding: 1, pairs } : undefined
}

export function queryPart(url: string): Part {
  const start = url.indexOf('?')
  const query = start < 0 ? '' : url.slice(start + 1, start + 1 + maxQuery)
  const fields = query.split('&', maxPairs + 1)
  let truncated = start >= 0 && url.length > start + 1 + maxQuery
  // The last field may be cut inside its name or value.
  if (truncated || fields.length > maxPairs) {
    truncated = true
    fields.pop()
  }
  const pairs = []
  for (const field of fields) {
    if (!field) continue
    const [[name, value] = ['', '']] = new URLSearchParams(field)
    // Next.js adds these itself: the RSC cache key, and on Vercel the route parameters with their values.
    if (name === '_rsc' || /^nxt[PI]/.test(name)) continue
    // `?text` without `=` can be a value as well as a name.
    pairs.push({ key: field.includes('=') ? fieldName(name) : '{other}', value: typeOf(value)! })
  }
  return { name: 'query', encoding: 1, pairs, ...truncated && { truncated } }
}

/** Only what the headers declare; the body is never read. A chunked body has no declared size. */
export function bodyPart({ headers }: IncomingMessage): Part | undefined {
  if (headers['transfer-encoding']) return
  const size = Number(headers['content-length'] ?? 0)
  if (!Number.isSafeInteger(size) || size < 0) return
  const type = headers['content-type']?.split(';', 1)[0].trim().toLowerCase() ?? ''
  const encoding = !size ? 0 : type.includes('json') ? 2 : type === 'application/x-www-form-urlencoded' ? 3 : type.startsWith('multipart/') ? 4 : 0
  return { name: 'body', encoding, size }
}
