export const ROOM_GRID = { columns: 14, rows: 10 }
export const OUTSIDE_GRID = { columns: 5, rows: 4 }
export const HOUSE_ROOM_IDS = ['living', 'bedroom', 'bathroom', 'kitchen']
export const ROOM_ITEM_NAMES = ['Rug', 'Desk', 'Plant', 'Barricade']
export const ROOM_ITEM_COSTS = { Rug: 15, Desk: 25, Plant: 20, Barricade: 25 }
export const BARRICADE_DURABILITY = 3
export const BARRICADE_REPAIR_COST = 5
export const FURNITURE_DURABILITY = 4
export const ENTRY_DURABILITY = 5
export const BOSS_BOOSTERS = [
  { type: 'focus-shield', name: 'Focus Shield', effect: 'Absorbs the next 2 boss hits', hotkey: '1' },
  { type: 'overdrive-spark', name: 'Overdrive Spark', effect: '2x player and pet damage for 10 seconds', hotkey: '2' },
  { type: 'barricade-patch', name: 'Barricade Patch', effect: 'Restores +2 durability to placed barricades', hotkey: '3' },
  { type: 'pet-rally-treat', name: 'Pet Rally Treat', effect: 'Supercharges your active pet for this fight', hotkey: '4' },
]
export const normalizeBoosters = (source) => {
  const counts = new Map()
  if (!Array.isArray(source)) return BOSS_BOOSTERS.map(({ type }) => ({ type, count: 0 }))
  source.forEach((entry) => {
    if (!BOSS_BOOSTERS.some((booster) => booster.type === entry?.type)) return
    const count = Number.isInteger(entry.count) ? Math.max(0, Math.min(9999, entry.count)) : 0
    counts.set(entry.type, Math.min(9999, (counts.get(entry.type) || 0) + count))
  })
  return BOSS_BOOSTERS.map(({ type }) => ({ type, count: counts.get(type) || 0 }))
}
export const ROOM_FURNITURE = {
  living: [
    { id: 'couch', kind: 'couch', col: 3, row: 3, columns: 4, rows: 2 },
    { id: 'coffee-table', kind: 'coffee-table', col: 7, row: 4, columns: 3, rows: 1 },
    { id: 'corner-plant', kind: 'plant', col: 11, row: 1, columns: 1, rows: 1 },
    { id: 'floor-lamp', kind: 'lamp', col: 10, row: 4, columns: 1, rows: 1 },
  ],
  bedroom: [
    { id: 'bed', kind: 'bed', col: 5, row: 3, columns: 4, rows: 3 },
    { id: 'nightstand', kind: 'nightstand', col: 9, row: 3, columns: 1, rows: 1 },
    { id: 'bookshelf', kind: 'bookshelf', col: 11, row: 1, columns: 2, rows: 2 },
  ],
  bathroom: [
    { id: 'bathtub', kind: 'bathtub', col: 8, row: 1, columns: 4, rows: 2 },
    { id: 'vanity', kind: 'vanity', col: 3, row: 1, columns: 2, rows: 1 },
    { id: 'towel-rack', kind: 'towel-rack', col: 1, row: 4, columns: 1, rows: 1 },
    { id: 'bathroom-plant', kind: 'plant', col: 11, row: 6, columns: 1, rows: 1 },
    { id: 'hamper', kind: 'hamper', col: 9, row: 7, columns: 1, rows: 1 },
  ],
  kitchen: [
    { id: 'refrigerator', kind: 'refrigerator', col: 2, row: 1, columns: 2, rows: 2 },
    { id: 'counter-left', kind: 'counter', col: 5, row: 2, columns: 2, rows: 1 },
    { id: 'stove', kind: 'stove', col: 7, row: 2, columns: 2, rows: 1 },
    { id: 'counter-right', kind: 'counter', col: 9, row: 2, columns: 2, rows: 1 },
    { id: 'kitchen-table', kind: 'table', col: 6, row: 6, columns: 3, rows: 2 },
  ],
}

export const ROOM_HIDING_SPOTS = {
  living: { col: 5.5, row: 2.5, furnitureId: 'couch' },
  bedroom: { col: 9.5, row: 5.5, furnitureId: 'bed' },
  bathroom: { col: 11.5, row: 3.5, furnitureId: 'bathtub' },
  kitchen: { col: 8.5, row: 8.5, furnitureId: 'kitchen-table' },
}

export function getRoomFurniture(roomId, furnitureState = {}) {
  const saved = furnitureState && typeof furnitureState === 'object' && !Array.isArray(furnitureState)
    ? furnitureState
    : {}
  return (ROOM_FURNITURE[roomId] || []).map((prop) => ({
    ...prop,
    ...(Number.isInteger(saved[prop.id]?.col) ? { col: saved[prop.id].col } : {}),
    ...(Number.isInteger(saved[prop.id]?.row) ? { row: saved[prop.id].row } : {}),
    ...(Number.isInteger(saved[prop.id]?.durability)
      ? { durability: Math.max(0, Math.min(FURNITURE_DURABILITY, saved[prop.id].durability)) }
      : {}),
  }))
}

