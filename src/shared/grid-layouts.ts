import type { GridCount, GridLayout } from './types'

export const GRID_LAYOUTS: Record<GridCount, GridLayout> = {
  1: {
    gridTemplateRows: '1fr',
    gridTemplateColumns: '1fr',
    areas: [['a']]
  },
  2: {
    gridTemplateRows: '1fr',
    gridTemplateColumns: '1fr 1fr',
    areas: [['a', 'b']]
  },
  3: {
    gridTemplateRows: '1fr 1fr',
    gridTemplateColumns: '1fr 1fr',
    areas: [
      ['a', 'b'],
      ['a', 'c']
    ]
  },
  4: {
    gridTemplateRows: '1fr 1fr',
    gridTemplateColumns: '1fr 1fr',
    areas: [
      ['a', 'b'],
      ['c', 'd']
    ]
  },
  5: {
    gridTemplateRows: '1fr 1fr 1fr',
    gridTemplateColumns: '1fr 1fr',
    areas: [
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'e']
    ]
  },
  6: {
    gridTemplateRows: '1fr 1fr 1fr',
    gridTemplateColumns: '1fr 1fr',
    areas: [
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'f']
    ]
  },
  7: {
    gridTemplateRows: '1fr 1fr 1fr',
    gridTemplateColumns: '1fr 1fr 1fr',
    areas: [
      ['a', 'b', 'c'],
      ['d', 'e', 'f'],
      ['g', 'g', 'g']
    ]
  },
  8: {
    gridTemplateRows: '1fr 1fr 1fr 1fr',
    gridTemplateColumns: '1fr 1fr',
    areas: [
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'f'],
      ['g', 'h']
    ]
  },
  9: {
    gridTemplateRows: '1fr 1fr 1fr',
    gridTemplateColumns: '1fr 1fr 1fr',
    areas: [
      ['a', 'b', 'c'],
      ['d', 'e', 'f'],
      ['g', 'h', 'i']
    ]
  },
  10: {
    gridTemplateRows: '1fr 1fr 1fr 1fr 1fr',
    gridTemplateColumns: '1fr 1fr',
    areas: [
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'f'],
      ['g', 'h'],
      ['i', 'j']
    ]
  }
}

export function areasToCSS(areas: string[][]): string {
  return areas.map((row) => `"${row.join(' ')}"`).join(' ')
}

export function getCellNames(count: GridCount): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const row of GRID_LAYOUTS[count].areas) {
    for (const cell of row) {
      if (!seen.has(cell)) {
        seen.add(cell)
        result.push(cell)
      }
    }
  }
  return result
}

export function selectLayout(sessionCount: number): GridCount {
  if (sessionCount <= 0) return 1
  if (sessionCount > 10) return 10
  return sessionCount as GridCount
}
