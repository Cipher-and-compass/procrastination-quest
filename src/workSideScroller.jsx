import { useEffect, useRef, useState } from 'react'

const STAGES = {
  short: { length: 2700, lootValue: 5, quality: 'starter' },
  medium: { length: 3900, lootValue: 8, quality: 'bright' },
  deep: { length: 5400, lootValue: 12, quality: 'radiant' },
}

const BOOSTER_COLORS = {
  'focus-shield': '#72d9ff',
  'overdrive-spark': '#ffbd4a',
  'barricade-patch': '#8be29b',
  'pet-rally-treat': '#ff8bba',
}

function chooseBooster(difficulty) {
  const roll = Math.random()
  if (difficulty === 'short') {
    return roll < 0.42 ? 'focus-shield' : roll < 0.72 ? 'barricade-patch' : roll < 0.9 ? 'pet-rally-treat' : 'overdrive-spark'
  }
  if (difficulty === 'medium') {
    return roll < 0.28 ? 'focus-shield' : roll < 0.52 ? 'barricade-patch' : roll < 0.77 ? 'pet-rally-treat' : 'overdrive-spark'
  }
  return roll < 0.18 ? 'focus-shield' : roll < 0.38 ? 'barricade-patch' : roll < 0.67 ? 'pet-rally-treat' : 'overdrive-spark'
}

function makeStage(difficulty, groundY) {
  const stage = STAGES[difficulty] || STAGES.short
  const platforms = []
  for (let x = 340, index = 0; x < stage.length - 280; x += 460, index += 1) {
    platforms.push({
      x,
      width: 150 + (index % 2) * 35,
      y: groundY - (92 + (index % 3) * 26),
    })
  }
  const loot = []
  for (let x = 245; x < stage.length - 180; x += 315) {
    loot.push({
      x,
      y: groundY - 38,
      type: chooseBooster(difficulty),
      value: stage.lootValue,
      collected: false,
    })
  }
  platforms.filter((_, index) => index % 2 === 0).forEach((platform) => {
    loot.push({
      x: platform.x + platform.width / 2,
      y: platform.y - 30,
      type: chooseBooster(difficulty),
      value: stage.lootValue + Math.ceil(stage.lootValue / 2),
      collected: false,
    })
  })
  const hazards = []
  for (let x = 570, index = 0; x < stage.length - 220; x += 650, index += 1) {
    hazards.push({ x, alive: true, direction: index % 2 ? -1 : 1, patrol: 34 + (index % 3) * 8 })
  }
  return { ...stage, platforms, loot, hazards }
}

