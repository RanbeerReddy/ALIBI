import { icon } from '/demo/icons.js'

const $ = (id) => document.getElementById(id)
const roles = {
  agent: 'network',
  tool: 'cpu',
  process: 'graph',
  retriever: 'database',
  model: 'pulse',
  step: 'play',
  event: 'pin',
}
const esc = (x) =>
  String(x ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const ms = (us) =>
  us < 1000
    ? Math.round(us) + ' μs'
    : us < 1e6
      ? (us / 1000).toFixed(1) + ' ms'
      : (us / 1e6).toFixed(2) + ' s'
const clock = (us) => (us / 1e6).toFixed(3) + 's'
const date = (value) => new Date(value / 1000).toLocaleString()
const number = (n) => n.toLocaleString()
const badge = (r) =>
  r.code == null ? ['Running', ''] : r.code ? ['Failed', 'bad'] : ['Completed', 'ok']
const api = async (url) => {
  const response = await fetch('/api/runs' + url)
  if (!response.ok) throw Error('Failed to load run')
  return response.json()
}
const entries = new Map()
let run,
  history = [],
  events = [],
  spans = [],
  treeRows = [],
  duration = 1,
  cursor = 0,
  selected,
  mode = 'tree',
  panel = 'analysis'
let following = true,
  pinned = false,
  playing = false,
  raf,
  lastFrame = 0,
  revision = 0
let target = Number(location.hash.match(/^#run\/(\d+)$/)?.[1]) || null
pinned = !!target
let lastEvent = 0,
  focused = false
const atEnd = () => cursor >= duration

for (const el of document.querySelectorAll('[data-icon]'))
  el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon))

function selectRun(id, pin = true) {
  pinned = pin
  window.history.replaceState(null, '', pin ? '#run/' + id : '/')
  $('modal').close()
  if (id !== target) {
    pause()
    target = id
    events = []
    spans = []
    treeRows = []
    entries.clear()
    revision++
    run = selected = null
    duration = 1
    lastEvent = 0
    focused = false
    following = true
    cursor = 0
    panel = 'analysis'
    $('filter').value = ''
    $('list').scrollTop = 0
    $('inspector').scrollTop = 0
  }
  $('latest').classList.toggle('active', !pinned)
  $('latest').title = pinned ? 'Switch to each new run' : 'Following new runs automatically'
}

// Preserve chronological indexes for event navigation. Only reflow the call
// tree when new branches arrive so overlapping calls stay under their parent.
function append(batch) {
  for (const e of batch) {
    events.push(e)
    if (e.kind === 'start' || e.kind === 'note') {
      const parent = entries.get(e.parent)
      const role = Object.hasOwn(roles, e.role) ? e.role : 'step'
      const call = { ...e, role, depth: parent ? parent.depth + 1 : 0, index: spans.length }
      if (parent) (parent.children ??= []).push(call)
      entries.set(e.span, call)
      spans.push(call)
    } else {
      const previous = entries.get(e.span)
      if (previous) previous.end = e
    }
  }
  if (treeRows.length === spans.length) return
  const stack = spans.filter((call) => !call.depth).reverse()
  treeRows = []
  while (stack.length) {
    const call = stack.pop()
    treeRows.push(call)
    if (!call.children) continue
    for (let i = call.children.length - 1; i >= 0; i--) stack.push(call.children[i])
  }
}

async function poll() {
  const ticket = revision
  try {
    const data = await api('')
    if (ticket !== revision) return
    $('project').textContent = data.project
    $('toast').hidden = true
    history = data.runs
    if (!history.length) {
      $('recording').hidden = true
      $('empty').hidden = false
      return
    }
    if (!target || (!pinned && target !== history[0].id)) selectRun(history[0].id, false)
    if (run?.ended) return
    const requested = target
    const reply = await api('/' + requested + '?after=' + (events.at(-1)?.seq || 0))
    if (
      target !== requested ||
      (reply.events.length && reply.events[0].seq <= (events.at(-1)?.seq || 0))
    )
      return
    $('empty').hidden = true
    $('recording').hidden = false
    run = reply.run
    append(reply.events)
    const wall = run.ended ?? Date.now() * 1000
    duration = Math.max(1, wall - run.started, events.at(-1)?.at || 0)
    if (following) cursor = duration
    if (following || reply.events.length || run.ended) render()
  } catch {
    $('toast').textContent = 'Dashboard unavailable. Restart alibi ui or choose a run in history.'
    $('toast').hidden = false
  }
}

function status(call) {
  if (call.at > cursor) return 'Ahead'
  if (call.kind === 'note') return 'Note'
  if (call.end && call.end.at <= cursor) return call.end.kind === 'error' ? 'Error' : 'Done'
  return run.ended && atEnd() ? 'Incomplete' : 'Running'
}
const length = (c) => Math.max(0, Math.min(cursor, c.end?.at ?? cursor) - c.at)
const avatar = (c) => `<span class="avatar ${c.role}">${icon(roles[c.role], 16)}</span>`
const row = (c, caption) => `<button class="log-item" data-call="${c.index}">${avatar(c)}
  <span><strong>${esc(c.name)}</strong><small>${esc(caption)}</small></span><span class="spacer"></span>${icon('right', 14)}</button>`
const metric = (label, value, type = '') =>
  `<div class="stat ${type}"><span>${label}</span><strong>${value}</strong></div>`
const pair = (label, value) =>
  `<div class="between"><span>${label}</span><strong>${esc(value)}</strong></div>`
const section = (title, body) => `<div class="section"><h2>${esc(title)}</h2>${body}</div>`
const payload = (title, value) =>
  value == null ? '' : section(title, `<pre>${esc(JSON.stringify(value, null, 2))}</pre>`)

function treeView(items) {
  const active = spans.filter((c) => c.role !== 'process')
  const start = focused && active.length ? active[0].at : 0
  const stop =
    focused && active.length && run.ended
      ? active.reduce((end, c) => Math.max(end, c.end?.at ?? c.at), start + 1)
      : duration
  const extent = Math.max(1, stop - start)
  const ratio = (at) => Math.min(100, Math.max(0, (100 * (at - start)) / extent))
  $('list').style.setProperty('--at', ratio(cursor) + '%')
  const ruler = [0, 0.25, 0.5, 0.75, 1]
    .map((r) => `<small>${ms(start + r * extent)}</small>`)
    .join('')
  const header = `<div class="axis"><span>Operation</span><div>${ruler}</div><span>Duration</span></div>`
  const bars = items
    .map((c) => {
      const state = status(c),
        future = state === 'Ahead',
        error = state === 'Error'
      const end = c.kind === 'note' ? c.at : (c.end?.at ?? duration)
      const width = ratio(future ? end : Math.min(cursor, end)) - ratio(c.at)
      return `<button class="call ${c.role} ${error ? 'bad' : ''} ${c === selected ? 'selected' : ''} ${future ? 'ahead' : ''}"
      data-call="${c.index}" title="${esc(c.name)} · ${state} · ${clock(c.at)}">
      <span class="label" style="--indent:${Math.min(c.depth, 5) * 12}px">
        ${c.depth ? '<i class="branch"></i>' : ''}${icon(roles[c.role], 15)}<span class="text">${esc(c.name)}</span>
        ${error ? '<span class="err">' + icon('alert', 14) + '</span>' : ''}
      </span>
      <span class="rail"><i class="bar ${state === 'Running' ? 'running' : ''}" style="left:${ratio(c.at)}%;width:${width}%"></i></span>
      <span class="elapsed">${future ? '—' : c.kind === 'note' ? '·' : ms(length(c))}</span>
    </button>`
    })
    .join('')
  return header + bars
}

function logView(query) {
  return events
    .map((e, i) => {
      const c = entries.get(e.span)
      if (!c || !matches(c, query)) return ''
      return `<button class="log-item ${e.kind === 'error' ? 'bad' : ''} ${e.at > cursor ? 'ahead' : ''} ${i === lastEvent ? 'selected' : ''}" data-event="${i}">
      ${avatar(c)}<span><strong>${esc(c.name)}</strong><small>${esc(c.role)} · ${esc(e.kind)}</small></span><time>${clock(e.at)}</time>
    </button>`
    })
    .join('')
}
function matches(c, query) {
  return (c.role + ' ' + c.name + ' ' + status(c)).toLowerCase().includes(query)
}

function failure(c) {
  const d = c.end.data,
    location = d.frames?.at(-1)
  return `<div class="section"><h2 class="finding bad">${icon('alert', 18)}${esc(d.error || 'Call failed')}</h2>
    ${location ? `<p class="mono">${esc(location.file)} · line ${esc(location.line)} · ${esc(location.function)}</p>` : ''}
    ${d.message ? `<p>${esc(d.message)}</p>` : ''}
    ${row(c, 'First observed failure · ' + clock(c.end.at))}
    <button class="jump" data-jump="${c.index}">${icon('history', 14)} Rewind to failure</button></div>`
}
function investigation(visible, errors) {
  let body = ''
  if (errors.length) {
    body = failure(errors[0])
    if (run.code === 0 && atEnd())
      body += section(
        'Recovered before exit',
        '<p>The process exited successfully after a recorded error. Review fallback behavior and downstream outputs.</p>',
      )
    else if (errors.length > 1)
      body += section(
        'Other error events',
        `<p>${errors.length - 1} additional errors were recorded. One exception may propagate through several callers.</p>`,
      )
  } else if (run.code && atEnd()) {
    body = section(
      'Process exited with code ' + run.code,
      '<p>No instrumented call recorded the exception. Check the application terminal for more context.</p>',
    )
  } else if (!run.ended || !atEnd()) {
    body = section(
      atEnd() ? 'Recording in progress' : 'Reviewing the trace',
      `<p>No error recorded through ${clock(cursor)}.</p>`,
    )
  } else {
    body = section(
      'Run completed',
      '<p>No exceptions were recorded. Inspect outputs to check application behavior.</p>',
    )
  }
  const work = visible.filter((c) => !['event', 'process'].includes(c.role))
  const longest = work
    .filter((c) => c.end?.at <= cursor)
    .sort((a, b) => length(b) - length(a))
    .slice(0, 3)
  if (longest.length)
    body += section(
      'Longest calls',
      longest.map((c) => row(c, c.role + ' · ' + ms(length(c)))).join(''),
    )
  if (!work.length && atEnd() && run.ended)
    body += section(
      'No agent spans',
      '<p>Use the Python SDK for custom operations.</p><pre>from alibi_forensics import agent\n\n@agent\ndef plan(): ...</pre>',
    )
  body += section(
    'Recording',
    pair('Source', run.source === 'import' ? 'Imported trace' : 'Local Python') +
      pair('Inputs and outputs', run.capture ? 'Capture enabled' : 'Hidden by default') +
      pair('Events at cursor', lastEvent + 1),
  )
  return body
}
function details(c) {
  if (!c) return section('Call details', '<p>Select a call on the timeline.</p>')
  const s = status(c)
  const end = c.end?.at <= cursor ? c.end.data : {}
  const parent = entries.get(c.parent)
  let body = `<div class="section"><div class="row">${avatar(c)}<div><h2>${esc(c.name)}</h2>
    <p>${esc(c.role)} · ${s}</p></div></div>
    ${pair('Start', clock(c.at))}${pair('Elapsed', ms(length(c)))}
    ${c.data.model ? pair('Model', c.data.model) : ''}
    ${c.data.stream ? pair('Streaming', 'Time to open only') : ''}
    ${end.input_tokens != null ? pair('Input tokens', end.input_tokens) : ''}
    ${end.output_tokens != null ? pair('Output tokens', end.output_tokens) : ''}
    <button class="jump" data-start="${c.index}">${icon('history', 14)} Jump to start</button></div>`
  if (s === 'Error')
    body += section(
      end.error || 'Exception',
      `<p>${esc(end.message || 'Message hidden in metadata mode.')}</p>` +
        (end.frames?.length
          ? `<pre>${end.frames.map((f) => esc(f.file + ':' + f.line + '  ' + f.function)).join('\n')}</pre>`
          : ''),
    )
  if (parent) body += section('Called by', row(parent, parent.role))
  body +=
    payload(c.kind === 'note' ? 'Details' : 'Input', c.data.value) + payload('Output', end.value)
  if (!run.capture)
    body += section(
      'Metadata only',
      '<p>Run with <code>--capture</code> to include bounded payloads. Use only with data you can store locally.</p>',
    )
  return body
}

function render() {
  if (!run) return
  const [label, type] = badge(run)
  $('name').textContent = run.name
  $('status').className = 'badge ' + type
  $('status').textContent = label
  $('metadata').innerHTML =
    `<span>RUN-${String(run.id).padStart(4, '0')}</span><span>${date(run.started)}</span><span>${run.capture ? 'Payloads on' : 'Metadata only'}</span>`
  $('export').disabled = !run.ended
  const live = spans.filter((c) => c.at <= cursor)
  const errors = live.filter((c) => status(c) === 'Error').sort((a, b) => a.end.seq - b.end.seq)
  lastEvent = events.findLastIndex((e) => e.at <= cursor)
  const tokens = live.reduce(
    (n, c) =>
      c.end?.at <= cursor
        ? n + (+c.end.data.input_tokens || 0) + (+c.end.data.output_tokens || 0)
        : n,
    0,
  )
  $('stats').innerHTML =
    metric('Elapsed', ms(cursor)) +
    metric('Calls', live.filter((c) => c.kind === 'start').length) +
    metric('Model calls', live.filter((c) => c.role === 'model').length) +
    metric('Errors', errors.length, errors.length ? 'bad' : '') +
    metric('Reported tokens', tokens ? number(tokens) : '—')
  const query = $('filter').value.trim().toLowerCase()
  const list = $('list')
  $('focus').hidden = mode !== 'tree'
  $('focus').classList.toggle('active', focused)
  $('focus').setAttribute('aria-pressed', String(focused))
  const top = list.scrollTop
  list.innerHTML =
    mode === 'tree' ? treeView(treeRows.filter((c) => matches(c, query))) : logView(query)
  list.scrollTop = top
  if (!spans.length)
    list.innerHTML = section(
      run.ended ? 'No calls captured' : 'Waiting for events',
      '<p>Use a supported library or add ALIBI decorators to your Python code.</p>',
    )
  else if (!list.querySelector('button'))
    list.innerHTML = section('No matches', '<p>Try a different call name or type.</p>')
  const inspect = $('inspector')
  const scroll = inspect.scrollTop
  inspect.innerHTML = panel === 'details' ? details(selected) : investigation(live, errors)
  inspect.scrollTop = scroll
  for (const id of ['tree', 'log', 'analysis', 'details'])
    $(id).classList.toggle('active', id === mode || id === panel)
  $('now').textContent = clock(cursor)
  $('total').textContent = clock(duration)
  $('seek').max = duration
  $('seek').value = cursor
  $('fault').hidden = !events.some((e) => e.kind === 'error')
  const active = playing || (following && !run.ended)
  $('play').innerHTML = icon(active ? 'pause' : 'play', 16)
  $('play').title = active ? 'Pause' : 'Play'
  $('play').ariaLabel = $('play').title
  $('next').disabled = lastEvent >= events.length - 1
  $('prev').disabled = lastEvent < 0
}

function pause() {
  playing = following = false
  cancelAnimationFrame(raf)
}
function seek(us) {
  pause()
  cursor = Math.min(duration, Math.max(0, us))
  if (selected?.at > cursor) selected = null
  render()
}
function tick(t) {
  if (t - lastFrame >= 33) {
    cursor = Math.min(duration, cursor + (t - lastFrame) * 1000 * Number($('speed').value))
    lastFrame = t
    if (atEnd()) {
      playing = false
      following = true
    }
    render()
  }
  if (playing) raf = requestAnimationFrame(tick)
}
function toggle() {
  if (playing || (following && !run.ended)) {
    pause()
    render()
    return
  }
  if (atEnd()) {
    if (!run.ended) {
      following = true
      render()
      return
    }
    cursor = 0
    selected = null
    panel = 'analysis'
  }
  playing = true
  lastFrame = performance.now()
  raf = requestAnimationFrame(tick)
}
function inspect(c, at) {
  if (!c) return
  selected = c
  panel = 'details'
  $('inspector').scrollTop = 0
  seek(at ?? (c.at > cursor ? (c.end?.at ?? c.at) : cursor))
  const el = $('list').querySelector('.selected')
  if (el) el.scrollIntoView({ block: 'nearest' })
}
function jump(e) {
  if (e) inspect(entries.get(e.span), e.at)
}
$('fault').onclick = () => jump(events.find((e) => e.kind === 'error'))
$('start').onclick = () => seek(0)
$('prev').onclick = () => (lastEvent > 0 ? jump(events[lastEvent - 1]) : seek(0))
$('next').onclick = () => jump(events[lastEvent + 1])
$('play').onclick = toggle
$('seek').oninput = (e) => seek(Number(e.target.value))
$('focus').onclick = () => {
  focused = !focused
  render()
}
$('filter').oninput = render
for (const id of ['tree', 'log'])
  $(id).onclick = () => {
    mode = id
    render()
  }
for (const id of ['analysis', 'details'])
  $(id).onclick = () => {
    panel = id
    $('inspector').scrollTop = 0
    render()
  }
document.addEventListener('click', (e) => {
  const d = e.target.closest('button')?.dataset
  if (!d) return
  if ('call' in d) inspect(spans[d.call])
  if ('event' in d) jump(events[d.event])
  if ('jump' in d) inspect(spans[d.jump], spans[d.jump].end.at)
  if ('start' in d) inspect(spans[d.start], spans[d.start].at)
  if ('run' in d) {
    selectRun(Number(d.run))
    poll()
  }
})
$('history').onclick = () => {
  $('history-list').innerHTML =
    history
      .map((r) => {
        const [state, color] = badge(r)
        return `<button class="log-item" data-run="${r.id}"><span><strong>#${r.id} · ${esc(r.name)}</strong>
      <small>${date(r.started)}</small></span><span class="spacer"></span><span class="badge ${color}">${state}</span></button>`
      })
      .join('') || section('No recorded runs', '')
  $('modal').showModal()
}
$('latest').onclick = () => {
  if (history[0]) {
    selectRun(history[0].id, false)
    following = true
    cursor = duration
    render()
    poll()
  }
}
$('close').onclick = () => $('modal').close()
$('export').onclick = () => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify({ format: 'alibi-python/1', run, events }, null, 2)], {
      type: 'application/json',
    }),
  )
  a.download = 'alibi-' + run.id + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
document.addEventListener('keydown', (e) => {
  if (
    !run ||
    $('modal').open ||
    e.target.matches('input,select') ||
    e.altKey ||
    e.metaKey ||
    e.ctrlKey
  )
    return
  if (e.key === ' ' && e.target.matches('button') && e.target.id !== 'play') return
  const keys = {
    ArrowLeft: $('prev').onclick,
    ArrowRight: $('next').onclick,
    ' ': toggle,
    Home: () => seek(0),
    End: () => seek(duration),
  }
  if (Object.hasOwn(keys, e.key)) {
    e.preventDefault()
    keys[e.key]()
  }
})
$('recording').hidden = true
async function loop() {
  await poll()
  setTimeout(loop, document.hidden ? 2500 : run?.ended ? 1200 : 400)
}
loop()
