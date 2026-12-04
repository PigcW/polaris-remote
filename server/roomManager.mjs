import { createRoomStateMachine, ROOM_STATES } from '../shared/stateMachines.mjs'

/**
 * Mirrors UURemote Room State Machine & Arbitrator:
 * tracks pending/active/closed rooms per controlled host and handles controller takeover.
 */
export class RoomManager {
  constructor() {
    this.roomsById = new Map()
    this.fsmById = new Map()
    this.activeRoomByControlled = new Map()
  }

  createRoom({
    sessionId,
    controllerClientId,
    controlledClientId,
    mode = 'control',
    requireCode = false,
    deferTakeover = false,
  }) {
    const previousRoomId = this.activeRoomByControlled.get(controlledClientId)
    let displacedRoom = null
    if (!deferTakeover && previousRoomId) {
      const prev = this.roomsById.get(previousRoomId)
      if (prev && prev.state !== ROOM_STATES.CLOSED && prev.controllerClientId !== controllerClientId) {
        this.closeRoom(prev.sessionId, 'takeover')
        displacedRoom = prev
      }
    }

    const fsm = createRoomStateMachine(`room:${sessionId}`)
    const room = {
      sessionId,
      controllerClientId,
      controlledClientId,
      mode,
      requireCode,
      deferTakeover: Boolean(deferTakeover),
      state: fsm.getState(),
      createdAt: Date.now(),
      acceptedAt: null,
      closedAt: null,
      closeReason: null,
      transportMode: 'auto',
    }
    this.fsmById.set(sessionId, fsm)
    this.roomsById.set(sessionId, room)
    if (!deferTakeover) {
      this.activeRoomByControlled.set(controlledClientId, sessionId)
    }
    return { room, displacedRoom }
  }

  acceptRoom(sessionId) {
    const room = this.roomsById.get(sessionId)
    const fsm = this.fsmById.get(sessionId)
    if (!room || !fsm) return null
    const res = fsm.transition(ROOM_STATES.ACTIVE, { reason: 'session_accept' })
    if (!res.ok) return null
    room.state = fsm.getState()
    room.acceptedAt = res.at
    const previousRoomId = this.activeRoomByControlled.get(room.controlledClientId)
    if (previousRoomId && previousRoomId !== sessionId) {
      const prev = this.roomsById.get(previousRoomId)
      if (prev && prev.state !== ROOM_STATES.CLOSED && prev.controllerClientId !== room.controllerClientId) {
        this.closeRoom(prev.sessionId, 'takeover')
        room.displacedRoom = prev
      }
    }
    this.activeRoomByControlled.set(room.controlledClientId, sessionId)
    return room
  }

  getActiveRoomForControlled(controlledClientId) {
    const id = this.activeRoomByControlled.get(controlledClientId)
    if (!id) return null
    const room = this.roomsById.get(id)
    return room && room.state !== ROOM_STATES.CLOSED ? room : null
  }

  isRoomDisplaced(sessionId) {
    return this.roomsById.get(sessionId)?.closeReason === 'takeover'
  }

  setControlMode(sessionId, mode) {
    const room = this.roomsById.get(sessionId)
    const fsm = this.fsmById.get(sessionId)
    if (!room || !fsm || fsm.isTerminal()) return null
    room.mode = mode
    return room
  }

  closeRoom(sessionId, reason = 'client_close') {
    const room = this.roomsById.get(sessionId)
    const fsm = this.fsmById.get(sessionId)
    if (!room || !fsm) return null
    if (this.activeRoomByControlled.get(room.controlledClientId) === sessionId) {
      this.activeRoomByControlled.delete(room.controlledClientId)
    }
    if (fsm.isTerminal()) {
      return room
    }
    const res = fsm.transition(ROOM_STATES.CLOSED, { reason })
    if (!res.ok) return null
    room.state = fsm.getState()
    room.closedAt = res.at
    room.closeReason = reason
    return room
  }

  getOpenRoomsForPeer(clientId) {
    const open = []
    for (const room of this.roomsById.values()) {
      if (
        room.state !== ROOM_STATES.CLOSED &&
        (room.controllerClientId === clientId || room.controlledClientId === clientId)
      ) {
        open.push(room)
      }
    }
    return open
  }

  findResumableRoom(sessionId, clientId) {
    if (!sessionId || !clientId) return null
    const room = this.roomsById.get(sessionId)
    if (!room || room.state === ROOM_STATES.CLOSED) return null
    if (room.controllerClientId !== clientId && room.controlledClientId !== clientId) return null
    return room
  }

  cleanupPeerRooms(clientId) {
    const affected = []
    for (const room of this.roomsById.values()) {
      if (
        room.state !== ROOM_STATES.CLOSED &&
        (room.controllerClientId === clientId || room.controlledClientId === clientId)
      ) {
        this.closeRoom(room.sessionId, 'peer_disconnect')
        affected.push(room)
      }
    }
    return affected
  }

  getRoomHistory(sessionId) {
    return this.fsmById.get(sessionId)?.getHistory() || []
  }

  getSummary() {
    const active = []
    for (const room of this.roomsById.values()) {
      if (room.state !== ROOM_STATES.CLOSED) active.push(room)
    }
    return {
      totalRoomsTracked: this.roomsById.size,
      activeRooms: active,
    }
  }
}
