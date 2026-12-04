import Foundation
import ApplicationServices
import AppKit

// EasyRemote Native macOS CGEvent Input Injection & Display Mode Helper
// Communicates via newline-delimited JSON over stdin/stdout.

struct InputCommand: Decodable {
    let type: String
    let nx: Double?
    let ny: Double?
    let displayIndex: Int?
    let dragging: String?
    let button: String?
    let clickCount: Int?
    let dx: Int32?
    let dy: Int32?
    let code: String?
    let key: String?
    let text: String?
    let action: String?
    let modifiers: [String]?
    let combo: String?
    let width: Int?
    let height: Int?
}

func emitJSON(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

func activeDisplayIDs() -> [CGDirectDisplayID] {
    var count: UInt32 = 0
    CGGetActiveDisplayList(0, nil, &count)
    if count == 0 { return [CGMainDisplayID()] }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    CGGetActiveDisplayList(count, &ids, &count)
    return Array(ids.prefix(Int(count)))
}

func pickDisplayID(_ displayIndex: Int) -> CGDirectDisplayID {
    let ids = activeDisplayIDs()
    let idx = (displayIndex >= 0 && displayIndex < ids.count) ? displayIndex : 0
    return ids[idx]
}

func getDisplays() -> [[String: Any]] {
    let mainID = CGMainDisplayID()
    return activeDisplayIDs().map { id in
        let bounds = CGDisplayBounds(id)
        return [
            "id": Int(id),
            "width": Int(bounds.width),
            "height": Int(bounds.height),
            "x": Int(bounds.origin.x),
            "y": Int(bounds.origin.y),
            "primary": id == mainID
        ]
    }
}

func listDisplayModes(displayIndex: Int) -> ([String: Any], [[String: Any]]) {
    let id = pickDisplayID(displayIndex)
    let bounds = CGDisplayBounds(id)
    let current: [String: Any] = ["width": Int(bounds.width), "height": Int(bounds.height)]

    let options = [kCGDisplayShowDuplicateLowResolutionModes: kCFBooleanTrue] as CFDictionary
    guard let rawModes = CGDisplayCopyAllDisplayModes(id, options) as? [CGDisplayMode] else {
        return (current, [])
    }

    var bestByKey: [String: (width: Int, height: Int, refresh: Int, hidpi: Bool)] = [:]
    for m in rawModes {
        let w = m.width
        let h = m.height
        if w < 1024 || h < 600 { continue }
        let key = "\(w)x\(h)"
        let hidpi = m.pixelWidth >= w * 2
        let refresh = Int(round(m.refreshRate > 0 ? m.refreshRate : 60))
        if let prev = bestByKey[key] {
            if (hidpi && !prev.hidpi) || (hidpi == prev.hidpi && refresh > prev.refresh) {
                bestByKey[key] = (w, h, refresh, hidpi)
            }
        } else {
            bestByKey[key] = (w, h, refresh, hidpi)
        }
    }

    let sorted = bestByKey.values
        .sorted { a, b in a.width != b.width ? a.width > b.width : a.height > b.height }
        .map { ["width": $0.width, "height": $0.height, "refreshRate": $0.refresh, "hidpi": $0.hidpi] as [String: Any] }
    return (current, sorted)
}

func setDisplayMode(displayIndex: Int, width: Int, height: Int) -> Bool {
    let id = pickDisplayID(displayIndex)
    let options = [kCGDisplayShowDuplicateLowResolutionModes: kCFBooleanTrue] as CFDictionary
    guard let rawModes = CGDisplayCopyAllDisplayModes(id, options) as? [CGDisplayMode] else {
        return false
    }

    let candidates = rawModes.filter { $0.width == width && $0.height == height }
    guard let chosen = candidates.sorted(by: { a, b in
        let aHi = a.pixelWidth >= a.width * 2
        let bHi = b.pixelWidth >= b.width * 2
        if aHi != bHi { return aHi }
        return a.refreshRate > b.refreshRate
    }).first else {
        return false
    }

    var configRef: CGDisplayConfigRef?
    guard CGBeginDisplayConfiguration(&configRef) == .success else { return false }
    CGConfigureDisplayWithDisplayMode(configRef, id, chosen, nil)
    return CGCompleteDisplayConfiguration(configRef, .forSession) == .success
}

func targetPoint(nx: Double, ny: Double, displayIndex: Int) -> CGPoint {
    let displayID = pickDisplayID(displayIndex)
    let bounds = CGDisplayBounds(displayID)
    let clampedX = min(1.0, max(0.0, nx))
    let clampedY = min(1.0, max(0.0, ny))
    return CGPoint(
        x: bounds.origin.x + clampedX * bounds.width,
        y: bounds.origin.y + clampedY * bounds.height
    )
}

func keyCodeFromDOM(_ code: String) -> CGKeyCode? {
    let map: [String: CGKeyCode] = [
        "KeyA": 0x00, "KeyS": 0x01, "KeyD": 0x02, "KeyF": 0x03, "KeyH": 0x04,
        "KeyG": 0x05, "KeyZ": 0x06, "KeyX": 0x07, "KeyC": 0x08, "KeyV": 0x09,
        "KeyB": 0x0B, "KeyQ": 0x0C, "KeyW": 0x0D, "KeyE": 0x0E, "KeyR": 0x0F,
        "KeyY": 0x10, "KeyT": 0x11, "Digit1": 0x12, "Digit2": 0x13, "Digit3": 0x14,
        "Digit4": 0x15, "Digit6": 0x16, "Digit5": 0x17, "Equal": 0x18, "Digit9": 0x19,
        "Digit7": 0x1A, "Minus": 0x1B, "Digit8": 0x1C, "Digit0": 0x1D, "BracketRight": 0x1E,
        "KeyO": 0x1F, "KeyU": 0x20, "BracketLeft": 0x21, "KeyI": 0x22, "KeyP": 0x23,
        "Enter": 0x24, "KeyL": 0x25, "KeyJ": 0x26, "Quote": 0x27, "KeyK": 0x28,
        "Semicolon": 0x29, "Backslash": 0x2A, "Comma": 0x2B, "Slash": 0x2C, "KeyN": 0x2D,
        "KeyM": 0x2E, "Period": 0x2F, "Tab": 0x30, "Space": 0x31, "Backquote": 0x32,
        "Backspace": 0x33, "Escape": 0x35,
        "MetaLeft": 0x37, "MetaRight": 0x36, "ShiftLeft": 0x38, "CapsLock": 0x39,
        "AltLeft": 0x3A, "ControlLeft": 0x3B, "ShiftRight": 0x3C, "AltRight": 0x3D,
        "ControlRight": 0x3E,
        "F1": 0x7A, "F2": 0x78, "F3": 0x63, "F4": 0x76, "F5": 0x60, "F6": 0x61,
        "F7": 0x62, "F8": 0x64, "F9": 0x65, "F10": 0x6D, "F11": 0x67, "F12": 0x6F,
        "Delete": 0x75, "Home": 0x73, "End": 0x77, "PageUp": 0x74, "PageDown": 0x79,
        "ArrowLeft": 0x7B, "ArrowRight": 0x7C, "ArrowDown": 0x7D, "ArrowUp": 0x7E,
        "IntlBackslash": 0x0A,
        "NumpadDecimal": 0x41, "NumpadMultiply": 0x43, "NumpadAdd": 0x45,
        "NumpadDivide": 0x4B, "NumpadEnter": 0x4C, "NumpadSubtract": 0x4E, "NumpadEqual": 0x51,
        "Numpad0": 0x52, "Numpad1": 0x53, "Numpad2": 0x54, "Numpad3": 0x55, "Numpad4": 0x56,
        "Numpad5": 0x57, "Numpad6": 0x58, "Numpad7": 0x59, "Numpad8": 0x5B, "Numpad9": 0x5C
    ]
    return map[code]
}

func flagsFromModifiers(_ mods: [String]?) -> CGEventFlags {
    var flags: CGEventFlags = []
    for m in mods ?? [] {
        switch m.lowercased() {
        case "meta", "command", "cmd": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "ctrl", "control": flags.insert(.maskControl)
        case "alt", "option": flags.insert(.maskAlternate)
        default: break
        }
    }
    return flags
}

func postKey(code: CGKeyCode, down: Bool, flags: CGEventFlags) {
    guard let ev = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { return }
    ev.flags = flags
    ev.post(tap: .cghidEventTap)
}

func handleCommand(_ cmd: InputCommand) {
    let trusted = AXIsProcessTrusted()
    switch cmd.type {
    case "ping":
        emitJSON([
            "ok": true,
            "trusted": trusted,
            "displays": getDisplays()
        ])

    case "prompt_accessibility":
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        let nowTrusted = AXIsProcessTrustedWithOptions(opts)
        emitJSON(["ok": true, "trusted": nowTrusted])

    case "list_display_modes":
        let (current, modes) = listDisplayModes(displayIndex: cmd.displayIndex ?? 0)
        emitJSON(["ok": true, "current": current, "modes": modes, "trusted": trusted])

    case "set_display_mode":
        guard let w = cmd.width, let h = cmd.height else {
            emitJSON(["ok": false, "error": "missing_width_or_height"])
            return
        }
        let applied = setDisplayMode(displayIndex: cmd.displayIndex ?? 0, width: w, height: h)
        emitJSON(["ok": applied, "width": w, "height": h, "trusted": trusted])

    case "mouse_move":
        let pt = targetPoint(nx: cmd.nx ?? 0.5, ny: cmd.ny ?? 0.5, displayIndex: cmd.displayIndex ?? 0)
        let (evType, btn, sideBtnNum): (CGEventType, CGMouseButton, Int64?) = {
            switch (cmd.dragging ?? "").lowercased() {
            case "left": return (.leftMouseDragged, .left, nil)
            case "right": return (.rightMouseDragged, .right, nil)
            case "middle": return (.otherMouseDragged, .center, 2)
            case "back": return (.otherMouseDragged, CGMouseButton(rawValue: 3) ?? .center, 3)
            case "forward": return (.otherMouseDragged, CGMouseButton(rawValue: 4) ?? .center, 4)
            default: return (.mouseMoved, .left, nil)
            }
        }()
        if let ev = CGEvent(mouseEventSource: nil, mouseType: evType, mouseCursorPosition: pt, mouseButton: btn) {
            if let num = sideBtnNum {
                ev.setIntegerValueField(.mouseEventButtonNumber, value: num)
            }
            ev.post(tap: .cghidEventTap)
        }
        emitJSON(["ok": true, "trusted": trusted])

    case "mouse_down", "mouse_up":
        let pt = targetPoint(nx: cmd.nx ?? 0.5, ny: cmd.ny ?? 0.5, displayIndex: cmd.displayIndex ?? 0)
        let btnStr = (cmd.button ?? "left").lowercased()
        let isDown = (cmd.type == "mouse_down")
        let (btn, evType, buttonNum): (CGMouseButton, CGEventType, Int64?) = {
            switch btnStr {
            case "right": return (.right, isDown ? .rightMouseDown : .rightMouseUp, nil)
            case "middle": return (.center, isDown ? .otherMouseDown : .otherMouseUp, 2)
            case "back": return (CGMouseButton(rawValue: 3) ?? .center, isDown ? .otherMouseDown : .otherMouseUp, 3)
            case "forward": return (CGMouseButton(rawValue: 4) ?? .center, isDown ? .otherMouseDown : .otherMouseUp, 4)
            default: return (.left, isDown ? .leftMouseDown : .leftMouseUp, nil)
            }
        }()
        if let ev = CGEvent(mouseEventSource: nil, mouseType: evType, mouseCursorPosition: pt, mouseButton: btn) {
            if let num = buttonNum {
                ev.setIntegerValueField(.mouseEventButtonNumber, value: num)
            }
            if let cc = cmd.clickCount {
                ev.setIntegerValueField(.mouseEventClickState, value: Int64(max(1, cc)))
            }
            ev.post(tap: .cghidEventTap)
        }
        emitJSON(["ok": true, "trusted": trusted])

    case "mouse_wheel":
        let dy = cmd.dy ?? 0
        let dx = cmd.dx ?? 0
        if let ev = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
            ev.post(tap: .cghidEventTap)
        }
        emitJSON(["ok": true, "trusted": trusted])

    case "text_input":
        if let txt = cmd.text, !txt.isEmpty {
            let utf16 = Array(txt.utf16)
            if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
               let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
                utf16.withUnsafeBufferPointer { buf in
                    if let base = buf.baseAddress {
                        down.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: base)
                        up.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: base)
                    }
                }
                down.post(tap: .cghidEventTap)
                up.post(tap: .cghidEventTap)
            }
            emitJSON(["ok": true, "trusted": trusted, "unicodeLen": utf16.count])
        } else {
            emitJSON(["ok": false, "error": "empty_text", "trusted": trusted])
        }

    case "key_event":
        if let codeStr = cmd.code, let vk = keyCodeFromDOM(codeStr) {
            let down = (cmd.action ?? "down") != "up"
            let flags = flagsFromModifiers(cmd.modifiers)
            postKey(code: vk, down: down, flags: flags)
            emitJSON(["ok": true, "trusted": trusted])
        } else {
            emitJSON(["ok": false, "error": "unsupported_key_code", "trusted": trusted])
        }

    case "shortcut":
        let combo = cmd.combo ?? ""
        if combo == "Win+D" {
            postKey(code: 0x67, down: true, flags: [])
            postKey(code: 0x67, down: false, flags: [])
        } else if combo == "Alt+Tab" {
            postKey(code: 0x30, down: true, flags: .maskCommand)
            postKey(code: 0x30, down: false, flags: .maskCommand)
        } else if combo == "Cmd+C" {
            postKey(code: 0x08, down: true, flags: .maskCommand)
            postKey(code: 0x08, down: false, flags: .maskCommand)
        } else if combo == "Cmd+V" {
            postKey(code: 0x09, down: true, flags: .maskCommand)
            postKey(code: 0x09, down: false, flags: .maskCommand)
        } else if combo == "LockScreen" {
            postKey(code: 0x0C, down: true, flags: [.maskControl, .maskCommand])
            postKey(code: 0x0C, down: false, flags: [.maskControl, .maskCommand])
        }
        emitJSON(["ok": true, "trusted": trusted])

    default:
        emitJSON(["ok": false, "error": "unknown_command"])
    }
}

let decoder = JSONDecoder()
while let line = readLine(strippingNewline: true) {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    if let data = trimmed.data(using: .utf8),
       let cmd = try? decoder.decode(InputCommand.self, from: data) {
        handleCommand(cmd)
    } else {
        emitJSON(["ok": false, "error": "invalid_json"])
    }
}
