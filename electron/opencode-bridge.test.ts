import assert from 'node:assert/strict'
import test from 'node:test'
import { validateProvider, validateRun } from './opencode-bridge.ts'

const provider = { baseUrl: 'https://api.example.com/v1/', apiKey: 'secret', model: 'vendor/model-1' }

test('normalizes secure provider URLs', () => {
  assert.equal(validateProvider(provider).baseUrl, 'https://api.example.com/v1')
  assert.equal(validateProvider({ ...provider, baseUrl: 'http://localhost:11434/v1' }).baseUrl, 'http://localhost:11434/v1')
})

test('rejects plaintext remote APIs and URL credentials', () => {
  assert.throws(() => validateProvider({ ...provider, baseUrl: 'http://api.example.com/v1' }))
  assert.throws(() => validateProvider({ ...provider, baseUrl: 'https://user:pass@api.example.com/v1' }))
  assert.throws(() => validateProvider({ ...provider, baseUrl: 'https://api.example.com/v1?token=leak' }))
})

test('rejects model identifiers that could be interpreted as CLI options', () => {
  assert.throws(() => validateProvider({ ...provider, model: '--help' }))
  assert.throws(() => validateProvider({ ...provider, model: 'model name' }))
})

test('bounds agent modes and worker counts', () => {
  const valid = { prompt: 'review the project', mode: 'fast', provider, maxSubagents: 10, reasoning: 'High', directory: '/tmp/project' }
  assert.equal(validateRun(valid).maxSubagents, 10)
  assert.throws(() => validateRun({ ...valid, maxSubagents: 11 }))
  assert.throws(() => validateRun({ ...valid, mode: 'shell' }))
  assert.throws(() => validateRun({ ...valid, unexpected: true }))
})
