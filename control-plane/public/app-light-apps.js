const viewLink = (id, preview = false) => `/light-app/${id}/${preview ? 'preview/' : ''}`
const badge = app => `<span class="light-badge${app.online ? ' is-live' : ''}">${app.online ? '已上线' : app.version ? '已下线' : '草稿'}${app.version ? ` · v${app.version}` : ''}</span>`
const date = value => new Date(value).toLocaleString()

export function initLightApps({ root, request, esc, toast, confirmAction }) {
  const api = (path = '', method = 'GET', body) => request('/api/light-apps' + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-guanyin-app-request': '1' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  let filter = ''
  let statusFilter = 'all'
  let query = ''
  let page = 1
  let selected = ''
  let epoch = 0

  async function perform(button, action) {
    button.disabled = true
    try { await action() }
    catch (error) { toast(error.message, 'error') }
    finally { button.disabled = false }
  }

  function listData(includeSpaces = false, targetPage = page) {
    const params = new URLSearchParams({ page: targetPage, q: query, status: statusFilter, instanceId: filter })
    if (includeSpaces) params.set('includeSpaces', '1')
    return api('?' + params)
  }

  async function list(scope, appId) {
    if (appId) return detail(appId)
    if (scope !== undefined) { filter = scope; page = 1; selected = '' }
    if (selected) return detail(selected)
    const current = ++epoch
    const data = await listData(true)
    if (epoch !== current) return
    const spaces = new Map(data.filterSpaces.map(space => [space.id, space.name]))
    for (const space of data.spaces) spaces.set(space.id, space.name)
    const options = ([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`

    root.innerHTML = `
      <header class="light-page-title"><h2>应用</h2><p>在所属空间开发并发布应用，统一管理访问权限与调用能力。</p></header>
      <div class="light-list-layout">
        ${data.spaces.length ? `
          <section class="light-panel" aria-labelledby="light-create-title">
            <div class="light-panel-header light-create-heading"><h3 id="light-create-title"><span aria-hidden="true">＋</span> 新建应用</h3><p>创建后可直接在所属空间会话中开发</p></div>
            <form id="light-create" class="light-create">
              <label>所属空间<select name="instanceId" required>${data.spaces.map(s => options([s.id,s.name])).join('')}</select></label>
              <label>应用名称<input name="name" maxlength="80" placeholder="智能告警分析场景" required></label>
              <button class="primary" type="submit">＋ 创建应用</button>
            </form>
          </section>` : ''}
        <section class="light-panel" aria-labelledby="light-list-title">
          <div class="light-panel-header light-list-toolbar">
            <div class="light-list-label">
              <h3 id="light-list-title" tabindex="-1">应用列表</h3>
              <span class="light-count" role="status" id="light-count"></span>
            </div>
            <div class="light-list-controls">
              <div class="light-segments" role="group" aria-label="按状态筛选">
                <button type="button" data-filter-status="all">全部</button>
                <button type="button" data-filter-status="draft">草稿</button>
                <button type="button" data-filter-status="live">已上线</button>
              </div>
              <input id="light-search" type="search" aria-label="搜索应用或空间名称" placeholder="搜索应用或空间名称" maxlength="160">
              <label class="light-list-filter">按空间筛选
                <select id="light-filter"><option value="">全部空间</option>${[...spaces].map(options).join('')}</select>
              </label>
            </div>
          </div>
          <div id="light-results"></div>
          <nav class="light-pagination" aria-label="应用列表分页" hidden>
            <span id="light-page-status" role="status"></span>
            <div class="light-actions">
              <button type="button" class="secondary" id="light-page-prev">上一页</button>
              <button type="button" class="secondary" id="light-page-next">下一页</button>
            </div>
          </nav>
        </section>
      </div>`
    const select = root.querySelector('#light-filter')
    const search = root.querySelector('#light-search')
    const results = root.querySelector('#light-results')
    const statusButtons = [...root.querySelectorAll('[data-filter-status]')]
    const pager = root.querySelector('.light-pagination')
    const pageStatus = root.querySelector('#light-page-status')
    const previous = root.querySelector('#light-page-prev')
    const next = root.querySelector('#light-page-next')
    const count = root.querySelector('#light-count')
    const heading = root.querySelector('#light-list-title')
    let searchTimer
    let listingRequest = 0
    let pages = 1
    select.value = filter
    search.value = query

    function renderResults(data) {
      page = data.page
      pages = Math.max(1, Math.ceil(data.total / data.pageSize))
      count.textContent = `${data.total} 个应用`
      pager.hidden = pages === 1
      previous.disabled = page <= 1
      next.disabled = page >= pages
      pageStatus.textContent = `第 ${page} / ${pages} 页`
      for (const button of statusButtons) button.setAttribute('aria-pressed', String(button.dataset.filterStatus === statusFilter))
      const filtering = Boolean(filter || query.trim() || statusFilter !== 'all')
      results.innerHTML = data.apps.length ? `<div class="light-grid">${data.apps.map(app => `
        <article class="instance-card light-list-card">
          <div class="light-card-title"><span class="light-card-icon" aria-hidden="true">▣</span>${badge(app)}</div>
          <h3>${esc(app.name)}</h3>
          <p>${esc(app.spaceName)}</p>
          <footer class="light-card-actions">
            ${app.canDevelop || app.canPublish ? `<button type="button" class="secondary" data-app="${app.id}">管理</button>` : ''}
            ${app.canDevelop ? `<button type="button" data-develop="${app.id}">开发</button>` : ''}
            ${app.online && !app.canDevelop && !app.canPublish ? `<a class="secondary" href="${viewLink(app.id)}" target="_blank" rel="noopener">打开应用</a>` : ''}
          </footer>
        </article>`).join('')}</div>` : `<div class="light-list-empty"><strong>${filtering ? '没有找到匹配的应用' : '暂无应用'}</strong>${filtering ? '<p>请调整搜索关键词或筛选条件。</p><button type="button" class="secondary" id="light-clear-filter">清除筛选</button>' : ''}</div>`
      results.querySelectorAll('[data-app],[data-develop]').forEach(button => {
        button.onclick = () => perform(button, () => detail(button.dataset.app || button.dataset.develop, Boolean(button.dataset.develop)))
      })
      const clear = results.querySelector('#light-clear-filter')
      if (clear) clear.onclick = () => {
        filter = select.value = ''
        query = search.value = ''
        statusFilter = 'all'
        updateResults(1)
        search.focus()
      }
    }

    function updateResults(targetPage, { debounce = false, showPage = false } = {}) {
      clearTimeout(searchTimer)
      const latest = ++listingRequest
      const active = () => current === epoch && latest === listingRequest
      results.setAttribute('aria-busy', 'true')
      previous.disabled = next.disabled = true
      const refresh = async () => {
        if (!active()) return
        try {
          const data = await listData(false, targetPage)
          if (!active()) return
          renderResults(data)
          if (showPage) heading.focus()
        } catch (error) {
          if (!active()) return
          previous.disabled = page <= 1
          next.disabled = page >= pages
          toast(error.message, 'error')
        } finally {
          if (active()) results.removeAttribute('aria-busy')
        }
      }
      if (debounce) searchTimer = setTimeout(refresh, 200)
      else void refresh()
    }

    select.onchange = () => { filter = select.value; updateResults(1) }
    search.oninput = () => { query = search.value; updateResults(1, { debounce: true }) }
    for (const button of statusButtons) button.onclick = () => { statusFilter = button.dataset.filterStatus; updateResults(1) }
    previous.onclick = () => updateResults(page - 1, { showPage: true })
    next.onclick = () => updateResults(page + 1, { showPage: true })
    renderResults(data)
    const form = root.querySelector('#light-create')
    if (form) {
      if (data.spaces.some(space => space.id === filter)) form.elements.instanceId.value = filter
      form.onsubmit = event => {
        event.preventDefault()
        perform(event.submitter, async () => {
          const input = Object.fromEntries(new FormData(form))
          const { id } = await api('', 'POST', input)
          await detail(id, true)
        })
      }
    }
  }

  async function detail(id, start = false, saved = false) {
    selected = id
    const current = ++epoch
    const app = await api('/' + id)
    if (current !== epoch) return
    const path = '/' + id
    root.innerHTML = `
      <button type="button" id="light-back" class="secondary light-back">← 返回应用列表</button>
      <header class="light-detail-heading">
        <div class="light-page-title"><div class="light-detail-title"><h2>${esc(app.name)}</h2>${badge(app)}</div>
          <div class="light-detail-meta">
            <span>所属空间：${esc(app.spaceName)}</span>
            ${app.libraries?.length ? `<span>草稿组件：${app.libraries.map(lib => esc(lib.global + ' ' + lib.version)).join('、')}</span>` : ''}
            <button type="button" data-records="releases">发布记录 (${app.releases.length})</button>
            ${app.canPublish ? `<button type="button" data-records="calls">最近调用 (${app.calls.length})</button>` : ''}
          </div>
        </div>
        <div class="light-actions light-workflow" role="group" aria-label="草稿操作">
          <a href="${viewLink(id,true)}" class="secondary" target="_blank" rel="noopener">预览草稿</a>
          ${app.canEnter ? '<button type="button" id="light-develop">在空间会话中开发</button>' : ''}
          ${app.canPublish ? '<button type="button" id="light-publish" class="primary">发布当前草稿</button>' : ''}
          ${app.canDelete ? '<button type="button" id="light-delete" class="secondary danger">删除应用</button>' : ''}
        </div>
      </header>
      ${app.online ? `<section class="light-live-bar" aria-label="线上应用">
        <label class="light-live-address" for="light-url">线上地址
          <input id="light-url" readonly value="${esc(new URL(viewLink(id), location.origin).href)}">
        </label>
        <div class="light-actions light-live-actions">
          <button class="secondary" type="button" id="light-copy">复制链接</button>
          <a href="${viewLink(id)}" class="secondary" target="_blank" rel="noopener">打开线上应用</a>
          ${app.canPublish ? '<button type="button" class="secondary" id="light-offline">下线</button>' : ''}
        </div>
      </section>` : ''}
      <section class="light-panel light-access" aria-labelledby="light-access-title">
        <header class="light-panel-header light-access-header">
          <div><h3 id="light-access-title">访问与能力</h3><p>空间开发会话可登记所需能力，管理员在此确认访问范围。</p></div>
          ${app.pendingCapabilities ? '<span class="light-badge light-pending">能力变更待确认</span>' : ''}
          ${saved ? '<span class="light-badge is-live" role="status">授权已保存</span>' : ''}
        </header>
        ${app.canConfigure ? configForm(app, esc) : `<p class="light-access-body">由本租户应用管理员或平台管理员确认访问人员和空间登记的能力。${app.operations.length ? ' 已配置：' + esc(app.operations.join('、')) : ''}</p>`}
      </section>
      <dialog class="light-record-dialog" aria-labelledby="light-record-title">
        <header class="light-panel-header light-record-header">
          <div class="light-record-heading">
            <h3 id="light-record-title">运行与发布记录</h3>
            <button type="button" class="secondary" id="light-record-close" aria-label="关闭记录" autofocus>×</button>
          </div>
          <div class="light-segments" role="group" aria-label="记录类型">
            <button type="button" data-record-tab="releases">发布记录 (${app.releases.length})</button>
            ${app.canPublish ? `<button type="button" data-record-tab="calls">最近调用 (${app.calls.length})</button>` : ''}
          </div>
        </header>
        <section class="light-record-content" data-record-panel="releases">
          ${app.releases.map(r => {
            const current = app.online && r.version === app.version
            return `<div class="light-history">
              <span class="light-record-tag">v${r.version}</span>
              <div><strong>${current ? '当前线上版本' : '发布版本'}</strong><time datetime="${esc(r.createdAt)}">${esc(date(r.createdAt))}</time></div>
              ${app.canPublish && !current ? `<button type="button" class="secondary" data-version="${r.version}">${app.online ? '回退到此版' : '上线此版'}</button>` : ''}
            </div>`
          }).join('') || '<div class="light-list-empty"><strong>尚无发布记录</strong><p>发布草稿后，可在这里查看版本记录。</p></div>'}
        </section>
        ${app.canPublish ? `<section class="light-record-content" data-record-panel="calls" hidden>
          ${app.calls.map(call => {
            const state = { running: '执行中', succeeded: '成功', failed: '失败' }[call.status] || call.status
            const target = call.target.tool || call.target.model || { skills: 'Skill 清单', api: '已发布接口' }[call.target.kind]
            const meta = [call.actor || call.username, target, call.version ? 'v' + call.version : '预览'].filter(Boolean)
            return `<div class="light-history">
              <span class="light-record-tag" data-state="${esc(call.status)}">${esc(state)}</span>
              <div><strong>${esc(call.operation)}</strong><small>${esc(meta.join(' · '))}</small></div>
              <time datetime="${esc(call.createdAt)}">${esc(date(call.createdAt))}</time>
            </div>`
          }).join('') || '<div class="light-list-empty"><strong>尚无调用记录</strong><p>应用调用能力后，可在这里查看记录。</p></div>'}
        </section>` : ''}
      </dialog>`
    const records = root.querySelector('.light-record-dialog')
    function showRecords(type) {
      records.querySelectorAll('[data-record-tab]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.recordTab === type)))
      records.querySelectorAll('[data-record-panel]').forEach(panel => { panel.hidden = panel.dataset.recordPanel !== type })
      if (!records.open) records.showModal()
    }
    root.querySelectorAll('[data-records]').forEach(button => { button.onclick = () => showRecords(button.dataset.records) })
    records.querySelector('#light-record-close').onclick = () => records.close()
    records.onclick = event => { if (event.target === records) records.close() }
    records.querySelectorAll('[data-record-tab]').forEach(button => { button.onclick = () => showRecords(button.dataset.recordTab) })
    const dialog = document.createElement('dialog')
    dialog.className = 'light-dev-dialog'
    dialog.innerHTML = `<form>
      <h3>开始应用开发</h3>
      <p>${esc(app.name)} · ${esc(app.spaceName)}</p>
      <label>开发需求<textarea name="requirement" rows="4" maxlength="6000" required placeholder="描述要实现或修改的功能"></textarea></label>
      <p class="light-dev-status" role="status"></p>
      <div class="light-actions"><button type="button" class="secondary">取消</button><button class="primary" type="submit">创建会话并发送需求</button></div>
    </form>`
    root.append(dialog)
    const form = dialog.querySelector('form')
    const field = form.elements.requirement
    const status = dialog.querySelector('[role=status]')
    const submit = form.querySelector('button[type=submit]')
    const cancel = form.querySelector('button[type=button]')
    const launchPath = app.impersonation
      ? `/api/admin/instances/${app.instanceId}/impersonate`
      : `/api/instances/${app.instanceId}/launch`
    const launchSpace = (prepare = false) =>
      request(prepare ? launchPath + '?prepare=1' : launchPath, { method: 'POST' })
    let preparing
    let starting = false
    cancel.onclick = () => dialog.close()
    dialog.oncancel = event => { if (starting) event.preventDefault() }

    async function openDevelopment(requirement = '') {
      if (starting) return
      starting = true
      submit.disabled = cancel.disabled = field.disabled = true
      status.textContent = '正在连接所属空间…'
      try {
        await preparing
        let entered = false
        for (let attempt = 0; attempt < 50; attempt++) {
          if (current !== epoch || !root.contains(dialog) || root.classList.contains('hidden')) return
          if (!entered) entered = (await launchSpace()).location === '/'
          if (entered) {
            if (current !== epoch || root.classList.contains('hidden')) return
            status.textContent = '正在打开开发会话…'
            const session = await api(path + '/development', 'POST', { requirement })
            if (!session.starting) {
              if (current === epoch && !root.classList.contains('hidden')) {
                location.assign('/?guanyinAppSession=' + encodeURIComponent(session.sessionId))
              }
              return
            }
          }
          status.textContent = '空间正在启动，启动后会自动打开会话。'
          await new Promise(resolve => setTimeout(resolve, 2400))
        }
        throw new Error('空间仍在启动，请稍后重试')
      } finally {
        starting = false
        submit.disabled = cancel.disabled = field.disabled = false
      }
    }

    function showDevelopmentError(error) { status.textContent = error.message }
    async function beginDevelopment() {
      if (app.impersonation && !await confirmAction('以管理员身份进入空间？', '平台将使用代入访问权限打开开发会话。', '进入空间')) return
      const state = await api(path + '/development')
      if (current !== epoch || root.classList.contains('hidden')) return
      const newSession = !state.sessionId
      field.closest('label').hidden = !newSession
      field.required = newSession
      submit.textContent = newSession ? '创建会话并发送需求' : '继续打开会话'
      status.textContent = ''
      form.onsubmit = event => {
        event.preventDefault()
        const requirement = field.value.trim()
        if (newSession && !requirement) { status.textContent = '请填写开发需求。'; return }
        void openDevelopment(requirement).catch(showDevelopmentError)
      }
      dialog.showModal()
      if (newSession) {
        field.focus()
        preparing = launchSpace(true).then(result => {
          if (result.starting && dialog.open && !starting) status.textContent = '空间正在启动，可以先填写开发需求。'
        }).catch(error => {
          if (dialog.open && !starting) showDevelopmentError(error)
        })
      } else await openDevelopment().catch(showDevelopmentError)
    }

    const bind = (selector, action) => {
      const button = root.querySelector(selector)
      if (button) button.onclick = () => perform(button, action)
    }
    bind('#light-back', () => { selected = ''; return list() })
    bind('#light-develop', beginDevelopment)
    if (start && app.canEnter) await beginDevelopment().catch(error => toast(error.message, 'error'))
    async function copy(selector, message) {
      const field = root.querySelector(selector)
      try {
        await navigator.clipboard.writeText(field.value)
        toast(message)
      } catch {
        field.focus()
        field.select()
        toast('内容已选中，可手动复制')
      }
    }
    bind('#light-copy', () => copy('#light-url', '应用链接已复制'))
    bind('#light-publish', async () => {
      if (app.pendingCapabilities) throw new Error(app.canConfigure ? '请先在访问与能力中确认空间登记的能力' : '请联系应用管理员或平台管理员确认能力变更后再发布')
      if (!await confirmAction('发布当前草稿？', '授权人员将通过线上链接访问新版本。', '发布')) return
      await api(path + '/publish', 'POST', { revision: app.revision })
      await detail(id)
    })
    bind('#light-offline', async () => {
      if (!await confirmAction('下线这个应用？', '线上链接将暂停访问。', '下线', true)) return
      await api(path + '/offline', 'POST')
      await detail(id)
    })
    bind('#light-delete', async () => {
      if (!await confirmAction(`删除「${app.name}」？`, '应用将从列表移除，已发布链接将停止访问。', '删除应用', true)) return
      await api(path, 'DELETE', { revision: app.revision })
      if (current !== epoch) return
      selected = ''
      toast('应用已删除')
      await list()
    })
    root.querySelectorAll('[data-version]').forEach(button => {
      button.onclick = () => perform(button, async () => {
        if (!await confirmAction('切换线上版本？', `访问链接将使用 v${button.dataset.version}。`, '切换')) return
        await api(path + '/activate', 'POST', { version: Number(button.dataset.version) })
        await detail(id)
      })
    })
    if (app.canConfigure) wireConfig(root.querySelector('#light-config'), app, async payload => {
      await api(path + '/config', 'PUT', payload)
      await detail(id, false, true)
    }, perform)
  }
  list.reset = () => { epoch++; filter = ''; statusFilter = 'all'; query = ''; page = 1; selected = ''; root.replaceChildren() }
  return list
}

function configForm(app, esc) {
  return `<form id="light-config" class="light-access-body">
    <section class="light-config-section">
      <h4>访问方式</h4>
      <div class="light-access-mode">
        <label>应用链接权限
          <select name="accessMode" aria-describedby="light-access-note">
            <option value="login"${app.accessMode === 'link' ? '' : ' selected'}>指定成员访问（需登录）</option>
            <option value="link"${app.accessMode === 'link' ? ' selected' : ''}>持链接访问（免登录）</option>
          </select>
        </label>
        <p class="light-access-note" id="light-access-note"></p>
      </div>
    </section>
    <section class="light-config-section" id="light-audience-section">
      <h4>访问人员</h4>
      <p>所选人员可访问已发布应用并调用已授权的能力。</p>
      <div class="light-members" id="light-members" aria-label="已选人员"></div>
      <div class="light-member-picker">
        <input id="light-member-search" type="search" aria-label="搜索访问人员" placeholder="搜索姓名或账号">
        <select id="light-member-select" aria-label="选择访问人员"></select>
        <button type="button" class="secondary" id="light-add-member">添加人员</button>
      </div>
    </section>
    <section class="light-config-section">
      <header class="light-list-toolbar"><div><h4>已挂载能力</h4><p>由「${esc(app.spaceName)}」的开发会话登记。也可手动调整。</p></div>
        <button type="button" class="secondary" id="light-add-operation">＋ 添加能力</button>
      </header>
      <p class="light-capability-empty" id="light-no-operations">暂未挂载能力，可从所属空间选择。</p>
      <div id="light-operations"></div>
    </section>
    <footer class="light-config-footer">
      <label class="check-label" id="light-login-confirm"><input type="checkbox" name="scope">已确认 MCP 工具只读，且所选人员拥有相同的接口数据访问范围</label>
      <label class="check-label" id="light-link-confirm" hidden><input type="checkbox" name="approveLink">确认可将页面及已挂载能力返回的数据提供给所有持链接的访客</label>
      <button class="secondary" type="submit">${app.pendingCapabilities ? '确认并保存授权' : '保存授权'}</button>
    </footer>
  </form>`
}

function wireConfig(form, app, save, perform) {
  const audience = new Set(app.audience)
  const mode = form.elements.accessMode
  const updateMode = () => {
    const link = mode.value === 'link'
    form.querySelector('#light-audience-section').hidden = link
    form.querySelector('#light-login-confirm').hidden = link
    form.querySelector('#light-link-confirm').hidden = !link
    form.elements.approveLink.required = link
    form.querySelector('#light-access-note').textContent = link
      ? '适合大屏。发布后，能打开链接的访客无需登录。变更为免登录后需重新发布。'
      : '使用观因登录，按下方名单授权业务使用者。'
  }
  mode.onchange = updateMode
  updateMode()
  const chips = form.querySelector('#light-members')
  const search = form.querySelector('#light-member-search')
  const selectMember = form.querySelector('#light-member-select')
  const addMember = form.querySelector('#light-add-member')
  function showCandidates() {
    const term = search.value.trim().toLocaleLowerCase()
    const choices = app.users.filter(user => !audience.has(user.id)
      && `${user.displayName} ${user.username}`.toLocaleLowerCase().includes(term))
    selectMember.replaceChildren(...choices.map(user => new Option(`${user.displayName} (${user.username})`, user.id)))
    if (!choices.length) selectMember.add(new Option('没有可添加的人员', ''))
    addMember.disabled = !choices.length || audience.size >= 100
  }
  function showMembers() {
    chips.replaceChildren()
    for (const user of app.users) {
      if (!audience.has(user.id)) continue
      const chip = document.createElement('span')
      chip.className = 'light-member'
      chip.append(document.createTextNode(`${user.displayName} (${user.username})`))
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.textContent = '×'
      remove.setAttribute('aria-label', `移除 ${user.displayName}`)
      remove.onclick = () => { audience.delete(user.id); showMembers() }
      chip.append(remove)
      chips.append(chip)
    }
    showCandidates()
  }
  search.oninput = showCandidates
  search.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); if (!addMember.disabled) addMember.click() }
  }
  addMember.onclick = () => {
    if (selectMember.value) { audience.add(selectMember.value); showMembers() }
  }
  showMembers()
  const options = []
  for (const space of app.capabilities) {
    for (const api of space.apiReleases || []) {
      options.push({ target: { kind: 'api', instanceId: space.id, releaseId: api.id }, label: `${space.name} / 发布接口 · ${api.name} v${api.version}` })
    }
    if (space.skillsCatalog) {
      options.push({ target: { kind: 'skills', instanceId: space.id }, label: `${space.name} / Skill 清单（只读）` })
    }
    for (const server of space.mcp) for (const tool of server.tools) {
      options.push({ target: { kind: 'mcp', instanceId: space.id, serverId: server.id, tool }, label: `${space.name} / ${server.name} / ${tool}` })
    }
    for (const provider of space.models) for (const model of provider.models) {
      options.push({ target: { kind: 'model', instanceId: space.id, providerId: provider.id, model: model.id }, label: `${space.name} / ${provider.name} / ${model.name}` })
    }
  }
  const container = form.querySelector('#light-operations')
  const empty = form.querySelector('#light-no-operations')
  const addOperation = form.querySelector('#light-add-operation')
  function syncOperations() {
    empty.hidden = Boolean(container.children.length)
    addOperation.disabled = container.children.length >= 10 || !options.length
  }
  function add(name = '', configured) {
    if (container.children.length >= 10) return
    const row = document.createElement('fieldset')
    row.className = 'light-operation'
    row.innerHTML = '<label>操作名<input name="operation" required pattern="[A-Za-z][A-Za-z0-9_\\-]{0,39}"></label><label>目标能力<select name="capability" required></select></label><label>模型指令<textarea name="instruction" maxlength="4000"></textarea></label><button type="button" class="secondary">移除</button>'
    const operation = row.querySelector('input')
    const select = row.querySelector('select')
    const instruction = row.querySelector('textarea')
    operation.value = name
    instruction.value = configured?.instruction || ''
    select.append(new Option('请选择', ''))
    for (const [index, item] of options.entries()) select.append(new Option(item.label, String(index)))
    const current = options.findIndex(({ target }) => Object.entries(target).every(([key,value]) => configured?.[key] === value))
    if (current >= 0) select.value = String(current)
    else if (configured) select.options[0].textContent = '原能力已不可用，请重新选择或移除'
    const sync = () => {
      const model = options[select.value]?.target.kind === 'model'
      instruction.parentElement.hidden = !model
      instruction.required = model
    }
    select.onchange = sync
    sync()
    row.querySelector('button').onclick = () => { row.remove(); syncOperations() }
    container.append(row)
    syncOperations()
    if (!configured) operation.focus()
  }
  Object.entries(app.operations).forEach(([name, target]) => add(name, target))
  addOperation.onclick = () => add()
  syncOperations()
  form.onsubmit = event => {
    event.preventDefault()
    perform(event.submitter, async () => {
      const operations = Object.create(null)
      for (const row of container.children) {
        const name = row.querySelector('input').value
        if (Object.hasOwn(operations,name)) throw new Error('操作名称不能重复')
        const selected = options[row.querySelector('select').value]
        if (!selected) throw new Error('请选择目标能力')
        operations[name] = { ...selected.target }
        if (selected.target.kind === 'model') operations[name].instruction = row.querySelector('textarea').value
      }
      await save({
        revision: app.revision, operations, accessMode: mode.value,
        approveDataScope: form.elements.scope.checked, approveLinkAccess: form.elements.approveLink.checked,
        audience: mode.value === 'login' ? [...audience] : [],
      })
    })
  }
}
