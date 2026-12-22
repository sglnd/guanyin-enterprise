// Module-owned resources, served through the existing per-space MCP connection.
import { libraryCatalog, libraryNames } from './light-app-libraries.mjs'

export const developmentGuide = [
  '先读草稿，在 workspacePath 增量修改，保留既有功能、样式、操作和依赖。不要用模板覆盖已有应用。',
  '仅提交 index.html 片段、style.css、app.js（合计 ≤256 KiB）。无需安装包，禁止 CDN、外部脚本、内联事件和 eval。',
  '组件按需加载到沙箱全局。先检查原代码是否同名，已有依赖以 libraryVersions 为准。用 light_app_get_reference 查用法、light_app_get_example 查示例、light_app_get_template 查模板。',
  '若只需要原生交互，沿用现有代码。不要为了使用组件改写旧功能。',
  '保存时传最新 revision 和完整 files。libraries 填所需组件名称的完整数组，省略保留原版本，[] 清空。冲突时重新读取并合并。',
  '仅通过 guanyin 调用已授权能力。省略 operations 保留原配置，变更时传完整映射。禁止嵌入凭据或直连数据库。',
].join('\n')

const examples = {
  echarts: {
    usage: '指标趋势与分布。容器必须有高度。复用实例 setOption，尺寸变化时 resize，移除前 dispose。外部数据的提示框用 richText。',
    js: `const chart = echarts.init(document.querySelector('#demo'))
chart.setOption({
  tooltip: { trigger: 'axis', renderMode: 'richText' },
  xAxis: { type: 'category', data: ['09:00','10:00','11:00','12:00','13:00','14:00'] },
  yAxis: { type: 'value', name: '告警数', minInterval: 1 },
  series: [{ type: 'line', data: [12, 8, 14, 7, 4, 3], color: '#b52f28', areaStyle: {opacity: 0.10} }]
})
new ResizeObserver(() => chart.resize()).observe(chart.getDom())`,
  },
  three: {
    usage: '三维机房。内含 THREE.OrbitControls。先检测 WebGL2，保留文字降级，离开场景后释放几何体、材质、控制器和渲染器。',
    js: `const box = document.querySelector('#demo')
const canvas = document.createElement('canvas')
if (!canvas.getContext('webgl2')) {
  box.textContent = '当前环境不支持 WebGL2，机柜共 1 台'
} else {
  const renderer = new THREE.WebGLRenderer({canvas})
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
  camera.position.set(3, 2, 4)
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshNormalMaterial()))
  box.append(canvas)
  const controls = new THREE.OrbitControls(camera, canvas)
  const draw = () => renderer.render(scene, camera)
  controls.addEventListener('change', draw)
  new ResizeObserver(() => {
    camera.aspect = box.clientWidth / box.clientHeight
    camera.updateProjectionMatrix()
    renderer.setSize(box.clientWidth, box.clientHeight)
    draw()
  }).observe(box)
}`,
  },
  g6: {
    usage: 'CMDB 拓扑。节点 id 使用唯一字符串，边的 source、target 引用节点 id。更新用 setData 后 render，卸载用 destroy。',
    js: `const graph = new G6.Graph({
  container: 'demo', autoFit: 'center', autoResize: true,
  behaviors: ['drag-canvas', 'zoom-canvas', 'drag-element'],
  data: {
    nodes: ['入口','服务','数据库'].map((id, i) => ({ id, style: { x: i * 102, y: 100, labelText: id, size: 36 } })),
    edges: [{ source: '入口', target: '服务' }, { source: '服务', target: '数据库' }]
  }, edge: { style: { endArrow: true } }
})
graph.render().catch(() => { document.querySelector('#demo').textContent = '拓扑加载失败' })`,
  },
  tabulator: {
    usage: '查询、排序与分页。已含样式。用 plaintext 显示外部文本，表格建好后 replaceData 更新。大数据用服务端分页。',
    js: `const table = new Tabulator('#demo', {
  layout: 'fitColumns', placeholder: '无匹配记录',
  data: [{host:'api-01', load:34}, {host:'db-01', load:77}],
  columns: [
    {title:'主机', field:'host', formatter:'plaintext'},
    {title:'CPU (%)', field:'load', sorter:'number', formatter:'plaintext'}
  ]
})`,
  },
  dayjs: {
    usage: '时间格式化。使用浏览器本地时区，先校验 isValid()。不包含额外插件。',
    js: `document.querySelector('#demo').textContent = dayjs().format('YYYY-MM-DD HH:mm:ss')`,
  },
  lucide: {
    usage: '图标。设置 data-lucide，插入 DOM 后调用 createIcons。按钮需有可访问名称。',
    js: `const icon = document.createElement('i')
icon.dataset.lucide = 'server'
document.querySelector('#demo').append(icon, ' 服务器')
lucide.createIcons()`,
  },
  gridstack: {
    usage: '可拖动的看板布局。已含样式。用 grid.save(false) 获取位置，持久化需要单独授权的接口。',
    js: `const area = document.querySelector('#demo')
area.classList.add('grid-stack')
const grid = GridStack.init({ cellHeight: 80 }, area)
for (const title of ['告警', '容量']) {
  const widget = grid.addWidget({w: 6, h: 2})
  const item = widget.querySelector('.grid-stack-item-content')
  item.style.background = '#f8edeb'
  item.textContent = title
}`,
  },
  exceljs: {
    usage: '在内存中读写小型工作簿，使用 workbook.xlsx.load 或 writeBuffer。限制文件大小与行数，沙箱不开放直接下载。',
    js: `const book = new ExcelJS.Workbook()
book.addWorksheet('巡检').addRows([['主机', '结果'], ['api-01', '正常']])
book.xlsx.writeBuffer().then(bytes => {
  document.querySelector('#demo').textContent = '工作簿已生成，字节数 ' + bytes.byteLength
}).catch(() => { document.querySelector('#demo').textContent = '生成失败' })`,
  },
}

