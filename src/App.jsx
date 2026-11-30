import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BARRICADE_DURABILITY,
  BARRICADE_REPAIR_COST,
  BOSS_BOOSTERS,
  ENTRY_DURABILITY,
  findWalkPath,
  gridToScreen,
  HOUSE_ROOM_IDS,
  HOUSE_ROOMS,
  FURNITURE_DURABILITY,
  getRoomFurniture,
  getRoomPetHidingSpot,
  isBuiltInFurnitureTile,
  OUTSIDE_SPOTS as outsideSpots,
  OUTSIDE_GRID as outsideGrid,
  ROOM_GRID as roomGrid,
  ROOM_FURNITURE,
  ROOM_ITEM_COSTS as roomItemCosts,
  ROOM_ITEM_NAMES as roomItemNames,
  STARTER_PETS,
  makeDefaultCompanion,
  makeEmptyHouseRooms,
  normalizeBoosters,
  normalizeRoomEntryHealth,
  normalizeRoomFurniture,
  outsideMetrics,
  roomMetrics,
  screenToGrid,
} from './isoWorld.js'
import WorkSideScroller from './workSideScroller.js'

const difficultySeconds = {
  Easy: 20,
  Medium: 45,
  Hard: 60,
}

const quotes = [
  'Small steps still move you forward. You’ve got this!',
  'Future you is already cheering you on.',
  'Done is better than perfect. Go make a little progress!',
  'You showed up. That’s where every quest begins.',
]

const initialTasks = [
  { id: 1, title: 'Tidy my desk', category: 'inside' },
  { id: 2, title: 'Pick up groceries', category: 'outside' },
]

const worldSaveKey = 'procrastination-quest-world'
const tasksSaveKey = 'procrastination-quest-tasks'
const worldPointsPerUnlock = 25
const emptyRoomItems = Object.freeze({})
const BOSS_REWARD_POINTS = 50
const FOLLOW_DURATION_MS = 75_000
const PET_BUFF_DURATION_MS = 5 * 60_000
const petById = Object.fromEntries(STARTER_PETS.map((pet) => [pet.id, pet]))

function normalizeCompanion(source) {
  const defaults = makeDefaultCompanion()
  if (!source || typeof source !== 'object' || Array.isArray(source)) return defaults
  const unlockedPets = Array.isArray(source.unlockedPets)
    ? [...new Set(source.unlockedPets.filter((id) => STARTER_PETS.some((pet) => pet.id === id)))]
    : defaults.unlockedPets
  if (!unlockedPets.length) unlockedPets.push(defaults.activePetId)
  const hideSpot = source.hideSpot
  const bondXP = Number.isFinite(source.bondXP) ? Math.max(0, Math.floor(source.bondXP)) : 0
  const isHiding = source.isHiding === true
  return {
    ...defaults,
    unlockedPets,
    activePetId: unlockedPets.includes(source.activePetId) ? source.activePetId : unlockedPets[0],
    mood: Number.isFinite(source.mood) ? Math.max(0, Math.min(100, Math.round(source.mood))) : defaults.mood,
    bondXP,
    bondLevel: Math.floor(bondXP / 100) + 1,
    followUntil: Number.isFinite(source.followUntil) ? Math.max(0, source.followUntil) : 0,
    isHiding,
    hideRoom: HOUSE_ROOM_IDS.includes(source.hideRoom) ? source.hideRoom : isHiding ? 'living' : null,
    hideSpot: hideSpot && Number.isFinite(hideSpot.col) && Number.isFinite(hideSpot.row)
      ? { col: Math.max(0.5, Math.min(roomGrid.columns - 0.5, hideSpot.col)), row: Math.max(0.5, Math.min(roomGrid.rows - 0.5, hideSpot.row)) }
      : isHiding ? { col: 7.5, row: 5.5 } : null,
    buff: ['boss-attack', 'auto-repair'].includes(source.buff) ? source.buff : null,
    buffUntil: Number.isFinite(source.buffUntil) ? Math.max(0, source.buffUntil) : 0,
    nextRepairAt: Number.isFinite(source.nextRepairAt) ? Math.max(0, source.nextRepairAt) : 0,
  }
}

function roundedRectPath(context, x, y, width, height, radius) {
  const safeRadius = Math.min(Math.max(0, radius), Math.abs(width) / 2, Math.abs(height) / 2)
  context.beginPath()
  if (typeof context.roundRect === 'function') {
    context.roundRect(x, y, width, height, safeRadius)
    return
  }
  if (typeof context.arcTo !== 'function') {
    context.rect(x, y, width, height)
    return
  }
  context.moveTo(x + safeRadius, y)
  context.arcTo(x + width, y, x + width, y + height, safeRadius)
  context.arcTo(x + width, y + height, x, y + height, safeRadius)
  context.arcTo(x, y + height, x, y, safeRadius)
  context.arcTo(x, y, x + width, y, safeRadius)
  context.closePath()
}

function ellipsePath(context, x, y, radiusX, radiusY) {
  context.beginPath()
  if (typeof context.ellipse === 'function') {
    context.ellipse(x, y, radiusX, radiusY, 0, 0, Math.PI * 2)
    return
  }
  context.save()
  context.translate(x, y)
  context.scale(radiusX, radiusY)
  context.arc(0, 0, 1, 0, Math.PI * 2)
  context.restore()
}

function itemType(item) {
  return typeof item === 'string' ? item : item?.type
}

function itemColor(item) {
  return typeof item === 'object' && /^#[\da-f]{6}$/i.test(item?.color || '')
    ? item.color
    : '#626d79'
}

function isBlockingItem(item) {
  return itemType(item) === 'Desk'
    || (itemType(item) === 'Barricade'
      && (Number.isInteger(item?.durability) ? item.durability : BARRICADE_DURABILITY) > 0)
}

function furnitureNearEntry(prop, col, row) {
  const gapCol = Math.max(prop.col - col, 0, col - (prop.col + prop.columns - 1))
  const gapRow = Math.max(prop.row - row, 0, row - (prop.row + prop.rows - 1))
  return Math.hypot(gapCol, gapRow) <= 1.25
}

function entrySide(entry, kind) {
  if (kind === 'window') return entry.wall
  if (entry.col === 0) return 'left'
  if (entry.col === roomGrid.columns - 1) return 'right'
  if (entry.row === 0) return 'back'
  return 'front'
}

function isRoomDoorTile(roomId, col, row) {
  return HOUSE_ROOMS[roomId]?.doors.some((door) => door.col === col && door.row === row) || false
}

function normalizeRoomItems(source, roomId, furniture = ROOM_FURNITURE[roomId]) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {}
  return Object.fromEntries(Object.entries(source).flatMap(([key, raw]) => {
    const coordinates = key.split(':')
    if (coordinates.length !== 2) return []
    const [col, row] = coordinates.map(Number)
    const type = itemType(raw)
    if (
      !roomItemNames.includes(type)
      || !Number.isInteger(col) || col < 0 || col >= roomGrid.columns
      || !Number.isInteger(row) || row < 0 || row >= roomGrid.rows
      || isBuiltInFurnitureTile(roomId, col, row, furniture)
    ) return []
    return [[key, {
      type,
      color: itemColor(raw),
      ...(type === 'Barricade'
        ? { durability: Number.isInteger(raw?.durability) ? Math.max(0, Math.min(BARRICADE_DURABILITY + 2, raw.durability)) : BARRICADE_DURABILITY }
        : {}),
    }]]
  }))
}

function readWorldSave() {
  try {
    const saved = window.localStorage.getItem(worldSaveKey)
    if (!saved) {
      return {
        points: 0,
        rooms: makeEmptyHouseRooms(),
        currentRoom: 'living',
        map: 'inside',
        zone: 'map',
        morale: 70,
        companion: makeDefaultCompanion(),
        closetThreat: 0,
        boosters: normalizeBoosters([]),
        boosterSlots: [null, null, null],
        victoryBadges: [],
        error: '',
      }
    }

    const parsed = JSON.parse(saved)
    if (!Number.isInteger(parsed.points) || parsed.points < 0) {
      throw new Error('Saved room data has an unexpected format.')
    }

    const rooms = makeEmptyHouseRooms()
    const companion = normalizeCompanion(parsed.companion)
    if (!parsed.companion && Number.isInteger(parsed.morale) && parsed.morale >= 0 && parsed.morale <= 100) {
      companion.mood = parsed.morale
    }
    if (parsed.rooms && typeof parsed.rooms === 'object' && !Array.isArray(parsed.rooms)) {
      HOUSE_ROOM_IDS.forEach((id) => {
        const furniture = normalizeRoomFurniture(id, parsed.rooms[id]?.furniture)
        rooms[id] = {
          ...rooms[id],
          items: normalizeRoomItems(parsed.rooms[id]?.items, id, getRoomFurniture(id, furniture)),
          furniture,
          entryHealth: normalizeRoomEntryHealth(id, parsed.rooms[id]?.entryHealth),
        }
      })
    } else {
      rooms.living.items = normalizeRoomItems(parsed.items, 'living')
    }
    return {
      points: parsed.points,
      rooms,
      currentRoom: HOUSE_ROOM_IDS.includes(parsed.currentRoom) ? parsed.currentRoom : 'living',
      map: parsed.map === 'outside' ? 'outside' : 'inside',
      zone: ['map', 'car', 'errand'].includes(parsed.zone) ? parsed.zone : 'map',
      morale: companion.mood,
      companion,
      closetThreat: Number.isFinite(parsed.closetThreat) ? Math.max(0, Math.min(100, Math.round(parsed.closetThreat))) : 0,
      boosters: normalizeBoosters(parsed.boosters),
      boosterSlots: Array.isArray(parsed.boosterSlots)
        ? Array.from({ length: 3 }, (_, index) => ['focus-spark', 'calm-shield', 'pet-treat'].includes(parsed.boosterSlots[index]) ? parsed.boosterSlots[index] : null)
        : [null, null, null],
      victoryBadges: Array.isArray(parsed.victoryBadges)
        ? parsed.victoryBadges.filter((badge) => typeof badge === 'string').slice(-20)
        : [],
      error: '',
    }
  } catch {
    return {
      points: 0,
      rooms: makeEmptyHouseRooms(),
      currentRoom: 'living',
      map: 'inside',
      zone: 'map',
      morale: 70,
      companion: makeDefaultCompanion(),
      closetThreat: 0,
      boosters: normalizeBoosters([]),
      boosterSlots: [null, null, null],
      victoryBadges: [],
      error: 'Saved world data could not be loaded. This session can still be played, but changes will not overwrite the saved data.',
    }
  }
}

function readTaskSave() {
  try {
    const saved = window.localStorage.getItem(tasksSaveKey)
    if (!saved) return initialTasks
    const parsed = JSON.parse(saved)
    if (!Array.isArray(parsed)) throw new Error('Saved tasks are not a list.')

    const validTasks = parsed.filter((task) => (
      Number.isInteger(task.id)
      && task.id > 0
      && typeof task.title === 'string'
      && task.title.trim().length > 0
      && ['inside', 'outside', 'work'].includes(task.category)
    )).map((task) => ({ ...task, title: task.title.trim().slice(0, 100) }))
    return validTasks.length ? validTasks : initialTasks
  } catch {
    return initialTasks
  }
}

