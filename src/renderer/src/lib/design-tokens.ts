export const tokens = {
  // App chrome
  bg: {
    app: '#0d1117',
    sidebar: '#161b22',
    sidebarHover: '#1c2128',
    cell: '#0d1117',
    cellBorder: '#30363d',
    input: '#0d1117',
    inputBorder: '#30363d'
  },
  fg: {
    primary: '#e6edf3',
    secondary: '#8b949e',
    placeholder: '#484f58'
  },
  status: {
    running: '#3fb950',
    waiting: '#d29922',
    idle: '#484f58',
    locked: '#f85149'
  },
  accent: '#58a6ff',
  // One hue per agent, so a glance at the sidebar or a cell header tells you
  // which CLI is driving a session.
  agent: {
    claude: '#d97757',
    codex: '#76e4f7',
    cursor: '#bc8cff',
    antigravity: '#f2cc60'
  },
  font: {
    ui: '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
    mono: 'Menlo, Monaco, "Courier New", monospace',
    sizeSmall: '12px',
    sizeBase: '13px',
    sizeLarge: '14px'
  },
  spacing: {
    sidebarWidth: '260px',
    sidebarCollapsed: '48px',
    gridGap: '2px',
    padding: '12px'
  },
  // Commander Pattern
  commander: {
    deep: '#1a472a',
    deepBorder: '#238636',
    commander: '#2d1b4e',
    commanderBorder: '#8b5cf6',
    expired: '#4a1d1d',
    expiredBorder: '#f85149',
    barHeight: '52px'
  },
  // Terminal theme (passed to xterm.js)
  terminal: {
    background: '#0d1117',
    foreground: '#e6edf3',
    cursor: '#58a6ff',
    cursorAccent: '#0d1117',
    selectionBackground: '#3a4a5c',
    black: '#484f58',
    red: '#ff7b72',
    green: '#3fb950',
    yellow: '#d29922',
    blue: '#58a6ff',
    magenta: '#bc8cff',
    cyan: '#76e4f7',
    white: '#e6edf3',
    brightBlack: '#6e7681',
    brightRed: '#ffa198',
    brightGreen: '#56d364',
    brightYellow: '#e3b341',
    brightBlue: '#79c0ff',
    brightMagenta: '#d2a8ff',
    brightCyan: '#a5f3fc',
    brightWhite: '#f0f6fc'
  }
} as const
