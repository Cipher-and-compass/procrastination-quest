import { useEffect, useRef, useState } from 'react'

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
const roomGrid = { columns: 5, rows: 4 }
const roomItemNames = ['Rug', 'Desk', 'Plant', 'Barricade']
const roomItemCosts = { Rug: 15, Desk: 25, Plant: 20, Barricade: 25 }
const worldPointsPerUnlock = 25
const insideSpots = [
  { id: 'pet', col: 0, row: 1, title: 'Pet Spot', action: 'Give your pet a little attention.' },
  { id: 'closet', col: 4, row: 0, title: 'Closet Door', action: 'Face the Closet Villain and clear one tiny task.' },
  { id: 'build', col: 2, row: 3, title: 'Barricade / Build', action: 'Choose a build tool, then tap a floor tile to place it.' },
]
const outsideSpots = [
  { id: 'car', col: 0, row: 2, title: 'Car', action: 'Start the top-down driving minigame.' },
  { id: 'errand', col: 2, row: 2, title: 'Errand Stop', action: 'Start a quick five-item pickup challenge.' },
  { id: 'front-door', col: 4, row: 2, title: 'Front Door', action: 'Return to your inside house.' },
]

function isometricMetrics(width, height) {
  const tileWidth = Math.min(92, ((width - 72) * 2) / (roomGrid.columns + roomGrid.rows))
  const tileHeight = tileWidth * 0.52
  return {
    tileWidth,
    tileHeight,
    originX: width / 2,
    originY: height * 0.29,
  }
}

function gridToScreen(col, row, metrics) {
  return {
    x: metrics.originX + (col - row) * metrics.tileWidth / 2,
    y: metrics.originY + (col + row) * metrics.tileHeight / 2,
  }
}

function readWorldSave() {
  try {
    const saved = window.localStorage.getItem(worldSaveKey)
    if (!saved) return { points: 0, items: {}, map: 'inside', zone: 'map', error: '' }

    const parsed = JSON.parse(saved)
    if (!Number.isInteger(parsed.points) || parsed.points < 0 || !parsed.items || typeof parsed.items !== 'object' || Array.isArray(parsed.items)) {
      throw new Error('Saved room data has an unexpected format.')
    }

    const items = Object.fromEntries(
      Object.entries(parsed.items).filter(([key, item]) => {
        const coordinates = key.split(':')
        const [column, row] = coordinates.map(Number)
        return coordinates.length === 2
          && roomItemNames.includes(item)
          && Number.isInteger(column) && column >= 0 && column < roomGrid.columns
          && Number.isInteger(row) && row >= 0 && row < roomGrid.rows
      }),
    )
    return {
      points: parsed.points,
      items,
      map: parsed.map === 'outside' ? 'outside' : 'inside',
      zone: ['map', 'car', 'errand'].includes(parsed.zone) ? parsed.zone : 'map',
      error: '',
    }
  } catch {
    return {
      points: 0,
      items: {},
      map: 'inside',
      zone: 'map',
      error: 'Saved world data could not be loaded. This session can still be played, but changes will not overwrite the saved data.',
    }
  }
}