function App() {
  const [worldData, setWorldData] = useState(readWorldSave)
  const [tasks, setTasks] = useState(readTaskSave)
  const [activeTaskId, setActiveTaskId] = useState(() => {
    const category = worldData.map === 'outside' && worldData.zone !== 'map' ? 'outside' : 'inside'
    return tasks.find((task) => task.category === category)?.id ?? tasks[0]?.id
  })
  const [taskTitle, setTaskTitle] = useState('')
  const [taskCategory, setTaskCategory] = useState('inside')
  const [difficulty, setDifficulty] = useState('Easy')
  const [secondsLeft, setSecondsLeft] = useState(difficultySeconds.Easy)
  const [isRunning, setIsRunning] = useState(false)
  const [isLocked, setIsLocked] = useState(false)
  const [score, setScore] = useState(0)
  const [quoteIndex, setQuoteIndex] = useState(0)
  const [loungeMessage, setLoungeMessage] = useState('')
  const [view, setView] = useState('minigame')
  const [worldMap, setWorldMap] = useState(worldData.map)
  const [currentRoom, setCurrentRoom] = useState(
    HOUSE_ROOM_IDS.includes(worldData.currentRoom) ? worldData.currentRoom : 'living',
  )
  const [selectedZone, setSelectedZone] = useState(worldData.zone)
  const [selectedRoomItem, setSelectedRoomItem] = useState('Walk')
  const [selectedItemColor, setSelectedItemColor] = useState('#626d79')
  const [buildMode, setBuildMode] = useState(false)
  const [rearrangeMode, setRearrangeMode] = useState(false)
  const [rearrangeSelection, setRearrangeSelection] = useState(null)
  const [defenseMode, setDefenseMode] = useState(false)
  const [worldScore, setWorldScore] = useState(0)
  const [worldNotice, setWorldNotice] = useState('')
  const [worldInteraction, setWorldInteraction] = useState(null)
  const [activeDrawer, setActiveDrawer] = useState('')
  const [workGameOpen, setWorkGameOpen] = useState(false)
  const [storageError, setStorageError] = useState('')
  const [taskStorageError, setTaskStorageError] = useState('')
  const [petClock, setPetClock] = useState(Date.now)
  const canvasRef = useRef(null)
  const worldCanvasRef = useRef(null)
  const worldDataRef = useRef(worldData)
  const previousThreatRef = useRef(0)
  const worldEngineRef = useRef({
    scene: '',
    hazards: [],
    things: [],
    playerX: 0.5,
    tokenCount: 0,
    spawnTime: 0,
    player: { col: 7.5, row: 5.5 },
    target: null,
    path: [],
    keys: new Set(),
    activeSpot: null,
    doorLock: null,
    doorCooldownUntil: 0,
    boss: null,
  })
  const timerEndsAt = useRef(0)
  const timerExpiredRef = useRef(false)
  const worldInteractionRef = useRef(worldInteraction)
  const worldActionRef = useRef(null)
  const nextTaskId = useRef(Math.max(0, ...tasks.map((task) => task.id)) + 1)

  const activeTask = tasks.find((task) => task.id === activeTaskId)
  const mode = activeTask?.category === 'outside' ? 'outside' : 'inside'
  const workDifficulty = difficulty === 'Hard' ? 'deep' : difficulty === 'Medium' ? 'medium' : 'short'
  const points = Number.isFinite(worldData?.points) ? Math.max(0, worldData.points) : 0
  const roomItems = worldData?.rooms?.[currentRoom]?.items
    && typeof worldData.rooms[currentRoom].items === 'object'
    && !Array.isArray(worldData.rooms[currentRoom].items)
    ? worldData.rooms[currentRoom].items
    : emptyRoomItems
  const roomFurnitureState = worldData?.rooms?.[currentRoom]?.furniture
  const roomFurniture = useMemo(() => getRoomFurniture(currentRoom, roomFurnitureState), [currentRoom, roomFurnitureState])

  const commitWorldData = useCallback((nextData) => {
    worldDataRef.current = nextData
    setWorldData(nextData)
    if (nextData.error) return
    try {
      window.localStorage.setItem(worldSaveKey, JSON.stringify({
        points: nextData.points,
        rooms: nextData.rooms,
        currentRoom: nextData.currentRoom,
        map: nextData.map,
        zone: nextData.zone,
        morale: nextData.morale,
        companion: nextData.companion,
        closetThreat: nextData.closetThreat,
        boosters: normalizeBoosters(nextData.boosters),
        boosterSlots: nextData.boosterSlots,
        victoryBadges: nextData.victoryBadges,
      }))
      setStorageError('')
    } catch {
      setStorageError('Your browser blocked saving the world locally. Placed items and points will reset after reload.')
    }
  }, [])

  const persistCompanion = useCallback((companion, updates = {}) => {
    const normalized = normalizeCompanion(companion)
    const currentWorldData = worldDataRef.current
    commitWorldData({
      ...currentWorldData,
      ...updates,
      companion: normalized,
      morale: normalized.mood,
    })
  }, [commitWorldData])

  const changeClosetThreat = useCallback((amount) => {
    const currentWorldData = worldDataRef.current
    const closetThreat = Math.max(0, Math.min(100, (currentWorldData.closetThreat || 0) + amount))
    let companion = currentWorldData.companion || makeDefaultCompanion()
    if (closetThreat >= 75 && !companion.isHiding) {
      const hideRoom = HOUSE_ROOM_IDS[Math.floor(Math.random() * HOUSE_ROOM_IDS.length)]
      companion = {
        ...companion,
        isHiding: true,
        hideRoom,
        hideSpot: getRoomPetHidingSpot(hideRoom, currentWorldData.rooms?.[hideRoom]?.items, currentWorldData.rooms?.[hideRoom]?.furniture),
        followUntil: 0,
      }
      setWorldNotice('The closet threat spooked your companion. Search the rooms to comfort them.')
    }
    commitWorldData({ ...currentWorldData, closetThreat, companion })
  }, [commitWorldData])

  const spookPet = useCallback((message = 'The event startled your companion. They are hiding somewhere in the house.') => {
    const currentWorldData = worldDataRef.current
    const companion = currentWorldData.companion || makeDefaultCompanion()
    if (companion.isHiding) return
    const hideRoom = HOUSE_ROOM_IDS[Math.floor(Math.random() * HOUSE_ROOM_IDS.length)]
    const hideSpot = getRoomPetHidingSpot(hideRoom, currentWorldData.rooms?.[hideRoom]?.items, currentWorldData.rooms?.[hideRoom]?.furniture)
    persistCompanion({ ...companion, isHiding: true, hideRoom, hideSpot, followUntil: 0 })
    setWorldNotice(message)
  }, [persistCompanion])

  function launchWorkGame() {
    const currentWorldData = worldDataRef.current
    const engine = worldEngineRef.current
    setView('world')
    setWorldMap('inside')
    setCurrentRoom('living')
    setSelectedZone('map')
    setActiveDrawer('')
    setWorldInteraction(null)
    setWorkGameOpen(true)
    engine.roomId = 'living'
    engine.player = { col: 7.5, row: 5.5 }
    engine.path = []
    engine.activeSpot = null
    engine.scene = 'inside:room:living'
    commitWorldData({ ...currentWorldData, currentRoom: 'living', map: 'inside', zone: 'map' })
  }

  const collectWorkLoot = useCallback((type, bonusPoints) => {
    const currentWorldData = worldDataRef.current
    const boosters = normalizeBoosters(currentWorldData.boosters).map((booster) => (
      booster.type === type ? { ...booster, count: booster.count + 1 } : booster
    ))
    commitWorldData({
      ...currentWorldData,
      points: currentWorldData.points + bonusPoints,
      boosters,
    })
    const booster = BOSS_BOOSTERS.find((entry) => entry.type === type)
    setWorldNotice(`Collected ${booster?.name || 'a booster'} · +${bonusPoints} World Points.`)
  }, [commitWorldData])

  const finishWorkStage = useCallback((bonusPoints) => {
    const currentWorldData = worldDataRef.current
    commitWorldData({ ...currentWorldData, points: currentWorldData.points + bonusPoints })
    setWorldNotice(`Work Side-Scroller cleared · +${bonusPoints} World Points!`)
  }, [commitWorldData])

  const activateBossBooster = useCallback((index) => {
    const booster = BOSS_BOOSTERS[index]
    const currentWorldData = worldDataRef.current
    const inventory = normalizeBoosters(currentWorldData.boosters)
    const stored = inventory.find((entry) => entry.type === booster?.type)
    const boss = worldEngineRef.current.boss
    if (!booster || !boss || boss.ended || !stored?.count) return
    if (booster.type === 'pet-rally-treat' && currentWorldData.companion?.isHiding) {
      setWorldNotice('Your companion is hiding and cannot use a Pet Rally Treat right now.')
      return
    }

    const boosters = inventory.map((entry) => (
      entry.type === booster.type ? { ...entry, count: entry.count - 1 } : entry
    ))
    if (booster.type === 'focus-shield') boss.focusShieldHits = 2
    if (booster.type === 'overdrive-spark') boss.overdriveUntil = Date.now() + 10_000
    if (booster.type === 'pet-rally-treat') boss.petRally = true
    const updates = {}
    if (booster.type === 'barricade-patch') {
      updates.rooms = Object.fromEntries(HOUSE_ROOM_IDS.map((roomId) => {
        const room = currentWorldData.rooms[roomId]
        const items = Object.fromEntries(Object.entries(room.items).map(([key, item]) => {
          if (itemType(item) !== 'Barricade') return [key, item]
          const durability = Number.isInteger(item.durability) ? item.durability : BARRICADE_DURABILITY
          return [key, { ...item, durability: Math.min(BARRICADE_DURABILITY + 2, durability + 2) }]
        }))
        return [roomId, { ...room, items }]
      }))
    }
    commitWorldData({ ...currentWorldData, ...updates, boosters })
    setWorldNotice(`${booster.name} activated: ${booster.effect}.`)
  }, [commitWorldData])

  function launchBossFight() {
    const threat = Math.max(0, Math.min(100, worldData.closetThreat || 0))
    const engine = worldEngineRef.current
    setWorldMap('inside')
    setCurrentRoom('bedroom')
    setSelectedZone('boss')
    setActiveDrawer('')
    setDefenseMode(false)
    setBuildMode(false)
    engine.scene = 'boss'
    engine.roomId = 'bedroom'
    engine.player = { col: 7.5, row: 5.5 }
    engine.path = []
    engine.keys.clear()
    engine.hazards = []
    engine.boss = {
      hp: 100 + threat * 2,
      maxHp: 100 + threat * 2,
      player: { x: 0.5, y: 0.82 },
      playerHp: 100 + (worldData.boosterSlots || []).filter((slot) => slot === 'calm-shield').length * 20,
      playerShots: [],
      bossShots: [],
      lastPlayerShot: 0,
      lastBossShot: 0,
      lastHitAt: 0,
      lastPetAttackAt: 0,
      focusShieldHits: 0,
      overdriveUntil: 0,
      petRally: false,
      ended: false,
      won: false,
      fireRequested: false,
    }
    commitWorldData({ ...worldData, currentRoom: 'bedroom', map: 'inside', zone: 'map' })
    setWorldNotice(`The Closet Villain emerged at ${threat}% threat. Dodge and fight!`)
  }

  const finishBossFight = useCallback((won) => {
    const companion = worldData.companion || makeDefaultCompanion()
    const bondXP = companion.bondXP + (won ? 50 : 0)
    const nextCompanion = {
      ...companion,
      bondXP,
      bondLevel: Math.floor(bondXP / 100) + 1,
      mood: Math.min(100, companion.mood + (won ? 10 : 0)),
      followUntil: 0,
    }
    if (!nextCompanion.isHiding) {
      const hideRoom = HOUSE_ROOM_IDS[Math.floor(Math.random() * HOUSE_ROOM_IDS.length)]
      nextCompanion.isHiding = true
      nextCompanion.hideRoom = hideRoom
      nextCompanion.hideSpot = getRoomPetHidingSpot(hideRoom, worldData.rooms?.[hideRoom]?.items, worldData.rooms?.[hideRoom]?.furniture)
    }
    const badge = `Closet Villain · ${new Date().toLocaleDateString()}`
    commitWorldData({
      ...worldData,
      points: worldData.points + (won ? BOSS_REWARD_POINTS : 0),
      closetThreat: won ? 0 : worldData.closetThreat,
      companion: nextCompanion,
      morale: nextCompanion.mood,
      victoryBadges: won ? [...(worldData.victoryBadges || []), badge].slice(-20) : worldData.victoryBadges || [],
    })
    setSelectedZone('map')
    setWorldMap('inside')
    setCurrentRoom('bedroom')
    worldEngineRef.current.player = { col: 7.5, row: 5.5 }
    worldEngineRef.current.roomId = 'bedroom'
    worldEngineRef.current.path = []
    setActiveDrawer('pet-villain')
    setWorldNotice(won
      ? `Victory! +${BOSS_REWARD_POINTS} World Points and +50 Pet XP. Your companion is hiding somewhere in the house.`
      : 'The Closet Villain got away. Your companion is hiding somewhere in the house; prepare and try again.')
  }, [commitWorldData, worldData])

  const launchWorldZone = useCallback((zone) => {
    setWorldInteraction(null)
    if (zone === 'yard') {
      const engine = worldEngineRef.current
      setWorldMap('outside')
      setCurrentRoom('living')
      setSelectedZone('map')
      setBuildMode(false)
      setDefenseMode(false)
      engine.player = { col: 4.5, row: 2.5 }
      engine.path = []
      engine.keys.clear()
      engine.hazards = []
      engine.roomId = 'living'
      engine.scene = 'outside:map'
      engine.doorLock = null
      commitWorldData({ ...worldData, currentRoom: 'living', map: 'outside', zone: 'map' })
      const outsideTask = tasks.find((task) => task.category === 'outside')
      if (outsideTask) setActiveTaskId(outsideTask.id)
      setWorldNotice('You stepped outside. Walk to the car or errand stop to begin.')
      return
    }

    if (zone === 'home') {
      const engine = worldEngineRef.current
      setWorldMap('inside')
      setCurrentRoom('living')
      setSelectedZone('map')
      setBuildMode(false)
      setDefenseMode(false)
      engine.player = { col: 6.5, row: 8.5 }
      engine.path = []
      engine.roomId = 'living'
      engine.scene = 'inside:room:living'
      engine.doorLock = 'front-door'
      engine.doorCooldownUntil = performance.now() + 500
      commitWorldData({ ...worldData, currentRoom: 'living', map: 'inside', zone: 'map' })
      const insideTask = tasks.find((task) => task.category === 'inside')
      if (insideTask) setActiveTaskId(insideTask.id)
      setWorldNotice('You’re back inside. Tap a room tile to decorate.')
      return
    }

    setWorldMap('outside')
    setSelectedZone(zone)
    setWorldScore(0)
    setWorldNotice('')
    commitWorldData({ ...worldData, map: 'outside', zone })
    const outsideTask = tasks.find((task) => task.category === 'outside')
    if (outsideTask) setActiveTaskId(outsideTask.id)
  }, [commitWorldData, tasks, worldData])

  const enterHouseRoom = useCallback((roomId, col, row, doorId = null) => {
    if (!HOUSE_ROOM_IDS.includes(roomId)) return
    const engine = worldEngineRef.current
    setCurrentRoom(roomId)
    engine.player = {
      col: Number.isFinite(col) ? col + 0.5 : 7.5,
      row: Number.isFinite(row) ? row + 0.5 : 5.5,
    }
    engine.path = []
    engine.activeSpot = null
    engine.doorLock = doorId
    engine.doorCooldownUntil = performance.now() + 500
    engine.hazards = []
    engine.spawnTime = 0
    engine.roomId = roomId
    engine.scene = `inside:${defenseMode ? 'defense' : 'room'}:${roomId}`
    setWorldInteraction(null)
    commitWorldData({ ...worldData, currentRoom: roomId })
    setWorldNotice(`Entered ${HOUSE_ROOMS[roomId].name}.`)
  }, [commitWorldData, defenseMode, worldData])

  useEffect(() => {
    if (!isRunning) return undefined

    const timerId = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((timerEndsAt.current - Date.now()) / 1000))
      setSecondsLeft(remaining)
      if (remaining === 0 && !timerExpiredRef.current) {
        timerExpiredRef.current = true
        setIsRunning(false)
        setIsLocked(true)
        changeClosetThreat(10)
      }
    }, 100)

    return () => window.clearInterval(timerId)
  }, [isRunning, changeClosetThreat])

  useEffect(() => {
    if (!isLocked) return undefined
    const overdueId = window.setInterval(() => changeClosetThreat(10), 15_000)
    return () => window.clearInterval(overdueId)
  }, [isLocked, changeClosetThreat])

  useEffect(() => {
    const threat = worldData.closetThreat || 0
    const crossedHighThreat = previousThreatRef.current < 75 && threat >= 75
    previousThreatRef.current = threat
    if (crossedHighThreat && !worldData.companion?.isHiding) {
      spookPet('The closet threat is intense. Your companion hid somewhere in the house.')
    }
  }, [worldData.closetThreat, worldData.companion?.isHiding, spookPet])

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      const now = Date.now()
      setPetClock(now)
      const companion = worldData.companion || makeDefaultCompanion()
      if (companion.buff && companion.buffUntil > 0 && companion.buffUntil <= now) {
        persistCompanion({ ...companion, buff: null, buffUntil: 0, nextRepairAt: 0 })
        return
      }
      if (companion.buff !== 'auto-repair' || now < companion.nextRepairAt) return
      for (const roomId of HOUSE_ROOM_IDS) {
        const items = worldData.rooms?.[roomId]?.items || {}
        const damaged = Object.entries(items).find(([, item]) => (
          itemType(item) === 'Barricade'
          && (Number.isInteger(item.durability) ? item.durability : BARRICADE_DURABILITY) < BARRICADE_DURABILITY
        ))
        if (!damaged) continue
        const [key, item] = damaged
        const rooms = { ...worldData.rooms }
        rooms[roomId] = {
          ...rooms[roomId],
          items: {
            ...items,
            [key]: { ...item, durability: item.durability + 1 },
          },
        }
        commitWorldData({
          ...worldData,
          rooms,
          companion: { ...companion, nextRepairAt: now + 10_000 },
        })
        setWorldNotice(`Your pet patched a barricade in the ${HOUSE_ROOMS[roomId].name}.`)
        return
      }
    }, 1000)
    return () => window.clearInterval(intervalId)
  }, [worldData, commitWorldData, persistCompanion])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !isRunning || view !== 'minigame') return undefined

    const context = canvas.getContext('2d')
    if (!context) return undefined

    let frameId
    let previousTime = 0
    let spawnTime = 0
    const game = {
      playerX: 0.5,
      targetX: 0.5,
      items: [],
      thiefX: 0.18,
      thiefDirection: 1,
      thiefY: 0.87,
      lastBump: 0,
    }
    canvas.dataset.playerX = '0.5'

    const draw = (timestamp) => {
      const rect = canvas.getBoundingClientRect()
      const width = rect.width
      const height = rect.height
      const pixelRatio = window.devicePixelRatio || 1
      const pixelWidth = Math.round(width * pixelRatio)
      const pixelHeight = Math.round(height * pixelRatio)
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth
        canvas.height = pixelHeight
      }
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)

      const elapsed = previousTime ? Math.min((timestamp - previousTime) / 1000, 0.05) : 0
      previousTime = timestamp
      const pointerX = Number(canvas.dataset.playerX)
      if (Number.isFinite(pointerX)) game.targetX = pointerX
      game.playerX += (game.targetX - game.playerX) * Math.min(elapsed * 12, 1)
      game.thiefX += game.thiefDirection * elapsed * 0.2
      if (game.thiefX > 0.9 || game.thiefX < 0.1) {
        game.thiefDirection *= -1
      }

      context.clearRect(0, 0, width, height)
      const background = context.createLinearGradient(0, 0, 0, height)
      background.addColorStop(0, mode === 'outside' ? '#e5f6ff' : '#f1efff')
      background.addColorStop(1, mode === 'outside' ? '#c8ebdc' : '#e5f5e7')
      context.fillStyle = background
      context.fillRect(0, 0, width, height)

      context.strokeStyle = 'rgba(63, 94, 103, 0.12)'
      context.lineWidth = 1
      for (let x = 28; x < width; x += 44) {
        context.beginPath()
        context.moveTo(x, 0)
        context.lineTo(x, height)
        context.stroke()
      }

      const playerY = height - 31
      const playerWidth = mode === 'outside' ? 66 : 58
      const playerHeight = 24
      const playerLeft = game.playerX * width - playerWidth / 2
      if (
        mode === 'outside'
        && Math.abs(game.thiefX * width - game.playerX * width) < playerWidth / 2 + 9
        && Math.abs(game.thiefY * height - (playerY + playerHeight / 2)) < playerHeight / 2 + 9
        && timestamp - game.lastBump > 850
      ) {
        game.lastBump = timestamp
        setScore((value) => Math.max(0, value - 1))
      }

      if (mode === 'outside') {
        context.fillStyle = '#db554c'
        context.beginPath()
        context.arc(game.thiefX * width, game.thiefY * height, 9, 0, Math.PI * 2)
        context.fill()
        context.fillStyle = '#fff'
        context.font = '12px system-ui'
        context.textAlign = 'center'
        context.fillText('rival', game.thiefX * width, game.thiefY * height - 14)
      }

      if (timestamp - spawnTime > 650) {
        spawnTime = timestamp
        game.items.push({
          x: 0.08 + Math.random() * 0.84,
          y: -12,
          speed: 95 + Math.random() * 70,
          size: 15,
          color: mode === 'outside' ? '#f0a642' : '#a66fce',
          label: mode === 'outside'
            ? ['🥕', '🍎', '🥛'][Math.floor(Math.random() * 3)]
            : ['📦', '🧦', '📄'][Math.floor(Math.random() * 3)],
        })
      }

      const caught = []
      game.items = game.items.filter((item) => {
        item.y += item.speed * elapsed
        const itemX = item.x * width
        const itemSize = item.size * 2
        const overlapsPlayer = item.y + itemSize / 2 >= playerY
          && item.y - itemSize / 2 <= playerY + playerHeight
          && itemX + itemSize / 2 >= playerLeft
          && itemX - itemSize / 2 <= playerLeft + playerWidth
        if (overlapsPlayer) {
          caught.push(item)
          return false
        }
        return item.y < height + itemSize
      })

      if (caught.length) setScore((value) => value + caught.length)
      game.items.forEach((item) => {
        context.font = '25px system-ui'
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillText(item.label, item.x * width, item.y)
      })

      context.fillStyle = mode === 'outside' ? '#38566b' : '#50606a'
      roundedRectPath(context, playerLeft, playerY, playerWidth, playerHeight, 7)
      context.fill()
      context.fillStyle = '#fff'
      context.font = '12px system-ui'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(mode === 'outside' ? '🛒' : '🧺', game.playerX * width, playerY + playerHeight / 2)
      frameId = window.requestAnimationFrame(draw)
    }

    frameId = window.requestAnimationFrame(draw)
    return () => window.cancelAnimationFrame(frameId)
  }, [isRunning, mode, view])

  useEffect(() => {
    const canvas = worldCanvasRef.current
    if (!canvas || view !== 'world') return undefined

    const context = canvas.getContext('2d')
    if (!context) return undefined

    const scene = selectedZone === 'boss'
      ? 'boss'
      : worldMap === 'inside'
        ? `inside:${defenseMode ? 'defense' : 'room'}:${currentRoom}`
        : `outside:${selectedZone}`
    const engine = worldEngineRef.current
    const activeSpots = worldMap === 'inside' ? HOUSE_ROOMS[currentRoom].spots : outsideSpots
    if (engine.scene !== scene) {
      engine.scene = scene
      engine.hazards = []
      engine.things = []
      engine.playerX = 0.5
      engine.tokenCount = 0
      engine.spawnTime = 0
      if (worldMap === 'inside' && engine.roomId !== currentRoom) {
        engine.player = { col: 7.5, row: 5.5 }
      } else if (worldMap !== 'inside') {
        engine.player = { col: 2.5, row: 0.5 }
      }
      engine.roomId = currentRoom
      engine.path = []
      engine.target = null
      engine.activeSpot = null
      engine.doorLock = null
    }

    const animateDefense = worldMap === 'inside'
      && selectedZone === 'map'
      && (defenseMode || (worldData.closetThreat || 0) >= 70)
      && !isLocked
    const animateWorld = selectedZone === 'map'
    const animateBoss = selectedZone === 'boss' && !isLocked
    const animateMinigame = worldMap === 'outside'
      && (selectedZone === 'car' || selectedZone === 'errand')
      && isRunning && !isLocked
    let frameId
    let previousTime = 0
    canvas.dataset.playerX = String(engine.playerX)

    const drawRoomWorld = (width, height, inside) => {
      const grid = inside ? roomGrid : outsideGrid
      const metrics = inside ? roomMetrics(width, height) : outsideMetrics(width, height)
      const room = inside ? HOUSE_ROOMS[currentRoom] : null
      const companion = worldData.companion || makeDefaultCompanion()
      context.fillStyle = inside ? room.floor[0] : '#c9e2c1'
      context.fillRect(0, 0, width, height)

      const drawFloorTile = (x, y, fill, stroke = 'rgba(55, 75, 58, .24)') => {
        context.fillStyle = fill
        context.fillRect(x - metrics.tileWidth / 2, y - metrics.tileHeight / 2, metrics.tileWidth, metrics.tileHeight)
        context.strokeStyle = stroke
        context.lineWidth = 1
        context.strokeRect(x - metrics.tileWidth / 2, y - metrics.tileHeight / 2, metrics.tileWidth, metrics.tileHeight)
      }
      const drawRoomRug = (col, row, columns, rows, base, trim, pattern) => {
        const x = metrics.originX + col * metrics.tileWidth
        const y = metrics.originY + row * metrics.tileHeight
        const width = columns * metrics.tileWidth
        const height = rows * metrics.tileHeight
        context.fillStyle = 'rgba(47,39,34,.16)'
        roundedRectPath(context, x + 3, y + 4, width, height, 7)
        context.fill()
        context.fillStyle = base
        roundedRectPath(context, x + 2, y + 1, width - 4, height - 4, 7)
        context.fill()
        context.strokeStyle = trim
        context.lineWidth = Math.max(1.5, metrics.tileWidth * 0.035)
        context.stroke()
        context.strokeStyle = `${trim}99`
        context.lineWidth = 1
        context.strokeRect(x + 8, y + 7, width - 16, height - 16)
        if (pattern === 'braid') {
          for (let offset = -height; offset < width; offset += 10) {
            context.beginPath()
            context.moveTo(x + Math.max(6, offset), y + Math.max(6, -offset))
            context.lineTo(x + Math.min(width - 6, offset + height * 0.45), y + Math.min(height - 6, height + offset * 0.25))
            context.stroke()
          }
        } else {
          context.beginPath()
          context.moveTo(x + width / 2, y + 10)
          context.lineTo(x + width / 2, y + height - 10)
          context.moveTo(x + 10, y + height / 2)
          context.lineTo(x + width - 10, y + height / 2)
          context.stroke()
          for (let i = 0; i < 4; i += 1) {
            const cx = x + width * (0.25 + (i % 2) * 0.5)
            const cy = y + height * (0.25 + Math.floor(i / 2) * 0.5)
            context.beginPath()
            context.arc(cx, cy, Math.min(metrics.tileWidth, metrics.tileHeight) * 0.055, 0, Math.PI * 2)
            context.fillStyle = trim
            context.fill()
          }
        }
      }

      const roomWidth = grid.columns * metrics.tileWidth
      const roomHeight = grid.rows * metrics.tileHeight
      const backWallHeight = metrics.wallHeight || Math.min(42, metrics.tileHeight * 0.78)
      if (inside) {
        context.fillStyle = room.wall
        context.fillRect(metrics.originX, metrics.originY - backWallHeight, roomWidth, backWallHeight)
        context.fillStyle = room.wallLight
        context.fillRect(metrics.originX, metrics.originY - backWallHeight, roomWidth, 5)
        context.strokeStyle = 'rgba(35, 38, 42, .24)'
        context.lineWidth = 1
        for (let panel = 1; panel < grid.columns; panel += 1) {
          const x = metrics.originX + panel * metrics.tileWidth
          context.beginPath()
          context.moveTo(x, metrics.originY - backWallHeight + 5)
          context.lineTo(x, metrics.originY)
          context.stroke()
        }
        ;(room.windows || []).filter((window) => window.wall === 'back').forEach((window) => {
          const windowWidth = window.width * metrics.tileWidth
          const windowHeight = backWallHeight * 0.72
          const left = metrics.originX + window.col * metrics.tileWidth
          const top = metrics.originY - backWallHeight * 0.9
          const windowHealth = worldData.rooms?.[currentRoom]?.entryHealth?.windows?.[window.id] ?? ENTRY_DURABILITY
          context.fillStyle = '#6f4f3d'
          context.fillRect(left - 4, top - 4, windowWidth + 8, windowHeight + 12)
          context.fillStyle = '#d5b987'
          context.fillRect(left, top, windowWidth, windowHeight)
          const paneWidth = (windowWidth - 8) / 2
          const paneHeight = windowHeight - 8
          context.fillStyle = '#8ed3ec'
          context.fillRect(left + 3, top + 3, paneWidth, paneHeight)
          context.fillRect(left + paneWidth + 5, top + 3, paneWidth, paneHeight)
          if (windowHealth === 0) {
            context.strokeStyle = '#e9f4f4'
            context.lineWidth = 1.4
            context.beginPath()
            context.moveTo(left + windowWidth * 0.58, top + 3)
            context.lineTo(left + windowWidth * 0.42, top + windowHeight * 0.44)
            context.lineTo(left + windowWidth * 0.65, top + windowHeight * 0.62)
            context.lineTo(left + windowWidth * 0.53, top + windowHeight - 3)
            context.stroke()
          }
          const glow = context.createLinearGradient(left, top, left + windowWidth, top + windowHeight)
          glow.addColorStop(0, 'rgba(255,255,255,.62)')
          glow.addColorStop(0.48, 'rgba(244,251,255,.08)')
          glow.addColorStop(1, 'rgba(116,172,226,.32)')
          context.fillStyle = glow
          context.fillRect(left + 3, top + 3, windowWidth - 6, windowHeight - 6)
          context.fillStyle = '#f1d8a8'
          context.fillRect(left + windowWidth / 2 - 2, top + 2, 4, windowHeight - 4)
          context.fillRect(left + 2, top + windowHeight / 2 - 2, windowWidth - 4, 4)
          context.fillStyle = '#f1e0bd'
          context.fillRect(left - 5, top + windowHeight, windowWidth + 10, 5)
          if (windowHealth < ENTRY_DURABILITY) {
            context.font = 'bold 7px system-ui'
            context.textAlign = 'center'
            context.fillStyle = '#463b34'
            context.fillText(`${windowHealth}/${ENTRY_DURABILITY}`, left + windowWidth / 2, top - 1)
          }
          context.fillStyle = 'rgba(255,255,255,.65)'
          context.fillRect(left + 5, top + 4, Math.max(2, windowWidth * 0.16), Math.max(2, windowHeight * 0.24))
        })
      }

      context.fillStyle = inside ? room.floor[0] : '#a9c99f'
      context.fillRect(metrics.originX, metrics.originY, roomWidth, roomHeight)
      for (let row = 0; row < grid.rows; row += 1) {
        for (let col = 0; col < grid.columns; col += 1) {
          const point = gridToScreen(col + 0.5, row + 0.5, metrics)
          const isRoad = !inside && row === 2
          let base = isRoad ? '#849096' : (col + row) % 2 === 0 ? '#b9d8ae' : '#afd0a5'
          if (inside) {
            if (currentRoom === 'bathroom' || currentRoom === 'kitchen') {
              base = room.floor[(col + row) % 2]
            } else if (currentRoom === 'bedroom') {
              base = (col + row) % 3 === 0 ? room.floor[1] : room.floor[0]
            } else {
              base = row % 2 === 0 ? room.floor[0] : room.floor[1]
            }
          }
          drawFloorTile(point.x, point.y, base)
        }
      }
      if (inside && currentRoom === 'living') {
        context.strokeStyle = 'rgba(108,70,42,.22)'
        context.lineWidth = 1
        for (let row = 1; row < roomGrid.rows; row += 1) {
          const y = metrics.originY + row * metrics.tileHeight
          context.beginPath()
          context.moveTo(metrics.originX, y)
          context.lineTo(metrics.originX + roomWidth, y)
          context.stroke()
          const seam = row % 2 ? 1 : 0
          for (let col = seam; col < roomGrid.columns; col += 2) {
            const x = metrics.originX + col * metrics.tileWidth
            context.beginPath()
            context.moveTo(x, y - metrics.tileHeight)
            context.lineTo(x, y)
            context.stroke()
          }
        }
        drawRoomRug(5, 5, 4, 3, '#9d4c43', '#e3b976', 'pattern')
      } else if (inside && currentRoom === 'bedroom') {
        context.fillStyle = 'rgba(112,91,117,.15)'
        for (let row = 0; row < roomGrid.rows; row += 1) {
          for (let col = 0; col < roomGrid.columns; col += 1) {
            const point = gridToScreen(col + 0.5, row + 0.5, metrics)
            for (let dot = 0; dot < 4; dot += 1) {
              const dx = ((col * 7 + row * 3 + dot * 5) % 9) / 10
              const dy = ((row * 5 + col * 2 + dot * 3) % 9) / 10
              context.fillRect(point.x - metrics.tileWidth * 0.42 + dx * metrics.tileWidth, point.y - metrics.tileHeight * 0.42 + dy * metrics.tileHeight, 1, 1)
            }
          }
        }
        drawRoomRug(9, 6, 2, 2, '#8774a4', '#d8c4a0', 'braid')
      } else if (inside && currentRoom === 'bathroom') {
        drawRoomRug(5, 6, 3, 2, '#85b9bd', '#f4f4e9', 'braid')
      } else if (inside && currentRoom === 'kitchen') {
        context.strokeStyle = 'rgba(129,99,62,.24)'
        context.lineWidth = 1
        for (let row = 1; row < roomGrid.rows; row += 1) {
          const y = metrics.originY + row * metrics.tileHeight
          context.beginPath()
          context.moveTo(metrics.originX, y)
          context.lineTo(metrics.originX + roomWidth, y)
          context.stroke()
        }
        drawRoomRug(5, 4, 6, 1, '#bb744c', '#f0d7b4', 'pattern')
      }
      context.lineWidth = 2
      context.strokeStyle = inside ? room.wall : '#66835e'
      context.strokeRect(metrics.originX, metrics.originY, roomWidth, roomHeight)
      if (inside) {
        context.fillStyle = room.wall
        context.fillRect(metrics.originX, metrics.originY, 8, roomHeight)
        context.fillRect(metrics.originX + roomWidth - 8, metrics.originY, 8, roomHeight)
        context.fillStyle = room.wallLight
        context.fillRect(metrics.originX, metrics.originY, 2, roomHeight)
        context.fillRect(metrics.originX + roomWidth - 2, metrics.originY, 2, roomHeight)
        context.fillRect(metrics.originX, metrics.originY - backWallHeight, roomWidth, 2)
        context.fillStyle = room.wallLight
        context.fillRect(metrics.originX + 8, metrics.originY + roomHeight - 6, roomWidth - 16, 4)
        context.fillStyle = 'rgba(255,255,255,.36)'
        context.fillRect(metrics.originX + 8, metrics.originY + roomHeight - 8, roomWidth - 16, 2)
        const wallHealth = worldData.rooms?.[currentRoom]?.entryHealth?.walls || {}
        const drawWallDamage = (side, x, y, direction) => {
          const health = wallHealth[side] ?? ENTRY_DURABILITY
          if (health === ENTRY_DURABILITY) return
          context.strokeStyle = health === 0 ? '#3d3431' : '#655149'
          context.lineWidth = health === 0 ? 2 : 1.4
          context.beginPath()
          context.moveTo(x, y)
          context.lineTo(x + direction * 7, y + 6)
          context.lineTo(x - direction * 3, y + 12)
          context.lineTo(x + direction * 5, y + 19)
          context.stroke()
          context.font = 'bold 7px system-ui'
          context.fillStyle = '#493a34'
          context.textAlign = 'center'
          context.fillText(`${health}/${ENTRY_DURABILITY}`, x, y - 3)
        }
        drawWallDamage('back', metrics.originX + roomWidth * 0.72, metrics.originY - backWallHeight * 0.65, 1)
        drawWallDamage('left', metrics.originX + 4, metrics.originY + roomHeight * 0.56, 1)
        drawWallDamage('right', metrics.originX + roomWidth - 4, metrics.originY + roomHeight * 0.46, -1)
        drawWallDamage('front', metrics.originX + roomWidth * 0.3, metrics.originY + roomHeight - 3, 1)
      }

      const depthObjects = []
      if (inside) {
        roomFurniture.forEach((prop) => {
          depthObjects.push({
            type: 'furniture',
            prop,
            col: prop.col + prop.columns / 2,
            row: prop.row + prop.rows,
            depth: prop.col + prop.row + prop.columns + prop.rows,
          })
        })
        Object.entries(roomItems || {}).forEach(([key, item]) => {
          const [col, row] = key.split(':').map(Number)
          if (!Number.isInteger(col) || !Number.isInteger(row)) return
          depthObjects.push({ type: 'item', item, col: col + 0.5, row: row + 0.5, depth: col + row + 1 })
        })
        room.doors.forEach((door) => {
          depthObjects.push({ type: 'door', door, col: door.col + 0.5, row: door.row + 0.5, depth: door.col + door.row + 1 })
        })
      }
      activeSpots.forEach((spot) => {
        depthObjects.push({ type: 'spot', spot, col: spot.col + 0.5, row: spot.row + 0.5, depth: spot.col + spot.row + 1 })
      })
      if (inside) {
        if (companion.isHiding && companion.hideRoom === currentRoom && companion.hideSpot) {
          depthObjects.push({
            type: 'pet',
            col: companion.hideSpot.col,
            row: companion.hideSpot.row,
            hiding: true,
            depth: companion.hideSpot.col + companion.hideSpot.row + 1,
          })
        } else if (companion.followUntil > Date.now() && !companion.isHiding) {
          depthObjects.push({
            type: 'pet',
            col: Math.max(0.5, Math.min(roomGrid.columns - 0.5, engine.player.col - 0.55)),
            row: Math.max(0.5, Math.min(roomGrid.rows - 0.5, engine.player.row + 0.28)),
            depth: engine.player.col + engine.player.row + 1.15,
          })
        } else if (currentRoom === 'living' && !companion.isHiding) {
          depthObjects.push({
            type: 'pet',
            col: HOUSE_ROOMS.living.spots.find((spot) => spot.id === 'pet').col + 0.5,
            row: HOUSE_ROOMS.living.spots.find((spot) => spot.id === 'pet').row + 0.5,
            depth: 9,
          })
        }
      }
      depthObjects.push({
        type: 'player',
        col: engine.player.col,
        row: engine.player.row,
        depth: engine.player.col + engine.player.row + 1,
      })
      depthObjects.sort((a, b) => a.depth - b.depth)

      depthObjects.forEach((object) => {
        const point = gridToScreen(object.col, object.row, metrics)
        if (object.type === 'door') {
          const { door } = object
          const doorHealth = worldData.rooms?.[currentRoom]?.entryHealth?.doors?.[door.id] ?? ENTRY_DURABILITY
          if (door.to === 'outside') {
            drawFloorTile(point.x, point.y, '#d7ad72', '#fff0cc')
            const doorWidth = metrics.tileWidth * 0.44
            const doorHeight = metrics.tileHeight * 0.54
            context.fillStyle = '#ad7651'
            context.fillRect(point.x - doorWidth / 2, point.y - doorHeight, doorWidth, doorHeight * 0.72)
            context.fillStyle = '#f5ead1'
            context.fillRect(point.x - doorWidth * 0.36, point.y - doorHeight * 0.88, doorWidth * 0.72, doorHeight * 0.58)
            context.fillStyle = '#75543e'
            context.fillRect(point.x + doorWidth * 0.15, point.y - doorHeight * 0.58, 2, 2)
            if (doorHealth < ENTRY_DURABILITY) {
              context.strokeStyle = doorHealth === 0 ? '#52343a' : '#8d4a43'
              context.lineWidth = 2
              context.beginPath()
              context.moveTo(point.x - 4, point.y - doorHeight * 0.82)
              context.lineTo(point.x + 3, point.y - doorHeight * 0.5)
              context.lineTo(point.x - 2, point.y - doorHeight * 0.2)
              context.stroke()
            }
            context.fillStyle = '#654a38'
            context.font = 'bold 8px system-ui'
            context.textAlign = 'center'
            context.textBaseline = 'middle'
            context.fillText('WELCOME', point.x, point.y + 10)
          } else {
            const doorWidth = metrics.tileWidth * 0.44
            const doorHeight = metrics.tileHeight * 0.5
            context.fillStyle = '#d5b987'
            context.fillRect(point.x - metrics.tileWidth * 0.34, point.y + metrics.tileHeight * 0.12, metrics.tileWidth * 0.68, metrics.tileHeight * 0.28)
            context.strokeStyle = '#fff0cc'
            context.lineWidth = 2
            context.strokeRect(point.x - metrics.tileWidth * 0.34, point.y + metrics.tileHeight * 0.12, metrics.tileWidth * 0.68, metrics.tileHeight * 0.28)
            context.fillStyle = '#855f48'
            roundedRectPath(context, point.x - doorWidth / 2, point.y - doorHeight, doorWidth, doorHeight, 4)
            context.fill()
            context.fillStyle = '#f1dfbd'
            context.fillRect(point.x - doorWidth * 0.35, point.y - doorHeight * 0.82, doorWidth * 0.7, doorHeight * 0.82)
            if (doorHealth < ENTRY_DURABILITY) {
              context.strokeStyle = doorHealth === 0 ? '#52343a' : '#8d4a43'
              context.lineWidth = 2
              context.beginPath()
              context.moveTo(point.x - 4, point.y - doorHeight * 0.82)
              context.lineTo(point.x + 3, point.y - doorHeight * 0.5)
              context.lineTo(point.x - 2, point.y - doorHeight * 0.2)
              context.stroke()
            }
            context.fillStyle = '#68513e'
            context.font = 'bold 8px system-ui'
            context.textAlign = 'center'
            context.textBaseline = 'middle'
            context.fillText(door.title.toUpperCase(), point.x, point.y + metrics.tileHeight * 0.28)
          }
          if (doorHealth < ENTRY_DURABILITY) {
            context.font = 'bold 7px system-ui'
            context.fillStyle = '#493a34'
            context.textAlign = 'center'
            context.fillText(`${doorHealth}/${ENTRY_DURABILITY}`, point.x, point.y - metrics.tileHeight * 0.52)
          }
          return
        }
        if (object.type === 'player') {
          context.fillStyle = 'rgba(35, 48, 47, .2)'
          ellipsePath(context, point.x, point.y + metrics.tileHeight * 0.06, metrics.tileWidth * 0.2, metrics.tileHeight * 0.08)
          context.fill()
          const bodyWidth = Math.max(10, metrics.tileWidth * 0.28)
          const bodyHeight = Math.max(18, metrics.tileHeight * 0.4)
          const headRadius = Math.max(5, Math.min(metrics.tileWidth, metrics.tileHeight) * 0.12)
          context.fillStyle = '#4268d5'
          roundedRectPath(context, point.x - bodyWidth / 2, point.y - bodyHeight, bodyWidth, bodyHeight, 6)
          context.fill()
          context.fillStyle = '#f0bd91'
          context.beginPath()
          context.arc(point.x, point.y - bodyHeight - headRadius * 0.72, headRadius, 0, Math.PI * 2)
          context.fill()
          context.fillStyle = '#463b3b'
          context.beginPath()
          context.arc(point.x, point.y - bodyHeight - headRadius * 0.82, headRadius, Math.PI, Math.PI * 2)
          context.fill()
          return
        }

        if (object.type === 'pet') {
          const pet = petById[companion.activePetId] || STARTER_PETS[0]
          context.font = `${Math.max(17, Math.min(metrics.tileWidth, metrics.tileHeight) * 0.48)}px system-ui`
          context.textAlign = 'center'
          context.textBaseline = 'middle'
          if (object.hiding) {
            context.fillStyle = 'rgba(255,255,255,.82)'
            ellipsePath(context, point.x, point.y - 5, 15, 9)
            context.fill()
            context.fillText(pet.emoji, point.x, point.y - 8)
            context.font = 'bold 8px system-ui'
            context.fillStyle = '#584b6a'
            context.fillText('peek!', point.x, point.y + 10)
          } else {
            context.fillText(pet.emoji, point.x, point.y - 8)
          }
          return
        }

        if (object.type === 'furniture') {
          const { prop } = object
          const left = metrics.originX + prop.col * metrics.tileWidth
          const top = metrics.originY + prop.row * metrics.tileHeight
          const width = prop.columns * metrics.tileWidth
          const height = prop.rows * metrics.tileHeight
          const unit = Math.min(metrics.tileWidth, metrics.tileHeight)
          const box = (x, y, w, h, topColor, frontColor, edge = '#55483e') => {
            context.fillStyle = 'rgba(36,31,34,.2)'
            ellipsePath(context, x + w / 2, y + h + 3, w * 0.53, Math.max(3, h * 0.12))
            context.fill()
            context.fillStyle = frontColor
            context.fillRect(x + w * 0.06, y + h * 0.52, w * 0.88, h * 0.4)
            context.fillStyle = 'rgba(0,0,0,.12)'
            context.fillRect(x + w * 0.06, y + h * 0.52, w * 0.88, h * 0.08)
            context.fillStyle = topColor
            roundedRectPath(context, x, y + h * 0.28, w, h * 0.34, Math.max(3, unit * 0.09))
            context.fill()
            context.strokeStyle = edge
            context.lineWidth = 1.2
            context.stroke()
            context.fillStyle = 'rgba(255,255,255,.28)'
            context.fillRect(x + w * 0.08, y + h * 0.31, w * 0.76, Math.max(1, h * 0.04))
          }
          const drawPlant = () => {
            const cx = left + width * 0.5
            const baseY = top + height * 0.88
            context.fillStyle = 'rgba(36,31,34,.18)'
            ellipsePath(context, cx, baseY + 2, unit * 0.34, unit * 0.1)
            context.fill()
            context.fillStyle = '#b86c4e'
            context.fillRect(cx - unit * 0.2, baseY - unit * 0.35, unit * 0.4, unit * 0.34)
            context.fillStyle = '#e2a982'
            context.fillRect(cx - unit * 0.2, baseY - unit * 0.35, unit * 0.4, unit * 0.06)
            context.fillStyle = '#397e4d'
            for (const [dx, dy, radius] of [[0, -0.65, 0.25], [-0.2, -0.51, 0.2], [0.2, -0.49, 0.21], [0, -0.88, 0.18]]) {
              context.beginPath()
              context.arc(cx + unit * dx, baseY + unit * dy, unit * radius, 0, Math.PI * 2)
              context.fill()
            }
            context.strokeStyle = 'rgba(224,245,197,.8)'
            context.beginPath()
            context.moveTo(cx, baseY - unit * 0.43)
            context.lineTo(cx, baseY - unit * 0.9)
            context.stroke()
          }
          switch (prop.kind) {
            case 'couch': {
              box(left + width * 0.04, top + height * 0.08, width * 0.92, height * 0.84, '#597f79', '#3e655f', '#31534f')
              context.fillStyle = '#73958e'
              roundedRectPath(context, left + width * 0.12, top + height * 0.12, width * 0.76, height * 0.34, unit * 0.16)
              context.fill()
              for (let cushion = 0; cushion < 3; cushion += 1) {
                const cushionX = left + width * (0.13 + cushion * 0.25)
                context.fillStyle = cushion === 1 ? '#e6b987' : '#f0d7b5'
                roundedRectPath(context, cushionX, top + height * 0.5, width * 0.22, height * 0.27, unit * 0.12)
                context.fill()
                context.strokeStyle = 'rgba(70,65,57,.25)'
                context.stroke()
              }
              context.fillStyle = '#31534f'
              context.fillRect(left + width * 0.02, top + height * 0.23, width * 0.12, height * 0.58)
              context.fillRect(left + width * 0.86, top + height * 0.23, width * 0.12, height * 0.58)
              break
            }
            case 'coffee-table':
              box(left + width * 0.08, top + height * 0.08, width * 0.84, height * 0.82, '#a87348', '#775032')
              context.fillStyle = '#d7aa74'
              roundedRectPath(context, left + width * 0.24, top + height * 0.4, width * 0.52, height * 0.18, unit * 0.08)
              context.fill()
              context.strokeStyle = '#69482f'
              context.stroke()
              context.fillStyle = '#7d423a'
              context.fillRect(left + width * 0.47, top + height * 0.44, width * 0.06, height * 0.1)
              break
            case 'plant':
              drawPlant()
              break
            case 'lamp': {
              const cx = left + width * 0.5
              context.fillStyle = 'rgba(36,31,34,.18)'
              ellipsePath(context, cx, top + height * 0.9, unit * 0.34, unit * 0.1)
              context.fill()
              context.fillStyle = '#8b7861'
              context.fillRect(cx - unit * 0.05, top + height * 0.32, unit * 0.1, height * 0.5)
              context.fillStyle = '#d5b879'
              context.beginPath()
              context.moveTo(cx - unit * 0.32, top + height * 0.42)
              context.lineTo(cx - unit * 0.2, top + height * 0.08)
              context.lineTo(cx + unit * 0.2, top + height * 0.08)
              context.lineTo(cx + unit * 0.32, top + height * 0.42)
              context.closePath()
              context.fill()
              context.strokeStyle = '#9b7c4c'
              context.stroke()
              break
            }
            case 'bed': {
              box(left + width * 0.04, top + height * 0.08, width * 0.92, height * 0.86, '#785541', '#563f36')
              context.fillStyle = '#5c4337'
              roundedRectPath(context, left + width * 0.08, top + height * 0.08, width * 0.84, height * 0.2, unit * 0.08)
              context.fill()
              context.fillStyle = '#fff6e8'
              roundedRectPath(context, left + width * 0.13, top + height * 0.31, width * 0.31, height * 0.22, unit * 0.1)
              context.fill()
              roundedRectPath(context, left + width * 0.56, top + height * 0.31, width * 0.31, height * 0.22, unit * 0.1)
              context.fill()
              context.fillStyle = '#7786a6'
              roundedRectPath(context, left + width * 0.1, top + height * 0.49, width * 0.8, height * 0.31, unit * 0.12)
              context.fill()
              context.strokeStyle = 'rgba(255,255,255,.5)'
              context.beginPath()
              context.moveTo(left + width * 0.12, top + height * 0.54)
              context.lineTo(left + width * 0.88, top + height * 0.54)
              context.stroke()
              break
            }
            case 'nightstand':
              box(left + width * 0.12, top + height * 0.18, width * 0.76, height * 0.72, '#9a704f', '#765338')
              context.fillStyle = '#e9c78e'
              context.fillRect(left + width * 0.28, top + height * 0.48, width * 0.44, height * 0.06)
              context.fillStyle = '#d5b879'
              context.beginPath()
              context.arc(left + width * 0.5, top + height * 0.25, unit * 0.16, Math.PI, 0)
              context.lineTo(left + width * 0.5 + unit * 0.16, top + height * 0.39)
              context.lineTo(left + width * 0.5 - unit * 0.16, top + height * 0.39)
              context.closePath()
              context.fill()
              break
            case 'bookshelf':
              box(left + width * 0.04, top + height * 0.04, width * 0.92, height * 0.92, '#76523c', '#513d34')
              for (let shelf = 0; shelf < 3; shelf += 1) {
                const sy = top + height * (0.3 + shelf * 0.2)
                context.fillStyle = '#d2ad7c'
                context.fillRect(left + width * 0.12, sy, width * 0.76, Math.max(2, unit * 0.045))
                for (let book = 0; book < 4; book += 1) {
                  context.fillStyle = ['#b9564c', '#557b8b', '#c69a54', '#6b805c'][(book + shelf) % 4]
                  context.fillRect(left + width * (0.16 + book * 0.17), sy - height * 0.15, width * 0.12, height * 0.14)
                }
              }
              break
            case 'bathtub': {
              context.fillStyle = 'rgba(36,31,34,.18)'
              ellipsePath(context, left + width * 0.52, top + height * 0.88, width * 0.5, height * 0.15)
              context.fill()
              context.fillStyle = '#7faab0'
              roundedRectPath(context, left + width * 0.04, top + height * 0.22, width * 0.92, height * 0.7, unit * 0.25)
              context.fill()
              context.fillStyle = '#f5fbfb'
              roundedRectPath(context, left + width * 0.11, top + height * 0.15, width * 0.78, height * 0.56, unit * 0.22)
              context.fill()
              context.fillStyle = '#b9e2e4'
              roundedRectPath(context, left + width * 0.2, top + height * 0.23, width * 0.6, height * 0.38, unit * 0.18)
              context.fill()
              context.strokeStyle = 'rgba(255,255,255,.85)'
              context.beginPath()
              context.moveTo(left + width * 0.2, top + height * 0.27)
              context.lineTo(left + width * 0.78, top + height * 0.27)
              context.stroke()
              break
            }
            case 'vanity':
              box(left + width * 0.05, top + height * 0.2, width * 0.9, height * 0.72, '#8e9da0', '#66797c')
              context.fillStyle = '#d6e5e5'
              roundedRectPath(context, left + width * 0.16, top + height * 0.2, width * 0.68, height * 0.28, unit * 0.08)
              context.fill()
              context.strokeStyle = '#5f7c80'
              context.stroke()
              context.fillStyle = '#f6ffff'
              ellipsePath(context, left + width * 0.5, top + height * 0.31, width * 0.16, height * 0.06)
              context.fill()
              context.strokeStyle = '#94adb0'
              context.stroke()
              break
            case 'towel-rack':
              context.fillStyle = 'rgba(36,31,34,.15)'
              ellipsePath(context, left + width / 2, top + height * 0.9, width * 0.42, height * 0.1)
              context.fill()
              context.fillStyle = '#8b9698'
              context.fillRect(left + width * 0.18, top + height * 0.26, width * 0.64, unit * 0.06)
              context.fillRect(left + width * 0.25, top + height * 0.2, unit * 0.05, height * 0.55)
              context.fillRect(left + width * 0.7, top + height * 0.2, unit * 0.05, height * 0.55)
              context.fillStyle = '#f5fbf7'
              roundedRectPath(context, left + width * 0.25, top + height * 0.3, width * 0.5, height * 0.43, 3)
              context.fill()
              context.strokeStyle = '#a4b9b7'
              context.stroke()
              break
            case 'hamper':
              box(left + width * 0.12, top + height * 0.15, width * 0.76, height * 0.75, '#b1845b', '#896344')
              context.fillStyle = '#ecd6b6'
              context.fillRect(left + width * 0.22, top + height * 0.42, width * 0.56, height * 0.04)
              context.fillStyle = '#b46f89'
              context.fillRect(left + width * 0.3, top + height * 0.31, width * 0.26, height * 0.13)
              break
            case 'refrigerator':
              box(left + width * 0.08, top + height * 0.04, width * 0.84, height * 0.92, '#d7e2e2', '#a8b7b8', '#788b8d')
              context.strokeStyle = '#87999a'
              context.beginPath()
              context.moveTo(left + width * 0.12, top + height * 0.54)
              context.lineTo(left + width * 0.88, top + height * 0.54)
              context.stroke()
              context.fillStyle = '#75888a'
              context.fillRect(left + width * 0.76, top + height * 0.2, unit * 0.05, height * 0.2)
              context.fillRect(left + width * 0.76, top + height * 0.62, unit * 0.05, height * 0.18)
              break
            case 'counter':
              box(left + width * 0.04, top + height * 0.12, width * 0.92, height * 0.82, '#b8885e', '#805b40')
              context.fillStyle = '#e0cfb2'
              context.fillRect(left + width * 0.02, top + height * 0.28, width * 0.96, height * 0.22)
              context.fillStyle = 'rgba(255,255,255,.55)'
              context.fillRect(left + width * 0.04, top + height * 0.28, width * 0.92, Math.max(2, unit * 0.05))
              break
            case 'stove':
              box(left + width * 0.04, top + height * 0.12, width * 0.92, height * 0.82, '#7b8587', '#596467')
              context.fillStyle = '#e7ece9'
              context.fillRect(left + width * 0.06, top + height * 0.28, width * 0.88, height * 0.23)
              for (let burner = 0; burner < 4; burner += 1) {
                const bx = left + width * (0.27 + (burner % 2) * 0.45)
                const by = top + height * (0.34 + Math.floor(burner / 2) * 0.11)
                context.strokeStyle = '#515b5e'
                context.lineWidth = 2
                context.beginPath()
                context.arc(bx, by, unit * 0.1, 0, Math.PI * 2)
                context.stroke()
              }
              context.fillStyle = '#d7e1df'
              context.fillRect(left + width * 0.22, top + height * 0.65, width * 0.56, height * 0.12)
              break
            case 'table':
              box(left + width * 0.08, top + height * 0.1, width * 0.84, height * 0.8, '#b88655', '#815a3d')
              context.fillStyle = '#527168'
              roundedRectPath(context, left + width * 0.12, top + height * 0.02, width * 0.2, height * 0.2, unit * 0.05)
              context.fill()
              roundedRectPath(context, left + width * 0.68, top + height * 0.02, width * 0.2, height * 0.2, unit * 0.05)
              context.fill()
              roundedRectPath(context, left + width * 0.12, top + height * 0.76, width * 0.2, height * 0.2, unit * 0.05)
              context.fill()
              roundedRectPath(context, left + width * 0.68, top + height * 0.76, width * 0.2, height * 0.2, unit * 0.05)
              context.fill()
              context.fillStyle = '#e3be8a'
              roundedRectPath(context, left + width * 0.15, top + height * 0.34, width * 0.7, height * 0.25, unit * 0.09)
              context.fill()
              context.strokeStyle = '#704d37'
              context.stroke()
              context.fillStyle = '#718f78'
              context.fillRect(left + width * 0.42, top + height * 0.39, width * 0.16, height * 0.12)
              context.fillStyle = '#f2eee2'
              context.beginPath()
              context.arc(left + width * 0.5, top + height * 0.45, unit * 0.055, 0, Math.PI * 2)
              context.fill()
              break
            default:
              break
          }
          const entryPoints = [
            ...room.doors.map((door) => ({ col: door.col, row: door.row })),
            ...(room.windows || []).map((window) => ({ col: window.col, row: 0 })),
          ]
          const isBarricadingEntry = ['couch', 'bookshelf'].includes(prop.kind)
            && entryPoints.some((entry) => furnitureNearEntry(prop, entry.col, entry.row))
          if (isBarricadingEntry) {
            const durability = Number.isInteger(prop.durability) ? prop.durability : FURNITURE_DURABILITY
            context.strokeStyle = durability > 0 ? 'rgba(248,192,74,.95)' : 'rgba(210,82,82,.9)'
            context.lineWidth = 3
            context.strokeRect(left - 2, top - 2, width + 4, height + 4)
            context.fillStyle = '#303d49'
            context.fillRect(left + width * 0.18, top - 9, width * 0.64, 5)
            context.fillStyle = durability > 1 ? '#66c875' : durability === 1 ? '#f1b94c' : '#d85252'
            context.fillRect(left + width * 0.2, top - 8, width * 0.6 * durability / FURNITURE_DURABILITY, 3)
            context.font = 'bold 8px system-ui'
            context.textAlign = 'center'
            context.fillStyle = '#553d17'
            context.fillText(`BARRICADE ${durability}/${FURNITURE_DURABILITY}`, left + width / 2, top - 13)
          }
          if (rearrangeMode && rearrangeSelection?.kind === 'furniture' && rearrangeSelection.id === prop.id) {
            context.strokeStyle = '#3e74ef'
            context.lineWidth = 3
            context.setLineDash([5, 3])
            context.strokeRect(left - 4, top - 4, width + 8, height + 8)
            context.setLineDash([])
          }
          return
        }

        if (object.type === 'item') {
          const type = itemType(object.item)
          const color = itemColor(object.item)
          const itemKey = `${Math.floor(object.col)}:${Math.floor(object.row)}`
          if (rearrangeMode && rearrangeSelection?.kind === 'item' && rearrangeSelection.key === itemKey) {
            context.strokeStyle = '#3e74ef'
            context.lineWidth = 3
            context.setLineDash([5, 3])
            context.strokeRect(point.x - metrics.tileWidth * 0.46, point.y - metrics.tileHeight * 0.46, metrics.tileWidth * 0.92, metrics.tileHeight * 0.92)
            context.setLineDash([])
          }
          if (type === 'Rug') {
            drawFloorTile(point.x, point.y, color, '#f4cbb4')
          } else if (type === 'Desk') {
            const deskWidth = metrics.tileWidth * 0.62
            const deskHeight = metrics.tileHeight * 0.34
            const deskX = point.x - deskWidth / 2
            const deskY = point.y - deskHeight
            context.fillStyle = '#61452f'
            context.fillRect(deskX, deskY + deskHeight * 0.52, deskWidth, deskHeight * 0.48)
            context.fillStyle = color
            context.fillRect(deskX, deskY, deskWidth, deskHeight * 0.52)
            context.strokeStyle = '#493625'
            context.strokeRect(deskX, deskY, deskWidth, deskHeight)
          } else if (type === 'Plant') {
            const plantSize = Math.min(metrics.tileWidth, metrics.tileHeight)
            context.fillStyle = '#bd7650'
            context.fillRect(point.x - plantSize * 0.13, point.y - plantSize * 0.25, plantSize * 0.26, plantSize * 0.25)
            context.fillStyle = '#397e4d'
            context.beginPath()
            context.arc(point.x, point.y - plantSize * 0.34, plantSize * 0.17, 0, Math.PI * 2)
            context.fill()
            context.beginPath()
            context.arc(point.x - plantSize * 0.1, point.y - plantSize * 0.25, plantSize * 0.12, 0, Math.PI * 2)
            context.fill()
          } else {
            const durability = Number.isInteger(object.item?.durability) ? object.item.durability : BARRICADE_DURABILITY
            const barrierWidth = metrics.tileWidth * 0.72
            const barrierHeight = metrics.tileHeight * 0.34
            context.globalAlpha = durability > 0 ? 1 : 0.55
            context.fillStyle = color
            context.fillRect(point.x - barrierWidth / 2, point.y - barrierHeight, barrierWidth, barrierHeight * 0.75)
            context.fillStyle = '#7b8793'
            context.fillRect(point.x - barrierWidth / 2, point.y - barrierHeight, barrierWidth, barrierHeight * 0.25)
            context.strokeStyle = '#444e58'
            context.lineWidth = 1
            context.strokeRect(point.x - barrierWidth / 2, point.y - barrierHeight, barrierWidth, barrierHeight)
            context.fillStyle = '#eec666'
            context.fillRect(point.x - barrierWidth * 0.25, point.y - barrierHeight * 0.55, barrierWidth * 0.18, barrierHeight * 0.35)
            context.fillRect(point.x + barrierWidth * 0.07, point.y - barrierHeight * 0.55, barrierWidth * 0.18, barrierHeight * 0.35)
            context.globalAlpha = 1
            context.fillStyle = '#303d49'
            context.fillRect(point.x - barrierWidth * 0.42, point.y - barrierHeight, barrierWidth * 0.84, 4)
            context.fillStyle = durability > 1 ? '#66c875' : durability === 1 ? '#f1b94c' : '#d85252'
            context.fillRect(point.x - barrierWidth * 0.38, point.y - barrierHeight + 1, barrierWidth * 0.76 * durability / BARRICADE_DURABILITY, 2)
            if (durability < BARRICADE_DURABILITY) {
              context.strokeStyle = '#403b38'
              context.lineWidth = 1.5
              context.beginPath()
              context.moveTo(point.x, point.y - barrierHeight)
              context.lineTo(point.x - barrierWidth * 0.1, point.y - barrierHeight * 0.55)
              context.lineTo(point.x + barrierWidth * 0.08, point.y - barrierHeight * 0.15)
              context.stroke()
            }
          }
          return
        }

        const { spot } = object
        const shakeX = spot.id === 'closet' && (worldData.closetThreat || 0) >= 70
          ? Math.sin(performance.now() / 35) * 3
          : 0
        const spotX = point.x + shakeX
        const isActive = engine.activeSpot === spot.id
        context.fillStyle = isActive ? '#fff1aa' : 'rgba(255,255,255,.86)'
        ellipsePath(context, spotX, point.y - 7, 17, 7)
        context.fill()
        context.font = '19px system-ui'
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        const icon = spot.id === 'quest-board' ? '📋'
          : spot.id === 'work-laptop' ? '💻'
          : spot.id === 'pet' ? '🐾'
          : spot.id === 'closet' ? '🚪'
            : spot.id === 'build' ? '🛠️'
              : spot.id === 'self-care' ? '🫧'
                : spot.id === 'prep-counter' ? '🥣'
              : spot.id === 'car' ? '🚗'
                : spot.id === 'errand' ? '🛒' : '🏠'
        context.fillText(icon, spotX, point.y - 17)
        context.font = 'bold 9px system-ui'
        context.fillStyle = '#263746'
        context.fillText(spot.title, spotX, point.y + 8)
        if (spot.id === 'work-laptop') {
          context.font = 'bold 8px system-ui'
          context.fillStyle = isActive ? '#29488e' : '#53647b'
          context.fillText('[E / Tap] Work Side-Scroller', spotX, point.y + 19)
        }
      })

      if (animateDefense && inside) {
        engine.hazards.forEach((hazard) => {
          const point = gridToScreen(hazard.col, hazard.row, metrics)
          context.fillStyle = hazard.breached ? '#d55350' : '#5a3e78'
          context.beginPath()
          context.arc(point.x, point.y, 12, 0, Math.PI * 2)
          context.fill()
          context.fillStyle = '#fff'
          context.font = 'bold 13px system-ui'
          context.textAlign = 'center'
          context.textBaseline = 'middle'
          context.fillText(hazard.breached ? '!' : '⚒', point.x, point.y)
          if (!hazard.breached) {
            const barWidth = Math.max(24, metrics.tileWidth * 0.62)
            const barY = point.y - 24
            context.fillStyle = 'rgba(32,42,52,.85)'
            context.fillRect(point.x - barWidth / 2, barY, barWidth, 5)
            context.fillStyle = hazard.breachLayer === 'wall' ? '#e57563' : '#f0bd5e'
            context.fillRect(point.x - barWidth / 2, barY, barWidth * Math.min(1, hazard.breachProgress / 0.9), 5)
            context.font = 'bold 7px system-ui'
            context.fillStyle = '#263746'
            context.fillText(`${hazard.breachLayer.toUpperCase()} ${Math.ceil(0.9 - hazard.breachProgress)}s`, point.x, barY - 5)
          }
        })
      }
    }

    const drawZoneGame = (width, height, elapsed, timestamp) => {
      const isDriving = selectedZone === 'car'
      context.fillStyle = isDriving ? '#4b5964' : '#d5ebd7'
      context.fillRect(0, 0, width, height)
      if (isDriving) {
        context.fillStyle = '#79858b'
        context.fillRect(width * 0.12, 0, width * 0.76, height)
        context.strokeStyle = '#f6e8ac'
        context.lineWidth = 3
        context.setLineDash([18, 14])
        context.beginPath()
        context.moveTo(width / 2, 0)
        context.lineTo(width / 2, height)
        context.stroke()
        context.setLineDash([])
      } else {
        context.fillStyle = '#e7dabd'
        context.fillRect(width * 0.08, height * 0.08, width * 0.84, height * 0.82)
        context.fillStyle = '#b9dbb3'
        context.fillRect(width * 0.1, height * 0.12, width * 0.8, height * 0.14)
        context.fillStyle = '#d2c49f'
        context.fillRect(width * 0.1, height * 0.3, width * 0.8, height * 0.58)
      }

      const pointerX = Number(canvas.dataset.playerX)
      if (Number.isFinite(pointerX)) engine.playerX += (pointerX - engine.playerX) * Math.min(elapsed * 10, 1)
      if (isRunning && (isDriving || engine.tokenCount < 5) && timestamp - engine.spawnTime > 800) {
        engine.spawnTime = timestamp
        const type = isDriving
          ? Math.random() < 0.45 ? 'obstacle' : Math.random() < 0.5 ? 'fuel' : 'errand'
          : 'errand'
        engine.things.push({
          x: 0.12 + Math.random() * 0.76,
          y: -16,
          speed: 90 + Math.random() * 65,
          type,
          label: type === 'obstacle'
            ? '🚧'
            : type === 'fuel' ? '⛽' : ['🥕', '🍎', '🥛'][Math.floor(Math.random() * 3)],
        })
      }

      const playerY = height * 0.83
      const playerWidth = isDriving ? 38 : 54
      const playerHeight = isDriving ? 56 : 30
      const playerLeft = engine.playerX * width - playerWidth / 2
      engine.things = engine.things.filter((thing) => {
        if (isRunning) thing.y += thing.speed * elapsed
        const overlaps = thing.y + 13 >= playerY
          && thing.y - 13 <= playerY + playerHeight
          && thing.x * width + 15 >= playerLeft
          && thing.x * width - 15 <= playerLeft + playerWidth
        if (overlaps) {
          if (isDriving && thing.type === 'obstacle') {
            setWorldNotice('You clipped a road hazard. Keep steering to avoid the next one.')
          } else {
            if (isDriving) {
              engine.tokenCount += 1
              setWorldScore(engine.tokenCount)
              setWorldNotice(thing.type === 'fuel' ? 'Fuel collected! Keep an eye out for errand tokens.' : 'Errand token collected!')
            } else if (engine.tokenCount < 5) {
              engine.tokenCount += 1
              setWorldScore(engine.tokenCount)
              setWorldNotice(engine.tokenCount === 5 ? 'Errand complete! You picked up all five items.' : `Item picked up: ${engine.tokenCount} of 5.`)
            }
          }
          return false
        }
        return thing.y < height + 20
      })
      engine.things.forEach((thing) => {
        context.font = '25px system-ui'
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillText(thing.label, thing.x * width, thing.y)
      })
      context.fillStyle = isDriving ? '#4d9dd1' : '#455b6a'
      roundedRectPath(context, playerLeft, playerY, playerWidth, playerHeight, 9)
      context.fill()
      context.fillStyle = '#fff'
      context.font = '18px system-ui'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(isDriving ? '🚙' : '🛒', engine.playerX * width, playerY + playerHeight / 2)
    }

    const drawBossFight = (width, height, elapsed, timestamp) => {
      const boss = engine.boss
      if (!boss || boss.ended) return
      const room = HOUSE_ROOMS.bedroom
      const metrics = roomMetrics(width, height)
      const roomWidth = roomGrid.columns * metrics.tileWidth
      const roomHeight = roomGrid.rows * metrics.tileHeight
      context.fillStyle = '#29243b'
      context.fillRect(0, 0, width, height)
      context.fillStyle = room.wall
      context.fillRect(metrics.originX, metrics.originY - metrics.wallHeight, roomWidth, metrics.wallHeight)
      context.fillStyle = room.floor[0]
      context.fillRect(metrics.originX, metrics.originY, roomWidth, roomHeight)
      for (let row = 0; row < roomGrid.rows; row += 1) {
        for (let col = 0; col < roomGrid.columns; col += 1) {
          const point = gridToScreen(col + 0.5, row + 0.5, metrics)
          context.fillStyle = (col + row) % 2 ? room.floor[1] : room.floor[0]
          context.fillRect(point.x - metrics.tileWidth / 2, point.y - metrics.tileHeight / 2, metrics.tileWidth, metrics.tileHeight)
          context.strokeStyle = 'rgba(57,43,76,.14)'
          context.strokeRect(point.x - metrics.tileWidth / 2, point.y - metrics.tileHeight / 2, metrics.tileWidth, metrics.tileHeight)
        }
      }

      Object.entries(roomItems || {}).forEach(([key, item]) => {
        if (itemType(item) !== 'Barricade' || (item.durability ?? BARRICADE_DURABILITY) <= 0) return
        const [col, row] = key.split(':').map(Number)
        const point = gridToScreen(col + 0.5, row + 0.5, metrics)
        context.fillStyle = itemColor(item)
        context.fillRect(point.x - metrics.tileWidth * 0.36, point.y - metrics.tileHeight * 0.23, metrics.tileWidth * 0.72, metrics.tileHeight * 0.38)
        context.strokeStyle = '#37424b'
        context.lineWidth = 2
        context.strokeRect(point.x - metrics.tileWidth * 0.36, point.y - metrics.tileHeight * 0.23, metrics.tileWidth * 0.72, metrics.tileHeight * 0.38)
      })

      const stepX = (engine.keys.has('ArrowRight') || engine.keys.has('d') ? 1 : 0)
        - (engine.keys.has('ArrowLeft') || engine.keys.has('a') ? 1 : 0)
      const stepY = (engine.keys.has('ArrowDown') || engine.keys.has('s') ? 1 : 0)
        - (engine.keys.has('ArrowUp') || engine.keys.has('w') ? 1 : 0)
      const stepLength = Math.hypot(stepX, stepY) || 1
      boss.player.x = Math.max(0.08, Math.min(0.92, boss.player.x + (stepX / stepLength) * elapsed * 0.62))
      boss.player.y = Math.max(0.48, Math.min(0.91, boss.player.y + (stepY / stepLength) * elapsed * 0.62))
      boss.x = 0.5 + Math.sin(timestamp / 900) * 0.2
      boss.y = 0.28 + Math.sin(timestamp / 550) * 0.025

      if (timestamp - boss.lastPlayerShot > 240 && (engine.keys.has(' ') || engine.keys.has('space') || boss.fireRequested)) {
        boss.lastPlayerShot = timestamp
        boss.fireRequested = false
        const boosted = worldData.companion?.buff === 'boss-attack' && worldData.companion.buffUntil > Date.now()
        const focusBoost = (worldData.boosterSlots || []).filter((slot) => slot === 'focus-spark').length * 5
        const damageMultiplier = boss.overdriveUntil > Date.now() ? 2 : 1
        boss.playerShots.push({ x: boss.player.x, y: boss.player.y - 0.04, dy: -0.95, damage: ((boosted ? 12.5 : 10) + focusBoost) * damageMultiplier })
      }
      if (timestamp - boss.lastBossShot > 950) {
        boss.lastBossShot = timestamp
        const dx = boss.player.x - boss.x
        const dy = boss.player.y - boss.y
        const length = Math.hypot(dx, dy) || 1
        boss.bossShots.push({ x: boss.x, y: boss.y + 0.04, dx: dx / length, dy: dy / length, speed: 0.34 })
      }
      boss.playerShots = boss.playerShots.filter((shot) => {
        shot.y += shot.dy * elapsed
        if (Math.hypot((shot.x - boss.x) * width, (shot.y - boss.y) * height) < 33) {
          boss.hp = Math.max(0, boss.hp - shot.damage)
          return false
        }
        return shot.y > 0
      })
      boss.bossShots = boss.bossShots.filter((shot) => {
        shot.x += shot.dx * shot.speed * elapsed
        shot.y += shot.dy * shot.speed * elapsed
        let hitsBarricade = false
        for (const [key, item] of Object.entries(roomItems || {})) {
          const durability = Number.isInteger(item?.durability) ? item.durability : BARRICADE_DURABILITY
          if (itemType(item) !== 'Barricade' || durability <= 0) continue
          const [col, row] = key.split(':').map(Number)
          const point = gridToScreen(col + 0.5, row + 0.5, metrics)
          if (
            Math.abs(shot.x * width - point.x) < metrics.tileWidth * 0.38
            && Math.abs(shot.y * height - point.y) < metrics.tileHeight * 0.3
          ) {
            hitsBarricade = true
            const rooms = { ...worldData.rooms }
            rooms.bedroom = {
              ...rooms.bedroom,
              items: { ...roomItems, [key]: { ...item, durability: durability - 1 } },
            }
            commitWorldData({ ...worldData, rooms })
            setWorldNotice(durability === 1 ? 'A barricade absorbed the shot and broke!' : `A barricade absorbed the boss shot (${durability - 1} durability left).`)
            break
          }
        }
        if (hitsBarricade) return false
        if (
          Math.hypot((shot.x - boss.player.x) * width, (shot.y - boss.player.y) * height) < 20
          && timestamp - boss.lastHitAt > 700
        ) {
          boss.lastHitAt = timestamp
          if (boss.focusShieldHits > 0) {
            boss.focusShieldHits -= 1
            setWorldNotice(`Focus Shield absorbed a hit (${boss.focusShieldHits} charge${boss.focusShieldHits === 1 ? '' : 's'} left).`)
          } else {
            boss.playerHp = Math.max(0, boss.playerHp - 12)
            setWorldNotice(`The villain struck you. ${boss.playerHp} health remains.`)
          }
          return false
        }
        return shot.x > -0.1 && shot.x < 1.1 && shot.y > -0.1 && shot.y < 1.1
      })
      const companion = worldData.companion || makeDefaultCompanion()
      if (!companion.isHiding && timestamp - (boss.lastPetAttackAt || 0) > 1100) {
        boss.lastPetAttackAt = timestamp
        const treatBoost = (worldData.boosterSlots || []).filter((slot) => slot === 'pet-treat').length * 4
        const petMultiplier = (boss.petRally ? 3 : 1) * (boss.overdriveUntil > Date.now() ? 2 : 1)
        boss.hp = Math.max(0, boss.hp - (4 + treatBoost) * petMultiplier)
      }
      if (boss.hp <= 0) {
        boss.ended = true
        finishBossFight(true)
        return
      }
      if (boss.playerHp <= 0) {
        boss.ended = true
        finishBossFight(false)
        return
      }

      const bossX = boss.x * width
      const bossY = boss.y * height
      context.fillStyle = 'rgba(35,21,48,.25)'
      ellipsePath(context, bossX, bossY + 28, 38, 13)
      context.fill()
      context.fillStyle = '#44334f'
      ellipsePath(context, bossX, bossY, 34, 29)
      context.fill()
      context.fillStyle = '#b58bd0'
      ellipsePath(context, bossX, bossY - 5, 25, 20)
      context.fill()
      context.fillStyle = '#f1d8ff'
      context.beginPath()
      context.arc(bossX - 10, bossY - 4, 4, 0, Math.PI * 2)
      context.arc(bossX + 10, bossY - 4, 4, 0, Math.PI * 2)
      context.fill()
      context.fillStyle = '#4b2d62'
      context.fillRect(bossX - 43, bossY - 50, 86, 7)
      context.fillStyle = '#e05e74'
      context.fillRect(bossX - 41, bossY - 48, 82 * boss.hp / boss.maxHp, 3)
      context.fillStyle = '#fff'
      context.font = 'bold 12px system-ui'
      context.textAlign = 'center'
      context.fillText('CLOSET VILLAIN', bossX, bossY - 59)

      boss.playerShots.forEach((shot) => {
        context.fillStyle = '#ffe079'
        context.beginPath()
        context.arc(shot.x * width, shot.y * height, 5, 0, Math.PI * 2)
        context.fill()
      })
      boss.bossShots.forEach((shot) => {
        context.fillStyle = '#a64cba'
        context.beginPath()
        context.arc(shot.x * width, shot.y * height, 8, 0, Math.PI * 2)
        context.fill()
      })
      if (!companion.isHiding) {
        const pet = petById[companion.activePetId] || STARTER_PETS[0]
        context.font = '25px system-ui'
        context.textAlign = 'center'
        context.fillText(pet.emoji, boss.player.x * width - 25, boss.player.y * height + 5)
      }
      context.fillStyle = '#4268d5'
      roundedRectPath(context, boss.player.x * width - 12, boss.player.y * height - 19, 24, 34, 8)
      context.fill()
      context.fillStyle = '#f0bd91'
      context.beginPath()
      context.arc(boss.player.x * width, boss.player.y * height - 23, 8, 0, Math.PI * 2)
      context.fill()
      context.fillStyle = '#263746'
      context.font = 'bold 12px system-ui'
      context.textAlign = 'left'
      context.fillText(`Your HP: ${boss.playerHp}`, metrics.originX + 8, metrics.originY + roomHeight - 14)
    }

    const draw = (timestamp) => {
      const rect = canvas.getBoundingClientRect()
      const width = rect.width
      const height = rect.height
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        if (animateDefense || animateWorld || animateMinigame || animateBoss) frameId = window.requestAnimationFrame(draw)
        return
      }
      const pixelRatio = window.devicePixelRatio || 1
      const pixelWidth = Math.round(width * pixelRatio)
      const pixelHeight = Math.round(height * pixelRatio)
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth
        canvas.height = pixelHeight
      }
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
      const elapsed = previousTime ? Math.min((timestamp - previousTime) / 1000, 0.05) : 0
      previousTime = timestamp
      context.clearRect(0, 0, width, height)

      if (animateWorld) {
        const player = engine.player
        let dc = 0
        let dr = 0
        if (engine.keys.has('ArrowUp') || engine.keys.has('w')) dr -= 1
        if (engine.keys.has('ArrowDown') || engine.keys.has('s')) dr += 1
        if (engine.keys.has('ArrowLeft') || engine.keys.has('a')) dc -= 1
        if (engine.keys.has('ArrowRight') || engine.keys.has('d')) dc += 1
        const keyboardWalking = dc !== 0 || dr !== 0
        if (keyboardWalking) {
          engine.path = []
          const magnitude = Math.hypot(dc, dr)
          dc /= magnitude
          dr /= magnitude
        } else if (engine.path.length) {
          const next = engine.path[0]
          dc = next.col - player.col
          dr = next.row - player.row
          const distance = Math.hypot(dc, dr)
          if (distance < 0.035) {
            player.col = next.col
            player.row = next.row
            engine.path.shift()
            dc = 0
            dr = 0
          } else {
            dc /= distance
            dr /= distance
          }
        }

        const speed = 2.8 * elapsed
        const activeGrid = worldMap === 'inside' ? roomGrid : outsideGrid
        const isBlocked = (col, row) => {
          if (col < 0.5 || col > activeGrid.columns - 0.5 || row < 0.5 || row > activeGrid.rows - 0.5) return true
          if (worldMap !== 'inside') return false
          const colIndex = Math.floor(col)
          const rowIndex = Math.floor(row)
          if (isRoomDoorTile(currentRoom, colIndex, rowIndex)) return false
          if (isBuiltInFurnitureTile(currentRoom, colIndex, rowIndex, roomFurniture)) return true
          const item = roomItems[`${Math.floor(col)}:${Math.floor(row)}`]
          return isBlockingItem(item)
        }
        const nextCol = player.col + dc * speed
        const nextRow = player.row + dr * speed
        if (!isBlocked(nextCol, player.row)) player.col = nextCol
        if (!isBlocked(player.col, nextRow)) player.row = nextRow

        if (worldMap === 'inside') {
          const roomDoors = HOUSE_ROOMS[currentRoom].doors
          const lockedDoor = roomDoors.find((door) => door.id === engine.doorLock)
          const cooldownComplete = performance.now() >= engine.doorCooldownUntil
          if (lockedDoor && cooldownComplete && Math.hypot(
            player.col - (lockedDoor.col + 0.5),
            player.row - (lockedDoor.row + 0.5),
          ) > 0.7) engine.doorLock = null
          const reachedDoor = !cooldownComplete || engine.doorLock
            ? null
            : roomDoors.find((door) => Math.hypot(
              player.col - (door.col + 0.5),
              player.row - (door.row + 0.5),
            ) < 0.28)
          if (reachedDoor) {
            if (reachedDoor.to === 'outside') {
              launchWorldZone('yard')
            } else {
              enterHouseRoom(reachedDoor.to, reachedDoor.toCol, reachedDoor.toRow, reachedDoor.id)
            }
            return
          }
        }

        const companion = worldData.companion || makeDefaultCompanion()
        const hiddenPetNearby = companion.isHiding
          && companion.hideRoom === currentRoom
          && companion.hideSpot
          && Math.hypot(player.col - companion.hideSpot.col, player.row - companion.hideSpot.row) < 0.72
        const nearbySpot = hiddenPetNearby
          ? { id: 'hidden-pet', title: 'A hiding companion', action: 'Your companion is peeking out. Comfort them to earn Bond XP.' }
          : activeSpots.find((spot) => (
          Math.hypot(player.col - (spot.col + 0.5), player.row - (spot.row + 0.5)) < 0.72
        ))
        const spotId = nearbySpot?.id || null
        if (spotId !== engine.activeSpot) {
          engine.activeSpot = spotId
          setWorldInteraction(nearbySpot)
          if (spotId === 'quest-board') setActiveDrawer('quests')
          if (spotId === 'pet' || spotId === 'closet' || spotId === 'hidden-pet') setActiveDrawer('pet-villain')
          if (spotId === 'build') {
            setBuildMode(true)
            setSelectedRoomItem('Rug')
          }
        }
      }

      if (worldMap === 'inside' && selectedZone !== 'boss') {
        if (animateDefense && timestamp - engine.spawnTime > 1050) {
          engine.spawnTime = timestamp
          const sides = ['back', 'left', 'front', 'right']
          const side = sides[Math.floor(Math.random() * sides.length)]
          const doors = room.doors
            .filter((door) => entrySide(door, 'door') === side)
            .map((door) => ({ kind: 'door', id: door.id, col: door.col, row: door.row }))
          const windows = (room.windows || [])
            .filter((window) => window.wall === side)
            .map((window) => ({ kind: 'window', id: window.id, col: window.col + window.width / 2 - 0.5, row: 0 }))
          const entries = [...doors, ...windows]
          const entry = entries.length ? entries[Math.floor(Math.random() * entries.length)] : {
            kind: 'wall',
            id: side,
            col: side === 'left' ? 0 : side === 'right' ? roomGrid.columns - 1 : Math.floor(Math.random() * roomGrid.columns),
            row: side === 'back' ? 0 : side === 'front' ? roomGrid.rows - 1 : Math.floor(Math.random() * roomGrid.rows),
          }
          const entryCol = entry.kind === 'window' ? entry.col + 0.5 : entry.col + 0.5
          const entryRow = entry.kind === 'window' ? 0.5 : entry.row + 0.5
          engine.hazards.push({
            col: entryCol,
            row: entryRow,
            entryKind: entry.kind,
            entryId: entry.id,
            entryCol,
            entryRow,
            side,
            breached: false,
            breachProgress: 0,
            breachLayer: 'blocker',
            breachTargetId: null,
            lastDamageAt: 0,
            shadow: !defenseMode,
          })
        }
        engine.hazards = engine.hazards.filter((hazard) => {
          if (animateDefense && !hazard.breached) {
            const currentRoomData = worldDataRef.current.rooms[currentRoom]
            const currentItems = currentRoomData.items || {}
            const entryCol = Math.floor(hazard.entryCol)
            const entryRow = Math.floor(hazard.entryRow)
            const blockerEntries = Object.entries(currentItems).filter(([key, item]) => {
              if (itemType(item) !== 'Barricade' || (item.durability ?? BARRICADE_DURABILITY) <= 0) return false
              const [col, row] = key.split(':').map(Number)
              return Math.hypot(col - entryCol, row - entryRow) <= 1.5
            })
            const entryFurniture = roomFurniture.find((prop) => (
              ['couch', 'bookshelf'].includes(prop.kind)
              && furnitureNearEntry(prop, entryCol, entryRow)
              && (Number.isInteger(prop.durability) ? prop.durability : FURNITURE_DURABILITY) > 0
            ))
            let layer = 'blocker'
            let targetId = null
            let targetKey = null
            if (blockerEntries.length) {
              targetKey = blockerEntries[0][0]
            } else if (entryFurniture) {
              targetId = entryFurniture.id
            } else if (hazard.entryKind !== 'wall') {
              const entriesHealth = normalizeRoomEntryHealth(currentRoom, currentRoomData.entryHealth)
              const health = entriesHealth[hazard.entryKind === 'door' ? 'doors' : 'windows'][hazard.entryId]
              if (health > 0) {
                layer = hazard.entryKind
                targetId = hazard.entryId
              } else {
                layer = 'wall'
                targetId = hazard.side
              }
            } else {
              layer = 'wall'
              targetId = hazard.side
            }
            if (hazard.breachLayer !== layer || hazard.breachTargetId !== (targetKey || targetId)) {
              hazard.breachLayer = layer
              hazard.breachTargetId = targetKey || targetId
              hazard.breachProgress = 0
            }
            hazard.breachProgress += elapsed
            if (hazard.breachProgress >= 0.9) {
              hazard.breachProgress = 0
              let rooms = worldDataRef.current.rooms
              if (layer === 'blocker' && targetKey) {
                const item = currentItems[targetKey]
                const durability = Math.max(0, (item.durability ?? BARRICADE_DURABILITY) - 1)
                rooms = {
                  ...rooms,
                  [currentRoom]: {
                    ...currentRoomData,
                    items: { ...currentItems, [targetKey]: { ...item, durability } },
                  },
                }
                setWorldNotice(durability
                  ? `A barricade is holding the breach (${durability} durability left).`
                  : 'A placed barricade broke. The threat is working on the entry.')
              } else if (layer === 'blocker' && targetId) {
                const furniture = {
                  ...currentRoomData.furniture,
                  [targetId]: {
                    col: entryFurniture.col,
                    row: entryFurniture.row,
                    durability: Math.max(0, (entryFurniture.durability ?? FURNITURE_DURABILITY) - 1),
                  },
                }
                rooms = {
                  ...rooms,
                  [currentRoom]: { ...currentRoomData, furniture },
                }
                setWorldNotice(`Furniture is barricading the entry (${furniture[targetId].durability}/${FURNITURE_DURABILITY} durability).`)
              } else {
                const entryHealth = normalizeRoomEntryHealth(currentRoom, currentRoomData.entryHealth)
                const group = layer === 'wall' ? 'walls' : layer === 'door' ? 'doors' : 'windows'
                const health = Math.max(0, entryHealth[group][targetId] - 1)
                entryHealth[group][targetId] = health
                rooms = { ...rooms, [currentRoom]: { ...currentRoomData, entryHealth } }
                setWorldNotice(layer === 'wall'
                  ? `A room wall is cracking (${health}/${ENTRY_DURABILITY}).`
                  : `The ${layer} is holding the threat (${health}/${ENTRY_DURABILITY}).`)
                if (health === 0 && layer !== 'wall') {
                  hazard.breachLayer = 'wall'
                  hazard.breachTargetId = hazard.side
                } else if (health === 0) {
                  hazard.breached = true
                }
              }
              if (layer === 'blocker' && targetKey) {
                const durability = rooms[currentRoom].items[targetKey].durability
                if (durability === 0) {
                  hazard.breachLayer = hazard.entryKind === 'wall' ? 'wall' : hazard.entryKind
                  hazard.breachTargetId = hazard.entryKind === 'wall' ? hazard.side : hazard.entryId
                }
              } else if (layer === 'blocker' && targetId && rooms[currentRoom].furniture[targetId].durability === 0) {
                hazard.breachLayer = hazard.entryKind === 'wall' ? 'wall' : hazard.entryKind
                hazard.breachTargetId = hazard.entryKind === 'wall' ? hazard.side : hazard.entryId
              }
              commitWorldData({ ...worldDataRef.current, rooms })
            }
            return true
          }
          if (animateDefense && hazard.breached) {
            const dx = roomGrid.columns / 2 - hazard.col
            const dy = roomGrid.rows / 2 - hazard.row
            const distance = Math.hypot(dx, dy)
            if (distance < 0.2) {
              setWorldNotice('A clutter token reached the room center—try clearing them sooner.')
              return false
            }
            const step = Math.min(0.85 * elapsed, distance)
            const proposedCol = Math.max(0.5, Math.min(roomGrid.columns - 0.5, hazard.col + dx / distance * step))
            const proposedRow = Math.max(0.5, Math.min(roomGrid.rows - 0.5, hazard.row + dy / distance * step))
            const nextCol = Math.floor(proposedCol)
            const nextRow = Math.floor(proposedRow)
            const barrierKey = `${nextCol}:${nextRow}`
            const barrier = worldDataRef.current.rooms[currentRoom].items[barrierKey]
            const durability = Number.isInteger(barrier?.durability) ? barrier.durability : BARRICADE_DURABILITY
            if (itemType(barrier) === 'Barricade' && durability > 0) {
              if (timestamp - hazard.lastDamageAt >= 650) {
                hazard.lastDamageAt = timestamp
                const rooms = { ...worldDataRef.current.rooms }
                rooms[currentRoom] = {
                  ...worldDataRef.current.rooms[currentRoom],
                  items: {
                    ...worldDataRef.current.rooms[currentRoom].items,
                    [barrierKey]: { ...barrier, durability: durability - 1 },
                  },
                }
                commitWorldData({ ...worldDataRef.current, rooms })
                setWorldNotice(durability === 1
                  ? 'A barricade broke under the clutter. Rebuild it in Build mode.'
                  : `A barricade took a hit (${durability - 1}/${BARRICADE_DURABILITY} durability left).`)
              }
              return true
            }
            hazard.col = proposedCol
            hazard.row = proposedRow
          }
          return true
        })
        drawRoomWorld(width, height, true)
      } else if (selectedZone === 'map') {
        drawRoomWorld(width, height, false)
      } else if (selectedZone === 'home') {
        drawRoomWorld(width, height, true)
      } else if (selectedZone === 'boss') {
        drawBossFight(width, height, elapsed, timestamp)
      } else {
        drawZoneGame(width, height, elapsed, timestamp)
      }

      if (animateDefense || animateWorld || animateMinigame || animateBoss) frameId = window.requestAnimationFrame(draw)
    }

    draw(performance.now())
    return () => window.cancelAnimationFrame(frameId)
  }, [view, worldMap, currentRoom, selectedZone, defenseMode, roomItems, roomFurniture, rearrangeMode, rearrangeSelection, worldData, isRunning, isLocked, commitWorldData, launchWorldZone, enterHouseRoom, finishBossFight])

  useEffect(() => {
    if (view !== 'world') return undefined

    const handleKeyDown = (event) => {
      const target = event.target
      const engine = worldEngineRef.current
      if (
        selectedZone === 'map'
        && event.key.toLowerCase() === 'e'
        && worldInteractionRef.current
        && !(target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName))
      ) {
        event.preventDefault()
        worldActionRef.current?.()
        return
      }
      if (selectedZone === 'boss' && /^[1-4]$/.test(event.key)) {
        event.preventDefault()
        activateBossBooster(Number(event.key) - 1)
        return
      }
      if (target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(target.tagName)) return

      if (selectedZone === 'boss') {
        const isMove = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'w', 'a', 's', 'd', 'W', 'A', 'S', 'D'].includes(event.key)
        const isFire = event.code === 'Space'
        if (!isMove && !isFire) return
        event.preventDefault()
        engine.keys.add(isFire ? 'space' : event.key.toLowerCase().startsWith('arrow') ? event.key : event.key.toLowerCase())
        return
      }

      if (selectedZone === 'map' && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'w', 'a', 's', 'd', 'W', 'A', 'S', 'D'].includes(event.key)) {
        event.preventDefault()
        engine.keys.add(event.key.toLowerCase().startsWith('arrow') ? event.key : event.key.toLowerCase())
        setWorldInteraction(null)
        return
      }

      if (worldMap !== 'outside' || selectedZone !== 'car' || !isRunning || isLocked) return
      if (!['ArrowLeft', 'ArrowRight', 'a', 'd', 'A', 'D'].includes(event.key)) return
      const canvas = worldCanvasRef.current
      if (!canvas) return
      event.preventDefault()
      const currentX = Number(canvas.dataset.playerX)
      const position = Number.isFinite(currentX) ? currentX : engine.playerX
      const direction = ['ArrowLeft', 'a', 'A'].includes(event.key) ? -1 : 1
      canvas.dataset.playerX = String(Math.max(0.18, Math.min(0.82, position + direction * 0.055)))
    }

    const handleKeyUp = (event) => {
      worldEngineRef.current.keys.delete(event.code === 'Space'
        ? 'space'
        : event.key.toLowerCase().startsWith('arrow') ? event.key : event.key.toLowerCase())
    }
    const clearKeys = () => worldEngineRef.current.keys.clear()

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', clearKeys)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', clearKeys)
      clearKeys()
    }
  }, [view, worldMap, selectedZone, isRunning, isLocked, activateBossBooster])

  useEffect(() => {
    if (view !== 'world') return undefined
    const handleEscape = (event) => {
      if (event.key !== 'Escape') return
      if (activeDrawer) setActiveDrawer('')
      else if (selectedZone === 'boss') finishBossFight(false)
      else if (selectedZone !== 'map' && !isLocked) {
        setSelectedZone('map')
        commitWorldData({ ...worldData, map: 'outside', zone: 'map' })
      }
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [view, activeDrawer, selectedZone, isLocked, commitWorldData, worldData, finishBossFight])

  function handleAddTask(event) {
    event.preventDefault()
    const title = taskTitle.trim()
    if (!title) return

    const task = { id: nextTaskId.current, title, category: taskCategory }
    nextTaskId.current += 1
    const updatedTasks = [...tasks, task]
    setTasks(updatedTasks)
    try {
      window.localStorage.setItem(tasksSaveKey, JSON.stringify(updatedTasks))
      setTaskStorageError('')
    } catch {
      setTaskStorageError('Your browser blocked saving tasks locally. Newly added tasks may not survive a reload.')
    }
    setActiveTaskId(task.id)
    setTaskTitle('')
  }

  function handleDifficultyChange(event) {
    const selectedDifficulty = event.target.value
    setDifficulty(selectedDifficulty)
    if (!isRunning && !isLocked) {
      setSecondsLeft(difficultySeconds[selectedDifficulty])
    }
  }

  function handleStart() {
    if (!activeTask || isLocked || isRunning) return
    timerExpiredRef.current = false
    setScore(0)
    setWorldScore(0)
    setSecondsLeft(difficultySeconds[difficulty])
    timerEndsAt.current = Date.now() + difficultySeconds[difficulty] * 1000
    if (view === 'world' && worldMap === 'outside' && selectedZone === 'car') {
      const engine = worldEngineRef.current
      engine.things = []
      engine.tokenCount = 0
      engine.spawnTime = 0
      engine.playerX = 0.5
      if (worldCanvasRef.current) worldCanvasRef.current.dataset.playerX = '0.5'
      worldCanvasRef.current?.focus()
    } else if (view === 'world' && worldMap === 'outside' && selectedZone === 'errand') {
      const engine = worldEngineRef.current
      engine.things = []
      engine.tokenCount = 0
      engine.spawnTime = 0
      engine.playerX = 0.5
      if (worldCanvasRef.current) worldCanvasRef.current.dataset.playerX = '0.5'
    }
    setIsRunning(true)
  }

  function handleUnlock() {
    setIsLocked(false)
    setSecondsLeft(difficultySeconds[difficulty])
    setScore(0)
    commitWorldData({
      ...worldData,
      points: worldData.points + worldPointsPerUnlock,
      closetThreat: Math.max(0, (worldData.closetThreat || 0) - 15),
    })
    if (activeTask?.category === 'work') launchWorkGame()
  }

  async function handleHypeClick() {
    setQuoteIndex((index) => (index + 1) % quotes.length)
    setLoungeMessage('')
    try {
      const audio = new window.AudioContext()
      await audio.resume()
      const oscillator = audio.createOscillator()
      const gain = audio.createGain()
      const now = audio.currentTime
      oscillator.type = 'sine'
      oscillator.frequency.setValueAtTime(523.25, now)
      oscillator.frequency.setValueAtTime(659.25, now + 0.12)
      oscillator.frequency.setValueAtTime(783.99, now + 0.24)
      gain.gain.setValueAtTime(0.0001, now)
      gain.gain.exponentialRampToValueAtTime(0.18, now + 0.025)
      gain.gain.setValueAtTime(0.18, now + 0.24)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.48)
      oscillator.connect(gain)
      gain.connect(audio.destination)
      oscillator.start(now)
      oscillator.stop(now + 0.5)
      oscillator.onended = () => { void audio.close() }
    } catch {
      setLoungeMessage('Your browser could not play the celebratory beep this time.')
    }
  }

  function movePlayerToPointer(event) {
    const rect = event.currentTarget.getBoundingClientRect()
    const position = (event.clientX - rect.left) / rect.width
    if (canvasRef.current) {
      canvasRef.current.dataset.playerX = String(Math.max(0.06, Math.min(0.94, position)))
    }
  }

  function handleWorldMapChange(map) {
    setWorldMap(map)
    if (map === 'inside') {
      setCurrentRoom('living')
      worldEngineRef.current.player = { col: 7.5, row: 5.5 }
      worldEngineRef.current.roomId = 'living'
      worldEngineRef.current.doorCooldownUntil = 0
    } else {
      worldEngineRef.current.player = { col: 2.5, row: 0.5 }
    }
    setSelectedZone('map')
    setDefenseMode(false)
    setBuildMode(false)
    commitWorldData({ ...worldData, currentRoom: map === 'inside' ? 'living' : currentRoom, map, zone: 'map' })
    const task = tasks.find((candidate) => candidate.category === map)
    if (task) setActiveTaskId(task.id)
    setWorldInteraction(null)
  }

  function handleRoomTab(roomId) {
    if (!HOUSE_ROOM_IDS.includes(roomId)) return
    const engine = worldEngineRef.current
    setCurrentRoom(roomId)
    engine.player = { col: 7.5, row: 5.5 }
    engine.path = []
    engine.keys.clear()
    engine.activeSpot = null
    engine.roomId = roomId
    engine.doorLock = null
    engine.doorCooldownUntil = 0
    setWorldInteraction(null)
    commitWorldData({ ...worldData, currentRoom: roomId })
    setWorldNotice(`Entered ${HOUSE_ROOMS[roomId].name}.`)
  }

  function returnToWorldMap() {
    setSelectedZone('map')
    commitWorldData({ ...worldData, map: 'outside', zone: 'map' })
  }

  function handleWorldPointerMove(event) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (selectedZone === 'boss' && worldEngineRef.current.boss) {
      worldEngineRef.current.boss.player.x = Math.max(0.08, Math.min(0.92, (event.clientX - rect.left) / rect.width))
      worldEngineRef.current.boss.player.y = Math.max(0.48, Math.min(0.91, (event.clientY - rect.top) / rect.height))
      return
    }
    const position = (event.clientX - rect.left) / rect.width
    const minX = worldMap === 'outside' && selectedZone === 'car' ? 0.18 : 0.06
    const maxX = worldMap === 'outside' && selectedZone === 'car' ? 0.82 : 0.94
    event.currentTarget.dataset.playerX = String(Math.max(minX, Math.min(maxX, position)))
  }

  function handleWorldPointerDown(event) {
    const canvas = event.currentTarget
    const rect = canvas.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    if (selectedZone === 'boss' && worldEngineRef.current.boss) {
      const boss = worldEngineRef.current.boss
      boss.player.x = Math.max(0.08, Math.min(0.92, x / rect.width))
      boss.player.y = Math.max(0.48, Math.min(0.91, y / rect.height))
      boss.fireRequested = true
      return
    }
    if (worldMap === 'inside' && selectedZone !== 'boss') {
      if (selectedZone === 'map' && (defenseMode || (worldData.closetThreat || 0) >= 70)) {
        const engine = worldEngineRef.current
        const metrics = roomMetrics(rect.width, rect.height)
        const hazardIndex = engine.hazards.findIndex((hazard) => (
          (() => {
            const point = gridToScreen(hazard.col, hazard.row, metrics)
            return Math.hypot(point.x - x, point.y - y) < 25
          })()
        ))
        if (hazardIndex >= 0) {
          engine.hazards.splice(hazardIndex, 1)
          setWorldScore((current) => current + 1)
          setWorldNotice('Hazard cleared! Nice defense.')
        }
        return
      }

    }

    if (selectedZone !== 'map') return
    const activeGrid = worldMap === 'inside' ? roomGrid : outsideGrid
    const metrics = worldMap === 'inside'
      ? roomMetrics(rect.width, rect.height)
      : outsideMetrics(rect.width, rect.height)
    const { col, row } = screenToGrid(x, y, metrics)
    if (col < 0 || col >= activeGrid.columns || row < 0 || row >= activeGrid.rows) return
    const column = Math.floor(col)
    const rowIndex = Math.floor(row)

    if (worldMap === 'inside' && rearrangeMode) {
      const selected = rearrangeSelection
      if (!selected) {
        const prop = roomFurniture.find((entry) => (
          column >= entry.col && column < entry.col + entry.columns
          && rowIndex >= entry.row && rowIndex < entry.row + entry.rows
        ))
        const key = `${column}:${rowIndex}`
        const item = roomItems[key]
        if (prop) {
          setRearrangeSelection({ kind: 'furniture', id: prop.id })
          setWorldNotice(`Selected ${prop.kind}. Tap an open tile to move it.`)
        } else if (item) {
          setRearrangeSelection({ kind: 'item', key })
          setWorldNotice(`Selected ${itemType(item)}. Tap an open tile to move it.`)
        } else {
          setWorldNotice('Select a piece of furniture or a room item to rearrange.')
        }
        return
      }

      const isReservedCell = (targetCol, targetRow) => (
        HOUSE_ROOMS[currentRoom].doors.some((door) => door.col === targetCol && door.row === targetRow)
        || HOUSE_ROOMS[currentRoom].spots.some((spot) => spot.col === targetCol && spot.row === targetRow)
      )
      const nextFurniture = roomFurniture.map((entry) => ({ ...entry }))
      const nextItems = { ...roomItems }
      if (selected.kind === 'furniture') {
        const propIndex = nextFurniture.findIndex((entry) => entry.id === selected.id)
        const prop = nextFurniture[propIndex]
        if (!prop || (column === prop.col && rowIndex === prop.row)) {
          setRearrangeSelection(null)
          setWorldNotice('Rearrangement selection cleared.')
          return
        }
        const moved = { ...prop, col: column, row: rowIndex }
        const fits = column >= 0 && rowIndex >= 0
          && column + prop.columns <= roomGrid.columns
          && rowIndex + prop.rows <= roomGrid.rows
          && !nextFurniture.some((other, index) => index !== propIndex
            && column < other.col + other.columns && column + prop.columns > other.col
            && rowIndex < other.row + other.rows && rowIndex + prop.rows > other.row)
          && !Object.keys(nextItems).some((key) => {
            const [itemCol, itemRow] = key.split(':').map(Number)
            return itemCol >= column && itemCol < column + prop.columns
              && itemRow >= rowIndex && itemRow < rowIndex + prop.rows
          })
          && !HOUSE_ROOMS[currentRoom].doors.some((door) => (
            door.col >= column && door.col < column + prop.columns
            && door.row >= rowIndex && door.row < rowIndex + prop.rows
          ))
          && !HOUSE_ROOMS[currentRoom].spots.some((spot) => (
            spot.col >= column && spot.col < column + prop.columns
            && spot.row >= rowIndex && spot.row < rowIndex + prop.rows
          ))
          && !(worldEngineRef.current.player.col >= column && worldEngineRef.current.player.col < column + prop.columns
            && worldEngineRef.current.player.row >= rowIndex && worldEngineRef.current.player.row < rowIndex + prop.rows)
        if (!fits) {
          setWorldNotice('That furniture footprint is blocked. Choose open floor away from stations and doorways.')
          return
        }
        nextFurniture[propIndex] = moved
        const start = {
          col: Math.floor(worldEngineRef.current.player.col),
          row: Math.floor(worldEngineRef.current.player.row),
        }
        const blocked = (targetCol, targetRow) => {
          if (isRoomDoorTile(currentRoom, targetCol, targetRow)) return false
          if (nextFurniture.some((entry) => targetCol >= entry.col && targetCol < entry.col + entry.columns
            && targetRow >= entry.row && targetRow < entry.row + entry.rows)) return true
          return isBlockingItem(nextItems[`${targetCol}:${targetRow}`])
        }
        const allDoorsReachable = HOUSE_ROOMS[currentRoom].doors.every((door) => (
          findWalkPath(start, { col: door.col, row: door.row }, blocked, roomGrid).length > 0
          || (start.col === door.col && start.row === door.row)
        ))
        if (!allDoorsReachable) {
          setWorldNotice('Keep a walkable path from your character to every doorway.')
          return
        }
      } else {
        const item = nextItems[selected.key]
        const targetKey = `${column}:${rowIndex}`
        const blocking = isBlockingItem(item)
        const occupied = roomFurniture.some((entry) => column >= entry.col && column < entry.col + entry.columns
          && rowIndex >= entry.row && rowIndex < entry.row + entry.rows)
        if (targetKey !== selected.key && (
          isReservedCell(column, rowIndex) || occupied || nextItems[targetKey]
          || (blocking && Math.floor(worldEngineRef.current.player.col) === column
            && Math.floor(worldEngineRef.current.player.row) === rowIndex)
        )) {
          setWorldNotice('Choose an open tile away from furniture, stations, and doorways.')
          return
        }
        if (targetKey !== selected.key) {
          delete nextItems[selected.key]
          nextItems[targetKey] = item
          if (blocking) {
            const blocked = (targetCol, targetRow) => {
              if (isRoomDoorTile(currentRoom, targetCol, targetRow)) return false
              if (isBuiltInFurnitureTile(currentRoom, targetCol, targetRow, roomFurniture)) return true
              return isBlockingItem(nextItems[`${targetCol}:${targetRow}`])
            }
            const start = { col: Math.floor(worldEngineRef.current.player.col), row: Math.floor(worldEngineRef.current.player.row) }
            if (!HOUSE_ROOMS[currentRoom].doors.every((door) => (
              findWalkPath(start, { col: door.col, row: door.row }, blocked, roomGrid).length > 0
              || (start.col === door.col && start.row === door.row)
            ))) {
              setWorldNotice('Keep a walkable path from your character to every doorway.')
              return
            }
          }
        }
      }
      const rooms = {
        ...worldData.rooms,
        [currentRoom]: {
          ...worldData.rooms[currentRoom],
          furniture: Object.fromEntries(nextFurniture.map((entry) => [entry.id, {
            col: entry.col,
            row: entry.row,
            ...(Number.isInteger(entry.durability) ? { durability: entry.durability } : {}),
          }])),
          items: nextItems,
        },
      }
      commitWorldData({ ...worldData, rooms })
      setRearrangeSelection(null)
      worldEngineRef.current.path = []
      setWorldNotice('Room arrangement saved.')
      return
    }

    if (worldMap === 'inside') {
      const companion = worldData.companion || makeDefaultCompanion()
      if (companion.isHiding && companion.hideRoom === currentRoom && companion.hideSpot) {
        const hiddenPoint = gridToScreen(companion.hideSpot.col, companion.hideSpot.row, metrics)
        if (Math.hypot(hiddenPoint.x - x, hiddenPoint.y - y) < Math.min(metrics.tileWidth, metrics.tileHeight) * 0.48) {
          setWorldInteraction({ id: 'hidden-pet', title: 'A hiding companion', action: 'Your companion is peeking out. Comfort them to earn Bond XP.' })
          setActiveDrawer('pet-villain')
          return
        }
      }
      const door = HOUSE_ROOMS[currentRoom].doors.find((candidate) => {
        const point = gridToScreen(candidate.col + 0.5, candidate.row + 0.5, metrics)
        return Math.hypot(point.x - x, point.y - y) < Math.min(metrics.tileWidth, metrics.tileHeight) * 0.48
      })
      if (door) {
        if (door.to === 'outside') launchWorldZone('yard')
        else enterHouseRoom(door.to, door.toCol, door.toRow, door.id)
        return
      }
    }

    const spots = worldMap === 'inside' ? HOUSE_ROOMS[currentRoom].spots : outsideSpots
    const hitSpot = spots.find((spot) => {
      const point = gridToScreen(spot.col + 0.5, spot.row + 0.5, metrics)
      return Math.hypot(point.x - x, point.y - y) < Math.min(metrics.tileWidth, metrics.tileHeight) * 0.46
    })
    if (hitSpot) {
      setWorldInteraction(hitSpot)
      if (hitSpot.id === 'work-laptop') {
        launchWorkGame()
        return
      }
      if (hitSpot.id === 'quest-board') setActiveDrawer('quests')
      if (hitSpot.id === 'pet' || hitSpot.id === 'closet') setActiveDrawer('pet-villain')
      if (hitSpot.id === 'build') {
        setBuildMode(true)
        setSelectedRoomItem('Rug')
      }
      if (hitSpot.id === 'car' || hitSpot.id === 'errand') {
        launchWorldZone(hitSpot.id)
        return
      }
      if (hitSpot.id === 'front-door' && worldMap === 'outside') {
        launchWorldZone('home')
        return
      }
      const engine = worldEngineRef.current
      engine.activeSpot = Math.hypot(
        engine.player.col - (hitSpot.col + 0.5),
        engine.player.row - (hitSpot.row + 0.5),
      ) < 0.72 ? hitSpot.id : null
      return
    }

    if (worldMap === 'inside' && buildMode && selectedRoomItem !== 'Walk') {
      const key = `${column}:${rowIndex}`
      const reservedDoor = HOUSE_ROOMS[currentRoom].doors.some((door) => door.col === column && door.row === rowIndex)
      const reservedSpot = HOUSE_ROOMS[currentRoom].spots.some((spot) => spot.col === column && spot.row === rowIndex)
      if (reservedDoor || reservedSpot || isBuiltInFurnitureTile(currentRoom, column, rowIndex, roomFurniture)) {
        setWorldNotice('Keep doorways, stations, and built-in furniture clear. Place items on open floor tiles.')
        return
      }
      const existingItem = roomItems[key]
      if (existingItem) {
        const existingType = itemType(existingItem)
        if (
          selectedRoomItem === 'Barricade'
          && existingType === 'Barricade'
          && existingItem.durability < BARRICADE_DURABILITY
        ) {
          if (points < BARRICADE_REPAIR_COST) {
            setWorldNotice(`Repairing a barricade costs ${BARRICADE_REPAIR_COST} points.`)
            return
          }
          const rooms = { ...worldData.rooms }
          rooms[currentRoom] = {
            ...rooms[currentRoom],
            items: {
              ...roomItems,
              [key]: { ...existingItem, durability: BARRICADE_DURABILITY, color: selectedItemColor },
            },
          }
          commitWorldData({ ...worldData, points: points - BARRICADE_REPAIR_COST, rooms })
          setWorldNotice(`Barricade repaired for ${BARRICADE_REPAIR_COST} points.`)
          return
        }
        if (selectedRoomItem !== 'Remove / Refund' && existingType !== selectedRoomItem) {
          setWorldNotice(`This tile has a ${existingType}. Choose Remove / Refund to clear it first.`)
          return
        }
        const items = { ...roomItems }
        delete items[key]
        const refund = roomItemCosts[existingType]
        const rooms = { ...worldData.rooms, [currentRoom]: { ...worldData.rooms[currentRoom], items } }
        commitWorldData({ ...worldData, points: points + refund, rooms })
        setWorldNotice(`${existingType} removed. ${refund} points refunded.`)
      } else if (selectedRoomItem === 'Remove / Refund') {
        setWorldNotice('There is no item on this tile to remove.')
      } else {
        const cost = roomItemCosts[selectedRoomItem]
        if (
          ['Desk', 'Barricade'].includes(selectedRoomItem)
          && Math.floor(worldEngineRef.current.player.col) === column
          && Math.floor(worldEngineRef.current.player.row) === rowIndex
        ) {
          setWorldNotice('Move off this tile before placing a blocking item.')
          return
        }
        if (points < cost) {
          setWorldNotice(`${selectedRoomItem} costs ${cost} points. Unlock a work chunk to earn 25 points.`)
          return
        }
        const rooms = {
          ...worldData.rooms,
          [currentRoom]: {
            ...worldData.rooms[currentRoom],
            items: {
              ...roomItems,
              [key]: {
                type: selectedRoomItem,
                color: selectedItemColor,
                ...(selectedRoomItem === 'Barricade' ? { durability: BARRICADE_DURABILITY } : {}),
              },
            },
          },
        }
        commitWorldData({
          ...worldData,
          points: points - cost,
          rooms,
        })
        setWorldNotice(`${selectedRoomItem} placed for ${cost} points. Choose Remove / Refund or tap it again to remove it.`)
      }
      return
    }

    const blocked = (targetCol, targetRow) => {
      if (worldMap !== 'inside') return false
      if (isRoomDoorTile(currentRoom, targetCol, targetRow)) return false
      if (isBuiltInFurnitureTile(currentRoom, targetCol, targetRow, roomFurniture)) return true
      const item = roomItems[`${targetCol}:${targetRow}`]
      return isBlockingItem(item)
    }
    const start = {
      col: Math.max(0, Math.min(activeGrid.columns - 1, Math.floor(worldEngineRef.current.player.col))),
      row: Math.max(0, Math.min(activeGrid.rows - 1, Math.floor(worldEngineRef.current.player.row))),
    }
    let target = { col: column, row: rowIndex }
    if (blocked(target.col, target.row)) {
      const neighbors = [
        { col: target.col + 1, row: target.row },
        { col: target.col - 1, row: target.row },
        { col: target.col, row: target.row + 1 },
        { col: target.col, row: target.row - 1 },
      ].filter((cell) => (
        cell.col >= 0 && cell.col < activeGrid.columns
        && cell.row >= 0 && cell.row < activeGrid.rows
        && !blocked(cell.col, cell.row)
      ))
      neighbors.sort((a, b) => (
        Math.abs(a.col - start.col) + Math.abs(a.row - start.row)
        - Math.abs(b.col - start.col) - Math.abs(b.row - start.row)
      ))
      if (!neighbors.length) return
      target = neighbors[0]
    }
    worldEngineRef.current.path = findWalkPath(start, target, blocked, activeGrid)
    setWorldInteraction(null)
  }

  function walkOneTile(direction) {
    const offsets = {
      up: [0, -1],
      down: [0, 1],
      left: [-1, 0],
      right: [1, 0],
    }
    const [dc, dr] = offsets[direction]
    const engine = worldEngineRef.current
    const activeGrid = worldMap === 'inside' ? roomGrid : outsideGrid
    const start = {
      col: Math.max(0, Math.min(activeGrid.columns - 1, Math.floor(engine.player.col))),
      row: Math.max(0, Math.min(activeGrid.rows - 1, Math.floor(engine.player.row))),
    }
    const target = { col: start.col + dc, row: start.row + dr }
    const blocked = (col, row) => {
      if (worldMap !== 'inside') return false
      if (isRoomDoorTile(currentRoom, col, row)) return false
      if (isBuiltInFurnitureTile(currentRoom, col, row, roomFurniture)) return true
      const item = roomItems[`${col}:${row}`]
      return isBlockingItem(item)
    }
    if (target.col < 0 || target.col >= activeGrid.columns || target.row < 0 || target.row >= activeGrid.rows) return
    engine.keys.clear()
    engine.path = findWalkPath(start, target, blocked, activeGrid)
    setWorldInteraction(null)
  }

  function comfortHiddenPet() {
    const companion = worldData.companion || makeDefaultCompanion()
    if (!companion.isHiding || companion.hideRoom !== currentRoom) {
      setWorldNotice('Your companion is not hiding in this room right now.')
      return
    }
    const bondXP = companion.bondXP + 25
    persistCompanion({
      ...companion,
      isHiding: false,
      hideRoom: null,
      hideSpot: null,
      bondXP,
      bondLevel: Math.floor(bondXP / 100) + 1,
      mood: Math.min(100, companion.mood + 20),
    })
    setWorldInteraction(null)
    setWorldNotice('You found and comforted your companion! +25 Bond XP.')
  }

  function handleWorldInteraction() {
    if (!worldInteraction) return
    if (worldInteraction.id === 'quest-board') {
      setActiveDrawer('quests')
    } else if (worldInteraction.id === 'build') {
      setBuildMode(true)
      setSelectedRoomItem('Rug')
      setWorldNotice('Build mode is on. Choose an item, then tap an empty room tile to place it.')
    } else if (worldInteraction.id === 'pet') {
      setActiveDrawer('pet-villain')
    } else if (worldInteraction.id === 'hidden-pet') {
      comfortHiddenPet()
    } else if (worldInteraction.id === 'closet') {
      setActiveDrawer('pet-villain')
    } else if (worldInteraction.id === 'self-care') {
      const morale = Math.min(100, worldData.morale + 5)
      commitWorldData({ ...worldData, morale })
      setWorldNotice(`A calming pause helped. Morale +${morale - worldData.morale} (${morale}/100).`)
    } else if (worldInteraction.id === 'prep-counter') {
      setWorldNotice('Prep Counter checked. Pick one small ingredient-sized step and get started.')
    } else if (worldInteraction.id === 'work-laptop') {
      launchWorkGame()
    } else if (worldInteraction.id === 'car' || worldInteraction.id === 'errand') {
      launchWorldZone(worldInteraction.id)
    } else if (worldInteraction.id === 'front-door') {
      launchWorldZone('home')
    }
  }

  useEffect(() => {
    worldInteractionRef.current = worldInteraction
    worldActionRef.current = handleWorldInteraction
  })

  const timerControls = (
    <>
      <div className="timer-row">
        <div className="timer" aria-live="polite">
          {String(Math.floor(secondsLeft / 60)).padStart(2, '0')}:{String(secondsLeft % 60).padStart(2, '0')}
          <small>{isRunning ? 'remaining' : 'on the clock'}</small>
        </div>
        <span className="score">Items caught: {score}</span>
      </div>
      <div className="control-row">
        <div>
          <label className="field-label" htmlFor="difficulty">Difficulty</label>
          <select id="difficulty" value={difficulty} onChange={handleDifficultyChange} disabled={isRunning || isLocked}>
            {Object.keys(difficultySeconds).map((level) => <option key={level}>{level}</option>)}
          </select>
        </div>
        {isLocked ? (
          <button type="button" className="quest-button unlock-button" onClick={handleUnlock}>
            I Did My Chunk! (Unlock)
          </button>
        ) : (
          <button type="button" className="quest-button" onClick={handleStart} disabled={isRunning || !activeTask}>
            {isRunning ? 'Quest in progress…' : 'Start my chunk'}
          </button>
        )}
      </div>
      <p className="difficulty-note">
        {difficulty === 'Easy'
          ? 'Easy represents a 5-minute work chunk (or a short departure buffer for outside tasks). For this prototype, the timer is a quick 20 seconds so you can test the full loop.'
          : `${difficulty} is a ${difficultySeconds[difficulty]}-second prototype work chunk. Use it as a short, focused step toward your task.`}
      </p>
    </>
  )

  if (view === 'world') {
    const areaName = selectedZone === 'boss'
      ? 'Boss Showdown · Closet Villain'
      : worldMap === 'inside'
      ? HOUSE_ROOMS[currentRoom]?.name || 'Living Room'
      : selectedZone === 'map' ? 'Outside · Yard & Street' : selectedZone === 'car' ? 'Driving Minigame' : 'Errand Stop'
    const barricadeCount = HOUSE_ROOM_IDS.reduce((count, roomId) => (
      count + Object.values(worldData.rooms?.[roomId]?.items || {})
        .filter((item) => itemType(item) === 'Barricade' && (item?.durability ?? BARRICADE_DURABILITY) > 0).length
    ), 0)
    const villainThreat = Math.max(0, Math.min(100, worldData.closetThreat || 0))
    const companion = worldData.companion || makeDefaultCompanion()
    const collectedBoosters = normalizeBoosters(worldData.boosters)
    const followSeconds = companion.followUntil > petClock
      ? Math.ceil((companion.followUntil - petClock) / 1000)
      : 0

    return (
      <main className="world-shell">
        <style>{`
          :root, body, #root { width:100%; min-width:320px; min-height:100%; height:100%; margin:0; }
          body { overflow:hidden; background:#15202b; }
          .world-shell, .world-shell * { box-sizing:border-box; }
          .world-shell { --ink:#1d2b3a; --muted:#627186; --blue:#4268d5; position:relative; width:100%; height:100svh; min-height:500px; overflow:hidden; padding:0; color:var(--ink); font:15px/1.45 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; background:#17232d; }
          .world-stage { position:absolute; inset:0; background:#c9e2c1; }
          .world-stage > canvas { display:block; width:100%; height:100%; border:0; border-radius:0; margin:0; cursor:crosshair; touch-action:none; }
          .world-hud { position:absolute; z-index:12; top:max(10px,env(safe-area-inset-top)); left:50%; transform:translateX(-50%); width:min(1100px,calc(100% - 24px)); display:flex; align-items:center; gap:9px; padding:9px 11px; border:1px solid rgba(255,255,255,.62); border-radius:16px; background:rgba(255,255,255,.91); box-shadow:0 10px 35px rgba(17,31,43,.18); backdrop-filter:blur(14px); }
          .hud-location { min-width:0; flex:1; }
          .hud-location strong { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:.98rem; }
          .hud-location small { display:block; color:var(--muted); font-size:.72rem; }
          .hud-points,.hud-timer { flex:0 0 auto; padding:7px 10px; border-radius:999px; background:#fff6e3; color:#78551f; font-size:.78rem; font-weight:800; white-space:nowrap; }
          .hud-timer { background:#edf2ff; color:#29488e; font-variant-numeric:tabular-nums; }
          .hud-button { min-height:40px; border:1px solid #dce4ef; border-radius:11px; padding:7px 10px; color:#33465a; background:#fff; font:inherit; font-size:.8rem; font-weight:800; white-space:nowrap; cursor:pointer; }
          .hud-button:hover,.hud-button.active { border-color:#879bdd; background:#f0f3ff; color:#29488e; }
          .hud-button.work-shortcut { border-color:#b9daca; color:#17654d; background:#effaf4; }
          .hud-button.work-shortcut:hover { border-color:#75b995; background:#e2f5eb; }
          .world-room-tabs { position:absolute; z-index:5; top:82px; left:50%; transform:translateX(-50%); display:flex; gap:5px; max-width:calc(100% - 24px); padding:5px; border-radius:13px; background:rgba(255,255,255,.82); box-shadow:0 5px 20px rgba(17,31,43,.13); }
          .world-room-tabs button { border:0; border-radius:9px; padding:7px 11px; color:#53647b; background:transparent; font:inherit; font-size:.78rem; font-weight:750; white-space:nowrap; cursor:pointer; }
          .world-room-tabs button.selected { color:#29488e; background:#fff; box-shadow:0 1px 5px rgba(34,55,87,.16); }
          .world-map-switch { position:absolute; z-index:5; top:84px; right:14px; display:flex; gap:4px; padding:4px; border-radius:12px; background:rgba(255,255,255,.85); }
          .world-map-switch button { border:0; border-radius:8px; padding:6px 9px; color:#53647b; background:transparent; font:inherit; font-size:.76rem; font-weight:800; cursor:pointer; }
          .world-map-switch button.selected { color:#29488e; background:#fff; }
          .world-dpad { position:absolute; z-index:6; bottom:max(18px,env(safe-area-inset-bottom)); left:18px; display:grid; grid-template-columns:repeat(3,44px); grid-template-rows:repeat(2,42px); gap:5px; }
          .world-dpad button { border:1px solid rgba(255,255,255,.85); border-radius:12px; color:#30435a; background:rgba(255,255,255,.85); font-size:1.2rem; font-weight:900; box-shadow:0 4px 16px rgba(17,31,43,.16); cursor:pointer; touch-action:manipulation; }
          .world-dpad .up { grid-column:2; }.world-dpad .left { grid-column:1;grid-row:2; }.world-dpad .down { grid-column:2;grid-row:2; }.world-dpad .right { grid-column:3;grid-row:2; }
          .world-build-dock { position:absolute; z-index:8; bottom:max(18px,env(safe-area-inset-bottom)); left:50%; transform:translateX(-50%); width:min(760px,calc(100% - 140px)); padding:12px 14px; border:1px solid rgba(255,255,255,.7); border-radius:17px; background:rgba(255,255,255,.94); box-shadow:0 12px 36px rgba(17,31,43,.2); backdrop-filter:blur(12px); }
          .dock-title { display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:8px; font-size:.82rem; font-weight:850; }
          .dock-items { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
          .dock-items button { min-height:35px; border:1px solid #d9e1eb; border-radius:9px; padding:6px 9px; color:#43536a; background:#fff; font:inherit; font-size:.75rem; font-weight:750; cursor:pointer; }
          .dock-items button.selected { border-color:#7d93dc; color:#3452aa; background:#eff3ff; }
          .dock-items input[type=color] { width:42px; height:35px; padding:2px; border:1px solid #d9e1eb; border-radius:8px; background:#fff; }
          .dock-defense { margin-left:auto; background:#fff4f1!important; color:#a74a3b!important; }
          .world-message { position:absolute; z-index:7; left:50%; bottom:22px; transform:translateX(-50%); max-width:min(500px,calc(100% - 130px)); padding:9px 13px; border-radius:12px; background:rgba(255,255,255,.91); color:#315d4c; font-size:.8rem; text-align:center; box-shadow:0 5px 20px rgba(17,31,43,.13); pointer-events:none; }
          .world-overlay { position:fixed; z-index:20; inset:0; display:grid; place-items:center; padding:18px; background:rgba(13,23,34,.48); backdrop-filter:blur(5px); }
          .world-panel { position:relative; width:min(480px,100%); max-height:min(86svh,820px); overflow:auto; padding:25px; border:1px solid rgba(255,255,255,.8); border-radius:22px; background:#fff; box-shadow:0 22px 80px rgba(0,0,0,.28); }
          .world-panel.drawer { width:min(460px,100%); height:min(86svh,820px); justify-self:end; margin-right:max(0px,calc((100vw - 1200px)/2)); border-radius:22px; }
          .world-panel h2 { margin:0 38px 6px 0; color:#1d2b3a; font-size:1.35rem; }
          .world-panel p { margin:0 0 14px; color:#627186; font-size:.88rem; }
          .panel-close { position:absolute; top:15px; right:15px; display:grid; place-items:center; width:38px; height:38px; border:1px solid #dce4ef; border-radius:11px; color:#40536a; background:#f8faff; font-size:1.25rem; cursor:pointer; }
          .panel-section { padding:13px 0; border-top:1px solid #edf0f5; }
          .panel-section:first-of-type { margin-top:12px; }
          .panel-section strong { display:block; margin-bottom:5px; color:#34475d; }
          .pet-roster,.pet-actions { display:flex; flex-wrap:wrap; gap:7px; margin:9px 0; }
          .pet-actions { display:grid; }
          .pet-follow-track { height:5px; overflow:hidden; margin:7px 0 11px; border-radius:99px; background:#e9edf3; }
          .pet-follow-track span { display:block; height:100%; border-radius:inherit; background:#6bb68c; transition:width .25s linear; }
          .booster-slots { display:grid; gap:7px; margin-top:12px; }
          .booster-slot { display:grid; grid-template-columns:58px minmax(0,1fr); align-items:center; gap:7px; color:#53647b; font-size:.78rem; font-weight:750; }
          .boss-panel { width:min(820px,100%); }
          .boss-controls { color:#53647b; font-size:.8rem; }
          .boss-booster-actions { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px; margin:9px 0; }
          .boss-booster-actions .quest-button { width:100%; min-width:0; padding:8px; font-size:.76rem; }
          .world-shell .quest-app input,.world-shell .quest-app select { width:100%; min-height:42px; border:1px solid #d5deea; border-radius:10px; padding:8px 11px; background:#fff; color:#223246; font:inherit; }
          .world-shell .field-label { display:block; margin:11px 0 5px; color:#435269; font-size:.8rem; font-weight:750; }
          .world-shell .quest-button { display:inline-flex; min-height:42px; justify-content:center; align-items:center; border:0; border-radius:10px; padding:9px 14px; color:#fff; background:#4268d5; font:inherit; font-weight:800; cursor:pointer; }
          .world-shell .quest-button:disabled { opacity:.5; cursor:not-allowed; }
          .world-shell .unlock-button { background:#18866b; }
          .world-shell .add-row { display:grid; grid-template-columns:minmax(0,1fr) 120px; gap:7px; }
          .world-shell .task-list { list-style:none; display:grid; gap:7px; margin:12px 0 0; padding:0; }
          .world-shell .task-choice { width:100%; display:flex; gap:9px; align-items:center; padding:9px; border:1px solid #e5eaf1; border-radius:11px; color:#28394e; background:#fbfcfe; text-align:left; font:inherit; cursor:pointer; }
          .world-shell .task-choice.active { border-color:#8098e3; background:#f1f4ff; }
          .world-shell .task-name { display:block; font-weight:750; }.world-shell .task-kind { display:block; color:#627186; font-size:.75rem; text-transform:capitalize; }
          .world-shell .timer-row { display:flex; justify-content:space-between; margin:10px 0; color:#34475d; font-weight:800; }
          .world-shell .control-row { display:grid; grid-template-columns:1fr auto; align-items:end; gap:9px; }
          .world-shell .difficulty-note { margin:10px 0 0; padding:10px; border-radius:10px; background:#f5f7fb; color:#506077; font-size:.77rem; }
          .world-lock h2 { font-size:1.6rem; }
          .world-lock .unlock-button { width:100%; margin:7px 0 14px; }
          .world-hype { padding:14px; border-radius:14px; background:linear-gradient(120deg,#fff,#fff8e9); }
          .world-hype blockquote { margin:7px 0 12px; color:#675532; }
          .world-modal-canvas { display:block; width:100%; height:min(48svh,430px); min-height:220px; margin:12px 0; border:1px solid #dce5ee; border-radius:13px; touch-action:none; }
          .world-shell .canvas-locked { position:relative; }
          .world-shell .canvas-overlay { position:absolute; inset:12px 0; display:grid; place-content:center; padding:18px; border-radius:13px; color:#fff; background:rgba(26,39,57,.82); text-align:center; }
          .world-notice { margin:10px 0 0!important; color:#315d4c!important; font-size:.8rem!important; }
          .storage-warning { margin:8px 0!important; color:#8a4c24!important; font-size:.78rem!important; }
          @media(max-width:720px) {
            .world-shell { min-height:460px; }
            .world-hud { gap:5px; width:calc(100% - 14px); padding:7px; border-radius:13px; overflow-x:auto; scrollbar-width:none; }
            .world-hud::-webkit-scrollbar { display:none; }
            .hud-location { flex-basis:100px; }.hud-location small { display:none; }
            .hud-points,.hud-timer { padding:6px 7px; font-size:.69rem; }
            .hud-button { min-height:37px; padding:6px 7px; font-size:.72rem; }
            .world-room-tabs { top:70px; left:8px; transform:none; overflow:auto; max-width:calc(100% - 16px); }
            .world-room-tabs button { padding:7px 8px; font-size:.71rem; }
            .world-map-switch { top:119px; right:8px; }
            .world-build-dock { left:auto; right:10px; bottom:12px; transform:none; width:calc(100% - 155px); min-width:145px; padding:10px; }
            .dock-items button { font-size:.7rem; }
            .dock-defense { margin-left:0; }
            .world-panel { padding:21px 17px; border-radius:18px; }
            .world-panel.drawer { width:100%; height:min(84svh,820px); align-self:end; justify-self:center; margin:0; border-radius:20px 20px 0 0; }
            .world-shell .add-row { grid-template-columns:1fr; }
            .world-shell .control-row { grid-template-columns:1fr; }
            .boss-booster-actions { grid-template-columns:1fr; }
            .world-message { bottom:13px; }
          }
          @media(max-width:430px) {
            .hud-location { display:none; }
            .hud-points { margin-right:auto; }
            .world-hud { justify-content:space-between; }
            .world-dpad { left:10px; bottom:10px; transform:scale(.88); transform-origin:bottom left; }
            .world-message { max-width:calc(100% - 110px); left:auto; right:10px; transform:none; }
          }
        `}</style>

        <div className="world-stage">
          {selectedZone === 'map' && (
            <canvas
              ref={worldCanvasRef}
              tabIndex={0}
              onPointerMove={handleWorldPointerMove}
              onPointerDown={handleWorldPointerDown}
              aria-label={`${areaName}. Use WASD, arrows, D-pad, or tap a floor tile to move.`}
              role="img"
            >
              Your browser does not support HTML5 Canvas.
            </canvas>
          )}
        </div>

        <header className="world-hud">
          <div className="hud-location">
            <strong>{areaName}</strong>
            <small>{activeTask ? `Quest: ${activeTask.title}` : 'Explore at your own pace'}</small>
          </div>
          <span className="hud-points">✨ {points} pts</span>
          {isRunning && <span className="hud-timer">⏱ {String(Math.floor(secondsLeft / 60)).padStart(2, '0')}:{String(secondsLeft % 60).padStart(2, '0')}</span>}
          {followSeconds > 0 && !companion.isHiding && <span className="hud-timer">🐾 {followSeconds}s</span>}
          <button type="button" className={`hud-button${activeDrawer === 'quests' ? ' active' : ''}`} onClick={() => setActiveDrawer('quests')}>📋 Quests</button>
          <button type="button" className="hud-button work-shortcut" onClick={launchWorkGame}>⚡ Work Quest</button>
          {worldMap === 'inside' && (
            <button
              type="button"
              className={`hud-button${buildMode ? ' active' : ''}`}
              onClick={() => {
                const enabled = !buildMode
                setBuildMode(enabled)
                setRearrangeMode(false)
                setRearrangeSelection(null)
                setSelectedRoomItem(enabled ? 'Rug' : 'Walk')
                setDefenseMode(false)
                setActiveDrawer('')
              }}
            >
              🧱 Build
            </button>
          )}
          <button type="button" className="hud-button" onClick={() => setActiveDrawer('pet-villain')}>🐾 Pet &amp; Villain</button>
          <button type="button" className="hud-button" onClick={() => setActiveDrawer('hype')}>✨ Hype</button>
          <button type="button" className="hud-button" onClick={() => setView('minigame')}>🎮 Minigame</button>
        </header>

        {worldMap === 'inside' && selectedZone === 'map' && (
          <div className="world-room-tabs" role="tablist" aria-label="House rooms">
            {HOUSE_ROOM_IDS.map((roomId) => (
              <button
                key={roomId}
                type="button"
                role="tab"
                aria-selected={currentRoom === roomId}
                className={currentRoom === roomId ? 'selected' : ''}
                onClick={() => handleRoomTab(roomId)}
              >
                {HOUSE_ROOMS[roomId].name}
              </button>
            ))}
          </div>
        )}

        {selectedZone === 'map' && (
          <div className="world-map-switch" role="group" aria-label="World area">
            <button type="button" className={worldMap === 'inside' ? 'selected' : ''} onClick={() => handleWorldMapChange('inside')}>🏠 Inside</button>
            <button type="button" className={worldMap === 'outside' ? 'selected' : ''} onClick={() => handleWorldMapChange('outside')}>🌳 Outside</button>
          </div>
        )}

        {selectedZone === 'map' && !buildMode && !rearrangeMode && (
          <div className="world-dpad" role="group" aria-label="Walk direction controls">
            <button type="button" className="up" aria-label="Walk up" onClick={() => walkOneTile('up')}>↑</button>
            <button type="button" className="left" aria-label="Walk left" onClick={() => walkOneTile('left')}>←</button>
            <button type="button" className="down" aria-label="Walk down" onClick={() => walkOneTile('down')}>↓</button>
            <button type="button" className="right" aria-label="Walk right" onClick={() => walkOneTile('right')}>→</button>
          </div>
        )}

        {(buildMode || rearrangeMode) && worldMap === 'inside' && selectedZone === 'map' && (
          <div className="world-build-dock">
            <div className="dock-title">
              <span>{rearrangeMode ? 'Rearrange' : 'Build'} in {HOUSE_ROOMS[currentRoom].name} · {points} pts</span>
              <button type="button" className="hud-button" onClick={() => { setBuildMode(false); setRearrangeMode(false); setRearrangeSelection(null); setSelectedRoomItem('Walk') }}>Close</button>
            </div>
            <div className="dock-items">
              <button type="button" className={rearrangeMode ? 'selected' : ''} onClick={() => { setRearrangeMode((enabled) => !enabled); setBuildMode(false); setRearrangeSelection(null); setSelectedRoomItem('Walk') }}>
                {rearrangeMode ? '✓ Move / Rearrange' : '↔ Move / Rearrange'}
              </button>
              {!rearrangeMode && ['Walk', ...roomItemNames, 'Remove / Refund'].map((item) => (
                <button key={item} type="button" className={selectedRoomItem === item ? 'selected' : ''} aria-pressed={selectedRoomItem === item} onClick={() => setSelectedRoomItem(item)}>
                  {item === 'Walk' ? '🚶 Move' : item === 'Remove / Refund' ? '↩ Remove' : `${item} · ${roomItemCosts[item]} pts`}
                </button>
              ))}
              {!rearrangeMode && <input type="color" value={selectedItemColor} aria-label="Choose placed item color" onChange={(event) => setSelectedItemColor(event.target.value)} />}
              <button type="button" className={`dock-defense${defenseMode ? ' selected' : ''}`} onClick={() => { const enabled = !defenseMode; setDefenseMode(enabled); if (enabled) setBuildMode(false); else spookPet('The survival wave ended and startled your companion. Search the rooms to comfort them.'); setWorldScore(0) }}>
                {defenseMode ? 'Stop Defense' : '🛡 Test Defense'}
              </button>
            </div>
            <p style={{ margin:'6px 0 0', color:'#627186', fontSize:'.72rem' }}>{rearrangeMode ? 'Tap furniture or a room item, then tap a valid open tile. Keep every doorway reachable.' : `Barricades block hazards, take 3 hits, and repair for ${BARRICADE_REPAIR_COST} pts.`}</p>
          </div>
        )}

        {worldNotice && !buildMode && selectedZone === 'map' && <p className="world-message" role="status">{worldNotice}</p>}

        {activeDrawer && (
          <div className="world-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setActiveDrawer('') }}>
            <section className={`world-panel drawer${activeDrawer === 'hype' ? ' hype-panel' : ''}`} role="dialog" aria-modal="true" aria-labelledby="world-panel-heading">
              <button type="button" className="panel-close" aria-label="Close" onClick={() => setActiveDrawer('')}>×</button>
              {activeDrawer === 'quests' ? (
                <>
                  <h2 id="world-panel-heading">Quests &amp; Timer</h2>
                  <p>Choose an inside, outside, or work task and take one focused chunk.</p>
                  <div className="panel-section">
                    <form onSubmit={handleAddTask}>
                      <label className="field-label" htmlFor="drawer-task-title">Add a task</label>
                      <div className="add-row">
                        <input id="drawer-task-title" value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} placeholder="e.g. Clear the kitchen counter" maxLength={100} />
                        <select aria-label="Task category" value={taskCategory} onChange={(event) => setTaskCategory(event.target.value)}><option value="inside">Inside</option><option value="outside">Outside</option><option value="work">Work</option></select>
                      </div>
                      <button className="quest-button" type="submit" style={{ width:'100%', marginTop:8 }}>Add task</button>
                    </form>
                    <p className="field-label">Select your active task</p>
                    <ul className="task-list">
                      {tasks.map((task) => (
                        <li key={task.id}>
                          <button type="button" className={`task-choice${activeTaskId === task.id ? ' active' : ''}`} onClick={() => setActiveTaskId(task.id)} aria-pressed={activeTaskId === task.id} disabled={isRunning}>
                            <span aria-hidden="true">{task.category === 'outside' ? '🛍️' : task.category === 'work' ? '💻' : '🏠'}</span>
                            <span><span className="task-name">{task.title}</span><span className="task-kind">{task.category} task</span></span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    <button type="button" className="quest-button unlock-button" style={{ width:'100%', marginTop:10 }} onClick={launchWorkGame}>⚡ Launch Work Side-Scroller</button>
                    {taskStorageError && <p className="storage-warning" role="status">{taskStorageError}</p>}
                  </div>
                  <div className="panel-section">
                    {timerControls}
                    <button type="button" className="quest-button" style={{ marginTop:10, background:'#d78a29' }} onClick={handleHypeClick}>✨ Hype me up</button>
                    <p className="world-notice" aria-live="polite">“{quotes[quoteIndex]}”</p>
                  </div>
                </>
              ) : activeDrawer === 'pet-villain' ? (
                <>
                  <h2 id="world-panel-heading">Pet &amp; Closet Villain</h2>
                  <p>Your companion and the closet situation, all in one place.</p>
                  <div className="panel-section">
                    <strong>🐾 Pet Corner</strong>
                    <p><b>{petById[companion.activePetId]?.name || 'Companion'}</b> · Mood {companion.mood}/100 · Bond Lv. {companion.bondLevel} ({companion.bondXP % 100}/100 XP)</p>
                    <div className="pet-roster" role="group" aria-label="Select companion pet">
                      {STARTER_PETS.filter((pet) => companion.unlockedPets.includes(pet.id)).map((pet) => (
                        <button
                          key={pet.id}
                          type="button"
                          className={`hud-button${companion.activePetId === pet.id ? ' active' : ''}`}
                          aria-pressed={companion.activePetId === pet.id}
                          onClick={() => persistCompanion({ ...companion, activePetId: pet.id })}
                        >
                          {pet.emoji} {pet.name}
                        </button>
                      ))}
                    </div>
                    <p>{companion.isHiding
                      ? `Spooked and hiding in the ${HOUSE_ROOMS[companion.hideRoom]?.name || 'house'}. Explore the rooms to find them.`
                      : followSeconds > 0
                        ? `Following you · ${followSeconds}s stamina remaining.`
                        : 'Resting near the Living Room Pet Corner.'}</p>
                    {followSeconds > 0 && !companion.isHiding && (
                      <div className="pet-follow-track" role="progressbar" aria-label="Pet follow stamina" aria-valuemin="0" aria-valuemax="75" aria-valuenow={followSeconds}>
                        <span style={{ width: `${followSeconds / 75 * 100}%` }} />
                      </div>
                    )}
                    <div className="pet-actions">
                      <button
                        type="button"
                        className="quest-button"
                        disabled={companion.isHiding}
                        onClick={() => {
                          const now = Date.now()
                          persistCompanion({
                            ...companion,
                            mood: Math.min(100, companion.mood + 15),
                            buff: 'boss-attack',
                            buffUntil: now + PET_BUFF_DURATION_MS,
                          })
                          setWorldNotice('Pet Hype active for 5 minutes: +25% Boss Attack.')
                        }}
                      >🍖 Feed / Hype · +25% Boss Attack</button>
                      <button
                        type="button"
                        className="quest-button"
                        disabled={companion.isHiding}
                        onClick={() => {
                          const now = Date.now()
                          persistCompanion({
                            ...companion,
                            mood: Math.min(100, companion.mood + 15),
                            buff: 'auto-repair',
                            buffUntil: now + PET_BUFF_DURATION_MS,
                            nextRepairAt: now + 10_000,
                          })
                          setWorldNotice('Auto-Repair active for 5 minutes: your pet repairs damaged barricades over time.')
                        }}
                      >🛠 Feed / Hype · Auto-Repair</button>
                      <button
                        type="button"
                        className="quest-button"
                        disabled={companion.isHiding}
                        onClick={() => {
                          const now = Date.now()
                          persistCompanion({ ...companion, followUntil: now + FOLLOW_DURATION_MS })
                          setWorldNotice('Your companion will follow you through the house for 75 seconds.')
                        }}
                      >🐾 Follow Me · 75 seconds</button>
                      {worldInteraction?.id === 'hidden-pet' && (
                        <button type="button" className="quest-button unlock-button" onClick={comfortHiddenPet}>Comfort Companion · +25 Bond XP</button>
                      )}
                    </div>
                    {companion.buff && companion.buffUntil > petClock && (
                      <p className="world-notice">Active buff: {companion.buff === 'boss-attack' ? '+25% Boss Attack' : 'Auto-Repair Barricades'} · {Math.ceil((companion.buffUntil - petClock) / 60_000)} min remaining</p>
                    )}
                  </div>
                  <div className="panel-section">
                    <strong>🚪 Closet Villain · Boss Prep</strong>
                    <p>Closet Threat: <b>{villainThreat}%</b>. {barricadeCount} active barricade{barricadeCount === 1 ? '' : 's'} across your house. A timer lapse raises threat by 10%, and each 15 seconds left overdue adds 10%; unlocking a completed chunk lowers it by 15%.</p>
                    {villainThreat >= 70 && <p className="world-notice">Shadow wisps are testing your barricades. Clear them in the Bedroom or start a defense test.</p>}
                    <button type="button" className="quest-button" onClick={() => setWorldNotice(`Closet Villain threat: ${villainThreat}%. ${barricadeCount} active barricades are guarding the house.`)}>Inspect status</button>
                    <div className="booster-slots" aria-label="Boss booster slots">
                      <strong>Collected Boss Boosters</strong>
                      {BOSS_BOOSTERS.map((booster) => {
                        const count = collectedBoosters.find((entry) => entry.type === booster.type)?.count || 0
                        return (
                          <div key={booster.type} className="booster-slot">
                            <span>{booster.hotkey}</span>
                            <span><b>{booster.name} ×{count}</b><br />{booster.effect}</span>
                          </div>
                        )
                      })}
                      <strong style={{ marginTop:8 }}>Legacy Booster Slots</strong>
                      {(worldData.boosterSlots || [null, null, null]).map((slot, index) => (
                        <label key={`booster-${index}`} className="booster-slot">
                          Slot {index + 1}
                          <select
                            aria-label={`Boss booster slot ${index + 1}`}
                            value={slot || ''}
                            onChange={(event) => {
                              const boosterSlots = [...(worldData.boosterSlots || [null, null, null])]
                              boosterSlots[index] = event.target.value || null
                              commitWorldData({ ...worldData, boosterSlots })
                            }}
                          >
                            <option value="">Empty</option>
                            <option value="focus-spark">Focus Spark · +5 attack</option>
                            <option value="calm-shield">Calm Shield · +20 HP</option>
                            <option value="pet-treat">Pet Treat · +4 pet attack</option>
                          </select>
                        </label>
                      ))}
                    </div>
                    <button type="button" className="quest-button unlock-button" style={{ marginTop:10 }} onClick={launchBossFight}>⚔️ Confront Closet Villain (Boss Fight)</button>
                    {(worldData.victoryBadges || []).length > 0 && <p className="world-notice">Victory Badges: {(worldData.victoryBadges || []).join(' · ')}</p>}
                  </div>
                  <div className="panel-section">
                    <strong>✨ Hype Lounge</strong>
                    <p aria-live="polite">“{quotes[quoteIndex]}”</p>
                    <button type="button" className="quest-button" style={{ background:'#d78a29' }} onClick={handleHypeClick}>Hype me up</button>
                    {loungeMessage && <p className="world-notice" role="status">{loungeMessage}</p>}
                  </div>
                </>
              ) : (
                <>
                  <h2 id="world-panel-heading">Hype Lounge</h2>
                  <p>Take a breath, then choose your next small step.</p>
                  <div className="world-hype">
                    <blockquote aria-live="polite">“{quotes[quoteIndex]}”</blockquote>
                    <button type="button" className="quest-button" style={{ background:'#d78a29' }} onClick={handleHypeClick}>Another quote + cheerful beep</button>
                    {loungeMessage && <p className="world-notice" role="status">{loungeMessage}</p>}
                  </div>
                </>
              )}
            </section>
          </div>
        )}

        {selectedZone === 'boss' && (
          <div className="world-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) finishBossFight(false) }}>
            <section className="world-panel boss-panel" role="dialog" aria-modal="true" aria-labelledby="boss-heading">
              <button type="button" className="panel-close" aria-label="Retreat from boss fight" onClick={() => finishBossFight(false)}>×</button>
              <h2 id="boss-heading">⚔️ Closet Villain · Boss Showdown</h2>
              <p>Move with WASD / arrows, hold Space to fire, or steer and fire with touch. Bedroom barricades absorb incoming shots.</p>
              <canvas
                ref={worldCanvasRef}
                className="world-modal-canvas"
                tabIndex={0}
                onPointerMove={handleWorldPointerMove}
                onPointerDown={handleWorldPointerDown}
                aria-label="Boss Showdown. Move and fire at the Closet Villain while dodging projectiles."
                role="img"
              >Your browser does not support HTML5 Canvas.</canvas>
              <p className="boss-controls">Pet assist: {companion.isHiding ? 'Your pet is hiding and cannot fight.' : `${petById[companion.activePetId]?.name || 'Companion'} attacks alongside you.`}</p>
              <p className="boss-controls">Collected boosters are one-use. Click an action or press its number key (1–4).</p>
              <div className="boss-booster-actions" aria-label="Activate boss boosters">
                {BOSS_BOOSTERS.map((booster, index) => {
                  const count = collectedBoosters.find((entry) => entry.type === booster.type)?.count || 0
                  return (
                    <button
                      key={booster.type}
                      type="button"
                      className="quest-button"
                      disabled={count === 0 || (booster.type === 'pet-rally-treat' && companion.isHiding)}
                      onClick={() => activateBossBooster(index)}
                    >
                      {booster.hotkey} · {booster.name} ×{count}
                    </button>
                  )
                })}
              </div>
              {worldNotice && <p className="boss-controls" role="status">{worldNotice}</p>}
              <button type="button" className="quest-button" onClick={() => { if (worldEngineRef.current.boss) worldEngineRef.current.boss.fireRequested = true }}>Tap to Fire</button>
            </section>
          </div>
        )}

        {selectedZone !== 'map' && selectedZone !== 'boss' && (
          <div className="world-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) returnToWorldMap() }}>
            <section className="world-panel" role="dialog" aria-modal="true" aria-labelledby="zone-panel-heading">
              <button type="button" className="panel-close" aria-label="Back to world map" onClick={returnToWorldMap}>×</button>
              <h2 id="zone-panel-heading">{selectedZone === 'car' ? '🚗 Driving Minigame' : '🛒 Cart Dash'}</h2>
              <p>{selectedZone === 'car' ? 'Steer with ← / → keys, mouse, or touch. Collect fuel and errand tokens; avoid hazards.' : 'Steer with mouse or touch and collect five groceries.'}</p>
              <div className="canvas-locked">
                <canvas
                  ref={worldCanvasRef}
                  className="world-modal-canvas"
                  tabIndex={0}
                  onPointerMove={handleWorldPointerMove}
                  onPointerDown={handleWorldPointerMove}
                  aria-label={selectedZone === 'car' ? 'Driving game canvas' : 'Cart Dash game canvas'}
                  role="img"
                >Your browser does not support HTML5 Canvas.</canvas>
                {isLocked && <div className="canvas-overlay"><strong>Chunk complete!</strong><span>Gameplay paused.</span></div>}
              </div>
              <p className="world-notice">{selectedZone === 'car' ? `Road tokens collected: ${worldScore}` : `Errand items: ${worldScore} / 5`}</p>
              {timerControls}
              {worldNotice && <p className="world-notice" role="status">{worldNotice}</p>}
            </section>
          </div>
        )}

        {isLocked && (
          <div className="world-overlay" style={{ zIndex:40 }}>
            <section className="world-panel world-lock" role="dialog" aria-modal="true" aria-labelledby="lock-heading">
              <h2 id="lock-heading">Chunk complete!</h2>
              <p>Your play session is paused. When you’ve done your chunk, unlock the world for +25 World Points.</p>
              <button type="button" className="quest-button unlock-button" onClick={handleUnlock}>I Did My Chunk! (Unlock) · +25 pts</button>
              <div className="world-hype">
                <strong>✨ Hype Lounge</strong>
                <blockquote aria-live="polite">“{quotes[quoteIndex]}”</blockquote>
                <button type="button" className="quest-button" style={{ background:'#d78a29' }} onClick={handleHypeClick}>Hype me up</button>
                {loungeMessage && <p className="world-notice" role="status">{loungeMessage}</p>}
              </div>
            </section>
          </div>
        )}

        {(storageError || worldData.error) && <p className="world-message storage-warning" role="status">{storageError || worldData.error}</p>}
        {workGameOpen && (
          <WorkSideScroller
            difficulty={workDifficulty}
            onLoot={collectWorkLoot}
            onComplete={finishWorkStage}
            onExit={() => setWorkGameOpen(false)}
          />
        )}
      </main>
    )
  }

  return (
    <main className="quest-app">
      <style>{`
        :root { color-scheme: light; background: #f5f7fb; }
        body { margin: 0; background: #f5f7fb; }
        #root { display: block; width: 100%; max-width: none; min-height: 100svh; border: 0; text-align: left; }
        .quest-app, .quest-app * { box-sizing: border-box; }
        .quest-app {
          --ink: #1d2b3a; --muted: #627186; --line: #e0e7ef; --blue: #4268d5;
          max-width: 1080px; margin: 0 auto; padding: 32px 24px 56px;
          color: var(--ink); font: 16px/1.5 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        .quest-app h1, .quest-app h2, .quest-app h3, .quest-app p { margin-top: 0; }
        .quest-app h1 { margin: 0; font-size: clamp(2rem, 5vw, 3.1rem); line-height: 1.08; letter-spacing: -0.05em; color: #172335; font-weight: 800; }
        .quest-app h2 { margin: 0 0 14px; color: #1d2b3a; font-size: 1.25rem; letter-spacing: -0.02em; }
        .quest-app p { margin-bottom: 0; }
        .quest-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; margin-bottom: 26px; }
        .quest-kicker { color: #526bc1; font-size: .75rem; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; margin-bottom: 8px !important; }
        .quest-subtitle { max-width: 590px; margin-top: 10px !important; color: var(--muted); }
        .header-actions { display: grid; justify-items: end; gap: 11px; }
        .view-toggle, .world-tabs { display: inline-flex; gap: 3px; padding: 4px; background: #e9eef6; border-radius: 12px; }
        .view-toggle button, .world-tabs button { border: 0; border-radius: 9px; padding: 8px 11px; color: #53647b; background: transparent; font: inherit; font-size: .82rem; font-weight: 750; cursor: pointer; }
        .view-toggle button.selected, .world-tabs button.selected { color: #29488e; background: #fff; box-shadow: 0 1px 4px rgba(34, 55, 87, .12); }
        .view-toggle button:focus-visible, .world-tabs button:focus-visible, .item-picker button:focus-visible, .zone-buttons button:focus-visible { outline: 3px solid rgba(66, 104, 213, .3); outline-offset: 2px; }
        .quest-badge { flex: 0 0 auto; border: 1px solid #dce5f0; border-radius: 999px; padding: 8px 13px; color: #4c6077; font-weight: 700; font-size: .8rem; background: white; }
        .quest-layout { display: grid; grid-template-columns: minmax(0, .88fr) minmax(0, 1.12fr); gap: 20px; align-items: start; }
        .quest-card { padding: 22px; background: white; border: 1px solid var(--line); border-radius: 18px; box-shadow: 0 8px 26px rgba(37, 59, 86, .055); }
        .task-card { grid-row: span 2; }
        .section-lead { color: var(--muted); margin: -7px 0 18px !important; font-size: .9rem; }
        .field-label { display: block; margin: 13px 0 6px; color: #435269; font-weight: 700; font-size: .84rem; }
        .quest-app input, .quest-app select { width: 100%; min-height: 44px; border: 1px solid #d5deea; border-radius: 10px; padding: 9px 12px; background: #fff; color: #223246; font: inherit; }
        .quest-app input:focus, .quest-app select:focus { outline: 3px solid rgba(66, 104, 213, .19); border-color: var(--blue); }
        .add-row { display: grid; grid-template-columns: minmax(0, 1fr) 135px; gap: 9px; }
        .task-list { list-style: none; padding: 0; margin: 17px 0 0; display: grid; gap: 8px; }
        .task-choice { width: 100%; display: flex; text-align: left; align-items: center; gap: 11px; padding: 11px 12px; color: #28394e; background: #fbfcfe; border: 1px solid #e5eaf1; border-radius: 11px; font: inherit; cursor: pointer; }
        .task-choice:hover { border-color: #b7c8ec; background: #f6f8ff; }
        .task-choice.active { border-color: #8098e3; background: #f1f4ff; box-shadow: inset 3px 0 #526fd1; }
        .task-symbol { width: 35px; height: 35px; flex: 0 0 35px; display: grid; place-items: center; border-radius: 10px; background: #edf2ff; font-size: 1.1rem; }
        .task-name { display: block; font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; }
        .task-kind { display: block; margin-top: 3px; color: var(--muted); font-size: .77rem; text-transform: capitalize; }
        .game-card { padding-bottom: 18px; }
        .world-card { padding-bottom: 18px; }
        .world-heading, .zone-title-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
        .world-heading .section-lead { margin-bottom: 0 !important; }
        .world-stats { display: grid; justify-items: end; gap: 5px; }
        .points-pill { flex: 0 0 auto; border: 1px solid #f1dfb6; border-radius: 999px; padding: 6px 11px; color: #78551f; background: #fff8e9; font-size: .82rem; font-weight: 800; }
        .morale-pill { border: 1px solid #d5ebdf; border-radius: 999px; padding: 4px 10px; color: #376a50; background: #f0faf3; font-size: .76rem; font-weight: 750; }
        .world-tabs { margin-top: 17px; }
        .room-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-top: 13px; color: #33465a; }
        .room-heading strong { font-size: .96rem; }
        .room-heading span { color: var(--muted); font-size: .76rem; }
        .room-switcher { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
        .room-switcher button { min-height: 36px; border: 1px solid #d9e1eb; border-radius: 9px; padding: 6px 10px; color: #43536a; background: #fff; font: inherit; font-size: .78rem; font-weight: 700; cursor: pointer; }
        .room-switcher button.selected { border-color: #7d93dc; color: #3452aa; background: #eff3ff; }
        .room-switcher button:focus-visible { outline: 3px solid rgba(66, 104, 213, .3); outline-offset: 2px; }
        .world-instructions { margin: 14px 0 0 !important; color: var(--muted); font-size: .84rem; }
        .world-canvas { display: block; width: 100%; height: 380px; margin-top: 10px; border: 1px solid #dce5ee; border-radius: 13px; cursor: crosshair; touch-action: none; }
        .world-canvas:focus-visible { outline: 3px solid rgba(66, 104, 213, .35); outline-offset: 2px; }
        .outside-map-canvas { cursor: pointer; }
        .world-controls { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-top: 13px; }
        .room-tools { min-width: 0; }
        .room-tools .field-label { margin: 0 0 7px; }
        .item-picker { display: flex; flex-wrap: wrap; gap: 6px; }
        .item-picker button { min-height: 36px; border: 1px solid #d9e1eb; border-radius: 9px; padding: 6px 10px; color: #43536a; background: #fff; font: inherit; font-size: .8rem; font-weight: 700; cursor: pointer; }
        .item-picker button.selected { border-color: #7d93dc; color: #3452aa; background: #eff3ff; }
        .item-picker button:disabled { opacity: .5; cursor: not-allowed; }
        .color-picker { display: flex; align-items: center; gap: 9px; margin-top: 9px; color: #435269; font-size: .8rem; font-weight: 700; }
        .quest-app input[type="color"] { width: 48px; min-height: 35px; height: 35px; padding: 3px; cursor: pointer; }
        .room-tool-hint { margin-top: 5px !important; color: var(--muted); font-size: .74rem; }
        .defense-button { background: #be5d4c; white-space: nowrap; }
        .defense-button:hover:not(:disabled) { background: #a74a3b; }
        .defense-button.active { background: #315d4c; }
        .world-score { margin-top: 11px !important; color: #53647b; font-size: .82rem; font-weight: 700; }
        .world-notice { margin-top: 6px !important; color: #315d4c; font-size: .82rem; }
        .storage-warning { margin-top: 9px !important; padding: 9px 11px; border-radius: 9px; color: #8a4c24; background: #fff3e5; font-size: .8rem; }
        .zone-buttons { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 11px; }
        .zone-buttons button { min-width: 0; display: grid; gap: 3px; padding: 10px; text-align: left; border: 1px solid #dce5ee; border-radius: 10px; color: #33465a; background: #fbfcfe; font: inherit; cursor: pointer; }
        .zone-buttons button:hover { border-color: #a7b9df; background: #f5f7ff; }
        .zone-buttons strong { font-size: .86rem; }
        .zone-buttons span { color: var(--muted); font-size: .73rem; }
        .zone-title-row { margin-top: 15px; align-items: center; }
        .zone-title-row h3 { margin: 0; font-size: 1.05rem; }
        .zone-title-row .world-instructions { margin-top: 3px !important; }
        .back-button { flex: 0 0 auto; border: 1px solid #d9e1eb; border-radius: 9px; padding: 7px 10px; color: #4a5d76; background: white; font: inherit; font-size: .82rem; font-weight: 700; cursor: pointer; }
        .world-interaction { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 10px; padding: 11px 13px; border: 1px solid #f0dda8; border-radius: 11px; background: #fff9e9; }
        .world-interaction strong { display: block; color: #5e4d28; font-size: .88rem; }
        .world-interaction p { margin: 2px 0 0; color: #786845; font-size: .8rem; }
        .interaction-hint { color: #596a7d; font-weight: 700; }
        .task-storage-warning { margin-top: 12px !important; color: #8a4c24; font-size: .8rem; }
        .interaction-button { min-height: 38px; padding: 7px 12px; white-space: nowrap; }
        .walk-controls { display: grid; grid-template-columns: repeat(3, 42px); grid-template-rows: repeat(2, 38px); justify-content: center; gap: 5px; margin: 11px auto 0; }
        .walk-controls button { border: 1px solid #d9e1eb; border-radius: 9px; color: #35485f; background: #f7f9fc; font-size: 1.05rem; font-weight: 800; cursor: pointer; touch-action: manipulation; }
        .walk-controls button:hover { background: #edf2ff; border-color: #9aaddc; }
        .walk-controls .walk-up { grid-column: 2; }
        .walk-controls .walk-left { grid-column: 1; grid-row: 2; }
        .walk-controls .walk-down { grid-column: 2; grid-row: 2; }
        .walk-controls .walk-right { grid-column: 3; grid-row: 2; }
        .game-title-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
        .mode-pill { border-radius: 999px; padding: 5px 10px; color: #415a9e; background: #edf2ff; font-size: .75rem; font-weight: 800; white-space: nowrap; }
        .game-canvas { display: block; width: 100%; height: 260px; margin-top: 14px; border: 1px solid #dce5ee; border-radius: 13px; touch-action: none; cursor: crosshair; }
        .canvas-locked { position: relative; }
        .canvas-overlay { position: absolute; inset: 14px 0 0; display: grid; place-content: center; text-align: center; padding: 20px; border-radius: 13px; color: white; background: rgba(26, 39, 57, .82); }
        .canvas-overlay strong { font-size: 1.35rem; }
        .canvas-overlay span { margin-top: 4px; color: #e1e9f4; font-size: .9rem; }
        .game-hint { margin-top: 10px !important; color: var(--muted); font-size: .83rem; }
        .timer-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 17px; padding-top: 15px; border-top: 1px solid #edf0f5; }
        .timer { font-size: 1.75rem; font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: -.04em; }
        .timer small { margin-left: 5px; color: var(--muted); font-size: .8rem; font-weight: 600; letter-spacing: 0; }
        .score { color: #57677c; font-size: .85rem; font-weight: 700; }
        .control-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; align-items: end; margin-top: 17px; }
        .control-row .field-label { margin-top: 0; }
        .quest-button { display: inline-flex; min-height: 44px; justify-content: center; align-items: center; border: 0; border-radius: 10px; padding: 10px 15px; color: white; background: var(--blue); font: inherit; font-weight: 800; cursor: pointer; transition: background .15s, transform .15s; }
        .quest-button:hover:not(:disabled) { background: #3455bb; transform: translateY(-1px); }
        .quest-button:focus-visible { outline: 3px solid rgba(66, 104, 213, .35); outline-offset: 2px; }
        .quest-button:disabled { opacity: .48; cursor: not-allowed; }
        .unlock-button { background: #18866b; }
        .unlock-button:hover:not(:disabled) { background: #116f58; }
        .difficulty-note { margin-top: 11px !important; padding: 10px 12px; border-radius: 10px; color: #506077; background: #f5f7fb; font-size: .82rem; }
        .hype-card { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; gap: 20px; background: linear-gradient(120deg, #fff 0%, #fff8e9 100%); }
        .hype-card h2 { margin-bottom: 5px; }
        .quote { color: #675532; }
        .hype-message { margin-top: 5px !important; color: #a13e37; font-size: .8rem; }
        .hype-button { flex: 0 0 auto; background: #d78a29; }
        .hype-button:hover:not(:disabled) { background: #bd741b; }
        @media (max-width: 760px) {
          .quest-app { padding: 24px 15px 40px; }
          .quest-layout { grid-template-columns: 1fr; }
          .task-card { grid-row: auto; }
          .hype-card { grid-column: auto; }
          .quest-header { margin-bottom: 19px; }
          .header-actions { justify-items: start; }
        }
        @media (max-width: 480px) {
          .quest-header { display: block; }
          .quest-badge { display: inline-block; margin-top: 14px; }
          .quest-card { padding: 17px; border-radius: 15px; }
          .add-row { grid-template-columns: 1fr; }
          .game-canvas { height: 220px; }
          .world-canvas { height: 300px; }
          .timer-row { align-items: flex-end; }
          .control-row { grid-template-columns: 1fr; }
          .quest-header { display: block; }
          .header-actions { margin-top: 15px; }
          .view-toggle { width: 100%; }
          .view-toggle button { flex: 1; }
          .world-controls { align-items: stretch; flex-direction: column; }
          .defense-button { width: 100%; }
          .zone-buttons { grid-template-columns: 1fr; }
          .zone-buttons button { display: flex; justify-content: space-between; align-items: center; gap: 9px; }
          .world-interaction { align-items: stretch; flex-direction: column; }
          .interaction-button { width: 100%; }
          .hype-card { display: block; }
          .hype-button { width: 100%; margin-top: 15px; }
        }
      `}</style>

      <header className="quest-header">
        <div>
          <p className="quest-kicker">A tiny step is still a win</p>
          <h1>Procrastination Quest</h1>
          <p className="quest-subtitle">Pick a task, play a quick round, and make a little progress. No perfection required.</p>
        </div>
        <div className="header-actions">
          <div className="view-toggle" role="group" aria-label="Game view">
            <button type="button" className={view === 'minigame' ? 'selected' : ''} aria-pressed={view === 'minigame'} onClick={() => setView('minigame')}>Task &amp; Minigame</button>
            <button type="button" className={view === 'world' ? 'selected' : ''} aria-pressed={view === 'world'} onClick={() => setView('world')}>Top-Down World</button>
          </div>
          <span className="quest-badge">Your next small win awaits</span>
        </div>
      </header>

      <div className="quest-layout">
        <section className="quest-card task-card" aria-labelledby="task-heading">
          <h2 id="task-heading">Your quest list</h2>
          <p className="section-lead">Choose a task to work on—inside, outside, or in your work zone.</p>
          <form onSubmit={handleAddTask}>
            <label className="field-label" htmlFor="task-title">Add a task</label>
            <div className="add-row">
              <input
                id="task-title"
                value={taskTitle}
                onChange={(event) => setTaskTitle(event.target.value)}
                placeholder="e.g. Clear the kitchen counter"
                maxLength={100}
              />
              <select
                aria-label="Task category"
                value={taskCategory}
                onChange={(event) => setTaskCategory(event.target.value)}
              >
                <option value="inside">Inside</option>
                <option value="outside">Outside</option>
                <option value="work">Work</option>
              </select>
            </div>
            <button className="quest-button" type="submit" style={{ width: '100%', marginTop: 9 }}>Add task</button>
          </form>

          <p className="field-label" id="active-task-label">Select your active task</p>
          <ul className="task-list" aria-labelledby="active-task-label">
            {tasks.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  className={`task-choice${activeTaskId === task.id ? ' active' : ''}`}
                  onClick={() => setActiveTaskId(task.id)}
                  aria-pressed={activeTaskId === task.id}
                  disabled={isRunning}
                >
                  <span className="task-symbol" aria-hidden="true">{task.category === 'outside' ? '🛍️' : task.category === 'work' ? '💻' : '🏠'}</span>
                  <span>
                    <span className="task-name">{task.title}</span>
                    <span className="task-kind">{task.category} task</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {activeTask?.category === 'work' && (
            <button type="button" className="quest-button unlock-button" style={{ width:'100%', marginTop:10 }} onClick={launchWorkGame}>
              ⚡ Launch Work Side-Scroller
            </button>
          )}
          {taskStorageError && <p className="task-storage-warning" role="status">{taskStorageError}</p>}
        </section>

        {view === 'world' && (
          <section className="quest-card world-card" aria-labelledby="world-heading">
            <div className="world-heading">
              <div>
                <h2 id="world-heading">Top-Down World</h2>
                <p className="section-lead">Explore your home base and head out on a small quest.</p>
              </div>
              <div className="world-stats" aria-live="polite">
                <span className="points-pill">✨ {points} World Points</span>
                <span className="morale-pill">💚 Morale {worldData.morale}/100</span>
              </div>
            </div>

            <div className="world-tabs" role="group" aria-label="World map">
              <button
                type="button"
                className={worldMap === 'inside' ? 'selected' : ''}
                aria-pressed={worldMap === 'inside'}
                onClick={() => handleWorldMapChange('inside')}
              >
                Inside
              </button>
              <button
                type="button"
                className={worldMap === 'outside' ? 'selected' : ''}
                aria-pressed={worldMap === 'outside'}
                onClick={() => handleWorldMapChange('outside')}
              >
                Outside
              </button>
            </div>

            {worldMap === 'inside' ? (
              <>
                <div className="room-heading">
                  <strong>{HOUSE_ROOMS[currentRoom].name}</strong>
                  <span>House room {HOUSE_ROOM_IDS.indexOf(currentRoom) + 1} of {HOUSE_ROOM_IDS.length}</span>
                </div>
                <div className="room-switcher" role="tablist" aria-label="House rooms">
                  {HOUSE_ROOM_IDS.map((roomId) => (
                    <button
                      key={roomId}
                      type="button"
                      role="tab"
                      aria-selected={currentRoom === roomId}
                      className={currentRoom === roomId ? 'selected' : ''}
                      onClick={() => handleRoomTab(roomId)}
                    >
                      {HOUSE_ROOMS[roomId].name}
                    </button>
                  ))}
                </div>
                <p className="world-instructions">
                  {defenseMode
                    ? 'Defense test active: click or tap red hazards before they reach the center. Barricades physically stop hazards, take up to 3 hits, and can be repaired.'
                    : buildMode
                      ? 'Build mode: select an item, then tap an empty tile to place it. Choose Remove / Refund to pick items back up.'
                      : rearrangeMode
                        ? 'Move / Rearrange: select a furniture piece or room item, then tap an open tile. Doorways and stations stay clear.'
                      : 'Walk with arrows / WASD, tap a floor tile, or use the D-pad. Walk onto a doorway tile or tap a door to change rooms; approach a station to interact.'}
                </p>
                <div className="canvas-locked">
                  <canvas
                    ref={worldCanvasRef}
                    className="world-canvas"
                    tabIndex={0}
                    onPointerMove={handleWorldPointerMove}
                    onPointerDown={handleWorldPointerDown}
                    aria-label="Straight-aligned top-down house. Move the character with arrows, WASD, the D-pad, or tap a floor tile."
                    role="img"
                  >
                    Your browser does not support HTML5 Canvas.
                  </canvas>
                  {isLocked && (
                    <div className="canvas-overlay" role="status">
                      <strong>Chunk complete!</strong>
                      <span>Gameplay is paused. Unlock when you’re ready for another chunk.</span>
                    </div>
                  )}
                </div>
                {worldInteraction && (
                  <div className="world-interaction" role="status">
                    <div>
                      <strong>{worldInteraction.title}</strong>
                      <p>{worldInteraction.action} <span className="interaction-hint">Press E or tap to interact.</span></p>
                    </div>
                    <button type="button" className="quest-button interaction-button" onClick={handleWorldInteraction}>
                      {worldInteraction.id === 'work-laptop' ? 'E / Tap · Work Side-Scroller' : worldInteraction.id === 'build' ? 'E / Tap · Build' : worldInteraction.id === 'closet' ? 'E / Tap · Inspect Closet' : worldInteraction.id === 'pet' ? 'E / Tap · Cheer Pet' : worldInteraction.id === 'self-care' ? 'E / Tap · Self-Care' : worldInteraction.id === 'prep-counter' ? 'E / Tap · Check Counter' : worldInteraction.id === 'car' ? 'E / Tap · Drive Car' : worldInteraction.id === 'errand' ? 'E / Tap · Start Errand' : worldMap === 'inside' ? 'E / Tap · Step Outside' : 'E / Tap · Go Inside'}
                    </button>
                  </div>
                )}
                <div className="walk-controls" role="group" aria-label="Walk direction controls">
                  <button type="button" className="walk-up" aria-label="Walk up" onClick={() => walkOneTile('up')}>↑</button>
                  <button type="button" className="walk-left" aria-label="Walk left" onClick={() => walkOneTile('left')}>←</button>
                  <button type="button" className="walk-down" aria-label="Walk down" onClick={() => walkOneTile('down')}>↓</button>
                  <button type="button" className="walk-right" aria-label="Walk right" onClick={() => walkOneTile('right')}>→</button>
                </div>
                <div className="world-controls">
                  <button
                    type="button"
                    className={`quest-button${rearrangeMode ? ' active' : ''}`}
                    aria-pressed={rearrangeMode}
                    onClick={() => {
                      const enabled = !rearrangeMode
                      setRearrangeMode(enabled)
                      setBuildMode(false)
                      setRearrangeSelection(null)
                      setSelectedRoomItem('Walk')
                      setWorldInteraction(null)
                      setWorldNotice(enabled ? 'Move / Rearrange is on. Select a piece, then tap an open tile.' : 'Move / Rearrange is off.')
                    }}
                  >
                    {rearrangeMode ? 'Finish Rearranging' : '↔ Move / Rearrange'}
                  </button>
                  <button
                    type="button"
                    className={`quest-button build-toggle${buildMode ? ' active' : ''}`}
                    aria-pressed={buildMode}
                    onClick={() => {
                      const enabled = !buildMode
                      setBuildMode(enabled)
                      setRearrangeMode(false)
                      setRearrangeSelection(null)
                      setSelectedRoomItem(enabled ? 'Rug' : 'Walk')
                      setWorldInteraction(null)
                    }}
                  >
                    {buildMode ? 'Exit Build Mode' : 'Build / Barricade'}
                  </button>
                  {buildMode && (
                  <div className="room-tools">
                    <span className="field-label">Build palette · World Points</span>
                    <div className="item-picker" role="group" aria-label="Room item to place">
                      {['Walk', ...roomItemNames, 'Remove / Refund'].map((item) => (
                        <button
                          key={item}
                          type="button"
                          className={selectedRoomItem === item ? 'selected' : ''}
                          aria-pressed={selectedRoomItem === item}
                          onClick={() => setSelectedRoomItem(item)}
                          disabled={isRunning}
                        >
                          {item === 'Walk' ? 'Walk / Move' : roomItemCosts[item] ? `${item} - ${roomItemCosts[item]} pts` : item}
                        </button>
                      ))}
                    </div>
                    <label className="color-picker">
                      Barricade / item color
                      <input
                        type="color"
                        value={selectedItemColor}
                        onChange={(event) => setSelectedItemColor(event.target.value)}
                        aria-label="Choose placed item color"
                      />
                    </label>
                    <p className="room-tool-hint">Barricades take 3 hits. Select Barricade and tap a damaged tile to repair it for {BARRICADE_REPAIR_COST} points.</p>
                  </div>
                  )}
                  <button
                    type="button"
                    className={`quest-button defense-button${defenseMode ? ' active' : ''}`}
                    aria-pressed={defenseMode}
                    onClick={() => {
                      const enabled = !defenseMode
                      setDefenseMode(enabled)
                      if (enabled) {
                        setBuildMode(false)
                        setRearrangeMode(false)
                        setRearrangeSelection(null)
                      }
                      else spookPet('The survival wave ended and startled your companion. Search the rooms to comfort them.')
                      setWorldScore(0)
                      setWorldNotice('')
                    }}
                  >
                    {defenseMode ? 'Stop Defense Test' : 'Test Barricade Defense'}
                  </button>
                </div>
                <p className="world-score">{defenseMode ? `Hazards cleared: ${worldScore}` : 'Unlock a completed chunk to earn +25 World Points.'}</p>
                {worldNotice && <p className="world-notice" role="status">{worldNotice}</p>}
              </>
            ) : (
              <>
                {selectedZone === 'map' ? (
                  <>
                    <p className="world-instructions">Walk with arrows / WASD, tap a tile, or use the D-pad. Approach or tap a location to enter it.</p>
                    <canvas
                      ref={worldCanvasRef}
                      className="world-canvas outside-map-canvas"
                      tabIndex={0}
                      onPointerDown={handleWorldPointerDown}
                      aria-label="Straight-aligned outside map with Car, Errand Stop, and Front Door locations."
                      role="img"
                    >
                      Your browser does not support HTML5 Canvas.
                    </canvas>
                    <div className="walk-controls" role="group" aria-label="Walk direction controls">
                      <button type="button" className="walk-up" aria-label="Walk up" onClick={() => walkOneTile('up')}>↑</button>
                      <button type="button" className="walk-left" aria-label="Walk left" onClick={() => walkOneTile('left')}>←</button>
                      <button type="button" className="walk-down" aria-label="Walk down" onClick={() => walkOneTile('down')}>↓</button>
                      <button type="button" className="walk-right" aria-label="Walk right" onClick={() => walkOneTile('right')}>→</button>
                    </div>
                    {worldInteraction && (
                      <div className="world-interaction" role="status">
                        <div>
                          <strong>{worldInteraction.title}</strong>
                          <p>{worldInteraction.action} <span className="interaction-hint">Press E or tap to interact.</span></p>
                        </div>
                        <button type="button" className="quest-button interaction-button" onClick={handleWorldInteraction}>
                          {worldInteraction.id === 'work-laptop' ? 'E / Tap · Work Side-Scroller' : worldInteraction.id === 'car' ? 'E / Tap · Drive Car' : worldInteraction.id === 'errand' ? 'E / Tap · Start Errand' : 'E / Tap · Go Inside'}
                        </button>
                      </div>
                    )}
                    <div className="zone-buttons">
                      <button type="button" onClick={() => launchWorldZone('car')}><strong>🚗 Car</strong><span>Driving Minigame</span></button>
                      <button type="button" onClick={() => launchWorldZone('errand')}><strong>🛒 Errand Stop</strong><span>Cart Dash</span></button>
                      <button type="button" onClick={() => launchWorldZone('home')}><strong>🏠 Front Door</strong><span>Return Inside</span></button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="zone-title-row">
                      <div>
                        <h3>{selectedZone === 'car' ? '🚗 Driving Minigame' : '🛒 Cart Dash'}</h3>
                        <p className="world-instructions">
                          {isRunning
                            ? selectedZone === 'car'
                              ? 'Steer with ← / → keys, mouse, or touch. Collect ⛽ fuel and 🛍️ errand tokens; avoid 🚧 hazards.'
                              : 'Steer your cart with your mouse or finger. Pick up five groceries to complete the errand.'
                            : selectedZone === 'car'
                              ? 'Start your chunk below, then steer with ← / → keys, mouse, or touch.'
                              : 'Start your chunk below, then steer with your mouse or finger.'}
                        </p>
                      </div>
                      <button type="button" className="back-button" onClick={returnToWorldMap}>← Back to World Map</button>
                    </div>
                    <div className="canvas-locked">
                      <canvas
                        ref={worldCanvasRef}
                        className="world-canvas"
                        tabIndex={0}
                        onPointerMove={handleWorldPointerMove}
                        onPointerDown={handleWorldPointerMove}
                        aria-label={selectedZone === 'car' ? 'Top-down driving minigame. Steer to avoid road hazards.' : 'Top-down Cart Dash. Steer to catch falling groceries.'}
                        role="img"
                      >
                        Your browser does not support HTML5 Canvas.
                      </canvas>
                      {isLocked && (
                        <div className="canvas-overlay" role="status">
                          <strong>Chunk complete!</strong>
                          <span>Gameplay is paused. Unlock when you’re ready for another chunk.</span>
                        </div>
                      )}
                    </div>
                    <p className="world-score">
                      {selectedZone === 'car' ? `Road tokens collected: ${worldScore}` : `Errand items: ${worldScore} / 5`}
                    </p>
                  </>
                )}
                {worldNotice && <p className="world-notice" role="status">{worldNotice}</p>}
              </>
            )}
            {storageError && <p className="storage-warning" role="status">{storageError}</p>}
            {worldData.error && <p className="storage-warning" role="status">{worldData.error}</p>}
            {timerControls}
          </section>
        )}
        {view === 'minigame' && (
        <section className="quest-card game-card" aria-labelledby="game-heading">
          <div className="game-title-row">
            <div>
              <h2 id="game-heading">{activeTask?.category === 'work' ? 'Work Side-Scroller' : mode === 'outside' ? 'Cart Dash' : 'Tidy Catch'}</h2>
              <p className="section-lead" style={{ marginBottom: 0 }}>
                {activeTask ? `A little play while you work on “${activeTask.title}.”` : 'Choose a task to start your quest.'}
              </p>
            </div>
            <span className="mode-pill">{activeTask?.category === 'work' ? 'Work quest' : mode === 'outside' ? 'Outside quest' : 'Inside quest'}</span>
          </div>

          {activeTask?.category === 'work' ? (
            <button type="button" className="quest-button unlock-button" style={{ width:'100%', marginTop:14 }} onClick={launchWorkGame}>
              Play Work Side-Scroller
            </button>
          ) : <div className="canvas-locked">
            <canvas
              ref={canvasRef}
              className="game-canvas"
              onPointerMove={movePlayerToPointer}
              onPointerDown={movePlayerToPointer}
              aria-label={mode === 'outside'
                ? 'Cart Dash game area. Move the cart to catch groceries and avoid the rival.'
                : 'Tidy Catch game area. Move the bin to catch falling clutter.'}
              role="img"
            >
              Your browser does not support HTML5 Canvas.
            </canvas>
            {isLocked && (
              <div className="canvas-overlay" role="status">
                <strong>Chunk complete!</strong>
                <span>Gameplay is paused. Take a breath, then unlock when you’re ready.</span>
              </div>
            )}
          </div>}
          <p className="game-hint">
            {activeTask?.category === 'work'
              ? 'Jump over distraction bots, find high-path loot, and bring your boosters to the Closet Villain fight.'
              : mode === 'outside'
              ? 'Move your cart with your mouse or finger to catch groceries. Watch out for the rival!'
              : 'Move your bin with your mouse or finger to catch the falling clutter.'}
          </p>

          {timerControls}
        </section>
        )}

        <section className="quest-card hype-card" aria-labelledby="hype-heading">
          <div>
            <h2 id="hype-heading">Hype Lounge</h2>
            <p className="quote" aria-live="polite">“{quotes[quoteIndex]}”</p>
            {loungeMessage && <p className="hype-message" role="status">{loungeMessage}</p>}
          </div>
          <button type="button" className="quest-button hype-button" onClick={handleHypeClick}>
            Hype me up ✨
          </button>
        </section>
      </div>
      {workGameOpen && (
        <WorkSideScroller
          difficulty={workDifficulty}
          onLoot={collectWorkLoot}
          onComplete={finishWorkStage}
          onExit={() => setWorkGameOpen(false)}
        />
      )}
    </main>
  )
}

export default App
