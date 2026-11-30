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

function App() {
  const [tasks, setTasks] = useState(initialTasks)
  const [activeTaskId, setActiveTaskId] = useState(1)
  const [taskTitle, setTaskTitle] = useState('')
  const [taskCategory, setTaskCategory] = useState('inside')
  const [difficulty, setDifficulty] = useState('Easy')
  const [secondsLeft, setSecondsLeft] = useState(difficultySeconds.Easy)
  const [isRunning, setIsRunning] = useState(false)
  const [isLocked, setIsLocked] = useState(false)
  const [score, setScore] = useState(0)
  const [quoteIndex, setQuoteIndex] = useState(0)
  const [loungeMessage, setLoungeMessage] = useState('')
  const canvasRef = useRef(null)
  const timerEndsAt = useRef(0)
  const nextTaskId = useRef(3)

  const activeTask = tasks.find((task) => task.id === activeTaskId)
  const mode = activeTask?.category === 'outside' ? 'outside' : 'inside'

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
    if (!canvas || !isRunning) return undefined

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
  }, [isRunning, mode])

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
    setSecondsLeft(difficultySeconds[difficulty])
    timerEndsAt.current = Date.now() + difficultySeconds[difficulty] * 1000
    setIsRunning(true)
  }

  function handleUnlock() {
    setIsLocked(false)
    setSecondsLeft(difficultySeconds[difficulty])
    setScore(0)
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
        }
        @media (max-width: 480px) {
          .quest-header { display: block; }
          .quest-badge { display: inline-block; margin-top: 14px; }
          .quest-card { padding: 17px; border-radius: 15px; }
          .add-row { grid-template-columns: 1fr; }
          .game-canvas { height: 220px; }
          .timer-row { align-items: flex-end; }
          .control-row { grid-template-columns: 1fr; }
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
        <span className="quest-badge">Your next small win awaits</span>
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
        </section>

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
