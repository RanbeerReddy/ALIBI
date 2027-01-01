import { loadEngine, restore, describe, faults, guards, causes, fields, fieldID, runName, money, time } from './trace.js'
import { icon } from './icons.js'
import { paintGraph, moveNeedle, layout } from './stage.js'
import { logView, eventView, investigation, escapeText } from './inspector.js'

const $ = id => document.getElementById(id)
const modal = $('modal'), inspector = $('inspector')
const storageKey = 'alibi.runs.v1'
const dates = new Intl.DateTimeFormat('en-US', { month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit' })
let engine, provider, runs = [], run, events, total, live
let cursor = 0, index = -1, playing = false, frame, previous, view = 'investigate', toastTimer

document.querySelectorAll('[data-icon]').forEach(el => {
  el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon, el.id === 'keys' ? 19 : 16))
})

function toast(message) {
  $('toast').textContent = message
  $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { $('toast').hidden = true }, 3400)
}

function save() {
  try { localStorage.setItem(storageKey, JSON.stringify(runs)) }
  catch { toast('History could not be saved. Export this run before closing.') }
}

function addRun(config, autoplay = true) {
  const id = (runs[0]?.id || 0) + 1
  const entry = { version:1, created:Date.now(), decision:null, ...config, id, mask:0 }
  entry.events ??= autoplay ? [engine.advance(entry)] : engine.execute(entry)
  runs.unshift(entry)
  runs.length = Math.min(runs.length, 100)
  save()
  openRun(id, autoplay)
}

function openRun(id, autoplay = false) {
  cancelAnimationFrame(frame)
  modal.close()
  run = runs.find(r => r.id === id)
  events = run.events.map(e => ({ ...e, ...describe(e,run.amount) }))
  $('fit').click()
  index = -1
  view = 'investigate'
  inspector.scrollTop = 0
  const mode = run.decision ? 'Model-assisted' : 'Local simulation'
  $('metadata').innerHTML = [runName(id),dates.format(run.created),mode].map(text=>`<span>${text}</span>`).join('')
  updateTimeline()
  playing = autoplay
  seek(autoplay ? 0 : live ? events.at(-1).at : total, true)
  if (autoplay) startFrame()
}

function updateTimeline() {
  const last = events.at(-1)
  live = last.wait_ms !== 0
  // The longest single-fault path fits inside sixteen virtual seconds.
  total = live ? 16000 : last.at + 920
  $('count').textContent = events.length
  $('incident').hidden = last.action !== 'duplicate'
  layout(events,total,live)
}

// Only extend the trace beyond its last committed event. Seeking backwards
// reads snapshots, so it cannot re-run an action or repeat model requests.
function advanceTo(ms) {
  let last = run.events.at(-1)
  const length = events.length
  while (last.wait_ms && last.at + last.wait_ms <= ms) {
    last = engine.advance(run,last)
    run.events.push(last)
    events.push({...last,...describe(last,run.amount)})
  }
  if (events.length !== length) {
    updateTimeline()
    save()
  }
}

function showPanel(next = view, reset = false) {
  const scroll = next !== view || reset ? 0 : inspector.scrollTop
  view = next
  $('investigate').classList.toggle('active',view==='investigate')
  $('events').classList.toggle('active',view!=='investigate')
  if (view === 'log') {
    inspector.innerHTML = logView(events,index,index+1)
    const row = inspector.querySelector('.selected')
    inspector.scrollTop = Math.max(0,row.offsetTop - inspector.offsetTop - inspector.clientHeight/2)
  } else {
    inspector.innerHTML = view === 'event'
      ? eventView(events,index,run.decision)
      : investigation(run,events.slice(0,index+1),engine,runs.find(r=>r.id===run.parent))
    inspector.scrollTop = scroll
  }
}

