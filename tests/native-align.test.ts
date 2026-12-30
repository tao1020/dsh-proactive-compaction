import assert from 'node:assert/strict'
import test from 'node:test'
import { kernelConfigFor } from '../src/config.ts'

const input = {
  modelContextLimit: 258400, nativeThreshold: 225632, alignEmergencyToNative: true,
  nudgeMinContextLimitPct: 0.73, nudgeMaxContextLimitPct: 0.7859, nudgeEmergencyThresholdPct: 0.8732,
}

test('native alignment follows the exact token boundary without moving earlier bands', () => {
  const n = kernelConfigFor(input).nudge
  assert.equal(n.minContextLimitPct, 0.73)
  assert.equal(n.maxContextLimitPct, 0.7859)
  assert.equal(n.emergencyThresholdPct, 225632 / 258400)
  assert.equal(kernelConfigFor({ ...input, alignEmergencyToNative: false }).nudge.emergencyThresholdPct, 203068 / 258400)
})

test('unknown or unreachable native line falls back; smaller windows retain ordered bands', () => {
  for (const nativeThreshold of [undefined, 300000]) {
    assert.equal(kernelConfigFor({ ...input, nativeThreshold }).nudge.emergencyThresholdPct, 0.8732)
  }
  const n = kernelConfigFor({ ...input, modelContextLimit: 96000, nativeThreshold: 63232 }).nudge
  assert.equal(n.emergencyThresholdPct, 63232 / 96000)
  assert.ok(n.minContextLimitPct < n.maxContextLimitPct && n.maxContextLimitPct < n.emergencyThresholdPct)
})