export function normalizeRoomFurniture(roomId, source = {}) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {}
  const defaults = ROOM_FURNITURE[roomId] || []
  return Object.fromEntries(defaults.flatMap((prop) => {
    const saved = source[prop.id]
    if (!saved || typeof saved !== 'object') return []
    const col = Number.isInteger(saved.col) ? saved.col : prop.col
    const row = Number.isInteger(saved.row) ? saved.row : prop.row
    const furniture = {
      col: Math.max(0, Math.min(ROOM_GRID.columns - prop.columns, col)),
      row: Math.max(0, Math.min(ROOM_GRID.rows - prop.rows, row)),
    }
    if (Number.isInteger(saved.durability)) {
      furniture.durability = Math.max(0, Math.min(FURNITURE_DURABILITY, saved.durability))
    }
    return [[prop.id, furniture]]
  }))
}

export function normalizeRoomEntryHealth(roomId, source = {}) {
  const cleanGroup = (group, ids) => Object.fromEntries(ids.map((id) => {
    const health = source?.[group]?.[id]
    return [id, Number.isInteger(health) ? Math.max(0, Math.min(ENTRY_DURABILITY, health)) : ENTRY_DURABILITY]
  }))
  const room = HOUSE_ROOMS[roomId]
  if (!room) return { doors: {}, windows: {}, walls: {} }
  return {
    doors: cleanGroup('doors', room.doors.map((door) => door.id)),
    windows: cleanGroup('windows', (room.windows || []).map((window) => window.id)),
    walls: cleanGroup('walls', ['back', 'left', 'right', 'front']),
  }
}

export function isBuiltInFurnitureTile(roomId, col, row, furniture = ROOM_FURNITURE[roomId]) {
  return furniture?.some((prop) => (
    col >= prop.col
    && col < prop.col + prop.columns
    && row >= prop.row
    && row < prop.row + prop.rows
  )) || false
}

export function getRoomPetHidingSpot(roomId, items = {}, furnitureState = {}) {
  const preferred = ROOM_HIDING_SPOTS[roomId]
  if (!preferred) return null
  const offsets = [
    [0, 0], [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [-1, 1], [1, -1], [-1, -1],
  ]
  for (const [dc, dr] of offsets) {
    const col = preferred.col + dc
    const row = preferred.row + dr
    const tileCol = Math.floor(col)
    const tileRow = Math.floor(row)
    if (
      col < 0.5 || col >= ROOM_GRID.columns - 0.5
      || row < 0.5 || row >= ROOM_GRID.rows - 0.5
      || isBuiltInFurnitureTile(roomId, tileCol, tileRow, getRoomFurniture(roomId, furnitureState))
    ) continue
    const placed = items[`${tileCol}:${tileRow}`]
    if (placed?.type === 'Desk' || (placed?.type === 'Barricade' && (placed.durability ?? BARRICADE_DURABILITY) > 0)) continue
    return { col, row, furnitureId: preferred.furnitureId }
  }
  return preferred
}

export const STARTER_PETS = [
  { id: 'cat', name: 'Cat', emoji: '🐈' },
  { id: 'fox', name: 'Fox', emoji: '🦊' },
  { id: 'dragon', name: 'Baby Dragon', emoji: '🐉' },
  { id: 'slime', name: 'Slime', emoji: '🟢' },
]

export function makeDefaultCompanion() {
  return {
    unlockedPets: STARTER_PETS.map((pet) => pet.id),
    activePetId: 'cat',
    mood: 70,
    bondXP: 0,
    bondLevel: 1,
    followUntil: 0,
    isHiding: false,
    hideRoom: null,
    hideSpot: null,
    buff: null,
    buffUntil: 0,
    nextRepairAt: 0,
  }
}

export const HOUSE_ROOMS = {
  living: {
    name: 'Living Room',
    floor: ['#f8efde', '#f0e5d1'],
    wall: '#8d6849',
    wallLight: '#c69a6d',
    spots: [
      { id: 'quest-board', col: 7, row: 1, title: 'Desk / Quest Board', action: 'Open your quests and choose a focused work chunk.' },
      { id: 'work-laptop', col: 9, row: 1, title: 'Work Laptop', action: 'Press E / Tap to launch the Work Side-Scroller.' },
      { id: 'pet', col: 2, row: 6, title: 'Pet Corner', action: 'Cheer up your companion for a morale boost.' },
      { id: 'build', col: 11, row: 8, title: 'Build / Barricade', action: 'Open Build mode to place or remove room items.' },
    ],
    windows: [{ id: 'living-back-window', wall: 'back', col: 3.5, width: 2 }],
    doors: [
      { id: 'bedroom-door', title: 'Bedroom', col: 13, row: 2, to: 'bedroom', toCol: 1, toRow: 2 },
      { id: 'bathroom-door', title: 'Bathroom', col: 13, row: 7, to: 'bathroom', toCol: 1, toRow: 7 },
      { id: 'kitchen-door', title: 'Kitchen', col: 0, row: 2, to: 'kitchen', toCol: 12, toRow: 2 },
      { id: 'front-door', title: 'Front Door', col: 6, row: 9, to: 'outside', toCol: 4, toRow: 2 },
    ],
  },
  bedroom: {
    name: 'Bedroom',
    floor: ['#e7e5f2', '#dcd9eb'],
    wall: '#69617e',
    wallLight: '#aaa0c2',
    spots: [
      { id: 'closet', col: 3, row: 1, title: 'Closet Door', action: 'Inspect the Closet Villain’s current threat level.' },
    ],
    windows: [{ id: 'bedroom-back-window', wall: 'back', col: 7.5, width: 2 }],
    doors: [
      { id: 'bedroom-door', title: 'Living Room', col: 0, row: 2, to: 'living', toCol: 12, toRow: 2 },
    ],
  },
  bathroom: {
    name: 'Bathroom',
    floor: ['#dceef0', '#cee4e7'],
    wall: '#54818a',
    wallLight: '#8bb6bc',
    spots: [
      { id: 'self-care', col: 4, row: 4, title: 'Sink / Self-Care', action: 'Take a moment for a small self-care boost.' },
    ],
    windows: [{ id: 'bathroom-back-window', wall: 'back', col: 6.5, width: 2 }],
    doors: [
      { id: 'bathroom-door', title: 'Living Room', col: 0, row: 7, to: 'living', toCol: 12, toRow: 7 },
    ],
  },
  kitchen: {
    name: 'Kitchen',
    floor: ['#f2e7cf', '#ead9bc'],
    wall: '#92754d',
    wallLight: '#c5a674',
    spots: [
      { id: 'prep-counter', col: 9, row: 1, title: 'Prep Counter', action: 'Check the counter and plan a small next step.' },
    ],
    windows: [{ id: 'kitchen-back-window', wall: 'back', col: 4.5, width: 2 }],
    doors: [
      { id: 'kitchen-door', title: 'Living Room', col: 13, row: 2, to: 'living', toCol: 1, toRow: 2 },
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
    furniture: {},
    entryHealth: normalizeRoomEntryHealth(id),
  }]))
}

