#!/usr/bin/env python3
"""Send a REAL WM_DELETE_WINDOW to a window — the only way to drive the QUIT guard.

    python3 tools/canvas-drive/wm-delete-window.py :97 0x600003

⚠⚠ **`xdotool windowclose` IS NOT THIS, and the difference is a false negative.**
That calls `XDestroyWindow`, which tears the window down underneath GTK: the
app's `onCloseRequested` never runs and the process vanishes with no prompt —
which reads exactly like the guard failing. The 2026-08-28 session lost time to
it before the app's own log (`BadDrawable (invalid Pixmap or Window parameter)`)
explained why. A titlebar ✕ sends a `WM_PROTOCOLS` ClientMessage; so does this.

⚠ **The probes in this folder cannot reach the quit guard at all.** They drive
the browser build, where `onCloseRequested` does not exist — it is Tauri-only.
This is the desktop half, and it is driven against the release AppImage by hand.
See `docs/CLOSE_GUARD_DATA_LOSS.md` for the runs it has been used for.

⚠ It REFUSES rather than sending blind when the window does not advertise the
protocol. A ClientMessage nobody handles is silently discarded by X, so without
this check a no-op would read as "the app quit cleanly" — the same shape of
false pass this repo keeps paying for.
"""
import sys
from Xlib import X, display, protocol

if len(sys.argv) != 3:
    print(__doc__.strip().splitlines()[2].strip(), file=sys.stderr)
    sys.exit(64)

disp = display.Display(sys.argv[1])
win = disp.create_resource_object("window", int(sys.argv[2], 0))
wm_protocols = disp.intern_atom("WM_PROTOCOLS")
wm_delete = disp.intern_atom("WM_DELETE_WINDOW")

advertised = win.get_wm_protocols() or []
if wm_delete not in advertised:
    print(
        f"REFUSING: window {sys.argv[2]} does not advertise WM_DELETE_WINDOW "
        f"(WM_PROTOCOLS={advertised}). Sending it would be a no-op that reads as a pass.",
        file=sys.stderr,
    )
    sys.exit(2)

win.send_event(
    protocol.event.ClientMessage(
        window=win, client_type=wm_protocols, data=(32, [wm_delete, X.CurrentTime, 0, 0, 0])
    ),
    event_mask=X.NoEventMask,
)
disp.flush()
print(f"WM_DELETE_WINDOW sent to {sys.argv[2]}")
