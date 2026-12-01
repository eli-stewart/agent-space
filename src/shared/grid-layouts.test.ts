import { describe, it, expect } from 'vitest'
import { selectLayout, getCellNames, areasToCSS, GRID_LAYOUTS } from './grid-layouts'
import type { GridCount } from './types'

describe('selectLayout', () => {
  it('returns 1 for 0 sessions', () => {
    expect(selectLayout(0)).toBe(1)
  })

  it('returns 1 for negative sessions', () => {
    expect(selectLayout(-1)).toBe(1)
    expect(selectLayout(-100)).toBe(1)
  })

  it('returns exact count for each value 1 through 10', () => {
    for (let i = 1; i <= 10; i++) {
      expect(selectLayout(i)).toBe(i)
    }
  })

  it('caps at 10 for 11, 100, 999', () => {
    expect(selectLayout(11)).toBe(10)
    expect(selectLayout(100)).toBe(10)
    expect(selectLayout(999)).toBe(10)
  })
})

describe('getCellNames', () => {
  const expectedUniqueCounts: Record<GridCount, number> = {
    1: 1,
    2: 2,
    3: 3,
    4: 4,
    5: 5,
    6: 6,
    7: 7,
    8: 8,
    9: 9,
    10: 10
  }

  it('returns correct count of unique names for each layout 1-10', () => {
    for (let i = 1; i <= 10; i++) {
      const count = i as GridCount
      const names = getCellNames(count)
      expect(names.length).toBe(expectedUniqueCounts[count])
    }
  })

  it('preserves row-major order (layout 4: [a, b, c, d])', () => {
    expect(getCellNames(4)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('handles spanning cells (layout 3: "a" appears twice but only counted once, 3 unique names)', () => {
    const names = getCellNames(3)
    expect(names).toEqual(['a', 'b', 'c'])
    expect(names.length).toBe(3)
  })
})

describe('areasToCSS', () => {
  it('converts single cell: [["a"]] to \'"a"\'', () => {
    expect(areasToCSS([['a']])).toBe('"a"')
  })

  it('converts 2x2: [["a","b"],["c","d"]] to \'"a b" "c d"\'', () => {
    expect(
      areasToCSS([
        ['a', 'b'],
        ['c', 'd']
      ])
    ).toBe('"a b" "c d"')
  })

  it('converts layout with spanning: [["a","b"],["a","c"]] to \'"a b" "a c"\'', () => {
    expect(
      areasToCSS([
        ['a', 'b'],
        ['a', 'c']
      ])
    ).toBe('"a b" "a c"')
  })
})

describe('GRID_LAYOUTS', () => {
  it('has entries for all counts 1-10', () => {
    for (let i = 1; i <= 10; i++) {
      expect(GRID_LAYOUTS[i as GridCount]).toBeDefined()
    }
  })

  it('each layout has consistent row count (gridTemplateRows fr count === areas.length)', () => {
    for (let i = 1; i <= 10; i++) {
      const layout = GRID_LAYOUTS[i as GridCount]
      const frCount = layout.gridTemplateRows.split('1fr').length - 1
      expect(frCount).toBe(layout.areas.length)
    }
  })

  it('each layout has consistent col count (gridTemplateColumns fr count === areas[0].length)', () => {
    for (let i = 1; i <= 10; i++) {
      const layout = GRID_LAYOUTS[i as GridCount]
      const frCount = layout.gridTemplateColumns.split('1fr').length - 1
      expect(frCount).toBe(layout.areas[0].length)
    }
  })

  it('all areas cells are lowercase letters', () => {
    for (let i = 1; i <= 10; i++) {
      const layout = GRID_LAYOUTS[i as GridCount]
      for (const row of layout.areas) {
        for (const cell of row) {
          expect(cell).toMatch(/^[a-z]$/)
        }
      }
    }
  })
})