export default function WorkSideScroller({ difficulty = 'short', onLoot, onComplete, onExit }) {
  const canvasRef = useRef(null)
  const keysRef = useRef(new Set())
  const onLootRef = useRef(onLoot)
  const onCompleteRef = useRef(onComplete)
  const jumpRef = useRef(() => {})
  const [collectedCount, setCollectedCount] = useState(0)
  const [complete, setComplete] = useState(false)

  useEffect(() => {
    onLootRef.current = onLoot
    onCompleteRef.current = onComplete
  }, [onLoot, onComplete])

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return undefined

    let frameId
    let previousTime = 0
    let previousGroundY = 0
    let game

    const resize = () => {
      const bounds = canvas.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(bounds.width * ratio)
      canvas.height = Math.round(bounds.height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      const groundY = bounds.height - 46
      if (!game) {
        game = {
          width: bounds.width,
          height: bounds.height,
          groundY,
          stage: makeStage(difficulty, groundY),
          player: { x: 70, y: groundY - 42, width: 30, height: 42, vy: 0, grounded: true, facing: 1 },
          cameraX: 0,
          checkpoint: 70,
          lastTime: 0,
          finished: false,
          health: 3,
          invulnerableUntil: 0,
        }
      } else {
        const delta = groundY - previousGroundY
        game.player.y += delta
        game.stage.platforms.forEach((platform) => { platform.y += delta })
        game.stage.loot.forEach((item) => { item.y += delta })
        game.groundY = groundY
        game.stage.groundY = groundY
        game.width = bounds.width
        game.height = bounds.height
      }
      previousGroundY = groundY
    }

    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()

    const jump = () => {
      if (game?.player.grounded && !game.finished) {
        game.player.vy = -640
        game.player.grounded = false
      }
    }
    jumpRef.current = jump
    const handleKeyDown = (event) => {
      const key = event.key.toLowerCase()
      if ([' ', 'arrowup', 'w', 'arrowleft', 'arrowright', 'a', 'd'].includes(key)) event.preventDefault()
      if ([' ', 'arrowup', 'w'].includes(key) && !event.repeat) jump()
      keysRef.current.add(key)
    }
    const handleKeyUp = (event) => keysRef.current.delete(event.key.toLowerCase())
    const clearKeys = () => keysRef.current.clear()
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', clearKeys)

    const draw = (timestamp) => {
      if (!game) {
        frameId = window.requestAnimationFrame(draw)
        return
      }
      const elapsed = Math.min((timestamp - (previousTime || timestamp)) / 1000, 0.04)
      previousTime = timestamp
      const { width, height, groundY, player, stage } = game
      const left = keysRef.current.has('arrowleft') || keysRef.current.has('a')
      const right = keysRef.current.has('arrowright') || keysRef.current.has('d')
      if (!game.finished) {
        const direction = Number(right) - Number(left)
        if (direction) {
          player.x += direction * 270 * elapsed
          player.facing = direction
        }
        player.x = Math.max(0, Math.min(stage.length - 40, player.x))

        const priorBottom = player.y + player.height
        player.vy += 1650 * elapsed
        player.y += player.vy * elapsed
        player.grounded = false
        let landingY = groundY
        if (player.vy >= 0) {
          stage.platforms.forEach((platform) => {
            if (
              player.x + player.width > platform.x
              && player.x < platform.x + platform.width
              && priorBottom <= platform.y + 3
              && player.y + player.height >= platform.y
            ) landingY = Math.min(landingY, platform.y)
          })
          if (player.y + player.height >= landingY) {
            player.y = landingY - player.height
            player.vy = 0
            player.grounded = true
          }
        }

        stage.hazards.forEach((hazard) => {
          if (!hazard.alive) return
          const hazardX = hazard.x + Math.sin(timestamp / 550 + hazard.x) * hazard.patrol
          const overlaps = player.x + player.width > hazardX - 18 && player.x < hazardX + 18
            && player.y + player.height > groundY - 34 && player.y + player.height < groundY + 8
          if (!overlaps) return
          if (player.vy > 80 && priorBottom <= groundY - 23) {
            hazard.alive = false
            player.vy = -390
            player.grounded = false
          } else if (timestamp > game.invulnerableUntil) {
            game.health -= 1
            game.invulnerableUntil = timestamp + 1100
            game.checkpoint = Math.max(70, player.x - 100)
            player.x = game.checkpoint
            player.y = groundY - player.height
            player.vy = 0
            player.grounded = true
            if (game.health <= 0) game.health = 3
          }
        })

        stage.loot.forEach((item) => {
          if (item.collected) return
          const centerX = player.x + player.width / 2
          const centerY = player.y + player.height / 2
          if (Math.hypot(centerX - item.x, centerY - item.y) < 34) {
            item.collected = true
            setCollectedCount((count) => count + 1)
            onLootRef.current?.(item.type, item.value)
          }
        })

        const targetCameraX = Math.max(0, Math.min(stage.length - width, player.x - width * 0.34))
        game.cameraX += (targetCameraX - game.cameraX) * Math.min(elapsed * 8, 1)
        if (player.x >= stage.length - 95) {
          game.finished = true
          setComplete(true)
          onCompleteRef.current?.(25)
        }
      }

      context.clearRect(0, 0, width, height)
      const sky = context.createLinearGradient(0, 0, 0, height)
      sky.addColorStop(0, '#b8e4ff')
      sky.addColorStop(1, '#eaf7ff')
      context.fillStyle = sky
      context.fillRect(0, 0, width, height)
      context.fillStyle = '#d1edc7'
      for (let x = -(game.cameraX * 0.2 % 280); x < width + 280; x += 280) {
        context.beginPath()
        context.ellipse(x + 75, groundY - 75, 120, 45, 0, Math.PI, Math.PI * 2)
        context.fill()
      }
      context.fillStyle = '#679b65'
      context.fillRect(0, groundY, width, height - groundY)
      context.fillStyle = '#8bc277'
      context.fillRect(0, groundY, width, 9)

      stage.platforms.forEach((platform) => {
        const x = platform.x - game.cameraX
        if (x + platform.width < -5 || x > width + 5) return
        context.fillStyle = '#93633f'
        context.fillRect(x, platform.y, platform.width, 15)
        context.fillStyle = '#a8d87d'
        context.fillRect(x, platform.y, platform.width, 6)
        context.fillStyle = 'rgba(255,255,255,.25)'
        context.fillRect(x + 9, platform.y + 8, platform.width - 18, 2)
      })

      stage.hazards.forEach((hazard) => {
        if (!hazard.alive) return
        const x = hazard.x + Math.sin(timestamp / 550 + hazard.x) * hazard.patrol - game.cameraX
        if (x < -40 || x > width + 40) return
        context.fillStyle = '#55466e'
        context.beginPath()
        context.roundRect(x - 16, groundY - 30, 32, 27, 8)
        context.fill()
        context.fillStyle = '#ff8276'
        context.beginPath()
        context.arc(x - 6, groundY - 20, 3, 0, Math.PI * 2)
        context.arc(x + 6, groundY - 20, 3, 0, Math.PI * 2)
        context.fill()
        context.fillStyle = '#453655'
        context.fillRect(x - 12, groundY - 5, 7, 7)
        context.fillRect(x + 5, groundY - 5, 7, 7)
      })

      stage.loot.forEach((item) => {
        if (item.collected) return
        const x = item.x - game.cameraX
        if (x < -35 || x > width + 35) return
        const bob = Math.sin(timestamp / 230 + item.x) * 4
        context.shadowBlur = 18
        context.shadowColor = BOOSTER_COLORS[item.type]
        context.fillStyle = BOOSTER_COLORS[item.type]
        if (item.x % 2 < 1) {
          context.beginPath()
          context.arc(x, item.y + bob, 11, 0, Math.PI * 2)
          context.fill()
        } else {
          context.fillRect(x - 10, item.y - 10 + bob, 20, 20)
          context.strokeStyle = '#fff'
          context.lineWidth = 2
          context.strokeRect(x - 10, item.y - 10 + bob, 20, 20)
        }
        context.shadowBlur = 0
      })

      const portalX = stage.length - 70 - game.cameraX
      context.fillStyle = '#7653c7'
      context.beginPath()
      context.ellipse(portalX, groundY - 45, 27, 43, 0, 0, Math.PI * 2)
      context.fill()
      context.strokeStyle = '#c9b9ff'
      context.lineWidth = 5
      context.stroke()
      context.fillStyle = '#fff'
      context.font = 'bold 12px system-ui'
      context.textAlign = 'center'
      context.fillText('GOAL', portalX, groundY - 99)

      const playerX = player.x - game.cameraX
      if (timestamp > game.invulnerableUntil || Math.floor(timestamp / 100) % 2 === 0) {
        context.fillStyle = '#4268d5'
        context.beginPath()
        context.roundRect(playerX, player.y, player.width, player.height, 8)
        context.fill()
        context.fillStyle = '#f2c39f'
        context.beginPath()
        context.arc(playerX + player.width / 2, player.y - 7, 10, 0, Math.PI * 2)
        context.fill()
        context.fillStyle = '#263746'
        context.fillRect(playerX + (player.facing > 0 ? 20 : 6), player.y - 10, 3, 3)
      }
      context.fillStyle = '#fff'
      context.font = 'bold 14px system-ui'
      context.textAlign = 'left'
      context.fillText(`${'♥'.repeat(game.health)}${'♡'.repeat(Math.max(0, 3 - game.health))}`, 14, 24)
      context.fillText(`${stage.loot.filter((item) => item.collected).length} loot`, 14, 45)
      context.fillStyle = 'rgba(45,69,92,.18)'
      context.fillRect(14, height - 19, width - 28, 5)
      context.fillStyle = '#7358ca'
      context.fillRect(14, height - 19, (width - 28) * Math.min(1, player.x / stage.length), 5)
      if (game.finished) {
        context.fillStyle = 'rgba(27,38,61,.38)'
        context.fillRect(0, 0, width, height)
        context.fillStyle = '#fff'
        context.textAlign = 'center'
        context.font = '800 30px system-ui'
        context.fillText('Stage clear!', width / 2, height / 2)
        context.font = '600 15px system-ui'
        context.fillText('Portal reached · +25 World Points', width / 2, height / 2 + 28)
      }
      frameId = window.requestAnimationFrame(draw)
    }
    frameId = window.requestAnimationFrame(draw)

    return () => {
      observer.disconnect()
      window.cancelAnimationFrame(frameId)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', clearKeys)
    }
  }, [difficulty])

  const hold = (key, active) => {
    if (active) keysRef.current.add(key)
    else keysRef.current.delete(key)
  }

  const difficultyLabel = difficulty === 'deep' ? 'Deep work' : difficulty === 'medium' ? 'Medium work' : 'Short work'

  return (
    <div className="work-game-overlay">
      <section className="work-game-panel" role="dialog" aria-modal="true" aria-labelledby="work-game-title">
        <header className="work-game-header">
          <div>
            <h2 id="work-game-title">⚡ Work Side-Scroller</h2>
            <p>{complete ? 'Stage cleared · Boss boosters and World Points are yours.' : `${difficultyLabel} · Collect glowing loot for boss boosters and World Points.`}</p>
          </div>
          <button type="button" className="work-game-exit" onClick={onExit}>Exit to House</button>
        </header>
        <canvas ref={canvasRef} className="work-game-canvas" onPointerDown={() => jumpRef.current()} aria-label="Side-scrolling platform game. Move with A and D or arrow keys, jump with Space, Up, W, tap, or the jump button." />
        <div className="work-game-controls" aria-label="Touch controls">
          <div className="work-game-directions">
            <button type="button" aria-label="Move left" onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); hold('a', true) }} onPointerUp={() => hold('a', false)} onPointerCancel={() => hold('a', false)}>←</button>
            <button type="button" aria-label="Move right" onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); hold('d', true) }} onPointerUp={() => hold('d', false)} onPointerCancel={() => hold('d', false)}>→</button>
          </div>
          <button type="button" className="work-game-jump" onPointerDown={(event) => { event.preventDefault(); jumpRef.current() }}>Jump</button>
          <span>{STAGES[difficulty]?.quality || 'starter'} loot · {collectedCount} collected</span>
        </div>
      </section>
      <style>{`
        .work-game-overlay { position:fixed; z-index:60; inset:0; display:grid; place-items:center; padding:16px; background:rgba(13,23,34,.72); backdrop-filter:blur(7px); }
        .work-game-panel { width:min(1040px,100%); padding:20px; border:1px solid rgba(255,255,255,.78); border-radius:20px; color:#263746; background:#fff; box-shadow:0 24px 90px rgba(0,0,0,.4); }
        .work-game-header { display:flex; justify-content:space-between; align-items:center; gap:14px; }
        .work-game-header h2 { margin:0 0 4px; color:#1d2b3a; font:800 1.3rem/1.2 system-ui,sans-serif; }
        .work-game-header p { margin:0; color:#627186; font: .85rem/1.4 system-ui,sans-serif; }
        .work-game-exit,.work-game-controls button { min-height:42px; border:0; border-radius:10px; padding:9px 14px; color:#fff; background:#4268d5; font:800 .9rem system-ui,sans-serif; cursor:pointer; touch-action:manipulation; }
        .work-game-exit { background:#596a7d; white-space:nowrap; }
        .work-game-canvas { display:block; width:100%; height:min(62svh,560px); min-height:280px; margin:14px 0 8px; border-radius:13px; background:#b8e4ff; touch-action:none; }
        .work-game-controls { display:flex; align-items:center; justify-content:space-between; gap:12px; }
        .work-game-controls span { color:#65758a; font:700 .78rem system-ui,sans-serif; text-transform:capitalize; }
        .work-game-directions { display:flex; gap:7px; }
        .work-game-directions button { min-width:56px; font-size:1.2rem; user-select:none; }
        .work-game-jump { min-width:100px; background:#24866b!important; }
        @media(max-width:600px) {
          .work-game-overlay { padding:8px; }
          .work-game-panel { padding:14px; }
          .work-game-header { align-items:flex-start; }
          .work-game-header h2 { font-size:1.05rem; }
          .work-game-header p { font-size:.72rem; }
          .work-game-exit { min-height:36px; padding:7px 9px; font-size:.75rem; }
          .work-game-canvas { height:54svh; min-height:220px; }
          .work-game-controls { gap:8px; }
          .work-game-controls span { display:none; }
        }
      `}</style>
    </div>
  )
}
