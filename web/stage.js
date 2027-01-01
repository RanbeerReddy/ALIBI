import { agents, pad, time } from './trace.js'
import { icon } from './icons.js'

const $ = id => document.getElementById(id)
const actors = Object.keys(agents)
const links = [['control','alpha'],['alpha','ledger'],['control','beta'],['beta','ledger']]
const pct = ratio => (100 * ratio) + '%'
const parts = { received:'Open', approved:'Approve', dispatched:'Send', claimed:'Claim', submitted:'Submit',
  posted:'Post', lease_expired:'Timeout', call_timeout:'Timeout', commit_timeout:'Timeout',
  resubmitted:'Retry', confirmed:'Check', blocked:'Block', audit:'Audit', balanced:'Pass' }

export function severity(action) {
  if (action === 'duplicate') return 'bad'
  if (action.endsWith('timeout') || action === 'lease_expired') return 'warning'
  if (action === 'blocked' || action === 'balanced') return 'ok'
  return ''
}

export const avatar = actor =>
  `<span class="avatar ${actor}">${icon(agents[actor].icon,19)}</span>`

const nodes = new Map()
for (const actor of actors) {
  const node = document.createElement('button')
  node.innerHTML = `<span class="node-main">${avatar(actor)}${agents[actor].name}<span class="state"></span></span><small></small>`
  $('nodes').append(node)
  nodes.set(actor, node)
}
$('actors').innerHTML = actors.map(key =>
  `<div class="lane-name ${key}">${icon(agents[key].icon)}${agents[key].name}</div>`).join('')

let scale = 1, x = 0, y = 0, drag
const viewport = $('viewport')
function transform() {
  const maxX = viewport.clientWidth * scale / 2
  const maxY = viewport.clientHeight * scale / 2
  x = Math.max(-maxX, Math.min(maxX, x))
  y = Math.max(-maxY, Math.min(maxY, y))
  $('scene').style.transform = `translate(${x}px,${y}px) scale(${scale})`
  $('zoom').value = Math.round(scale * 100) + '%'
  $('plus').disabled = scale >= 1.6
  $('minus').disabled = scale <= 0.6
}
$('plus').onclick = () => { scale = Math.min(1.6, scale + 0.2); transform() }
$('minus').onclick = () => { scale = Math.max(0.6, scale - 0.2); transform() }
$('fit').onclick = () => { scale = 1; x = y = 0; transform() }
viewport.onpointerdown = e => {
  if (e.target.closest('button') || e.button !== 0) return
  drag = { x: e.clientX - x, y: e.clientY - y }
  viewport.setPointerCapture(e.pointerId)
}
viewport.onpointermove = e => {
  if (!drag) return
  x = e.clientX - drag.x
  y = e.clientY - drag.y
  transform()
}
viewport.onlostpointercapture = () => { drag = null }

let visible = [], duration = 1, blocks = []
function drawLinks() {
  const wide = viewport.clientWidth > 595
  $('wires').innerHTML = links.map(([from,to], index) => {
    const agent = from === 'control' ? to : from
    const a = nodes.get(from), b = nodes.get(to)
    // Each node is centered on its layout position with translate(-50%, -50%).
    const left = a.offsetLeft + a.offsetWidth/2
    const right = b.offsetLeft - b.offsetWidth/2
    const side = index < 2 ? -1 : 1
    const top = a.offsetTop + (from === 'control' ? side * 15 : 0)
    const end = b.offsetTop + (to === 'ledger' ? side * 15 : 0)
    const mid = (left + right) / 2
    const event = visible.findLast(e => e.actor === agent && (from === 'control'
      ? e.action === 'claimed' : ['submitted','resubmitted'].includes(e.action)))
    const active = event && event === visible.at(-1)
    const color = event ? 'var(--agent)' : '#414450'
    const d = `M${left},${top} C${mid},${top} ${mid},${end} ${right},${end}`
    const label = event && wide ? `<g transform="translate(${mid},${(top+end)/2})">
      <rect x="-20" y="-10" width="40" height="20" rx="6" fill="#181920" stroke="#373844"/>
      <text text-anchor="middle" y="4" font-size="11" font-family="var(--mono)" fill="var(--agent)">${from === 'control' ? 'C-'+pad(event.call) : 'J-'+pad(event.job)}</text>
    </g>` : ''
    return `<g class="${agent}" stroke="${color}">
      <path class="route ${active ? 'sent' : ''}" d="${d}" opacity="${event ? .85 : .65}"/>
      <circle cx="${left}" cy="${top}" r="3.5" fill="#14151a" stroke-width="2"/>
      <path d="M${right-8},${end-4}l6 4-6 4" fill="none" stroke-width="2"/>
      <g stroke="none">${label}</g>
    </g>`
  }).join('')
}