function seek(ms, force = false) {
  if (live) advanceTo(ms)
  cursor = Math.max(0,Math.min(total,ms))
  moveNeedle(cursor)
  const next = events.findLastIndex(e=>e.at<=cursor)
  if (next === index && !force) return
  index = next
  const state = events[index].action
  const failed = state === 'duplicate', complete = state === 'balanced'
  const status = playing ? (live && index === events.length-1 ? 'Running' : 'Playing') : failed ? 'Incident' : complete ? 'Passed' : 'Paused'
  $('status').className = 'badge ' + (playing ? '' : failed ? 'bad' : complete ? 'ok' : '')
  $('status').innerHTML = `<i class="dot ${playing?'pulse':''}"></i>${status}`
  $('prev').disabled = index === 0
  $('next').disabled = !live && index === events.length-1
  $('play').innerHTML = icon(playing?'pause':'play',17)
  $('play').title = (playing?'Pause':!live && index===events.length-1?'Replay':'Play') + ' (Space)'
  $('play').setAttribute('aria-label',$('play').title.split(' ')[0])
  paintGraph(events.slice(0,index+1),playing)
  showPanel()
}

function tick(timestamp) {
  const delta = (timestamp - previous) * Number($('speed').value)
  previous = timestamp
  if (cursor + delta >= total) return pause(total)
  seek(cursor+delta)
  frame = requestAnimationFrame(tick)
}
function startFrame() {
  previous = performance.now()
  frame = requestAnimationFrame(tick)
}
function pause(at = cursor) {
  cancelAnimationFrame(frame)
  const changed = playing
  playing = false
  seek(at,changed)
}
function toggle() {
  if (playing) return pause()
  playing = true
  seek(!live && index === events.length-1 ? 0 : cursor,true)
  startFrame()
}
function step(delta) {
  if (delta > 0 && live && index === events.length-1) {
    const last = events.at(-1)
    return pause(last.at + last.wait_ms)
  }
  const i = Math.max(0,Math.min(events.length-1,index+delta))
  pause(events[i].at)
}

$('play').onclick = toggle
$('prev').onclick = () => step(-1)
$('next').onclick = () => step(1)
$('start').onclick = () => pause(0)
$('incident').onclick = () => { pause(total); showPanel('investigate',true) }
$('workspace').onclick = $('investigate').onclick = () => showPanel('investigate',true)
$('events').onclick = () => showPanel('log')
document.addEventListener('visibilitychange',() => { if (document.hidden && playing) pause() })

const tracks = $('tracks')
let scrub
function scrubTo(e) {
  const box = tracks.getBoundingClientRect()
  pause((e.clientX-box.left)/box.width * total)
}
tracks.onpointerdown = e => {
  if (e.button !== 0) return
  const target = e.target.closest('[data-event]')
  scrub = { x:e.clientX, event:target?.dataset.event, moved:false }
  tracks.setPointerCapture(e.pointerId)
  if (!target) scrubTo(e)
}
tracks.onpointermove = e => {
  if (!scrub) return
  if (Math.abs(e.clientX-scrub.x) > 3) scrub.moved = true
  if (scrub.moved) scrubTo(e)
}
tracks.onpointerup = () => {
  if (scrub && !scrub.moved && scrub.event !== undefined) inspect(Number(scrub.event))
  scrub = null
}
tracks.onlostpointercapture = () => { scrub = null }

function inspect(i) {
  pause(events[i].at)
  showPanel('event',true)
}
document.addEventListener('click',e=>{
  const button = e.target.closest('button')
  if (!button || button.disabled) return
  const data = button.dataset
  if (data.event !== undefined && (!tracks.contains(button) || e.detail===0)) inspect(Number(data.event))
  if (data.view) showPanel(data.view,true)
  if (data.open) openRun(Number(data.open))
  if (data.fork !== undefined) setup(true)
  if (data.hypothesis) examine(Number(data.hypothesis))
  if (data.field !== undefined) {
    run.mask ^= 1<<Number(data.field)
    save()
    showPanel()
    inspector.querySelector(`[data-field="${data.field}"]`).focus({preventScroll:true})
    if (inspector.querySelector('.proven')) inspector.scrollTop = inspector.scrollHeight
  }
})

