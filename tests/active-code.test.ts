import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { activeCodeSeqs } from '../src/active-code.ts'

interface CallSpec {
  id: string
  name: string
  args: unknown
}

function callEvent(seq: number, calls: CallSpec[]): SessionEvent {
  return {
    type: 'assistant/message',
    seq,
    data: {
      message: {
        content: [
          { type: 'text', text: 'working' },
          ...calls.map((call) => ({
            type: 'tool-call',
            id: call.id,
            name: call.name,
            arguments: call.args,
          })),
        ],
      },
    },
  } as unknown as SessionEvent
}

function resultEvent(seq: number, callId: string, variant: 'nested' | 'message' | 'source' = 'nested'): SessionEvent {
  const message = variant === 'message'
    ? {
        toolCallId: callId,
        content: [{ type: 'tool-result', content: [{ type: 'text', text: 'ok' }] }],
        source: { kind: 'tool' },
      }
    : variant === 'source'
      ? {
          content: [{ type: 'tool-result', content: [{ type: 'text', text: 'ok' }] }],
          source: { kind: 'tool', callId },
        }
      : {
          content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: 'ok' }] }],
          source: { kind: 'tool', callId },
        }
  return { type: 'tool/result', seq, data: { message } } as unknown as SessionEvent
}

function filler(seq: number): SessionEvent {
  return {
    type: 'assistant/message',
    seq,
    data: { message: { content: [{ type: 'text', text: 'not a code tool' }] } },
  } as unknown as SessionEvent
}

test('recent edit/write protects reads of the same file and its tool results', () => {
  const events = [
    callEvent(10, [{ id: 'r-a', name: 'read', args: { file_path: 'src/a.ts' } }]),
    resultEvent(11, 'r-a'),
    callEvent(20, [{ id: 'e-a', name: 'edit', args: { file_path: 'src/a.ts', old: 'x', new: 'y' } }]),
    resultEvent(21, 'e-a'),
    callEvent(30, [{ id: 'r-b', name: 'read', args: { file_path: 'src/b.ts' } }]),
    resultEvent(31, 'r-b'),
    callEvent(40, [{ id: 'w-c', name: 'write', args: { path: 'src/c.ts', content: 'x' } }]),
    resultEvent(41, 'w-c'),
  ]
  assert.deepEqual([...activeCodeSeqs(events)].sort((a, b) => a - b), [10, 11, 20, 21, 40, 41])
})

test('apply_patch raw text and object payloads protect every touched file', () => {
  const rawPatch = [
    '*** Begin Patch',
    '*** Update File: src/old.ts',
    '@@',
    '-a',
    '+b',
    '*** Move to: src/moved.ts',
    '*** Add File: src/new.ts',
    '+export const x = 1',
    '*** Delete File: src/dead.ts',
    '*** End Patch',
  ].join('\n')
  const events = [
    callEvent(1, [{ id: 'r-old', name: 'read', args: { file_path: './src/old.ts' } }]),
    resultEvent(2, 'r-old'),
    callEvent(3, [{ id: 'r-new', name: 'read', args: { filePath: 'src/new.ts' } }]),
    resultEvent(4, 'r-new'),
    callEvent(5, [{ id: 'p1', name: 'apply_patch', args: rawPatch }]),
    resultEvent(6, 'p1'),
    callEvent(7, [{ id: 'r-other', name: 'read', args: { file_path: 'src/other.ts' } }]),
    resultEvent(8, 'r-other'),
    callEvent(9, [{ id: 'r-moved', name: 'read', args: { file_path: 'src/moved.ts' } }]),
    resultEvent(10, 'r-moved'),
    callEvent(11, [{ id: 'r-dead', name: 'read', args: { file_path: 'src/dead.ts' } }]),
    resultEvent(12, 'r-dead'),
    callEvent(13, [{
      id: 'p2',
      name: 'apply_patch',
      args: JSON.stringify({ input: '*** Begin Patch\n*** Add File: src/added.ts\n+ok\n*** End Patch' }),
    }]),
    resultEvent(14, 'p2'),
    callEvent(15, [{ id: 'r-added', name: 'read', args: { file_path: 'src/added.ts' } }]),
    resultEvent(16, 'r-added'),
  ]
  assert.deepEqual(
    [...activeCodeSeqs(events)].sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16],
  )
})

test('a repeatedly read file protects its reads, normalizes paths, and links result shapes', () => {
  const events = [
    callEvent(1, [{ id: 'r1', name: 'read', args: { file_path: './src/a.ts' } }]),
    resultEvent(2, 'r1', 'message'),
    callEvent(3, [{ id: 'r2', name: 'read', args: '{"filePath":"./src/a.ts","offset":10}' }]),
    resultEvent(4, 'r2', 'source'),
    callEvent(5, [{ id: 'r3', name: 'read', args: { path: 'src/b.ts' } }]),
    resultEvent(6, 'r3'),
    callEvent(7, [{ id: 'x', name: 'read_file', args: { filename: 'src/c.ts' } }]),
    resultEvent(8, 'x'),
  ]
  assert.deepEqual([...activeCodeSeqs(events)].sort((a, b) => a - b), [1, 2, 3, 4])
})

test('edit protection stays inside the finite tail and expires automatically', () => {
  const base = [
    callEvent(1, [{ id: 'r-a', name: 'read', args: { file_path: 'src/a.ts' } }]),
    resultEvent(2, 'r-a'),
    callEvent(3, [{ id: 'e-a', name: 'edit', args: { file_path: 'src/a.ts' } }]),
    resultEvent(4, 'e-a'),
    callEvent(5, [{ id: 'r-b', name: 'read', args: { file_path: 'src/b.ts' } }]),
    resultEvent(6, 'r-b'),
  ]
  const recent = [...base, ...Array.from({ length: 100 }, (_, i) => filler(1000 + i))]
  assert.deepEqual([...activeCodeSeqs(recent)].sort((a, b) => a - b), [1, 2, 3, 4])

  const expired = [...base, ...Array.from({ length: 120 }, (_, i) => filler(2000 + i))]
  assert.deepEqual([...activeCodeSeqs(expired)], [])
})

test('ignores non-code tools and does not protect files with only one read', () => {
  const events = [
    callEvent(1, [{ id: 'r', name: 'read', args: { file_path: 'src/a.ts' } }]),
    resultEvent(2, 'r'),
    callEvent(3, [{ id: 'g', name: 'grep', args: { path: 'src/a.ts', pattern: 'x' } }]),
    resultEvent(4, 'g'),
    callEvent(5, [{ id: 'sh', name: 'bash', args: { command: 'cat src/a.ts' } }]),
    resultEvent(6, 'sh'),
    callEvent(7, [{ id: 'r2', name: 'read', args: { file_path: 'src/other.ts' } }]),
    resultEvent(8, 'r2'),
  ]
  assert.deepEqual([...activeCodeSeqs(events)], [])
  assert.deepEqual([...activeCodeSeqs([])], [])
})

test('multi-tool assistant events and non-contiguous surface seqs use event seqs', () => {
  const events = [
    callEvent(100, [{ id: 'r1', name: 'read', args: { target_file: 'src/a.ts' } }]),
    resultEvent(101, 'r1'),
    callEvent(200, [
      { id: 'g', name: 'grep', args: { path: 'src/a.ts' } },
      { id: 'e', name: 'edit', args: { file_path: 'src/a.ts' } },
    ]),
    resultEvent(201, 'g'),
    resultEvent(202, 'e'),
  ]
  assert.deepEqual([...activeCodeSeqs(events)].sort((a, b) => a - b), [100, 101, 200, 202])
})
