import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { loadEngine, restore, describe, agents } from '../web/trace.js'
import { decide } from '../server.mjs'

const engine = await loadEngine(await readFile(new URL('../web/alibi.wasm', import.meta.url)))
const config = { version:1, created:1700000000000, amount:4000, fault:2, guard:0, decision:null }

test('all fault and safeguard combinations terminate with the expected ledger', () => {
  const expected = [[1,1,1,1], [2,1,2,1], [2,1,1,2], [2,1,1,1]]
  for (const [fault, outcomes] of expected.entries()) {
    for (const [guard, credits] of outcomes.entries()) {
      const events = engine.execute({fault, guard})
      const last = events.at(-1)
      assert.equal(last.receipt, credits)
      assert.equal(last.action, credits === 1 ? 'balanced' : 'duplicate')
      assert.ok(last.at < 16000)
      events.forEach((event,i) => {
        assert.equal(event.parent,i)
        assert.ok(agents[event.actor])
        assert.ok(describe(event,4000).title)
        if (i) assert.equal(event.at,events[i-1].at+events[i-1].wait_ms)
      })
    }
  }
})

test('every subset of evidence keeps exactly the consistent histories', () => {
  const signatures = [7,6,4]
  for (const fault of [1,2,3]) {
    const posts = engine.execute({fault,guard:0}).filter(e=>e.action==='posted')
    for (let mask=0;mask<8;mask++) {
      const expected = signatures.flatMap((s,i) => (s&mask)===(signatures[fault-1]&mask) ? [i] : [])
      assert.deepEqual(engine.diagnose(posts,mask).choices,expected)
    }
  }
})

test('interleaving a fork leaves the original cursor intact', () => {
  const events = engine.execute(config)
  const beforePost = events.at(-4)
  assert.equal(engine.advance({...config,guard:1},beforePost).action,'blocked')
  assert.deepEqual(engine.advance(config,beforePost),events.at(-3))
})

test('exports replay from valid prefixes and reject inconsistent records', () => {
  const events = engine.execute(config)
  for (let i=1;i<=events.length;i++) {
    const saved = {...config, events:events.slice(0,i)}
    assert.deepEqual(restore(saved,engine),saved)
  }
  assert.throws(()=>restore({...config,events:[]},engine))
  assert.throws(()=>restore({...config,events,amount:-1},engine))
  events[3].job = 2
  assert.throws(()=>restore({...config,events},engine),/does not match/)
})

test('the provider bridge accepts only explicit decisions and never retries on errors', async () => {
  const respond = text => async () => Response.json({content:[{type:'text',text}]})
  for (const action of ['RETRY','RECONCILE']) {
    const decision = await decide('test',respond(action+'\nTest reason.'))
    const events = engine.execute({...config, fault:1, decision})
    assert.equal(events.at(-1).receipt,action==='RETRY'?2:1)
  }
  await assert.rejects(decide('test',respond('Unsure')), /No valid decision/)
  await assert.rejects(decide('test',async()=>new Response(null,{status:429})), /429/)
})