export function roomMetrics(width, height) {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 320
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 300
  const padding = Math.max(10, Math.min(28, safeWidth * 0.035))
  const wallHeight = Math.min(44, Math.max(18, safeHeight * 0.055))
  const tileWidth = Math.max(1, Math.floor(((safeWidth - padding * 2) / ROOM_GRID.columns) * 0.75))
  const tileHeight = Math.max(1, Math.floor(((safeHeight - padding * 2 - wallHeight) / ROOM_GRID.rows) * 0.75))
  const roomWidth = ROOM_GRID.columns * tileWidth
  const roomHeight = ROOM_GRID.rows * tileHeight
  return {
    tileWidth,
    tileHeight,
    wallHeight,
    originX: Math.floor((safeWidth - roomWidth) / 2),
    originY: Math.floor((safeHeight - roomHeight + wallHeight) / 2),
  }
}

export function outsideMetrics(width, height) {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 320
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 300
  const padding = Math.max(14, Math.min(32, safeWidth * 0.05))
  const tileWidth = Math.max(1, Math.min(92, Math.floor((safeWidth - padding * 2) / OUTSIDE_GRID.columns)))
  const tileHeight = Math.max(1, Math.min(72, Math.floor((safeHeight - padding * 2) / OUTSIDE_GRID.rows)))
  return {
    tileWidth,
    tileHeight,
    wallHeight: 0,
    originX: Math.floor((safeWidth - OUTSIDE_GRID.columns * tileWidth) / 2),
    originY: Math.floor((safeHeight - OUTSIDE_GRID.rows * tileHeight) / 2),
  }
}

export function gridToScreen(col, row, metrics) {
  const safeMetrics = metrics || roomMetrics(320, 300)
  const safeCol = Number.isFinite(col) ? col : 0
  const safeRow = Number.isFinite(row) ? row : 0
  return {
    x: safeMetrics.originX + safeCol * safeMetrics.tileWidth,
    y: safeMetrics.originY + safeRow * safeMetrics.tileHeight,
  }
}

export function screenToGrid(x, y, metrics) {
  const safeMetrics = metrics || roomMetrics(320, 300)
  return {
    col: (x - safeMetrics.originX) / safeMetrics.tileWidth,
    row: (y - safeMetrics.originY) / safeMetrics.tileHeight,
  }
}

export function findWalkPath(start, goal, blocked, grid = ROOM_GRID) {
  if (
    !start || !goal
    || !Number.isInteger(start.col) || !Number.isInteger(start.row)
    || !Number.isInteger(goal.col) || !Number.isInteger(goal.row)
    || typeof blocked !== 'function'
  ) return []
  if (
    start.col < 0 || start.col >= grid.columns || start.row < 0 || start.row >= grid.rows
    || goal.col < 0 || goal.col >= grid.columns || goal.row < 0 || goal.row >= grid.rows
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
        next.col < 0 || next.col >= grid.columns
        || next.row < 0 || next.row >= grid.rows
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
