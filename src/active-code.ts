/**
 * Protect the code the model is actively working on from ordinary
 * compaction nudge ranges.
 *
 * Only a finite tail of the visible surface is inspected: a recently edited
 * file, or a file read repeatedly in that tail, stays relevant for as long
 * as its calls remain in the window. Reads age out with the window; nothing
 * here protects every read forever.
 */

import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { toolCallIdOfResultEvent, toolCallsOf } from './messages.ts'

/** Number of trailing visible events considered "recent". */
const ACTIVE_TAIL_EVENTS = 120

type CodeToolKind = 'read' | 'edit' | 'write'

interface CodeCall {
  seq: number
  id: string | null
  kind: CodeToolKind
  files: string[]
}

const FILE_KEYS = ['file_path', 'filePath', 'target_file', 'filename', 'path', 'file']
const PATCH_FIELD_KEYS = ['patch', 'input', 'diff', 'text', 'content']

/**
 * Turn a tool path into a stable key: unify separators, drop leading `./`,
 * and strip the quoting some patch producers add around paths.
 */
function normalizePath(raw: string): string | null {
  let path = raw.trim()
  if (path.length >= 2) {
    const first = path[0]
    const last = path[path.length - 1]
    if ((first === '"' || first === "'" || first === '`') && last === first) {
      path = path.slice(1, -1).trim()
    }
  }
  path = path.replace(/\\/g, '/').replace(/\/+/g, '/')
  while (path.startsWith('./')) path = path.slice(2)
  if (path.length === 0 || path === '.') return null
  return path
}

function addFile(files: string[], raw: unknown): void {
  if (typeof raw !== 'string') return
  const normalized = normalizePath(raw)
  if (normalized !== null && !files.includes(normalized)) files.push(normalized)
}

/** Paths named by apply_patch headers (`*** Update/Add/Delete/Move ...`). */
function patchPaths(text: string): string[] {
  if (!text.includes('***')) return []
  const files: string[] = []
  const pattern = /^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):[ \t]*(.+?)[ \t]*$/gm
  for (const match of text.matchAll(pattern)) addFile(files, match[1])
  return files
}

function parseArguments(args: unknown): unknown {
  if (typeof args !== 'string') return args
  const trimmed = args.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return args
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return args
  }
}

/** Collect patch leaks from nested values without treating arbitrary strings as paths. */
function nestedPatchPaths(value: unknown, files: string[], depth = 0): void {
  if (depth > 4) return
  if (typeof value === 'string') {
    if (value.includes('***')) for (const path of patchPaths(value)) addFile(files, path)
    return
  }
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) nestedPatchPaths(item, files, depth + 1)
    return
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (PATCH_FIELD_KEYS.includes(key)) nestedPatchPaths(child, files, depth + 1)
  }
}

function filesOfCall(kind: CodeToolKind, args: unknown): string[] {
  const files: string[] = []
  const parsed = parseArguments(args)

  if (kind === 'edit') {
    if (typeof parsed === 'string') {
      for (const path of patchPaths(parsed)) addFile(files, path)
    } else if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      nestedPatchPaths(parsed, files)
    }
  }

  if (files.length === 0 && parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>
    for (const key of FILE_KEYS) {
      const value = record[key]
      if (typeof value === 'string') {
        addFile(files, value)
        if (files.length > 0) break
      }
    }
  }
  return files
}

function kindOfTool(name: string): CodeToolKind | null {
  switch (name) {
    case 'read':
    case 'read_file':
      return 'read'
    case 'edit':
    case 'apply_patch':
      return 'edit'
    case 'write':
      return 'write'
    default:
      return null
  }
}

function collectCodeCalls(events: readonly SessionEvent[]): CodeCall[] {
  const calls: CodeCall[] = []
  for (const event of events) {
    if (event.type !== 'assistant/message') continue
    const content = (event.data as { message?: { content?: unknown } }).message?.content
    for (const call of toolCallsOf(content)) {
      const name = typeof call.name === 'string' ? call.name : ''
      const kind = kindOfTool(name)
      if (kind === null) continue
      const files = filesOfCall(kind, call.arguments)
      if (files.length === 0) continue
      calls.push({
        seq: event.seq,
        id: typeof call.id === 'string' ? call.id : null,
        kind,
        files,
      })
    }
  }
  return calls
}

/**
 * Surface seqs of read/edit/write/apply_patch calls (and their results) that
 * concern an actively worked-on file within the finite tail window.
 *
 * Input must be the visible events in surface order; output is keyed by the
 * events' own `seq` values (surface seqs are not necessarily contiguous).
 */
export function activeCodeSeqs(events: readonly SessionEvent[]): Set<number> {
  const protectedSeqs = new Set<number>()
  if (events.length === 0) return protectedSeqs

  const tail = events.slice(-ACTIVE_TAIL_EVENTS)
  const calls = collectCodeCalls(tail)

  const edited = new Set<string>()
  const readCounts = new Map<string, number>()
  for (const call of calls) {
    for (const file of call.files) {
      if (call.kind === 'edit' || call.kind === 'write') edited.add(file)
      else readCounts.set(file, (readCounts.get(file) ?? 0) + 1)
    }
  }

  const active = new Set(edited)
  for (const [file, count] of readCounts) {
    if (count >= 2) active.add(file)
  }
  if (active.size === 0) return protectedSeqs

  const activeCallIds = new Set<string>()
  for (const call of calls) {
    if (!call.files.some((file) => active.has(file))) continue
    protectedSeqs.add(call.seq)
    if (call.id !== null) activeCallIds.add(call.id)
  }

  if (activeCallIds.size === 0) return protectedSeqs
  for (const event of tail) {
    if (event.type !== 'tool/result') continue
    const id = toolCallIdOfResultEvent(event)
    if (id !== null && activeCallIds.has(id)) protectedSeqs.add(event.seq)
  }
  return protectedSeqs
}