function examine(fault) {
  const posts = list => list.filter(e=>e.action==='posted')
  const actual = posts(events.slice(0,index+1))
  const candidate = engine.execute({fault,guard:0})
  const alternate = posts(candidate)
  const possible = engine.diagnose(actual,run.mask).choices.includes(fault-1)
  const rows = fields.map((field,i)=>{
    const observed = actual.map(e=>fieldID(field,e)).join(' / ')
    const prediction = alternate.map(e=>fieldID(field,e)).join(' / ')
    const seen = run.mask & (1<<i)
    const match = observed === prediction
    return `<tr><td>${field.label}</td><td>${seen ? observed : 'Hidden'}</td>
      <td class="${seen ? match ? 'ok':'bad' : ''}">${prediction} ${seen?icon(match?'check':'cross',13):''}</td></tr>`
  }).join('')
  const reason = causes[fault-1]
  const start = candidate.findIndex(e=>e.action===reason.event)
  const chain = candidate.slice(start,-2).map(e=>`<div class="between shortcut"><span>${describe(e,run.amount).title}</span>
    <span class="mono muted">${time(e.at)}</span></div>`).join('')
  dialog(faults[fault],`<div class="row"><span class="badge ${possible?'ok':'bad'}">${possible?'Consistent with evidence':'Ruled out'}</span></div>
    <p class="dialog-copy">${reason.why}</p>
    <table class="comparison"><thead><tr><th>Evidence</th><th>Observed</th><th>Predicted</th></tr></thead>
      <tbody>${rows}</tbody></table>
    <h3>Reconstructed sequence</h3>${chain}
    <p class="dialog-copy">Blood replayed this failure without safeguards. Only identifiers you compared count as evidence.</p>`)
}

function dialog(title,body) {
  pause()
  $('dialog-title').textContent = title
  $('dialog-body').innerHTML = body
  modal.showModal()
  modal.scrollTop = 0
}
$('close').onclick = () => modal.close()
$('keys').onclick = () => {
  const keys = [['Play or pause','Space'],['Step one event','← / →'],['Jump to start or end','Home / End'],['New run','N'],['Fork run','F'],['Run history','H'],['Keyboard shortcuts','?']]
  dialog('Keyboard shortcuts',keys.map(([name,key])=>`<div class="between shortcut">${name}<kbd>${key}</kbd></div>`).join(''))
}
document.addEventListener('keydown',e=>{
  if (!run || modal.open || e.ctrlKey || e.altKey || e.metaKey || e.target.matches('input,select,textarea')) return
  if (e.key===' ' && e.target.closest('button') && e.target.id!=='play') return
  const actions = {
    ' ':toggle, ArrowLeft:()=>step(-1), ArrowRight:()=>step(1), Home:()=>pause(0),
    End:()=>pause(total), n:()=>setup(false), f:()=>setup(true), h:showHistory, '?':$('keys').onclick
  }
  if (Object.hasOwn(actions,e.key)) {
    e.preventDefault()
    actions[e.key]()
  }
})

const options = (items, selected) => items.map((text,i)=>
  `<option value="${i}" ${i===selected?'selected':''}>${text}</option>`).join('')

