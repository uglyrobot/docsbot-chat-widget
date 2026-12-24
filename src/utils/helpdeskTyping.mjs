// Ephemeral hints only. This interface never receives the text of a draft.
export function createTyping(onChange, visible, now = Date.now) {
    const peers = new Map()
    let socket, idle, pending, last = -Infinity
    const update = () => onChange?.(Array.from(peers.values(), entry => entry.actor))
    const send = signal => {
        try { socket?.send(signal) } catch { /* The receiver also expires activity. */ }
    }
    function input(active) {
        if (!socket) return
        clearTimeout(idle)
        const restarting = idle == null || pending != null
        clearTimeout(pending)
        pending = null
        if (!active || !visible()) {
            if (idle != null) send('idle')
            idle = null
            return
        }
        const wait = 2000 - (now() - last)
        const pulse = () => {
            pending = null
            if (!visible()) return
            send('typing')
            last = now()
        }
        if (wait <= 0) pulse()
        else if (restarting) pending = setTimeout(pulse, wait)
        idle = setTimeout(() => input(false), 3000)
    }
    function receive({ key, role, name, active }) {
        if (!socket || !visible() || typeof key !== 'string' || typeof active !== 'boolean' ||
            !['visitor', 'operator'].includes(role)) return
        const previous = peers.get(key)
        clearTimeout(previous?.timer)
        if (!active) {
            if (peers.delete(key)) update()
            return
        }
        const timer = setTimeout(() => { peers.delete(key); update() }, 5000)
        peers.set(key, { actor: { role, name: typeof name === 'string' ? name : '' }, timer })
        if (!previous) update()
    }
    function reset(disconnect = true) {
        input(false)
        if (disconnect) { socket = null; last = -Infinity }
        if (!peers.size) return
        for (const peer of peers.values()) clearTimeout(peer.timer)
        peers.clear()
        update()
    }
    return { input, receive, reset, enable(ws) { socket = ws } }
}
