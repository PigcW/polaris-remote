/**
 * Zero-dependency Finite State Machine (FSM) micro-kernel shared across
 * Node signaling server, Electron main/bridge helpers, and React frontend.
 */

export function canTransitionInTable(transitions, terminalStates, from, to) {
  if (!transitions || typeof transitions !== 'object') return false
  if (terminalStates) {
    const isTerminal =
      terminalStates instanceof Set
        ? terminalStates.has(from)
        : Array.isArray(terminalStates)
          ? terminalStates.includes(from)
          : new Set(terminalStates).has(from)
    if (isTerminal) return false
  }
  if (!Object.prototype.hasOwnProperty.call(transitions, from)) return false
  const allowed = transitions[from]
  return Array.isArray(allowed) && allowed.includes(to)
}

export function createStateMachine({
  id = 'fsm',
  initial,
  transitions,
  terminalStates = [],
  maxHistory = 30,
  onTransition,
} = {}) {
  if (!transitions || typeof transitions !== 'object') {
    throw new Error(`[FSM:${id}] transitions table is required`)
  }
  if (!Object.prototype.hasOwnProperty.call(transitions, initial)) {
    throw new Error(`[FSM:${id}] invalid initial state "${String(initial)}"`)
  }

  const terminalSet = terminalStates instanceof Set ? new Set(terminalStates) : new Set(terminalStates)
  let current = initial
  const history = []
  const cap = Math.max(0, Number(maxHistory) || 0)

  const getState = () => current

  const isTerminal = (state = current) => terminalSet.has(state)

  const canTransition = (nextState) =>
    canTransitionInTable(transitions, terminalSet, current, nextState)

  const transition = (nextState, meta) => {
    if (terminalSet.has(current)) {
      return { ok: false, reason: 'terminal_state', from: current, to: nextState }
    }
    if (!canTransition(nextState)) {
      return { ok: false, reason: 'invalid_transition', from: current, to: nextState }
    }
    const from = current
    const at = Date.now()
    current = nextState
    const entry = { from, to: nextState, at, meta }
    if (cap > 0) {
      history.push(entry)
      if (history.length > cap) {
        history.shift()
      }
    }
    if (typeof onTransition === 'function') {
      try {
        onTransition(entry)
      } catch {
        // never break state transition on telemetry hooks
      }
    }
    return { ok: true, from, to: nextState, at, meta }
  }

  const assertTransition = (nextState, meta) => {
    const res = transition(nextState, meta)
    if (!res.ok) {
      throw new Error(`[FSM:${id}] illegal transition ${res.from} -> ${res.to} (${res.reason})`)
    }
    return res
  }

  const getHistory = () => history.slice()

  const reset = (nextInitial = initial) => {
    if (!Object.prototype.hasOwnProperty.call(transitions, nextInitial)) {
      throw new Error(`[FSM:${id}] invalid reset state "${String(nextInitial)}"`)
    }
    current = nextInitial
    history.length = 0
    return current
  }

  return {
    id,
    getState,
    isTerminal,
    canTransition,
    transition,
    assertTransition,
    getHistory,
    reset,
  }
}