function setup(fork) {
  const fault = fork ? run.fault : 2
  const guard = fork ? (run.guard === 1 ? 0 : 1) : 0
  const amounts = fork ? `<p class="dialog-copy">Replay ${runName(run.id)} with the original ${money(run.amount)} approval, fault and recorded decisions. Only the safeguard changes. Your original trace stays intact.</p>`
    : `<label>Refund amount (USD)<input id="amount" required type="number" value="40.00" min="0.01" max="999999.99" step="0.01"></label>
       <label>Failure to simulate<select id="fault">${options([...faults,'Random failure'],fault)}</select></label>
       <label>Coordinator<select id="mode"><option value="local">Local policy · offline</option>
       <option value="model" ${provider.enabled?'':'disabled'}>Model decision ${provider.enabled?'':'· provider not configured'}</option></select></label>
       <div id="model-config" hidden>
         <label>Model ID<input id="model" maxlength="120" value="${escapeText(provider.model)}" placeholder="Provider model ID"></label>
         <p class="dialog-copy">One billable request to ${escapeText(provider.host)}. The model chooses retry or reconcile after a caller timeout. Only a fixed fictional prompt is sent. Playback reuses the response.</p>
       </div>`
  dialog(fork?'Fork run':'New run',`<form id="setup">
    ${amounts}
    <label>Safeguard<select id="guard">${options(guards,guard)}</select></label>
    <p class="dialog-copy" id="guard-info"></p>
    <div id="error" class="error" role="alert"></div>
    <button class="primary action" type="submit">${icon(fork?'fork':'play')}${fork?'Run fork':'Start run'}</button>
  </form>`)
  const form = $('setup')
  const info = [
    'Every submission creates a ledger entry. All payments are simulated.',
    'The ledger will accept at most one credit for the original approval.',
    'The ledger will reject repeated credits with the same call ID.',
    'Before retrying a timed-out call or write, check the ledger for an existing credit.'
  ]
  const guardInfo = () => { $('guard-info').textContent = info[Number($('guard').value)] }
  $('guard').onchange = guardInfo
  guardInfo()
  if (!fork) $('mode').onchange = () => {
    const live = $('mode').value==='model'
    $('model-config').hidden = !live
    $('model').required = live
    $('fault').disabled = $('guard').disabled = live
    if (live) { $('fault').value = '1'; $('guard').value = '0'; guardInfo() }
  }
  form.onsubmit = async e => {
    e.preventDefault()
    const nextGuard = Number($('guard').value)
    if (fork) {
      addRun({ amount:run.amount, guard:nextGuard, fault, decision:run.decision, parent:run.id })
      return
    }
    const selected = Number($('fault').value)
    const config = { amount:Math.round(Number($('amount').value)*100), guard:nextGuard,
      fault:selected===4 ? 1 + Math.floor(Math.random()*3) : selected }
    if ($('mode').value === 'model') {
      const submit = form.querySelector('button')
      submit.textContent = 'Waiting for coordinator…'
      form.querySelectorAll('input,select,button').forEach(input=>{input.disabled=true})
      try {
        const result = await fetch('/decision',{method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({model:$('model').value.trim()})})
        const response = await result.json()
        if (!result.ok) throw new Error(response.error)
        config.decision = response
      } catch (error) {
        if (form.isConnected && modal.open) {
          $('error').textContent = error.message
          form.querySelectorAll('input,select,button').forEach(input=>{input.disabled=false})
          $('mode').onchange()
          submit.textContent = 'Try again'
        }
        return
      }
      if (!form.isConnected || !modal.open) return
    }
    addRun(config)
  }
}
$('new').onclick = () => setup(false)
$('fork').onclick = () => setup(true)

function showHistory() {
  const list = runs.map(r => {
    const bad = r.events.at(-1).action === 'duplicate'
    const partial = r.events.at(-1).wait_ms > 0
    return `<button class="log-item" data-open="${r.id}">
      <div><strong>${runName(r.id)} · ${money(r.amount)}${r.parent?' · Fork':''}</strong><small>${dates.format(r.created)} · ${r.events.length} events</small></div>
      <span class="spacer"></span><span class="badge ${partial?'':bad?'bad':'ok'}">${partial?'Paused':bad?'Incident':'Passed'}</span>${icon('right')}</button>`
  }).join('')
  dialog('Run history',`<div class="between"><span class="muted">Last 100 runs on this browser</span>
    <button class="tiny" id="import">${icon('upload',14)} Import</button></div>
    <input hidden id="file" type="file" accept=".json,application/json"><div id="error" class="error" role="alert"></div>${list}`)
  $('import').onclick = ()=>$('file').click()
  $('file').onchange = async e => {
    const file = e.target.files[0]
    if (!file) return
    try {
      if (file.size > 65536) throw new Error('Choose an ALIBI export under 64 KB.')
      const restored = restore(JSON.parse(await file.text()),engine)
      addRun(restored,false)
    } catch (error) { $('error').textContent = error.message }
  }
}
$('history').onclick = showHistory
$('export').onclick = () => {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(run,null,2)],{type:'application/json'}))
  link.href = url
  link.download = 'alibi-' + runName(run.id) + '.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}

async function init() {
  const [wasm, config] = await Promise.all([fetch('/alibi.wasm'),fetch('/provider')])
  engine = await loadEngine(await wasm.arrayBuffer())
  provider = await config.json()
  try {
    const records = JSON.parse(localStorage.getItem(storageKey) || '[]')
    runs = records.slice(0,100).map(r=>({
      ...restore(r,engine), id:Number(r.id), parent:Number(r.parent) || undefined, mask:r.mask & 7
    }))
  } catch { toast('Could not load the previous session. Starting a new workspace.') }
  if (runs.length) openRun(runs[0].id)
  else addRun({amount:4000,fault:2,guard:0},false)
}
init().catch(error=>{ $('status').textContent = 'Engine unavailable'; toast(error.message) })