function App() {
  const [worldData, setWorldData] = useState(readWorldSave)
  const [tasks, setTasks] = useState(initialTasks)
  const [activeTaskId, setActiveTaskId] = useState(worldData.map === 'outside' && worldData.zone !== 'map' ? 2 : 1)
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
  const [selectedZone, setSelectedZone] = useState(worldData.zone)
  const [selectedRoomItem, setSelectedRoomItem] = useState('Rug')
  const [defenseMode, setDefenseMode] = useState(false)
  const [worldScore, setWorldScore] = useState(0)
  const [worldNotice, setWorldNotice] = useState('')
  const [worldInteraction, setWorldInteraction] = useState(null)
  const [storageError, setStorageError] = useState('')
  const canvasRef = useRef(null)
  const worldCanvasRef = useRef(null)
  const worldEngineRef = useRef({
    scene: '',
    hazards: [],
    things: [],
    playerX: 0.5,
    tokenCount: 0,
    spawnTime: 0,
    player: { col: 2, row: 3 },
    target: null,
    keys: new Set(),
    activeSpot: null,
  })
  const timerEndsAt = useRef(0)
  const nextTaskId = useRef(3)

  const activeTask = tasks.find((task) => task.id === activeTaskId)
  const mode = activeTask?.category === 'outside' ? 'outside' : 'inside'
  const points = worldData.points
  const roomItems = worldData.items

  function commitWorldData(nextData) {
    setWorldData(nextData)
    if (nextData.error) return
    try {
      window.localStorage.setItem(worldSaveKey, JSON.stringify({
        points: nextData.points,
        items: nextData.items,
        map: nextData.map,
        zone: nextData.zone,
      }))
      setStorageError('')
    } catch {
      setStorageError('Your browser blocked saving the world locally. Placed items and points will reset after reload.')
    }
  }

  useEffect(() => {
    if (!isRunning) return undefined

    const timerId = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((timerEndsAt.current - Date.now()) / 1000))
      setSecondsLeft(remaining)
      if (remaining === 0) {
        setIsRunning(false)
        setIsLocked(true)
      }
    }, 100)

    return () => window.clearInterval(timerId)
  }, [isRunning])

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
      context.beginPath()
      context.roundRect(playerLeft, playerY, playerWidth, playerHeight, 7)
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

    const scene = worldMap === 'inside'
      ? `inside:${defenseMode ? 'defense' : 'room'}`
      : `outside:${selectedZone}`
    const engine = worldEngineRef.current
    if (engine.scene !== scene) {
      engine.scene = scene
      engine.hazards = []
      engine.things = []
      engine.playerX = 0.5
      engine.tokenCount = 0
      engine.spawnTime = 0
    }

    const animateDefense = worldMap === 'inside' && defenseMode && !isLocked
    const animateMinigame = worldMap === 'outside'
      && (selectedZone === 'car' || selectedZone === 'errand')
      && isRunning && !isLocked
    let frameId
    let previousTime = 0
    canvas.dataset.playerX = String(engine.playerX)

    const drawRoom = (width, height) => {
      context.fillStyle = '#d7e8d4'
      context.fillRect(0, 0, width, height)
      context.fillStyle = '#fff8e9'
      context.fillRect(14, 14, width - 28, height - 28)
      context.strokeStyle = '#9b7955'
      context.lineWidth = 9
      context.strokeRect(18, 18, width - 36, height - 36)

      const roomX = 30
      const roomY = 30
      const roomWidth = width - 60
      const roomHeight = height - 60
      const cellWidth = roomWidth / roomGrid.columns
      const cellHeight = roomHeight / roomGrid.rows
      for (let row = 0; row < roomGrid.rows; row += 1) {
        for (let column = 0; column < roomGrid.columns; column += 1) {
          context.fillStyle = (row + column) % 2 === 0 ? '#f6efdf' : '#f1e8d7'
          context.fillRect(roomX + column * cellWidth, roomY + row * cellHeight, cellWidth, cellHeight)
        }
      }
      context.strokeStyle = 'rgba(125, 103, 78, .3)'
      context.lineWidth = 1
      for (let column = 0; column <= roomGrid.columns; column += 1) {
        context.beginPath()
        context.moveTo(roomX + column * cellWidth, roomY)
        context.lineTo(roomX + column * cellWidth, roomY + roomHeight)
        context.stroke()
      }
      for (let row = 0; row <= roomGrid.rows; row += 1) {
        context.beginPath()
        context.moveTo(roomX, roomY + row * cellHeight)
        context.lineTo(roomX + roomWidth, roomY + row * cellHeight)
        context.stroke()
      }

      Object.entries(roomItems).forEach(([key, item]) => {
        const [column, row] = key.split(':').map(Number)
        const x = roomX + column * cellWidth
        const y = roomY + row * cellHeight
        const insetX = cellWidth * 0.14
        const insetY = cellHeight * 0.16
        if (item === 'Rug') {
          context.fillStyle = '#dc8f71'
          context.beginPath()
          context.roundRect(x + insetX, y + insetY, cellWidth - insetX * 2, cellHeight - insetY * 2, 8)
          context.fill()
          context.strokeStyle = '#f8d7b8'
          context.lineWidth = 2
          context.strokeRect(x + insetX + 5, y + insetY + 5, cellWidth - insetX * 2 - 10, cellHeight - insetY * 2 - 10)
        } else if (item === 'Desk') {
          context.fillStyle = '#986b48'
          context.beginPath()
          context.roundRect(x + insetX, y + insetY + 3, cellWidth - insetX * 2, cellHeight * 0.58, 4)
          context.fill()
          context.fillStyle = '#704d37'
          context.fillRect(x + cellWidth * 0.3, y + cellHeight * 0.68, 5, cellHeight * 0.19)
          context.fillRect(x + cellWidth * 0.68, y + cellHeight * 0.68, 5, cellHeight * 0.19)
        } else if (item === 'Plant') {
          context.fillStyle = '#c77a4b'
          context.beginPath()
          context.roundRect(x + cellWidth * 0.35, y + cellHeight * 0.56, cellWidth * 0.3, cellHeight * 0.23, 4)
          context.fill()
          context.fillStyle = '#428a5c'
          context.beginPath()
          context.arc(x + cellWidth / 2, y + cellHeight * 0.42, Math.min(cellWidth, cellHeight) * 0.23, 0, Math.PI * 2)
          context.fill()
        } else {
          context.fillStyle = '#6e7885'
          context.fillRect(x + cellWidth * 0.16, y + cellHeight * 0.35, cellWidth * 0.68, cellHeight * 0.27)
          context.fillStyle = '#f5cb70'
          for (let stripe = 0; stripe < 3; stripe += 1) {
            context.fillRect(x + cellWidth * (0.25 + stripe * 0.22), y + cellHeight * 0.35, cellWidth * 0.09, cellHeight * 0.27)
          }
        }
        context.fillStyle = '#364559'
        context.font = '11px system-ui'
        context.textAlign = 'center'
        context.textBaseline = 'alphabetic'
        context.fillText(item, x + cellWidth / 2, y + cellHeight - 4)
      })

      context.fillStyle = '#6b9b75'
      context.beginPath()
      context.arc(width / 2, height / 2, 12, 0, Math.PI * 2)
      context.fill()
      context.fillStyle = '#fff'
      context.font = 'bold 10px system-ui'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText('HOME', width / 2, height / 2)

      context.fillStyle = '#fff8e9'
      context.fillRect(width / 2 - 24, height - 35, 48, 17)
      context.fillStyle = '#986b48'
      context.fillRect(width / 2 - 15, height - 31, 30, 7)
      context.fillStyle = '#364559'
      context.font = 'bold 9px system-ui'
      context.fillText('DOOR', width / 2, height - 17)

      if (defenseMode) {
        engine.hazards.forEach((hazard) => {
          context.fillStyle = '#d55350'
          context.beginPath()
          context.arc(hazard.x * width, hazard.y * height, 14, 0, Math.PI * 2)
          context.fill()
          context.fillStyle = '#fff'
          context.font = 'bold 13px system-ui'
          context.fillText('!', hazard.x * width, hazard.y * height + 1)
        })
      }
    }

    const drawOutsideMap = (width, height) => {
      context.fillStyle = '#bfe0be'
      context.fillRect(0, 0, width, height)
      context.fillStyle = '#8797a0'
      context.fillRect(0, height * 0.37, width, height * 0.28)
      context.strokeStyle = '#e9e4c9'
      context.lineWidth = 3
      context.setLineDash([15, 11])
      context.beginPath()
      context.moveTo(0, height * 0.51)
      context.lineTo(width, height * 0.51)
      context.stroke()
      context.setLineDash([])

      const locations = [
        { x: 0.07, label: '🚗  CAR', subtitle: 'Driving Minigame', color: '#91b5e8' },
        { x: 0.37, label: '🛒  ERRAND STOP', subtitle: 'Cart Dash', color: '#f0d17e' },
        { x: 0.69, label: '🏠  FRONT DOOR', subtitle: 'Return Inside', color: '#e5a28e' },
      ]
      locations.forEach((location) => {
        const boxX = location.x * width
        const boxWidth = width * 0.24
        const boxY = height * 0.13
        const boxHeight = height * 0.22
        context.fillStyle = 'rgba(43, 74, 57, .15)'
        context.beginPath()
        context.roundRect(boxX + 3, boxY + 5, boxWidth, boxHeight, 12)
        context.fill()
        context.fillStyle = location.color
        context.beginPath()
        context.roundRect(boxX, boxY, boxWidth, boxHeight, 12)
        context.fill()
        context.fillStyle = '#263746'
        context.font = `bold ${Math.max(11, Math.min(15, width * 0.027))}px system-ui`
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillText(location.label, boxX + boxWidth / 2, boxY + boxHeight * 0.42)
        context.font = `${Math.max(10, Math.min(13, width * 0.023))}px system-ui`
        context.fillText(location.subtitle, boxX + boxWidth / 2, boxY + boxHeight * 0.72)
      })
      context.fillStyle = '#557454'
      context.font = 'bold 13px system-ui'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText('Tap a place to explore', width / 2, height * 0.82)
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
      context.beginPath()
      context.roundRect(playerLeft, playerY, playerWidth, playerHeight, 9)
      context.fill()
      context.fillStyle = '#fff'
      context.font = '18px system-ui'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(isDriving ? '🚙' : '🛒', engine.playerX * width, playerY + playerHeight / 2)
    }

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
      context.clearRect(0, 0, width, height)

      if (worldMap === 'inside') {
        if (animateDefense && timestamp - engine.spawnTime > 1050) {
          engine.spawnTime = timestamp
          const side = Math.floor(Math.random() * 4)
          engine.hazards.push({
            x: side === 0 ? Math.random() : side === 1 ? 0 : side === 2 ? Math.random() : 1,
            y: side === 0 ? 0 : side === 1 ? Math.random() : side === 2 ? 1 : Math.random(),
          })
        }
        const getTileAt = (x, y) => {
          const roomX = 30
          const roomY = 30
          const roomWidth = width - 60
          const roomHeight = height - 60
          const pixelX = x * width
          const pixelY = y * height
          if (pixelX < roomX || pixelX >= roomX + roomWidth || pixelY < roomY || pixelY >= roomY + roomHeight) return null
          const column = Math.floor((pixelX - roomX) / (roomWidth / roomGrid.columns))
          const row = Math.floor((pixelY - roomY) / (roomHeight / roomGrid.rows))
          return roomItems[`${column}:${row}`]
        }
        engine.hazards = engine.hazards.filter((hazard) => {
          if (animateDefense) {
            const dx = width / 2 - hazard.x * width
            const dy = height / 2 - hazard.y * height
            const distance = Math.hypot(dx, dy)
            if (distance < 22) {
              setWorldNotice('A clutter token reached the room center—try clearing them sooner.')
              return false
            }
            const currentTile = getTileAt(hazard.x, hazard.y)
            const normalStep = Math.min(65 * elapsed, distance)
            const proposedX = hazard.x + (dx / distance) * normalStep / width
            const proposedY = hazard.y + (dy / distance) * normalStep / height
            const nextTile = getTileAt(proposedX, proposedY)
            const step = currentTile === 'Barricade'
              ? Math.min(18 * elapsed, distance)
              : nextTile === 'Barricade' ? 0 : normalStep
            hazard.x += (dx / distance) * step / width
            hazard.y += (dy / distance) * step / height
          }
          return true
        })
        drawRoom(width, height)
      } else if (selectedZone === 'map') {
        drawOutsideMap(width, height)
      } else if (selectedZone === 'home') {
        drawRoom(width, height)
      } else {
        drawZoneGame(width, height, elapsed, timestamp)
      }

      if (animateDefense || animateMinigame) frameId = window.requestAnimationFrame(draw)
    }

    draw(performance.now())
    return () => window.cancelAnimationFrame(frameId)
  }, [view, worldMap, selectedZone, defenseMode, roomItems, isRunning, isLocked])

  useEffect(() => {
    if (view !== 'world' || worldMap !== 'outside' || selectedZone !== 'car' || !isRunning || isLocked) return undefined

    const handleKeyDown = (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'a', 'd', 'A', 'D'].includes(event.key)) return
      const target = event.target
      if (target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(target.tagName)) return

      const canvas = worldCanvasRef.current
      if (!canvas) return
      event.preventDefault()
      const currentX = Number(canvas.dataset.playerX)
      const position = Number.isFinite(currentX) ? currentX : worldEngineRef.current.playerX
      const direction = ['ArrowLeft', 'a', 'A'].includes(event.key) ? -1 : 1
      canvas.dataset.playerX = String(Math.max(0.18, Math.min(0.82, position + direction * 0.055)))
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [view, worldMap, selectedZone, isRunning, isLocked])

  function handleAddTask(event) {
    event.preventDefault()
    const title = taskTitle.trim()
    if (!title) return

    const task = { id: nextTaskId.current, title, category: taskCategory }
    nextTaskId.current += 1
    setTasks((currentTasks) => [...currentTasks, task])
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
    commitWorldData({ ...worldData, points: worldData.points + worldPointsPerUnlock })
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

  function launchWorldZone(zone) {
    if (zone === 'home') {
      setWorldMap('inside')
      setSelectedZone('map')
      setDefenseMode(false)
      commitWorldData({ ...worldData, map: 'inside', zone: 'map' })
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
  }

  function handleWorldMapChange(map) {
    setWorldMap(map)
    setSelectedZone('map')
    setDefenseMode(false)
    commitWorldData({ ...worldData, map, zone: 'map' })
  }

  function returnToWorldMap() {
    setSelectedZone('map')
    commitWorldData({ ...worldData, map: 'outside', zone: 'map' })
  }

  function handleWorldPointerMove(event) {
    const rect = event.currentTarget.getBoundingClientRect()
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
    const normalizedX = x / rect.width
    const normalizedY = y / rect.height

    if (worldMap === 'inside') {
      if (defenseMode) {
        const engine = worldEngineRef.current
        const hazardIndex = engine.hazards.findIndex((hazard) => (
          Math.hypot((hazard.x * rect.width) - x, (hazard.y * rect.height) - y) < 25
        ))
        if (hazardIndex >= 0) {
          engine.hazards.splice(hazardIndex, 1)
          setWorldScore((current) => current + 1)
          setWorldNotice('Hazard cleared! Nice defense.')
        }
        return
      }

      const roomX = 30
      const roomY = 30
      const roomWidth = rect.width - 60
      const roomHeight = rect.height - 60
      if (x < roomX || x >= roomX + roomWidth || y < roomY || y >= roomY + roomHeight) return
      const column = Math.floor((x - roomX) / (roomWidth / roomGrid.columns))
      const row = Math.floor((y - roomY) / (roomHeight / roomGrid.rows))
      const key = `${column}:${row}`
      const existingItem = roomItems[key]
      if (existingItem) {
        if (selectedRoomItem !== 'Remove / Refund' && existingItem !== selectedRoomItem) {
          setWorldNotice(`This tile has a ${existingItem}. Choose Remove / Refund to clear it first.`)
          return
        }
        const items = { ...worldData.items }
        delete items[key]
        const refund = roomItemCosts[existingItem]
        commitWorldData({ ...worldData, points: worldData.points + refund, items })
        setWorldNotice(`${existingItem} removed. ${refund} points refunded.`)
      } else if (selectedRoomItem === 'Remove / Refund') {
        setWorldNotice('There is no item on this tile to remove.')
      } else {
        const cost = roomItemCosts[selectedRoomItem]
        if (points < cost) {
          setWorldNotice(`${selectedRoomItem} costs ${cost} points. Unlock a work chunk to earn 25 points.`)
          return
        }
        commitWorldData({
          ...worldData,
          points: worldData.points - cost,
          items: { ...worldData.items, [key]: selectedRoomItem },
        })
        setWorldNotice(`${selectedRoomItem} placed for ${cost} points. Choose Remove / Refund or tap it again to remove it.`)
      }
      return
    }

    if (selectedZone !== 'map') return
    if (normalizedY < 0.13 || normalizedY > 0.36) return
    if (normalizedX >= 0.07 && normalizedX <= 0.31) launchWorldZone('car')
    else if (normalizedX >= 0.37 && normalizedX <= 0.61) launchWorldZone('errand')
    else if (normalizedX >= 0.69 && normalizedX <= 0.93) launchWorldZone('home')
  }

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
        .points-pill { flex: 0 0 auto; border: 1px solid #f1dfb6; border-radius: 999px; padding: 6px 11px; color: #78551f; background: #fff8e9; font-size: .82rem; font-weight: 800; }
        .world-tabs { margin-top: 17px; }
        .world-instructions { margin: 14px 0 0 !important; color: var(--muted); font-size: .84rem; }
        .world-canvas { display: block; width: 100%; height: 340px; margin-top: 10px; border: 1px solid #dce5ee; border-radius: 13px; cursor: crosshair; touch-action: none; }
        .world-canvas:focus-visible { outline: 3px solid rgba(66, 104, 213, .35); outline-offset: 2px; }
        .outside-map-canvas { cursor: pointer; }
        .world-controls { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-top: 13px; }
        .room-tools { min-width: 0; }
        .room-tools .field-label { margin: 0 0 7px; }
        .item-picker { display: flex; flex-wrap: wrap; gap: 6px; }
        .item-picker button { min-height: 36px; border: 1px solid #d9e1eb; border-radius: 9px; padding: 6px 10px; color: #43536a; background: #fff; font: inherit; font-size: .8rem; font-weight: 700; cursor: pointer; }
        .item-picker button.selected { border-color: #7d93dc; color: #3452aa; background: #eff3ff; }
        .item-picker button:disabled { opacity: .5; cursor: not-allowed; }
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
          .world-canvas { height: 280px; }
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
          <p className="section-lead">Choose something to work on. Inside or out, you’re in charge.</p>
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
                  <span className="task-symbol" aria-hidden="true">{task.category === 'outside' ? '🛍️' : '🏠'}</span>
                  <span>
                    <span className="task-name">{task.title}</span>
                    <span className="task-kind">{task.category} task</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        {view === 'world' && (
          <section className="quest-card world-card" aria-labelledby="world-heading">
            <div className="world-heading">
              <div>
                <h2 id="world-heading">Top-Down World</h2>
                <p className="section-lead">Explore your home base and head out on a small quest.</p>
              </div>
              <span className="points-pill" aria-live="polite">✨ {points} World Points</span>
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
                <p className="world-instructions">
                  {defenseMode
                    ? 'Defense test active: click or tap red hazards before they reach the center. Barricade tiles block or slow them.'
                    : 'Choose a build tool, then tap a floor tile. Remove / Refund returns an item’s full point cost.'}
                </p>
                <div className="canvas-locked">
                  <canvas
                    ref={worldCanvasRef}
                    className="world-canvas"
                    onPointerMove={handleWorldPointerMove}
                    onPointerDown={handleWorldPointerDown}
                    aria-label="Top-down house room grid. Place room items or clear hazards in defense mode."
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
                <div className="world-controls">
                  <div className="room-tools">
                    <span className="field-label">Build palette · World Points</span>
                    <div className="item-picker" role="group" aria-label="Room item to place">
                      {[...roomItemNames, 'Remove / Refund'].map((item) => (
                        <button
                          key={item}
                          type="button"
                          className={selectedRoomItem === item ? 'selected' : ''}
                          aria-pressed={selectedRoomItem === item}
                          onClick={() => setSelectedRoomItem(item)}
                          disabled={isRunning}
                        >
                          {roomItemCosts[item] ? `${item} - ${roomItemCosts[item]} pts` : item}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`quest-button defense-button${defenseMode ? ' active' : ''}`}
                    aria-pressed={defenseMode}
                    onClick={() => { setDefenseMode((enabled) => !enabled); setWorldScore(0); setWorldNotice('') }}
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
                    <p className="world-instructions">Choose a place on the map or use a destination button below.</p>
                    <canvas
                      ref={worldCanvasRef}
                      className="world-canvas outside-map-canvas"
                      onPointerDown={handleWorldPointerDown}
                      aria-label="Outside map with Car, Errand Stop, and Front Door destinations."
                      role="img"
                    >
                      Your browser does not support HTML5 Canvas.
                    </canvas>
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
              <h2 id="game-heading">{mode === 'outside' ? 'Cart Dash' : 'Tidy Catch'}</h2>
              <p className="section-lead" style={{ marginBottom: 0 }}>
                {activeTask ? `A little play while you work on “${activeTask.title}.”` : 'Choose a task to start your quest.'}
              </p>
            </div>
            <span className="mode-pill">{mode === 'outside' ? 'Outside quest' : 'Inside quest'}</span>
          </div>

          <div className="canvas-locked">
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
          </div>
          <p className="game-hint">
            {mode === 'outside'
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
    </main>
  )
}

export default App
