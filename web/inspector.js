import { agents, causes, faults, guards, fields, fieldID, money, time, runName } from './trace.js'
import { avatar, severity } from './stage.js'
import { icon } from './icons.js'

export function escapeText(value) {
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
}

export function logView(events, selected, limit) {
  return events.map((event,i) => `<button data-event="${i}" class="log-item ${severity(event.action)} ${i===selected?'selected':''}">
    ${avatar(event.actor)}
    <span><strong>${event.title}</strong><small>${agents[event.actor].name} · #${i+1}${i>=limit?' · Ahead':''}</small></span>
    <time>${time(event.at)}</time>
  </button>`).join('')
}

export function eventView(events, index, decision) {
  const event = events[index]
  const parent = event.parent ? events[event.parent-1] : null
  const model = decision && event.actor === 'control' && (event.action === 'confirmed' || (event.action === 'dispatched' && event.call === 2))
  return `<div class="section">
    <button class="jump" data-view="log">${icon('back')} Event log</button>
    <div class="row" style="margin-top:16px">${avatar(event.actor)}
      <div><h2>${agents[event.actor].name}</h2><div class="muted">Event #${index+1} · ${time(event.at)}</div></div>
    </div>
  </div>
  <div class="section">
    <h2>${event.title}</h2><p>${event.detail}</p>
    <div class="details">
      <div class="between">action<b>${event.action}</b></div>
      <div class="between">calls issued<b>${event.call}</b></div>
      <div class="between">jobs started<b>${event.job}</b></div>
      <div class="between">refunds posted<b>${event.receipt}</b></div>
    </div>
    ${event.action === 'posted' ? `<div class="details">${fields.map(field=>`<div class="between">${field.label}<b>${fieldID(field,event)}</b></div>`).join('')}</div>` : ''}
    ${model ? `<p>Model decision · ${escapeText(decision.model)}</p><p>${escapeText(decision.reason)}</p>` : ''}
  </div>
  ${parent ? `<div class="section"><h3>Preceding event</h3>
    <button class="jump" data-event="${event.parent-1}">${icon('back')} #${event.parent} · ${parent.title}</button></div>` : ''}
  <div class="section"><button class="outline" data-view="investigate">${icon('search')} Investigate</button></div>`
}

function evidence(posts, mask, engine, visible) {
  const { choices, differences } = engine.diagnose(posts, mask)
  const found = choices.length === 1 ? causes[choices[0]] : null
  const trigger = found && visible.findIndex(e => e.action === found.event)
  const rows = fields.map((f,i) => {
    const revealed = mask & (1 << i)
    const pair = posts.map(e => fieldID(f,e)).join(differences & (1<<i) ? ' ≠ ' : ' = ')
    return `<div class="evidence"><span>${f.label}</span>
      <button data-field="${i}" aria-pressed="${!!revealed}" aria-label="${revealed ? 'Hide' : 'Compare'} ${f.label}" class="${revealed ? 'compared' : 'tiny'}">
        ${revealed ? pair + icon('cross',13) : 'Compare' + icon('plus',13)}
      </button></div>`
  }).join('')
  const list = causes.map((_,i) => {
    const ruledOut = !choices.includes(i)
    const symbol = ruledOut ? icon('cross',14) : found ? icon('check',15) : '<i class="circle"></i>'
    return `<button class="hypothesis ${ruledOut?'excluded':found?'proven':''}" data-hypothesis="${i+1}">
      ${symbol}${faults[i+1]}<span class="spacer"></span>${icon('right',13)}
    </button>`
  }).join('')
  return `<div class="section">
    <h2>Evidence</h2>
    <p>Compare identifiers on both refunds to rule out possible causes.</p>
    <div>${rows}</div>
  </div>
  <div class="section">
    <div class="between"><h2>${found ? 'Cause identified' : 'Possible causes'}</h2>
      <span class="muted">${choices.length} of 3</span>
    </div>
    ${list}
    ${found ? `<p>${found.why}</p><button class="jump" data-event="${trigger}">${icon('history',14)} Rewind to ${time(visible[trigger].at)}</button>` : ''}
    <button data-fork class="action ${found?'primary':'outline'}">${icon('shield')} Test a safeguard</button>
  </div>`
}

export function investigation(run, visible, engine, parent) {
  const last = visible.at(-1)
  const posts = visible.filter(e => e.action === 'posted')
  const failed = posts.length > 1
  const done = last.wait_ms === 0
  const amount = money(run.amount)
  const headline = failed ? 'Duplicate refund' : done ? 'Ledger balanced' : 'Tracking refunds'
  const copy = failed ? `Two refunds of ${amount} were posted against a single approval.`
    : done ? 'A single refund matches the approved amount.' : last.detail
  let comparison = ''
  if (run.parent) {
    const was = parent && !parent.events.at(-1).wait_ms && money(parent.events.at(-1).receipt * parent.amount)
    comparison = `<div class="compare">
      <strong>Fork of ${runName(run.parent)}</strong> · ${guards[run.guard]}
      ${was && done ? `<div>Posted total &nbsp; ${was} → ${money(run.amount * posts.length)}</div>` : ''}
      ${parent ? `<button data-open="${parent.id}" class="jump">View original ${icon('arrow',14)}</button>` : ''}
    </div>`
  }
  const state = failed ? 'bad' : done ? 'ok' : ''
  const summary = `<div class="section">
    <h2 class="finding ${state}">${icon(failed?'alert':done?'check':'pulse',19)}${headline}</h2>
    <p>${copy}</p>
    <div class="amounts">
      <div><span>Approved</span><strong>${visible.length > 1 ? amount : '—'}</strong></div>
      <div><span>Refunded</span><strong class="${state}">${money(run.amount*posts.length)}</strong></div>
    </div>
  </div>`
  if (failed) return comparison + summary + evidence(posts,run.mask,engine,visible)
  const prevented = visible.find(e=>e.action==='blocked' || e.action==='confirmed')
  const current = `<div class="section">
    <h2>${prevented ? prevented.title : done ? 'Audit complete' : 'Current event'}</h2>
    <p>${prevented ? prevented.detail : done ? 'No duplicate entries were recorded.' : 'The comparison opens when two refunds have been recorded.'}</p>
    <button class="jump" data-event="${prevented ? visible.indexOf(prevented) : visible.length-1}">Inspect event ${icon('arrow',14)}</button>
  </div>`
  const decision = run.decision && visible.some(e=>e.action==='confirmed' || e.call>1)
    ? `<div class="section"><h2>Coordinator decision</h2><p>${escapeText(run.decision.model)} · ${run.decision.reconcile?'Reconcile':'Retry'}</p><p>${escapeText(run.decision.reason)}</p></div>` : ''
  return comparison + summary + current + decision
}
