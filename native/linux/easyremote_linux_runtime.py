#!/usr/bin/env python3
"""
EasyRemote Linux Native X11 & Wayland Helper Runtime
Supports multi-monitor coordinate mapping, X11 (xdotool) / Wayland (ydotool/wtype),
clipboard (wl-clipboard/xclip), compositor snapshots (Hyprland grim/KDE spectacle/scrot),
PipeWire/PulseAudio mute control, loginctl lock, and Secret Service credential hooks.
"""
import base64
import json
import os
import re
import shutil
import subprocess
import sys

HAS_XDOTOOL = bool(shutil.which("xdotool"))
HAS_YDOTOOL = bool(shutil.which("ydotool"))
HAS_WTYPE = bool(shutil.which("wtype"))
HAS_XRANDR = bool(shutil.which("xrandr"))
HAS_HYPRCTL = bool(shutil.which("hyprctl"))
HAS_KSCREEN = bool(shutil.which("kscreen-doctor"))
HAS_LOGINCTL = bool(shutil.which("loginctl"))
HAS_WPCTL = bool(shutil.which("wpctl"))
HAS_PACTL = bool(shutil.which("pactl"))
HAS_AMIXER = bool(shutil.which("amixer"))
HAS_WL_COPY = bool(shutil.which("wl-copy"))
HAS_WL_PASTE = bool(shutil.which("wl-paste"))
HAS_XCLIP = bool(shutil.which("xclip"))
HAS_XSEL = bool(shutil.which("xsel"))
HAS_GRIM = bool(shutil.which("grim"))
HAS_SPECTACLE = bool(shutil.which("spectacle"))
HAS_SCROT = bool(shutil.which("scrot"))
HAS_SECRET_TOOL = bool(shutil.which("secret-tool"))


def detect_environment():
    wayland = bool(
        os.environ.get("WAYLAND_DISPLAY")
        or os.environ.get("XDG_SESSION_TYPE", "").lower() == "wayland"
    )
    desktop = os.environ.get("XDG_CURRENT_DESKTOP", "").lower()
    if os.environ.get("HYPRLAND_INSTANCE_SIGNATURE"):
        compositor = "hyprland"
    elif "kde" in desktop or "plasma" in desktop:
        compositor = "kde"
    elif "gnome" in desktop:
        compositor = "gnome"
    elif wayland:
        compositor = "wayland"
    else:
        compositor = "x11"
    return {
        "sessionType": "wayland" if wayland else "x11",
        "compositor": compositor,
    }


def run_silent(cmd):
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


KEY_MAP = {
    "Enter": "Return",
    "NumpadEnter": "KP_Enter",
    "Backspace": "BackSpace",
    "Tab": "Tab",
    "Escape": "Escape",
    "Space": "space",
    "Delete": "Delete",
    "Insert": "Insert",
    "Home": "Home",
    "End": "End",
    "PageUp": "Page_Up",
    "PageDown": "Page_Down",
    "ArrowLeft": "Left",
    "ArrowUp": "Up",
    "ArrowRight": "Right",
    "ArrowDown": "Down",
    "ShiftLeft": "Shift_L",
    "ShiftRight": "Shift_R",
    "ControlLeft": "Control_L",
    "ControlRight": "Control_R",
    "AltLeft": "Alt_L",
    "AltRight": "Alt_R",
    "MetaLeft": "Super_L",
    "MetaRight": "Super_R",
    "Minus": "minus",
    "Equal": "equal",
    "BracketLeft": "bracketleft",
    "BracketRight": "bracketright",
    "Backslash": "backslash",
    "Semicolon": "semicolon",
    "Quote": "apostrophe",
    "Comma": "comma",
    "Period": "period",
    "Slash": "slash",
    "Backquote": "grave",
}


def resolve_keysym(code, key):
    if code in KEY_MAP:
        return KEY_MAP[code]
    if code.startswith("Key") and len(code) == 4:
        return code[3].lower()
    if code.startswith("Digit") and len(code) == 6:
        return code[5]
    if code.startswith("Numpad") and len(code) == 7 and code[6].isdigit():
        return f"KP_{code[6]}"
    if code.startswith("F") and code[1:].isdigit():
        return code
    if key and len(key) == 1:
        return key
    return None


