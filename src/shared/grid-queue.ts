import { selectLayout, getCellNames } from './grid-layouts'

const MAX_GRID_SESSIONS = 10

export interface GridQueueState {
  queue: string[]
}

export function pushToGrid(
  queue: string[],
  sessionId: string
): { queue: string[]; bumped: string | null } {
  if (queue.includes(sessionId)) return { queue, bumped: null }
  const updated = [sessionId, ...queue]
  if (updated.length > MAX_GRID_SESSIONS) {
    const bumped = updated.pop()!
    return { queue: updated, bumped }
  }
  return { queue: updated, bumped: null }
}

export function removeFromGrid(queue: string[], sessionId: string): string[] {
  return queue.filter((id) => id !== sessionId)
}

export function assignCells(queue: string[]): Map<string, string> {
  const count = selectLayout(queue.length)
  const cellNames = getCellNames(count)
  const assignments = new Map<string, string>()
  for (let i = 0; i < queue.length && i < cellNames.length; i++) {
    assignments.set(cellNames[i], queue[i])
  }
  return assignments
}
