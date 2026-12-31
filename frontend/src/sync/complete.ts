/**
 * Completing a reminder (data model, "Regeln" and "Abhaken einer wiederholten Erinnerung"). The same steps run in the
 * web for the picture before the server answers, and in the fake server for tests.
 */
import { step } from './repeat'
import { afterCompletion } from './rotation'
import { followingTime, timeOccurrence } from './times'
import type { Clock, CompleteOp, Data } from './types'
import { uuid5 } from './uuid'

export interface Stored {
  data: Data
  clock: Clock
}

export interface CompleteWorld {
  reminder(id: string): Stored | undefined
  /** Reminders whose `parent_id` is `id`. */
  children(id: string): Stored[]
  /** Writes a reminder (new or changed). */
  save(id: string, record: Stored): void
}

export interface CompleteOutcome {
  code: 'ok' | 'already_done' | 'due_changed'
  copy_id: string | null
  next_due: { due_date: string; due_time: string | null } | null
  /** Ids written. */
  touched: string[]
}

/** The id of the done copy of a repeated reminder's occurrence. */
export function copyId(id: string, occurrence: string): string {
  return uuid5(id, occurrence)
}

/** The ids a done copy of this `complete` may have: of the date, or of one of its times. */
export function copyIds(op: Pick<CompleteOp, 'id' | 'occurrence' | 'time'>): string[] {
  if (!op.occurrence) return []
  return [copyId(op.id, op.occurrence), ...(op.time ? [copyId(op.id, timeOccurrence(op.occurrence, op.time))] : [])]
}

export function applyComplete(world: CompleteWorld, id: string, occurrence: string | null, at: string, on: string, by: number | null, day: Pick<CompleteOp, 'time' | 'now'> = {}): CompleteOutcome {
  const original = world.reminder(id)
  if (!original) throw new Error('no such reminder')
  const time = Date.parse(at)
  const data = original.data
  const due = (data.due_date as string | null) ?? null
  const repeat = due ? ((data.repeat as string | null) ?? null) : null
  const touched: string[] = []

  const finish = (target: Stored, targetId: string) => {
    target.data.completed_at = at
    target.data.completed_by = by
    target.clock.completion = time
    world.save(targetId, target)
    touched.push(targetId)
  }
  const finishWithChildren = () => {
    finish(original, id)
    for (const child of world.children(id)) if (!child.data.completed_at) finish(child, child.data.id as string)
  }

  /** Its subtasks open again as the original moves on. */
  const reopenChildren = () => {
    for (const child of world.children(id)) {
      if (!child.data.completed_at) continue
      child.data.completed_at = null
      child.data.completed_by = null
      child.clock.completion = time
      world.save(child.data.id as string, child)
      touched.push(child.data.id as string)
    }
  }
  /** The done copy: everything of the original, but without repetition, on the day it was due, done now. */
  const keepCopy = (copy: string, dueDate: string) => {
    const copyData: Data = { ...structuredClone(data), id: copy, repeat: null, repeat_from: 'due', times: [], due_date: dueDate, completed_at: at, completed_by: by, parent_id: null }
    const copyClock: Clock = {}
    for (const key of Object.keys(original.clock)) copyClock[key] = time
    world.save(copy, { data: copyData, clock: copyClock })
    touched.push(copy)
  }

  // Several times in one day: first through them, each done one stays behind as a copy.
  const times = (data.times as string[] | undefined) ?? []
  const stands = (data.due_time as string | null) ?? null
  if (due && stands && times.length && !data.completed_at) {
    if (day.time && occurrence === due && day.time !== stands) return { code: world.reminder(copyId(id, timeOccurrence(due, day.time))) ? 'already_done' : 'due_changed', copy_id: null, next_due: null, touched }
    const next = followingTime({ times, due_date: due, due_time: stands }, on, day.now ?? null)
    if (next && (occurrence === null || occurrence === due)) {
      const copy = copyId(id, timeOccurrence(due, stands))
      if (!world.reminder(copy)) keepCopy(copy, due)
      data.due_time = next
      original.clock.due = time
      world.save(id, original)
      touched.push(id)
      reopenChildren()
      return { code: 'ok', copy_id: copy, next_due: { due_date: due, due_time: next }, touched }
    }
  }

  if (!repeat) {
    if (data.completed_at) return { code: 'already_done', copy_id: null, next_due: null, touched }
    finishWithChildren()
    return { code: 'ok', copy_id: null, next_due: null, touched }
  }

  if (data.completed_at) return { code: 'already_done', copy_id: null, next_due: null, touched }
  const copy = occurrence ? copyId(id, occurrence) : null
  const there = !!copy && !!world.reminder(copy)
  // Another device checked this occurrence off and the original moved on: done already.
  if (there && occurrence !== due) return { code: 'already_done', copy_id: null, next_due: null, touched }
  if (occurrence !== due) return { code: 'due_changed', copy_id: null, next_due: null, touched }
  const outcome = step(repeat, (data.repeat_from as 'due' | 'completion') ?? 'due', due!, on)
  if (outcome.ended) {
    finishWithChildren()
    return { code: 'ok', copy_id: null, next_due: null, touched }
  }

  // Is the copy there already while the original stands on its occurrence again (set back by hand), only the original moves on.
  if (!there) keepCopy(copy!, occurrence!)

  // The original moves on; its subtasks open again. Taking turns, the next one is in charge of it; a copy there
  // already moved the turn on when it was made.
  data.due_date = outcome.due
  if (times.length) data.due_time = times[0]
  data.repeat = outcome.repeat
  original.clock.due = time
  const rotation = (data.rotation as number[] | undefined) ?? []
  if (!there && rotation.length) {
    data.assignees = [afterCompletion(rotation, (data.assignees as number[]) ?? [], by)]
    original.clock.assignees = Math.max(time, (original.clock.assignees ?? 0) + 1)
  }
  world.save(id, original)
  touched.push(id)
  reopenChildren()
  return { code: 'ok', copy_id: copy, next_due: { due_date: outcome.due, due_time: (data.due_time as string | null) ?? null }, touched }
}
