export const ROOM_GRID = { columns: 5, rows: 4 }
export const HOUSE_ROOM_IDS = ['living', 'bedroom', 'bathroom', 'kitchen']
export const ROOM_ITEM_NAMES = ['Rug', 'Desk', 'Plant', 'Barricade']
export const ROOM_ITEM_COSTS = { Rug: 15, Desk: 25, Plant: 20, Barricade: 25 }
export const BARRICADE_DURABILITY = 3
export const BARRICADE_REPAIR_COST = 5

export const HOUSE_ROOMS = {
  living: {
    name: 'Living Room',
    floor: ['#f8efde', '#f0e5d1'],
    wall: '#8d6849',
    wallLight: '#c69a6d',
    spots: [
      { id: 'pet', col: 0, row: 1, title: 'Pet Corner', action: 'Cheer up your companion for a morale boost.' },
      { id: 'build', col: 3, row: 3, title: 'Build / Barricade', action: 'Open Build mode to place or remove room items.' },
    ],
    doors: [
      { id: 'bedroom-door', title: 'Bedroom', col: 4, row: 0, to: 'bedroom', toCol: 4, toRow: 0 },
      { id: 'bathroom-door', title: 'Bathroom', col: 4, row: 2, to: 'bathroom', toCol: 4, toRow: 3 },
      { id: 'kitchen-door', title: 'Kitchen', col: 0, row: 0, to: 'kitchen', toCol: 0, toRow: 0 },
      { id: 'front-door', title: 'Front Door', col: 4, row: 3, to: 'outside', toCol: 2, toRow: 3 },
    ],
  },
  bedroom: {
    name: 'Bedroom',
    floor: ['#e7e5f2', '#dcd9eb'],
    wall: '#69617e',
    wallLight: '#aaa0c2',
    spots: [
      { id: 'closet', col: 1, row: 0, title: 'Closet Door', action: 'Inspect the Closet Villain’s current threat level.' },
    ],
    doors: [
      { id: 'bedroom-door', title: 'Living Room', col: 4, row: 0, to: 'living', toCol: 4, toRow: 0 },
    ],
  },
  bathroom: {
    name: 'Bathroom',
    floor: ['#dceef0', '#cee4e7'],
    wall: '#54818a',
    wallLight: '#8bb6bc',
    spots: [
      { id: 'self-care', col: 1, row: 1, title: 'Sink / Self-Care', action: 'Take a moment for a small self-care boost.' },
    ],
    doors: [
      { id: 'bathroom-door', title: 'Living Room', col: 4, row: 3, to: 'living', toCol: 4, toRow: 2 },
    ],
  },
  kitchen: {
    name: 'Kitchen',
    floor: ['#f2e7cf', '#ead9bc'],
    wall: '#92754d',
    wallLight: '#c5a674',
    spots: [
      { id: 'prep-counter', col: 3, row: 0, title: 'Prep Counter', action: 'Check the counter and plan a small next step.' },
    ],
    doors: [
      { id: 'kitchen-door', title: 'Living Room', col: 0, row: 0, to: 'living', toCol: 0, toRow: 0 },
    ],
  },
}

export const OUTSIDE_SPOTS = [
  { id: 'car', col: 0, row: 2, title: 'Car', action: 'Launch the top-down driving minigame.' },
  { id: 'errand', col: 2, row: 2, title: 'Errand Stop', action: 'Launch the cart and item pickup challenge.' },
  { id: 'front-door', col: 4, row: 2, title: 'Front Door', action: 'Return to the inside house.' },
]

export function makeEmptyHouseRooms() {
  return Object.fromEntries(HOUSE_ROOM_IDS.map((id) => [id, {
    name: HOUSE_ROOMS[id].name,
    doors: HOUSE_ROOMS[id].doors,
    items: {},
  }]))
}

export function isometricMetrics(width, height) {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 320
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 300
  const horizontalSpace = Math.max(1, safeWidth - 32)
  const tileWidth = Math.max(1, Math.min(
    92,
    horizontalSpace / ROOM_GRID.columns,
    horizontalSpace / ROOM_GRID.rows,
    (horizontalSpace * 2) / (ROOM_GRID.columns + ROOM_GRID.rows),
  ))
  const tileHeight = tileWidth * 0.52
  return {
    tileWidth,
    tileHeight,
    originX: safeWidth / 2 + (ROOM_GRID.rows - ROOM_GRID.columns) * tileWidth / 2,
    originY: safeHeight - 44 - (ROOM_GRID.columns + ROOM_GRID.rows) * tileHeight / 2,
  }
}

export function gridToScreen(col, row, metrics) {
  const safeMetrics = metrics || isometricMetrics(320, 300)
  const safeCol = Number.isFinite(col) ? col : 0
  const safeRow = Number.isFinite(row) ? row : 0
  return {
    x: safeMetrics.originX + (safeCol - safeRow) * safeMetrics.tileWidth / 2,
    y: safeMetrics.originY + (safeCol + safeRow) * safeMetrics.tileHeight / 2,
  }
}

export function screenToGrid(x, y, metrics) {
  const safeMetrics = metrics || isometricMetrics(320, 300)
  const screenX = (x - safeMetrics.originX) / (safeMetrics.tileWidth / 2)
  const screenY = (y - safeMetrics.originY) / (safeMetrics.tileHeight / 2)
  return {
    col: (screenX + screenY) / 2,
    row: (screenY - screenX) / 2,
  }
}

export function findWalkPath(start, goal, blocked) {
  if (
    !start || !goal
    || !Number.isInteger(start.col) || !Number.isInteger(start.row)
    || !Number.isInteger(goal.col) || !Number.isInteger(goal.row)
    || typeof blocked !== 'function'
  ) return []
  if (
    start.col < 0 || start.col >= ROOM_GRID.columns || start.row < 0 || start.row >= ROOM_GRID.rows
    || goal.col < 0 || goal.col >= ROOM_GRID.columns || goal.row < 0 || goal.row >= ROOM_GRID.rows
    || blocked(goal.col, goal.row)
  ) return []

  const startKey = `${start.col}:${start.row}`
  const goalKey = `${goal.col}:${goal.row}`
  const queue = [{ ...start }]
  const cameFrom = new Map([[startKey, null]])
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]]

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]
    const key = `${current.col}:${current.row}`
    if (key === goalKey) break
    directions.forEach(([dc, dr]) => {
      const next = { col: current.col + dc, row: current.row + dr }
      const nextKey = `${next.col}:${next.row}`
      if (
        next.col < 0 || next.col >= ROOM_GRID.columns
        || next.row < 0 || next.row >= ROOM_GRID.rows
        || blocked(next.col, next.row)
        || cameFrom.has(nextKey)
      ) return
      cameFrom.set(nextKey, key)
      queue.push(next)
    })
  }

  if (!cameFrom.has(goalKey)) return []
  const path = []
  let key = goalKey
  while (key !== startKey) {
    const [col, row] = key.split(':').map(Number)
    path.unshift({ col: col + 0.5, row: row + 0.5 })
    key = cameFrom.get(key)
  }
  return path
}
