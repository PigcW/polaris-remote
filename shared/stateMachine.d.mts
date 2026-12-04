export interface TransitionEntry<S extends string = string> {
  from: S
  to: S
  at: number
  meta?: Record<string, unknown>
}

export type TransitionFailureReason = 'terminal_state' | 'invalid_transition'

export type TransitionResult<S extends string = string> =
  | {
      ok: true
      from: S
      to: S
      at: number
      meta?: Record<string, unknown>
    }
  | {
      ok: false
      reason: TransitionFailureReason
      from: S
      to: S
    }

export interface CreateStateMachineOptions<S extends string = string> {
  id?: string
  initial: S
  transitions: Record<S, readonly S[]>
  terminalStates?: Iterable<S>
  maxHistory?: number
  onTransition?: (entry: TransitionEntry<S>) => void
}

export interface StateMachine<S extends string = string> {
  readonly id: string
  getState: () => S
  isTerminal: (state?: S) => boolean
  canTransition: (nextState: S) => boolean
  transition: (nextState: S, meta?: Record<string, unknown>) => TransitionResult<S>
  assertTransition: (nextState: S, meta?: Record<string, unknown>) => Extract<TransitionResult<S>, { ok: true }>
  getHistory: () => TransitionEntry<S>[]
  reset: (nextInitial?: S) => S
}

export function canTransitionInTable<S extends string>(
  transitions: Record<S, readonly S[]>,
  terminalStates: Iterable<S> | null | undefined,
  from: S | string,
  to: S | string
): boolean

export function createStateMachine<S extends string = string>(
  options: CreateStateMachineOptions<S>
): StateMachine<S>