function resizeTimeline() {
  const width = $('tracks').clientWidth
  const step = width > 550 ? 2000 : 4000
  const ticks = []
  for (let ms = 0; ms <= duration; ms += step) {
    ticks.push(`<span class="tick" style="left:${pct(ms/duration)}">${ms/1000}s</span>`)
  }
  $('ruler').innerHTML = ticks.join('')
  for (const b of blocks) {
    const text = parts[b.dataset.action]
    b.innerHTML = text && b.offsetWidth >= text.length * 5.4 + 6 ? text
      : b.dataset.action === 'duplicate' ? icon('alert',13)
      : b.offsetWidth >= 15 ? text?.[0] || '' : ''
  }
}
new ResizeObserver(() => { drawLinks(); resizeTimeline() }).observe(viewport)

export function layout(events, total, live) {
  duration = total
  $('duration').textContent = live ? 'LIVE' : time(total)
  $('ruler').setAttribute('aria-valuemax', total)
  $('spans').innerHTML = actors.map(key => {
    const bars = events.map((e,i) => {
      if (e.actor !== key) return ''
      const length = e.wait_ms || total - e.at
      return `<button data-event="${i}" data-action="${e.action}" class="block ${severity(e.action)}"
        style="left:${pct(e.at/total)};width:calc(${pct(length/total)} - 3px)"
        title="${time(e.at)} · ${e.title}" aria-label="${agents[key].name}, ${e.title} at ${time(e.at)}"></button>`
    }).join('')
    return `<div class="lane ${key}">${bars}</div>`
  }).join('')
  blocks = [...$('spans').querySelectorAll('button')]
  resizeTimeline()
}

export function moveNeedle(ms) {
  $('needle').style.left = pct(ms/duration)
  $('now').textContent = time(ms)
  $('ruler').setAttribute('aria-valuenow', Math.round(ms))
  $('ruler').setAttribute('aria-valuetext', time(ms))
}

export function paintGraph(events, playing) {
  visible = events
  const current = visible.at(-1)
  for (const [actor,node] of nodes) {
    const latest = visible.findLast(e => e.actor === actor)
    const focus = latest === current
    const state = latest ? severity(latest.action) : 'pending'
    node.className = `node ${actor} ${state} ${focus ? 'current' : ''}`
    node.disabled = !latest
    node.dataset.event = visible.lastIndexOf(latest)
    node.querySelector('small').textContent = latest?.title || 'Standing by'
    node.querySelector('.state').innerHTML = !latest ? icon('clock',13)
      : state === 'bad' || state === 'warning' ? icon('alert',15)
      : playing && focus ? '<i class="dot pulse"></i>' : icon('check',15)
  }
  drawLinks()
  for (const b of blocks) {
    const i = Number(b.dataset.event)
    b.classList.toggle('future',i >= visible.length)
    b.classList.toggle('selected',i === visible.length-1)
  }
  $('graph-foot').className = severity(current.action)
  $('graph-foot').innerHTML = icon('pulse') + `<span class="mono">${time(current.at)}</span> · ${agents[current.actor].name} · ${current.title}`
}