function page(library, title, intro = '', extra = '') {
  return {
    libraries: [library],
    files: {
      'index.html': `<main><small>观因企业版 · 示例数据</small><h1>${title}</h1>${intro}<div id="demo"></div></main>`,
      'style.css': `body{margin:0;background:#f5f7f6;color:#192520;font:16px/1.65 system-ui,sans-serif}
main{max-width:960px;margin:auto;padding:clamp(14px,4vw,48px)}
small{color:#b52f28}h1{font-size:26px;margin:6px 0 20px}
input,article{font:inherit;padding:12px;border:1px solid #dce3df;border-radius:8px;background:white}
#demo{margin-top:16px;height:340px;background:white;border-radius:8px}`,
      'app.js': examples[library].js + extra,
    },
  }
}

export const templates = {
  dashboard: page('echarts', '告警看板', '<article>近 6 小时共 48 条告警 · 最新一小时 3 条</article>'),
  query: page('tabulator', '主机查询', '<label>主机名 <input id="host" type="search" placeholder="如 api"></label>',
    `\ndocument.querySelector('#host').addEventListener('input', event => table.setFilter('host', 'like', event.target.value))`),
  topology: page('g6', '服务依赖拓扑', '<p>拖动节点调整位置，滚轮缩放。箭头指向下游资源。</p>'),
  report: page('dayjs', 'AI 巡检分析报告', '<article><strong>演示报告 · 未调用模型</strong><p id="summary"></p></article>',
    `\n// 对接时把示例正文换成已授权操作的结果，保留纯文本展示。
document.querySelector('#summary').textContent = '数据库主机 db-01 的 CPU 使用率为 77%。建议结合最近一小时的慢查询和连接数判断是否需要扩容。'
document.querySelector('#demo').prepend('生成时间 ')`),
}

function tool(action, description, field, values) {
  const properties = { appId: { type: 'string' } }
  if (field) properties[field] = { type: 'string', enum: values }
  return { name: 'light_app_get_' + action, description, inputSchema: {
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
  } }
}

export const guideTools = [
  tool('guide', '查看轻应用模块内置开发规范和授权调用说明。'),
  tool('reference', '查看离线组件的版本、全局变量和使用要点。', 'library', libraryNames),
  tool('example', '读取单个离线组件可运行的三文件示例，不修改草稿。', 'library', libraryNames),
  tool('template', '读取示例模板：告警看板 dashboard、主机查询 query、服务拓扑 topology、AI 报告 report。', 'template', Object.keys(templates)),
]

export function readGuide(name, { library, template }) {
  if (name === 'light_app_get_guide') return {
    guide: developmentGuide, libraries: libraryCatalog, templates: Object.keys(templates),
    operations: '从草稿 capabilities 选择能力。用 await guanyin.call(操作名, 参数) 获取结果。耗时接口用 await guanyin.start(操作名, 参数)，再用 guanyin.status(runId) 间隔轮询，重开页面用 guanyin.latest(操作名) 恢复。展示等待、失败和空结果。外部文本用 textContent。',
    review: '检查变更范围、原有交互、窄屏、断网与失败场景。保存仅更新草稿，提示用户预览并由有权限的人确认发布。',
  }
  if (name === 'light_app_get_template' && typeof template === 'string' && Object.hasOwn(templates, template)) return templates[template]
  const item = libraryCatalog.find(entry => entry.name === library)
  if (item && name === 'light_app_get_reference') return { ...item, usage: examples[library].usage }
  if (item && name === 'light_app_get_example') return page(library, item.global)
  throw Object.assign(new Error('不支持的组件或模板名称'), { status: 400 })
}
