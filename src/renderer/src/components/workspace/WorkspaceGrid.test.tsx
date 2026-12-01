// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type { Session, GridCount, CommanderMode } from '../../../../shared/types'
import { makeSession as baseSession } from '../../../../shared/session-fixture'

// Mock TerminalCell to be a simple div — avoids xterm.js dependency
vi.mock('./TerminalCell', () => ({
  TerminalCell: ({ sessionId, cellName, exited, label, zoomed }: any) => (
    <div
      data-testid={`cell-${cellName}`}
      data-session-id={sessionId}
      data-exited={exited}
      data-label={label}
      data-zoomed={zoomed}
    >
      Terminal: {sessionId}
    </div>
  )
}))

// Mock useAppDispatch to avoid needing AppStateProvider wrapper
vi.mock('../../stores/app-state', () => ({
  useAppDispatch: () => vi.fn()
}))

import { WorkspaceGrid } from './WorkspaceGrid'
import { GRID_LAYOUTS, areasToCSS, getCellNames } from '../../../../shared/grid-layouts'

function makeSession(id: string, cwd = '/home/user/project'): Session {
  return baseSession({ id, cwd, status: 'running', pid: 1234 })
}

describe('WorkspaceGrid', () => {
  const defaultSessions = [
    makeSession('s1'),
    makeSession('s2'),
    makeSession('s3'),
    makeSession('s4'),
    makeSession('s5'),
    makeSession('s6'),
    makeSession('s7'),
    makeSession('s8'),
    makeSession('s9'),
    makeSession('s10')
  ]

  const defaultProps = {
    queue: [] as string[],
    sessions: defaultSessions,
    exitedSessions: new Set<string>(),
    terminalGeneration: new Map<string, number>(),
    zoomedSessionId: null as string | null,
    activeSessionId: null as string | null,
    commanderMode: 'off' as CommanderMode,
    focusSessionId: null as string | null,
    onClose: vi.fn(),
    onZoom: vi.fn(),
    onFocus: vi.fn(),
    onToggleDangerous: vi.fn()
  }

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('renders EmptyWorkspace when queue is empty', () => {
    const { container } = render(<WorkspaceGrid {...defaultProps} queue={[]} />)
    expect(container.textContent).toContain(
      'Click a session in the sidebar or create a new one to get started'
    )
  })

  it('renders 1 TerminalCell for queue of 1', () => {
    const { getByTestId, queryByTestId } = render(
      <WorkspaceGrid {...defaultProps} queue={['s1']} />
    )
    expect(getByTestId('cell-a')).toBeTruthy()
    expect(getByTestId('cell-a').getAttribute('data-session-id')).toBe('s1')
    expect(queryByTestId('cell-b')).toBeNull()
  })

  it('renders 2 TerminalCells for queue of 2', () => {
    const { getByTestId } = render(<WorkspaceGrid {...defaultProps} queue={['s1', 's2']} />)
    expect(getByTestId('cell-a').getAttribute('data-session-id')).toBe('s1')
    expect(getByTestId('cell-b').getAttribute('data-session-id')).toBe('s2')
  })

  it.each([3, 4, 5, 6, 7, 8, 9, 10] as GridCount[])(
    'renders correct number of cells for queue size %i',
    (size) => {
      const queue = Array.from({ length: size }, (_, i) => `s${i + 1}`)
      const cellNames = getCellNames(size as GridCount)

      const { queryByTestId } = render(<WorkspaceGrid {...defaultProps} queue={queue} />)

      for (let i = 0; i < cellNames.length; i++) {
        const cell = queryByTestId(`cell-${cellNames[i]}`)
        expect(cell).toBeTruthy()
        expect(cell!.getAttribute('data-session-id')).toBe(`s${i + 1}`)
      }
    }
  )

  // When zoomed, all cells stay mounted (so terminal state is preserved) and
  // the non-zoomed ones are hidden via CSS rather than unmounted.
  it('keeps all cells mounted when zoomedSessionId is set', () => {
    const { getByTestId } = render(
      <WorkspaceGrid {...defaultProps} queue={['s1', 's2', 's3']} zoomedSessionId="s2" />
    )
    expect(getByTestId('cell-a')).toBeTruthy()
    expect(getByTestId('cell-b')).toBeTruthy()
    expect(getByTestId('cell-c')).toBeTruthy()
  })

  it('marks only the zoomed cell as zoomed, mapped to the correct sessionId', () => {
    const { getByTestId } = render(
      <WorkspaceGrid {...defaultProps} queue={['s1', 's2', 's3']} zoomedSessionId="s2" />
    )
    // Cells keep their queue position (cell-b is the 2nd session, s2).
    expect(getByTestId('cell-b').getAttribute('data-session-id')).toBe('s2')
    expect(getByTestId('cell-b').getAttribute('data-zoomed')).toBe('true')
    expect(getByTestId('cell-a').getAttribute('data-zoomed')).toBe('false')
    expect(getByTestId('cell-c').getAttribute('data-zoomed')).toBe('false')
  })

  it('uses CSS grid with correct gridTemplateAreas for 4-session layout', () => {
    const { container } = render(
      <WorkspaceGrid {...defaultProps} queue={['s1', 's2', 's3', 's4']} />
    )
    const gridDiv = container.firstChild as HTMLElement
    const layout = GRID_LAYOUTS[4]
    const expectedAreas = areasToCSS(layout.areas)

    expect(gridDiv.style.display).toBe('grid')
    expect(gridDiv.style.gridTemplateAreas).toBe(expectedAreas)
    expect(gridDiv.style.gridTemplateRows).toBe(layout.gridTemplateRows)
    expect(gridDiv.style.gridTemplateColumns).toBe(layout.gridTemplateColumns)
  })

  it('passes exitedSessions to TerminalCell exited prop correctly', () => {
    const exitedSessions = new Set(['s2'])
    const { getByTestId } = render(
      <WorkspaceGrid {...defaultProps} queue={['s1', 's2']} exitedSessions={exitedSessions} />
    )
    expect(getByTestId('cell-a').getAttribute('data-exited')).toBe('false')
    expect(getByTestId('cell-b').getAttribute('data-exited')).toBe('true')
  })

  it('passes session label (cwd basename) to TerminalCell', () => {
    const sessions = [makeSession('s1', '/home/user/my-project')]
    const { getByTestId } = render(
      <WorkspaceGrid {...defaultProps} sessions={sessions} queue={['s1']} />
    )
    expect(getByTestId('cell-a').getAttribute('data-label')).toBe('my-project')
  })

  it('uses session name as label when available', () => {
    const sessions = [{ ...makeSession('s1'), name: 'My Named Session' }]
    const { getByTestId } = render(
      <WorkspaceGrid {...defaultProps} sessions={sessions} queue={['s1']} />
    )
    expect(getByTestId('cell-a').getAttribute('data-label')).toBe('My Named Session')
  })
})
