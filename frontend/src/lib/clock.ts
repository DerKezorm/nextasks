/**
 * One clock for every row: a new time each half minute, from a single timer shared by all who listen, so "in 5 min"
 * moves on and the day turns past midnight without a timer per row.
 */
import { useSyncExternalStore } from 'react'

let now = new Date()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!timer) {
    now = new Date()
    timer = setInterval(() => {
      now = new Date()
      listeners.forEach((l) => l())
    }, 30_000)
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size && timer) {
      clearInterval(timer)
      timer = undefined
    }
  }
}

export function useClock(): Date {
  return useSyncExternalStore(subscribe, () => now)
}
