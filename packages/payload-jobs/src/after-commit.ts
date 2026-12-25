import type { PayloadRequest } from 'payload'

/**
 * Run a task once the request's database transaction has committed (PJ-41).
 *
 * Payload 4.0.0-beta.7 has no post-commit hook: `afterChange` and `afterOperation` both run before
 * `commitTransaction`. A content-version bump made there is readable before the rows behind it
 * are, so a request in that gap can cache the old page under the new version for the full edge
 * TTL. So a task is queued against the transaction id and the adapter's own `commitTransaction`
 * is wrapped, once per adapter, to run the queue after the commit has returned. A rollback drops
 * the queue: a write that never happened must not bump anything.
 *
 * With no transaction (an adapter without them, or a write outside one) the task runs at once,
 * because the write is already durable.
 */
type Task = () => Promise<void>
type Id = number | string

type TransactionDb = {
  commitTransaction?: (id?: Id | Promise<Id>) => Promise<unknown>
  rollbackTransaction?: (id?: Id | Promise<Id>) => Promise<unknown>
}

const queues = new WeakMap<object, Map<string, Task[]>>()
const wrapped = new WeakSet<object>()

const settled = async (id: Id | Promise<Id> | undefined): Promise<Id | undefined> => {
  const value = id instanceof Promise ? await id : id
  return typeof value === 'string' || typeof value === 'number' ? value : undefined
}

const queueFor = (db: object): Map<string, Task[]> => {
  const existing = queues.get(db)
  if (existing) return existing

  const created = new Map<string, Task[]>()
  queues.set(db, created)

  return created
}

const take = (db: object, id: Id | undefined): Task[] => {
  if (id === undefined) return []
  const queue = queueFor(db)
  const tasks = queue.get(String(id)) ?? []
  queue.delete(String(id))

  return tasks
}

const wrap = (db: TransactionDb): void => {
  if (wrapped.has(db)) return
  wrapped.add(db)

  const commit = db.commitTransaction?.bind(db)
  const rollback = db.rollbackTransaction?.bind(db)

  if (commit) {
    db.commitTransaction = async (incoming) => {
      const id = await settled(incoming)
      const result = await commit(id)
      // A commit that threw never reaches here, so its queue is dropped by the rollback path.
      for (const task of take(db, id)) await task()

      return result
    }
  }
  if (rollback) {
    db.rollbackTransaction = async (incoming) => {
      const id = await settled(incoming)
      take(db, id)

      return rollback(id)
    }
  }
}

export const afterCommit = async (req: PayloadRequest, task: Task): Promise<void> => {
  const db = (req.payload as { db?: TransactionDb } | undefined)?.db
  const id = await settled(req.transactionID as Id | Promise<Id> | undefined)

  if (!db || id === undefined || typeof db.commitTransaction !== 'function') return task()

  wrap(db)
  const queue = queueFor(db)
  queue.set(String(id), [...(queue.get(String(id)) ?? []), task])
}