def get_displays():
    env = detect_environment()
    if env["compositor"] == "hyprland" and HAS_HYPRCTL:
        try:
            raw = subprocess.check_output(["hyprctl", "monitors", "-j"], text=True, timeout=1.5)
            mons = json.loads(raw)
            out = []
            for idx, m in enumerate(mons):
                out.append({
                    "id": idx,
                    "x": int(m.get("x", 0)),
                    "y": int(m.get("y", 0)),
                    "width": int(m.get("width", 1920)),
                    "height": int(m.get("height", 1080)),
                    "primary": idx == 0 or bool(m.get("focused", False)),
                })
            if out:
                return out
        except Exception:
            pass

    if HAS_XRANDR:
        try:
            out_txt = subprocess.check_output(["xrandr", "--query"], text=True, timeout=1.5)
            displays = []
            for line in out_txt.splitlines():
                if " connected" not in line:
                    continue
                m = re.search(r"(\d+)x(\d+)\+(-?\d+)\+(-?\d+)", line)
                if m:
                    displays.append({
                        "id": len(displays),
                        "width": int(m.group(1)),
                        "height": int(m.group(2)),
                        "x": int(m.group(3)),
                        "y": int(m.group(4)),
                        "primary": " primary " in line or len(displays) == 0,
                    })
            if displays:
                return displays
        except Exception:
            pass

    if HAS_XDOTOOL:
        try:
            geom = subprocess.check_output(["xdotool", "getdisplaygeometry"], text=True, timeout=1).strip()
            w, h = geom.split()
            return [{"id": 0, "x": 0, "y": 0, "width": int(w), "height": int(h), "primary": True}]
        except Exception:
            pass

    return [{"id": 0, "x": 0, "y": 0, "width": 1920, "height": 1080, "primary": True}]


def pick_display(displays, idx):
    try:
        i = int(idx)
        if 0 <= i < len(displays):
            return displays[i]
    except Exception:
        pass
    return displays[0]


def pointer_available(env):
    if env["sessionType"] == "wayland":
        return HAS_YDOTOOL or HAS_XDOTOOL
    return HAS_XDOTOOL


def handle_clipboard_get(env):
    try:
        if env["sessionType"] == "wayland" and HAS_WL_PASTE:
            txt = subprocess.check_output(["wl-paste", "--no-newline"], text=True, timeout=1.5)
            return {"ok": True, "text": txt}
        if HAS_XCLIP:
            txt = subprocess.check_output(["xclip", "-o", "-selection", "clipboard"], text=True, timeout=1.5)
            return {"ok": True, "text": txt}
        if HAS_XSEL:
            txt = subprocess.check_output(["xsel", "--clipboard", "--output"], text=True, timeout=1.5)
            return {"ok": True, "text": txt}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": False, "error": "clipboard_tool_unavailable"}


def handle_clipboard_set(env, text):
    try:
        if env["sessionType"] == "wayland" and HAS_WL_COPY:
            subprocess.run(["wl-copy"], input=text, text=True, timeout=1.5, check=True)
            return {"ok": True}
        if HAS_XCLIP:
            subprocess.run(["xclip", "-i", "-selection", "clipboard"], input=text, text=True, timeout=1.5, check=True)
            return {"ok": True}
        if HAS_XSEL:
            subprocess.run(["xsel", "--clipboard", "--input"], input=text, text=True, timeout=1.5, check=True)
            return {"ok": True}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": False, "error": "clipboard_tool_unavailable"}


