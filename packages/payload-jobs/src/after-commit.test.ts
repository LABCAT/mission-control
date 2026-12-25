import type { PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { afterCommit } from './after-commit'

/** A request over a fake adapter whose commit and rollback record when they happen. */
const transactional = (id: null | number | string = 'tx-1') => {
  const events: string[] = []
  const db = {
    commitTransaction: vi.fn(async (_id?: unknown) => {
      events.push('commit')
    }),
    rollbackTransaction: vi.fn(async (_id?: unknown) => {
      events.push('rollback')
    }),
  }
  const req = { payload: { db }, transactionID: id ?? undefined } as unknown as PayloadRequest

  return { db, events, req }
}

describe('afterCommit @S-240', () => {
  it('runs the task at once when the write has no transaction', async () => {
    const { events, req } = transactional(null)

    await afterCommit(req, async () => {
      events.push('task')
    })

    expect(events).toEqual(['task'])
  })

  it('holds the task until the transaction has committed', async () => {
    const { db, events, req } = transactional()

    await afterCommit(req, async () => {
      events.push('task')
    })
    expect(events).toEqual([])

    await db.commitTransaction('tx-1')

    expect(events).toEqual(['commit', 'task'])
  })

  it('drops the task when the transaction rolls back, so a write that never happened bumps nothing', async () => {
    const { db, events, req } = transactional()

    await afterCommit(req, async () => {
      events.push('task')
    })
    await db.rollbackTransaction('tx-1')
    await db.commitTransaction('tx-1')

    expect(events).toEqual(['rollback', 'commit'])
  })

  it('runs every task of one transaction after one commit, and none of another', async () => {
    const { db, events, req } = transactional('tx-1')
    const other = { ...req, transactionID: 'tx-2' } as unknown as PayloadRequest

    await afterCommit(req, async () => {
      events.push('a')
    })
    await afterCommit(req, async () => {
      events.push('b')
    })
    await afterCommit(other, async () => {
      events.push('other')
    })
    await db.commitTransaction('tx-1')

    expect(events).toEqual(['commit', 'a', 'b'])
  })

  it('waits for a transaction id that is still being created', async () => {
    const { db, events, req } = transactional(Promise.resolve('tx-1') as never)

    await afterCommit(req, async () => {
      events.push('task')
    })
    await db.commitTransaction(Promise.resolve('tx-1'))

    expect(events).toEqual(['commit', 'task'])
  })
})
