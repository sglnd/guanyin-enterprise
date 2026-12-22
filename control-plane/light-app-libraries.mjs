import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'

const unpack = promisify(gunzip)

const { current, assets } = JSON.parse(readFileSync(new URL('./public/app-libs/catalog.json', import.meta.url)))
export const libraryNames = Object.keys(current)

export function libraryDetails(keys = []) {
  return keys.map(key => {
    if (!Object.hasOwn(assets, key)) throw Object.assign(new Error('该版本的离线组件缺失，请联系管理员恢复对应资源'), { status: 409 })
    return { key, ...assets[key] }
  })
}

// An omitted field must preserve pinned versions, even when edited by an older MCP client.
export function selectLibraries(names, previous = []) {
  if (names === undefined) return undefined
  if (!Array.isArray(names) || names.length > libraryNames.length || new Set(names).size !== names.length ||
      names.some(name => typeof name !== 'string' || !Object.hasOwn(current, name))) {
    throw Object.assign(new Error('libraries 只能包含不重复的内置组件名称：' + libraryNames.join('、')), { status: 400 })
  }
  const pinned = new Map(libraryDetails(previous).map(lib => [lib.name, lib.key]))
  return names.map(name => pinned.get(name) ?? current[name])
}

export const libraryCatalog = libraryDetails(Object.values(current)).map(({ name, version, global }) => ({ name, version, global }))

// No caller-supplied path or module resolution. The host fetches JSON, never runs library code.
export async function serveLibrary(req, res, key) {
  if (req.method !== 'GET' || !Object.hasOwn(assets, key)) {
    res.writeHead(404).end()
    return
  }
  const useGzip = (req.headers['accept-encoding'] || '').split(',').some(value =>
    /^gzip(?:\s*;\s*q=(?!0(?:\.0*)?$)[0-9.]+)?$/i.test(value.trim()))
  const data = await readFile(new URL('./public/app-libs/' + key + '.json.gz', import.meta.url))
  const body = useGzip ? data : await unpack(data)
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff',
    'cache-control': 'public, max-age=31536000, immutable', vary: 'Accept-Encoding',
    ...(useGzip && { 'content-encoding': 'gzip' }),
  })
  res.end(body)
}
