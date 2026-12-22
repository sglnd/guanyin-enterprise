// Build-time only. Ship the immutable, compressed browser assets with the console.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('.', import.meta.url))
const dest = join(root, '../public/app-libs')
await mkdir(dest, { recursive: true })
const read = path => readFile(path, 'utf8')
const config = JSON.parse(await read(join(root, 'package.json')))
const index = join(dest, 'catalog.json')
const catalog = JSON.parse(await read(index).catch(err => {
  if (err.code === 'ENOENT') return '{"current":{},"assets":{}}'
  throw err
}))
const libraries = [
  ['echarts', 'echarts', 'dist/echarts.min.js', null, 'NOTICE'],
  ['three', 'THREE'],
  ['@antv/g6', 'G6', 'dist/g6.min.js'],
  ['tabulator-tables', 'Tabulator', 'dist/js/tabulator.min.js', 'dist/css/tabulator.min.css'],
  ['dayjs', 'dayjs', 'dayjs.min.js'],
  ['lucide', 'lucide', 'dist/umd/lucide.min.js'],
  ['gridstack', 'GridStack', 'dist/gridstack-all.js', 'dist/gridstack.min.css', 'dist/gridstack-all.js.LICENSE.txt'],
  ['exceljs', 'ExcelJS', 'dist/exceljs.min.js', null, 'dist/LICENSE'],
]
const current = {}
for (const [pkg, global, entry, style, notice] of libraries) {
  const name = global.toLowerCase()
  const dir = join(root, 'node_modules', pkg)
  const { version } = JSON.parse(await read(join(dir, 'package.json')))
  if (config.dependencies[pkg] !== version) throw Error('Unexpected version of ' + pkg)
  const js = entry ? await read(join(dir, entry)) : (await build({
    stdin: { contents: "export * from 'three'; export {OrbitControls} from 'three/addons/controls/OrbitControls.js'", resolveDir: root },
    bundle: true, minify: true, format: 'iife', globalName: global, write: false, target: 'es2020',
  })).outputFiles[0].text
  const css = style ? await read(join(dir, style)) : ''
  const license = await read(join(dir, 'LICENSE')) + (notice ? '\n' + await read(join(dir, notice)) : '')
  const payload = JSON.stringify({ global, js: js.replace(/^\/\/# sourceMappingURL=.*$/gm, ''), css, license })
  const hash = createHash('sha256').update(payload).digest()
  const key = name + '@' + version + '-' + hash.toString('hex').slice(0, 16)
  current[name] = key
  catalog.assets[key] = { name, global, version, integrity: 'sha256-' + hash.toString('base64') }
  await writeFile(join(dest, key + '.json.gz'), gzipSync(payload, {level: 9}))
}
catalog.current = current
await writeFile(index, JSON.stringify(catalog, null, 2) + '\n')