def handle_snapshot(env):
    try:
        if env["compositor"] == "hyprland" and HAS_GRIM:
            data = subprocess.check_output(["grim", "-t", "jpeg", "-q", "75", "-"], timeout=3)
            return {"ok": True, "backend": "grim", "base64": base64.b64encode(data).decode("ascii")}
        if env["compositor"] == "kde" and HAS_SPECTACLE:
            data = subprocess.check_output(["spectacle", "-b", "-n", "-o", "-"], timeout=3)
            return {"ok": True, "backend": "spectacle", "base64": base64.b64encode(data).decode("ascii")}
        if HAS_SCROT:
            data = subprocess.check_output(["scrot", "-q", "75", "-"], timeout=3)
            return {"ok": True, "backend": "scrot", "base64": base64.b64encode(data).decode("ascii")}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": False, "error": "snapshot_backend_unavailable"}


def handle_mute(muted):
    flag = bool(muted)
    if HAS_WPCTL:
        run_silent(["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "1" if flag else "0"])
        return {"ok": True, "muted": flag, "backend": "wpctl"}
    if HAS_PACTL:
        run_silent(["pactl", "set-sink-mute", "@DEFAULT_AUDIO_SINK@", "1" if flag else "0"])
        return {"ok": True, "muted": flag, "backend": "pactl"}
    if HAS_AMIXER:
        run_silent(["amixer", "set", "Master", "mute" if flag else "unmute"])
        return {"ok": True, "muted": flag, "backend": "amixer"}
    return {"ok": False, "error": "audio_tool_unavailable"}


def main():
    env = detect_environment()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
            t = cmd.get("type", "")
            displays = get_displays()
            disp = pick_display(displays, cmd.get("displayIndex", 0))
            sw, sh = disp["width"], disp["height"]
            ox, oy = disp["x"], disp["y"]
            trusted = pointer_available(env)

            if t == "ping":
                print(json.dumps({
                    "ok": True,
                    "trusted": trusted,
                    "platform": "linux",
                    "sessionType": env["sessionType"],
                    "compositor": env["compositor"],
                    "hasSecretService": HAS_SECRET_TOOL,
                    "screen": {"width": sw, "height": sh},
                    "displays": displays,
                }), flush=True)
            elif t == "mouse_move":
                px = int(round(ox + float(cmd.get("nx", 0.5)) * sw))
                py = int(round(oy + float(cmd.get("ny", 0.5)) * sh))
                if env["sessionType"] == "wayland" and HAS_YDOTOOL:
                    run_silent(["ydotool", "mousemove", "--absolute", "-x", str(px), "-y", str(py)])
                elif HAS_XDOTOOL:
                    run_silent(["xdotool", "mousemove", str(px), str(py)])
                print(json.dumps({"ok": trusted, "trusted": trusted}), flush=True)
            elif t == "mouse_move_relative":
                dx = int(round(float(cmd.get("dx", 0))))
                dy = int(round(float(cmd.get("dy", 0))))
                if env["sessionType"] == "wayland" and HAS_YDOTOOL:
                    run_silent(["ydotool", "mousemove", "--", str(dx), str(dy)])
                elif HAS_XDOTOOL:
                    run_silent(["xdotool", "mousemove_relative", "--", str(dx), str(dy)])
                print(json.dumps({"ok": trusted, "trusted": trusted}), flush=True)
            elif t in ("mouse_down", "mouse_up"):
                px = int(round(ox + float(cmd.get("nx", 0.5)) * sw))
                py = int(round(oy + float(cmd.get("ny", 0.5)) * sh))
                btn_name = str(cmd.get("button") or "left").lower()
                btn = (
                    "3" if btn_name == "right"
                    else "2" if btn_name == "middle"
                    else "8" if btn_name == "back"
                    else "9" if btn_name == "forward"
                    else "1"
                )
                op = "mousedown" if t == "mouse_down" else "mouseup"
                if HAS_XDOTOOL:
                    run_silent(["xdotool", "mousemove", str(px), str(py)])
                    run_silent(["xdotool", op, btn])
                elif env["sessionType"] == "wayland" and HAS_YDOTOOL:
                    run_silent(["ydotool", "mousemove", "--absolute", "-x", str(px), "-y", str(py)])
                    ev_bits = 0x40 if t == "mouse_down" else 0x80
                    bval = (
                        0x01 if btn_name == "right"
                        else 0x02 if btn_name == "middle"
                        else 0x03 if btn_name == "back"
                        else 0x04 if btn_name == "forward"
                        else 0x00
                    )
                    run_silent(["ydotool", "click", f"0x{(ev_bits | bval):02x}"])
                print(json.dumps({"ok": trusted, "trusted": trusted}), flush=True)
            elif t == "mouse_wheel":
                dy = float(cmd.get("dy", 0))
                dx = float(cmd.get("dx", 0))
                if HAS_XDOTOOL:
                    if dy != 0:
                        run_silent(["xdotool", "click", "4" if dy > 0 else "5"])
                    if dx != 0:
                        run_silent(["xdotool", "click", "6" if dx > 0 else "7"])
                print(json.dumps({"ok": trusted, "trusted": trusted}), flush=True)
            elif t == "key_event":
                ks = resolve_keysym(str(cmd.get("code", "")), str(cmd.get("key", "")))
                op = "keyup" if cmd.get("action") == "up" else "keydown"
                if HAS_XDOTOOL and ks:
                    run_silent(["xdotool", op, ks])
                elif HAS_WTYPE and ks and op == "keydown":
                    run_silent(["wtype", "-k", ks])
                print(json.dumps({"ok": bool(trusted and ks), "trusted": trusted}), flush=True)
            elif t == "text_input" and cmd.get("text"):
                txt = str(cmd["text"])
                if env["sessionType"] == "wayland" and HAS_WTYPE:
                    run_silent(["wtype", txt])
                elif HAS_XDOTOOL:
                    run_silent(["xdotool", "type", "--clearmodifiers", "--delay", "0", txt])
                print(json.dumps({"ok": bool(HAS_XDOTOOL or HAS_WTYPE), "trusted": trusted}), flush=True)
            elif t == "shortcut":
                combo = str(cmd.get("combo", ""))
                if combo == "LockScreen" and HAS_LOGINCTL:
                    run_silent(["loginctl", "lock-session"])
                elif HAS_XDOTOOL and combo == "Win+D":
                    run_silent(["xdotool", "key", "super+d"])
                elif HAS_XDOTOOL and combo == "Alt+Tab":
                    run_silent(["xdotool", "key", "alt+Tab"])
                print(json.dumps({"ok": trusted or HAS_LOGINCTL, "trusted": trusted}), flush=True)
            elif t == "clipboard_get":
                print(json.dumps(handle_clipboard_get(env)), flush=True)
            elif t == "clipboard_set":
                print(json.dumps(handle_clipboard_set(env, str(cmd.get("text", "")))), flush=True)
            elif t == "capture_snapshot":
                print(json.dumps(handle_snapshot(env)), flush=True)
            elif t == "set_audio_mute":
                print(json.dumps(handle_mute(cmd.get("muted", False))), flush=True)
            elif t == "get_audio_state":
                print(json.dumps({"ok": True, "muted": False}), flush=True)
            elif t == "lock_screen":
                if HAS_LOGINCTL:
                    run_silent(["loginctl", "lock-session"])
                print(json.dumps({"ok": HAS_LOGINCTL}), flush=True)
            elif t == "secret_store" and HAS_SECRET_TOOL:
                subprocess.run(
                    ["secret-tool", "store", "--label", "EasyRemote", "service", "easyremote", "key", str(cmd.get("key", "default"))],
                    input=str(cmd.get("value", "")),
                    text=True,
                    timeout=2,
                    check=True,
                )
                print(json.dumps({"ok": True}), flush=True)
            elif t == "secret_lookup" and HAS_SECRET_TOOL:
                val = subprocess.check_output(
                    ["secret-tool", "lookup", "service", "easyremote", "key", str(cmd.get("key", "default"))],
                    text=True,
                    timeout=2,
                )
                print(json.dumps({"ok": True, "value": val}), flush=True)
            else:
                print(json.dumps({"ok": True, "handled": False, "type": t}), flush=True)
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)}), flush=True)


if __name__ == "__main__":
    main()
