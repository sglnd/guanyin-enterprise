const [, , id, previewPath] = location.pathname.split('/')
const preview = previewPath === 'preview'
const endpoint = `/api/light-apps/${id}`
const status = document.querySelector('#status')
const frame = document.querySelector('#app-frame')
const login = document.querySelector('#login')
const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
const scriptValue = value => JSON.stringify(value).replaceAll('<', '\\u003c')

const handlesKey = `guanyin:app-runs:v1:${id}:${preview ? 'preview' : 'live'}`
const handles = new Map()
try {
  for (const run of JSON.parse(localStorage.getItem(handlesKey) || '[]')) handles.set(run.runId, run)
} catch {}

function saveHandle(run) {
  handles.set(run.runId, run)
  if (handles.size > 30) handles.delete(handles.keys().next().value)
  try { localStorage.setItem(handlesKey, JSON.stringify([...handles.values()])) } catch {}
}

async function post(action, data) {
  const body = JSON.stringify(data)
  if (body.length > 32_000) throw new Error('输入过长')
  const response = await fetch(endpoint + '/' + action, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-guanyin-app-request': '1' }, body,
  })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.error || '请求失败'), { status: response.status })
  return result
}

async function runStatus(runId) {
  const handle = handles.get(runId)
  if (!handle) throw new Error('当前浏览器没有该任务的查询凭证')
  const { run } = await post('run-status', { runId, token: handle.token })
  if (handle.status !== run.status) saveHandle({ ...handle, status: run.status })
  return run
}

async function waitForRun(run) {
  let failures = 0
  while (['queued', 'starting', 'running'].includes(run.status)) {
    await new Promise(resolve => setTimeout(resolve, 1500))
    try {
      run = await runStatus(run.runId)
      failures = 0
    } catch (error) {
      if (error.status >= 400 && error.status < 500 || ++failures >= 5) throw error
    }
  }
  if (run.status !== 'succeeded') throw new Error(run.error || '任务执行失败')
  return run.output
}

async function loadLibraries(libraries) {
  return Promise.all(libraries.map(async ({ key, global, integrity }) => {
    if (!/^[a-z0-9]+@[0-9.]+-[a-f0-9]{16}$/.test(key) || !/^sha256-[A-Za-z0-9+/]{43}=$/.test(integrity)) {
      throw new Error('离线组件声明无效')
    }
    try {
      const response = await fetch('/app-libs/' + key, { integrity, credentials: 'omit', redirect: 'error', mode: 'same-origin' })
      if (!response.ok) throw new Error()
      const data = await response.json()
      if (data.global !== global || typeof data.js !== 'string' || typeof data.css !== 'string') throw new Error()
      return { global, js: data.js, css: data.css }
    } catch {
      throw new Error('离线组件 ' + key + ' 加载失败，请核对控制台版本与资源完整性')
    }
  }))
}

function initApp(data, libraries) {
  document.title = data.name
  frame.title = data.name
  const nonce = randomKey()
  const key = randomKey()
  const { 'index.html': html, 'style.css': style = '', 'app.js': script = '' } = data.files
  let pending = 0
  const connect = event => {
    if (event.source !== frame.contentWindow || event.origin !== 'null' || event.data !== key || event.ports.length !== 1) return
    window.removeEventListener('message', connect)
    const port = event.ports[0]
    port.onmessage = async ({ data: message }) => {
      const { id, action, operation, input, runId } = message || {}
      if (!Number.isSafeInteger(id) || !['call', 'start', 'status', 'latest'].includes(action)) return
      if (action === 'status' ? typeof runId !== 'string' : typeof operation !== 'string') {
        return port.postMessage({ id, error: '操作或任务编号无效' })
      }
      if (pending >= 4) return port.postMessage({ id, error: '请求过多，请稍后重试' })
      pending++
      try {
        let result
        if (action === 'latest') {
          const handle = [...handles.values()].reverse().find(run => run.operation === operation)
          result = handle ? { runId: handle.runId, status: handle.status } : null
        } else if (action === 'status') {
          result = await runStatus(runId)
        } else {
          const response = await post('invoke', { operation, input, preview, version: data.version,
            ...(action === 'start' && { taskOnly: true }) })
          result = response.result
          if (response.run) {
            const { runId, status, token } = response.run
            saveHandle({ runId, status, token, operation })
            const run = { runId, status }
            result = action === 'start' ? run : await waitForRun(run)
          }
        }
        port.postMessage({ id, result })
      } catch (error) {
        port.postMessage({ id, error: error.message })
      } finally { pending-- }
    }
  }
  window.addEventListener('message', connect)
  frame.srcdoc = `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">
<script nonce="${nonce}">
(() => {
  const channel = new MessageChannel();
  const port = channel.port1;
  const send = port.postMessage.bind(port);
  parent.postMessage(${scriptValue(key)}, ${scriptValue(location.origin)}, [channel.port2]);
  document.currentScript.remove();
  let sequence = 0;
  const requests = new Map();
  port.onmessage = ({data}) => {
    const request = requests.get(data.id);
    if (!request) return;
    requests.delete(data.id);
    if (data.error) request.reject(new Error(data.error));
    else request.resolve(data.result);
  };
  function ask(action, payload) {
    if (requests.size >= 4) return Promise.reject(new Error('请求过多，请稍后重试'));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      try { send({ id, action, ...payload }); }
      catch (error) { reject(error); return; }
      requests.set(id, { resolve, reject });
    });
  }
  Object.defineProperty(window, 'guanyin', { value: Object.freeze({
    call: (operation, input = {}) => ask('call', { operation, input }),
    start: (operation, input = {}) => ask('start', { operation, input }),
    status: runId => ask('status', { runId }),
    latest: operation => ask('latest', { operation })
  }) });
  ${libraries.length ? `for (const lib of ${scriptValue(libraries)}) {
    if (lib.css) {
      const sheet = document.createElement('style');
      sheet.textContent = lib.css;
      document.head.append(sheet);
    }
    const source = document.createElement('script');
    source.nonce = ${scriptValue(nonce)};
    source.textContent = lib.js;
    document.head.append(source);
    source.remove();
    if (!window[lib.global]) {
      document.addEventListener('DOMContentLoaded', () => {
        document.body.textContent = '离线组件初始化失败：' + lib.global;
      }, {once:true});
      return;
    }
  }` : ''}
  const css = document.createElement('style');
  css.textContent = ${scriptValue(style)};
  document.head.append(css);
  document.addEventListener('DOMContentLoaded', () => {
    const app = document.createElement('script');
    app.nonce = ${scriptValue(nonce)};
    app.textContent = ${scriptValue(script)};
    document.body.append(app);
  }, {once:true});
})();
</script><body>${html}`
  status.hidden = true
  frame.hidden = false
}

try {
  const res = await fetch(endpoint + (preview ? '/draft' : '/content'), { cache: 'no-store' })
  const data = await res.json()
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      login.href = '/login?returnTo=' + encodeURIComponent(location.pathname)
      login.hidden = false
    }
    throw new Error(data.error)
  }
  initApp(data, data.libraries?.length ? await loadLibraries(data.libraries) : [])
} catch (error) {
  status.textContent = error.message || '暂时无法打开应用'
}
