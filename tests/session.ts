/**
 * DSH 0.4 synchronous Session factory for unit tests.
 *
 * 0.4 removed the `Session.create(id)` static factory: `Session` is now the
 * interface in `dsh-session`, the class lives in `dsh-session-store`, and its
 * public creation path (`ctx.sessionData.create` / MemorySessionDataService)
 * is async. The old detached test sessions were synchronous, so build the
 * same writable ArraySessionData log via the public `checkSessionLog` and hand
 * it to `Session.fromData` — equivalent to the old `Session.create`.
 */
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import SessionStore, { Session as SessionClass } from '@deepseek-ai/dsh-session-store'

const ctx = new Context()
await ctx.plugin(MemorySessionDataService)
// SessionStore registers the core state definitions (requestContext, …) on
// sessionData; without it Session.requestContext() returns undefined.
await ctx.plugin(SessionStore, {})
const provider = ctx.get('sessionData')
if (provider === undefined) throw new Error('dsh-proactive-compaction tests: MemorySessionDataService did not mount')

export const Session = {
  create(id: string): SessionClass {
    const header = buildSessionHeader(id)
    const log = checkSessionLog(header.id, header, [], 0, 'snapshot')
    return SessionClass.fromData(new ArraySessionData(log, provider), { mode: 'create' })
  },
  fromData: SessionClass.fromData.bind(SessionClass),
}

export type Session = SessionClass
