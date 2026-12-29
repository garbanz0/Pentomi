import assert from 'node:assert/strict'
import test from 'node:test'
import { startTurn, STEP } from '../../packages/vite-plugin/src/client/turn.ts'

const cx = 350
const cy = 250
const radius = 120

function point(steps: number, r = radius): [number, number] {
  return [cx + r * Math.cos(steps * STEP), cy + r * Math.sin(steps * STEP)]
}

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `Expected ${expected}, got ${actual}`)
}

test('clockwise turns advance continuously across the angle seam in either direction', () => {
  const move = startTurn(cx, cy, radius, ...point(8.6), 2, 20)
  const forward = move(...point(9.3))
  near(forward.position, 2.7)
  assert.equal(forward.index, 3)
  const back = move(...point(7.6))
  near(back.position, 1)
  assert.equal(back.index, 1)
})

test('a steady turn can scrub multiple laps and skip several versions per sample', () => {
  const move = startTurn(cx, cy, radius, ...point(0), 0, 50)
  for (let i = 4; i <= 40; i += 4) {
    const { position, index } = move(...point(i))
    near(position, i)
    assert.equal(index, i)
  }
})

test('a small wobble around halfway leaves the preview stable until the dial snaps', () => {
  const move = startTurn(cx, cy, radius, ...point(0), 0, 1)
  for (const [steps, expected] of [[.49, 0], [.54, 0], [.61, 1], [.47, 1], [.39, 0]]) {
    const { position, index } = move(...point(steps))
    near(position, steps)
    assert.equal(index, expected)
  }
})

test('both stops discard excess travel and a one-version dial stays still', () => {
  const move = startTurn(cx, cy, radius, ...point(0), 1, 2)
  assert.deepEqual(move(...point(5)), { index: 2, position: 2 })
  near(move(...point(4.8)).position, 1.8)
  assert.deepEqual(move(...point(1)), { index: 0, position: 0 })
  near(move(...point(1.2)).position, .2)
  const single = startTurn(cx, cy, radius, ...point(0), 0, 0)
  assert.deepEqual(single(...point(3)), { index: 0, position: 0 })
})

test('pauses and paths through the centre reanchor without jumping versions', () => {
  const move = startTurn(cx, cy, radius, ...point(0), 5, 15)
  for (const sample of [point(0), point(3, 10), point(2, 0), point(9), point(0), point(8.9)]) {
    assert.deepEqual(move(...sample), { index: 5, position: 5 })
  }
  near(move(...point(9.9)).position, 6)
})
