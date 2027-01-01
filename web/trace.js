export const agents = {
  control: { name: 'Coordinator', icon: 'network' },
  alpha: { name: 'Worker A', icon: 'cpu' },
  beta: { name: 'Worker B', icon: 'cpu' },
  ledger: { name: 'Ledger', icon: 'database' }
}

export const faults = ['No fault', 'Caller retry', 'Queue redelivery', 'Worker retry']
export const guards = ['No safeguard', 'One post per approval', 'One post per call', 'Check status before retry']
export const causes = [
  { event: 'call_timeout', why: 'A timeout led the coordinator to issue a second call for the same approval.' },
  { event: 'lease_expired', why: 'The queue lost the acknowledgement. Another worker received the same call after its lease expired.' },
  { event: 'commit_timeout', why: 'A worker lost the commit confirmation and submitted the same job twice.' }
]
export const fields = [
  { key: 'call', label: 'Call ID', prefix: 'C' },
  { key: 'job', label: 'Job ID', prefix: 'J' },
  { key: 'receipt', label: 'Receipt ID', prefix: 'R' }
]

export const pad = n => String(n).padStart(2, '0')
export const money = n => '$' + (n / 100).toFixed(2)
export const time = ms => '00:' + pad(Math.floor(ms / 1000)) + '.' + pad(Math.floor(ms / 10) % 100)
export const runName = n => 'RUN-' + String(n).padStart(4, '0')
export const fieldID = (field, event) => field.prefix + '-' + pad(event[field.key])

export async function loadEngine(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes)
  const core = instance.exports
  core.__wasm_call_ctors?.()
  const capacity = 512
  const ptr = core.blood_alloc(capacity * 2, 16)
  if (!ptr) throw new Error('Could not allocate the Blood trace buffer.')
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  function advance({ fault, guard, decision }, previous) {
    const input = new Uint8Array(core.memory.buffer, ptr, capacity)
    const length = previous ? encoder.encodeInto(JSON.stringify(previous),input).written : 0
    const size = core.advance(fault, guard, Number(decision?.reconcile ?? false),
      ptr, length, ptr+capacity, capacity)
    if (!size) throw new Error('The engine rejected this transition.')
    return JSON.parse(decoder.decode(new Uint8Array(core.memory.buffer, ptr+capacity, size)))
  }
  function execute(config) {
    const events = []
    do { events.push(advance(config,events.at(-1))) } while (events.at(-1).wait_ms)
    return events
  }
  // The evidence panel only gets two posted records. It cannot see the scenario.
  function diagnose(posts, mask) {
    if (posts.length !== 2) throw new Error('Two records required.')
    const differences = fields.reduce((bits, { key }, i) =>
      posts[0][key] === posts[1][key] ? bits : bits | (1 << i), 0)
    const remaining = core.explain(mask, differences)
    const choices = causes.flatMap((_, i) => remaining & (1 << i) ? [i] : [])
    return { differences, choices }
  }
  return { execute, advance, diagnose }
}

export function describe(event, amount) {
  const { action, call, job, receipt } = event
  const value = money(amount)
  const labels = {
    received: ['Request received', `A refund request for ${value} entered the workflow.`],
    approved: ['Refund approved', `The coordinator authorized one refund of ${value}.`],
    dispatched: ['Call dispatched', `Call C-${pad(call)} was placed on the work queue.`],
    claimed: ['Job accepted', `The worker claimed J-${pad(job)} for call C-${pad(call)}.`],
    submitted: ['Refund submitted', `Job J-${pad(job)} requested a ${value} ledger entry.`],
    posted: ['Refund posted', `The ledger credited ${value} under receipt R-${pad(receipt)}.`],
    lease_expired: ['Lease expired', 'The queue did not receive the worker acknowledgement. The original call is available for delivery again.'],
    commit_timeout: ['Commit timed out', 'The worker did not receive confirmation that the ledger had committed the refund.'],
    resubmitted: ['Job resubmitted', `The worker retried the ledger write for J-${pad(job)} without checking its status.`],
    call_timeout: ['Call timed out', 'The coordinator did not receive a result. The payment may already have settled.'],
    confirmed: ['Status confirmed', 'A lookup found the existing receipt. A second submission was unnecessary.'],
    blocked: ['Duplicate blocked', 'The ledger recognized the idempotency key and returned the existing receipt.'],
    audit: ['Audit started', 'The ledger compared all posted credits with the original approval.'],
    duplicate: ['Duplicate refund', `Two refunds of ${value} were posted against a single approval.`],
    balanced: ['Ledger balanced', `One approval and one refund of ${value}. The audit passed.`]
  }
  const [title, detail] = labels[action]
  return { title, detail }
}

// Rebuild imported traces locally. Neither arbitrary event data nor claimed
// diagnoses from a file can change the outcome of the evidence checks.
export function restore(record, engine) {
  const { amount, fault, guard, decision, events, created } = record
  if (record.version !== 1 || !Number.isInteger(amount) || amount < 1 || amount > 99999999 ||
      !Number.isInteger(fault) || !faults[fault] || !Number.isInteger(guard) || !guards[guard] ||
      !Number.isSafeInteger(created) || !Number.isFinite(new Date(created).getTime())) {
    throw new Error('Invalid ALIBI run configuration.')
  }
  if (decision !== null && (fault !== 1 || typeof decision.reconcile !== 'boolean' ||
      typeof decision.reason !== 'string' || decision.reason.length > 600 ||
      typeof decision.model !== 'string' || decision.model.length > 120)) {
    throw new Error('Invalid model decision.')
  }
  if (!Array.isArray(events) || !events.length || events.length > 14) throw new Error('Invalid trace length.')
  const expected = []
  for (const _ of events) expected.push(engine.advance(record,expected.at(-1)))
  if (JSON.stringify(expected) !== JSON.stringify(events)) throw new Error('Trace does not match the Blood replay.')
  return { version: 1, amount, fault, guard, created, decision, events: expected }
}
