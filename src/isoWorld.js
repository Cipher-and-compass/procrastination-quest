export const ROOM_GRID = { columns: 5, rows: 4 }
export const ROOM_ITEM_NAMES = ['Rug', 'Desk', 'Plant', 'Barricade']
export const ROOM_ITEM_COSTS = { Rug: 15, Desk: 25, Plant: 20, Barricade: 25 }
export const INSIDE_SPOTS = [
  { id: 'pet', col: 0, row: 1, title: 'Pet Corner', action: 'Cheer up your companion for a morale boost.' },
  { id: 'closet', col: 4, row: 0, title: 'Closet Door', action: 'Inspect the Closet Villain’s current threat level.' },
  { id: 'front-door', col: 2, row: 3, title: 'Front Door', action: 'Step outside into the yard and street.' },
  { id: 'build', col: 4, row: 3, title: 'Build / Barricade', action: 'Open Build mode to place or remove room items.' },
]
export const OUTSIDE_SPOTS = [
  { id: 'car', col: 0, row: 2, title: 'Car', action: 'Launch the top-down driving minigame.' },
  { id: 'errand', col: 2, row: 2, title: 'Errand Stop', action: 'Launch the cart and item pickup challenge.' },
  { id: 'front-door', col: 4, row: 2, title: 'Front Door', action: 'Return to the inside house.' },
]

export function isometricMetrics(width, height) {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 320
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 300
  const tileWidth = Math.max(1, Math.min(92, ((safeWidth - 32) * 2) / (ROOM_GRID.columns + ROOM_GRID.rows)))
  const tileHeight = tileWidth * 0.52
  return {
    tileWidth,
    tileHeight,
    originX: safeWidth / 2,
    originY: safeHeight * 0.29,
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
