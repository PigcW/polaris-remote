import dgram from 'node:dgram'

/**
 * Sends a standard IEEE 802.3 Wake-on-LAN UDP magic packet (6x 0xFF + 16x MAC).
 */
export function sendWakeOnLan(macAddress, broadcastAddress = '255.255.255.255', port = 9) {
  return new Promise((resolve, reject) => {
    const clean = String(macAddress || '')
      .replace(/[^a-fA-F0-9]/g, '')
      .toLowerCase()
    if (clean.length !== 12) {
      reject(new Error(`MAC 地址格式无效: ${macAddress}`))
      return
    }

    const macBytes = Buffer.from(clean, 'hex')
    const packet = Buffer.alloc(6 + 16 * 6)
    packet.fill(0xff, 0, 6)
    for (let i = 0; i < 16; i++) {
      macBytes.copy(packet, 6 + i * 6)
    }

    const sock = dgram.createSocket('udp4')
    sock.once('error', (err) => {
      sock.close()
      reject(err)
    })
    sock.bind(() => {
      sock.setBroadcast(true)
      sock.send(packet, 0, packet.length, port, broadcastAddress, (err) => {
        sock.close()
        if (err) reject(err)
        else resolve({ ok: true, macAddress: clean.match(/.{2}/g).join(':'), broadcastAddress, port })
      })
    })
  })
}
