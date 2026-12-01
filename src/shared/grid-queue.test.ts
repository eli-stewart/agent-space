import { describe, it, expect } from 'vitest'
import { pushToGrid, removeFromGrid, assignCells } from './grid-queue'
import { getCellNames } from './grid-layouts'

describe('pushToGrid', () => {
  it('adds first session to empty queue', () => {
    const result = pushToGrid([], 's1')
    expect(result.queue).toEqual(['s1'])
    expect(result.bumped).toBeNull()
  })

  it('newest session goes to front (index 0)', () => {
    const result = pushToGrid(['s1'], 's2')
    expect(result.queue[0]).toBe('s2')
    expect(result.queue).toEqual(['s2', 's1'])
  })

  it('no-ops if session already in grid (returns same queue, bumped null)', () => {
    const queue = ['s1', 's2', 's3']
    const result = pushToGrid(queue, 's2')
    expect(result.queue).toBe(queue) // same reference
    expect(result.bumped).toBeNull()
  })

  it('does not bump when grid has 1-9 sessions (test at size 9)', () => {
    const queue = Array.from({ length: 9 }, (_, i) => `s${i + 1}`)
    const result = pushToGrid(queue, 's10')
    expect(result.queue.length).toBe(10)
    expect(result.bumped).toBeNull()
  })

  it('bumps oldest session when grid is full (10)', () => {
    const queue = Array.from({ length: 10 }, (_, i) => `s${i + 1}`)
    const result = pushToGrid(queue, 's11')
    expect(result.bumped).toBe('s10')
  })

  it('bumped session is the one at the end (oldest)', () => {
    const queue = [
      'newest',
      'mid1',
      'mid2',
      'mid3',
      'mid4',
      'mid5',
      'mid6',
      'mid7',
      'mid8',
      'oldest'
    ]
    const result = pushToGrid(queue, 'brand-new')
    expect(result.bumped).toBe('oldest')
  })

  it('after bump, queue still has exactly 10 items', () => {
    const queue = Array.from({ length: 10 }, (_, i) => `s${i + 1}`)
    const result = pushToGrid(queue, 's11')
    expect(result.queue.length).toBe(10)
  })

  it('bumped session is no longer in queue', () => {
    const queue = Array.from({ length: 10 }, (_, i) => `s${i + 1}`)
    const result = pushToGrid(queue, 's11')
    expect(result.queue).not.toContain('s10')
    expect(result.queue).toContain('s11')
  })
})

describe('removeFromGrid', () => {
  it('removes session from middle of queue', () => {
    const result = removeFromGrid(['s1', 's2', 's3'], 's2')
    expect(result).toEqual(['s1', 's3'])
  })

  it('removes session from front of queue', () => {
    const result = removeFromGrid(['s1', 's2', 's3'], 's1')
    expect(result).toEqual(['s2', 's3'])
  })

  it('removes session from end of queue', () => {
    const result = removeFromGrid(['s1', 's2', 's3'], 's3')
    expect(result).toEqual(['s1', 's2'])
  })

  it('returns empty array when removing last session', () => {
    const result = removeFromGrid(['s1'], 's1')
    expect(result).toEqual([])
  })

  it('no-ops if session not in grid', () => {
    const result = removeFromGrid(['s1', 's2'], 's99')
    expect(result).toEqual(['s1', 's2'])
  })

  it('preserves order of remaining sessions', () => {
    const result = removeFromGrid(['a', 'b', 'c', 'd', 'e'], 'c')
    expect(result).toEqual(['a', 'b', 'd', 'e'])
  })
})

describe('assignCells', () => {
  it('maps single session to cell "a"', () => {
    const assignments = assignCells(['s1'])
    expect(assignments.get('a')).toBe('s1')
    expect(assignments.size).toBe(1)
  })

  it('maps two sessions to cells "a" and "b"', () => {
    const assignments = assignCells(['s1', 's2'])
    expect(assignments.get('a')).toBe('s1')
    expect(assignments.get('b')).toBe('s2')
    expect(assignments.size).toBe(2)
  })

  it('handles empty queue (returns empty map)', () => {
    const assignments = assignCells([])
    expect(assignments.size).toBe(0)
  })

  it('assigns all 10 cells correctly for full grid', () => {
    const queue = Array.from({ length: 10 }, (_, i) => `s${i + 1}`)
    const assignments = assignCells(queue)
    expect(assignments.size).toBe(10)
    for (let i = 0; i < 10; i++) {
      const cellName = getCellNames(10)[i]
      expect(assignments.get(cellName)).toBe(`s${i + 1}`)
    }
  })

  it('cell names match getCellNames order', () => {
    const queue = ['x', 'y', 'z']
    const assignments = assignCells(queue)
    const expectedCells = getCellNames(3)
    const assignedCells = Array.from(assignments.keys())
    expect(assignedCells).toEqual(expectedCells)
  })

  it('map keys are cell names, values are session IDs', () => {
    const queue = ['session-alpha', 'session-beta']
    const assignments = assignCells(queue)
    // keys should be cell letters, not session IDs
    for (const key of assignments.keys()) {
      expect(key).toMatch(/^[a-z]$/)
    }
    // values should be session IDs
    expect(Array.from(assignments.values())).toEqual(['session-alpha', 'session-beta'])
  })
})
