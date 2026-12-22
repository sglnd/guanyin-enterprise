import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { Script } from 'node:vm'
import { lightAppFiles, lightAppTools } from '../light-apps.mjs'
import { libraryDetails, libraryNames, selectLibraries } from '../light-app-libraries.mjs'
import { readGuide, templates } from '../light-app-guide.mjs'

test('offline library selection is explicit, unique and restricted to the catalog', () => {
  assert.equal(selectLibraries(undefined), undefined)
  assert.deepEqual(selectLibraries([]), [])
  const keys = selectLibraries(['echarts', 'dayjs'])
  assert.deepEqual(selectLibraries(['dayjs'], keys), [keys[1]])
  for (const value of ['echarts', null, {}, ['echarts', 'echarts'], ['constructor'], ['../evil'], [keys[0]], [1]]) {
    assert.throws(() => selectLibraries(value), { status: 400 })
  }
  assert.throws(() => libraryDetails(['missing']), { status: 409 })
  assert.throws(() => readGuide('light_app_get_template', { template: '__proto__' }), { status: 400 })
  assert.throws(() => readGuide('light_app_get_example', { library: 'constructor' }), { status: 400 })
})

test('current and historical component payloads are complete and match their immutable keys', async () => {
  const dir = new URL('../public/app-libs/', import.meta.url)
  const { assets } = JSON.parse(await readFile(new URL('catalog.json', dir)))
  for (const { key, integrity, name, version, global } of libraryDetails(Object.keys(assets))) {
    const payload = gunzipSync(await readFile(new URL(key + '.json.gz', dir)))
    const hash = createHash('sha256').update(payload).digest()
    assert.equal(integrity, 'sha256-' + hash.toString('base64'))
    assert.equal(key, name + '@' + version + '-' + hash.toString('hex').slice(0, 16))
    assert.deepEqual(selectLibraries([name], [key]), [key])
    const data = JSON.parse(payload)
    assert.equal(data.global, global)
    assert.ok(data.license.length && data.js.length)
    if (['tabulator', 'gridstack'].includes(name)) assert.ok(data.css.length)
    new Script(data.js)
  }
})

test('guide and examples match the saved file format and MCP tool schemas', () => {
  const check = ({ files, libraries }) => {
    assert.deepEqual(lightAppFiles(files), files)
    assert.ok(selectLibraries(libraries).length)
    new Script(files['app.js'])
  }
  for (const action of ['guide', 'reference', 'example', 'template']) {
    const tool = lightAppTools.find(entry => entry.name === 'light_app_get_' + action)
    assert.ok(tool.inputSchema.required.includes('appId'))
  }
  for (const library of libraryNames) {
    assert.ok(readGuide('light_app_get_reference', { library }).usage)
    check(readGuide('light_app_get_example', { library }))
  }
  for (const template of Object.keys(templates)) check(readGuide('light_app_get_template', { template }))
})
