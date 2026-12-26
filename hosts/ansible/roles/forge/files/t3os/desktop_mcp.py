"""Desktop MCP server: lets Claude Code and Codex see and drive a screen with
screenshots, the mouse, and the keyboard.

Each agent session gets its own screen (a t3os-space) on its first GUI action.
The session holds one connection to the t3os-space daemon, and the daemon
deletes the space when that connection closes, even if this process is killed
or runs in Codex's sandbox. You watch any space from the main screen's t3os
menu. T3OS_DISPLAY=:99 makes a session share the main screen instead.

The space is tagged with the session's key (Claude's CLAUDE_CODE_SESSION_ID, or
the thread id Codex sends with each tool call), so the session's shell commands
get its DISPLAY too (see /usr/local/lib/t3os/agent-shell.sh).

Standard library only. Codex starts one of these per thread and keeps it until
its app server restarts, so the process must stay small.

desktop.sh registers it for each agent:
  claude mcp add --scope user desktop -- /usr/bin/python3 <this file>
  ~/.codex/config.toml: [mcp_servers.desktop], with default_tools_approval_mode = "approve"
"""

import base64
import inspect
import json
import os
import re
import socket
import stat
import subprocess
import sys
import threading
import time
import uuid

SHARED_DISPLAY = os.environ.get("T3OS_DISPLAY")
SPACES = "/tmp/t3os-spaces"
BUTTONS = {"left": "1", "middle": "2", "right": "3"}
SCROLL = {"up": "4", "down": "5", "left": "6", "right": "7"}
KEYS_WAIT = 0.2  # seconds an app needs to read its keys before and after a change of the keyboard
CHROME = ["google-chrome", "--force-dark-mode", "--ozone-platform=x11", "--password-store=basic",
          "--no-first-run", "--no-default-browser-check"]

SCREENS = """You get a private screen for this session. The desktop tools show it and
control it. It starts at your first desktop tool call. Call screen_info before
you start a GUI app from the shell. Wait for its reply. Shells start headless
and should then use the private DISPLAY. Check it before starting the app.
To keep a GUI app open after its shell command ends, start it
with `setsid -f` or the launch tool. The screen and its apps stop when the
session ends."""

SHARED = """Your desktop tools use the shared screen DISPLAY={d}. Other sessions and
people can use it too."""

space: dict = {}  # n, display, port once this session has a screen
lock = threading.Lock()  # tools can run in parallel; they share one space
mouse_lock = threading.Lock()  # a click during a drag would release the button
type_lock = threading.Lock()  # two texts at once would take each other's spare keys
notices: list[str] = []  # told to the agent once, in the next tool result
session = {"key": os.environ.get("CLAUDE_CODE_SESSION_ID", "")}  # Codex: set from each call


class Image:
    """A PNG tool result."""

    def __init__(self, data: bytes) -> None:
        self.data = data


def daemon(msg: dict, retry: bool = True) -> dict:
    """Sends one request on this session's daemon connection. Opens it and
    creates the space on first use. Call with lock held."""
    if "conn" not in space:
        # Every account can write to /tmp. Whoever owns this folder owns the socket in
        # it, gets this session's commands, and chooses the screen that it uses.
        try:
            owner = os.lstat(SPACES)
        except OSError:
            owner = None  # no service yet: the connection below says so
        if owner and (not stat.S_ISDIR(owner.st_mode) or owner.st_uid != os.getuid()):
            raise RuntimeError(f"{SPACES} does not belong to this user. Remove it (sudo rm -rf {SPACES}), "
                               "then run: systemctl --user restart t3os-spaced")
        conn = socket.socket(socket.AF_UNIX)
        try:
            conn.connect(f"{SPACES}/ctl.sock")
        except OSError as error:
            conn.close()
            raise RuntimeError(f"the screen service does not answer ({error}). After a start of the PC it "
                               "can need 40 seconds. Wait, then try again.") from None
        space["conn"], space["io"] = conn, conn.makefile("rw")
    try:
        space["io"].write(json.dumps(msg) + "\n")
        space["io"].flush()
        line = space["io"].readline()
        if not line:
            raise ConnectionError("the t3os-space daemon closed the connection")
    except OSError:
        # The daemon restarted, which deleted this session's screen. Start over
        # with a new one, so the session keeps working.
        drop()
        if msg["op"] != "create" or not retry:
            raise RuntimeError("this session has no screen now. t3os-spaced restarted and "
                               "removed it. Call screen_info for a new screen.")
        return daemon(msg, retry=False)
    reply = json.loads(line)
    if "error" in reply:
        raise RuntimeError(reply["error"])
    return reply


def drop() -> None:
    """Forgets this session's screen and closes its daemon connection."""
    if "conn" in space:
        space["io"].close()
        space["conn"].close()
    space.clear()


def owned() -> bool:
    """Whether the daemon still holds this session's connection, and so its
    screen. A restarted daemon closed it, and may have given the same screen
    number to another session, so the X socket alone proves nothing."""
    try:
        return space["conn"].recv(1, socket.MSG_PEEK | socket.MSG_DONTWAIT) != b""
    except BlockingIOError:
        return True  # open, nothing to read
    except OSError:
        return False


def answers(path: str) -> bool:
    """Whether a server listens on this socket. A killed X server leaves the file."""
    with socket.socket(socket.AF_UNIX) as probe:
        probe.settimeout(2)
        try:
            probe.connect(path)
        except OSError:
            return False
    return True


def display() -> str:
    """This session's display. Creates its space on first use."""
    if SHARED_DISPLAY:
        return SHARED_DISPLAY
    with lock:
        old = space.get("display")
        if old and (not owned() or not answers(f"/tmp/.X11-unix/X{100 + space['n']}")):
            # The daemon restarted, or the screen's X server died. Dropping the
            # connection deletes what is left of it; make a new one.
            drop()
        if "display" not in space:
            with open(f"/proc/{os.getppid()}/comm") as f:
                agent = f.read().strip()
            space.update(daemon({"op": "create", "key": session["key"],
                                 "label": f"{agent.capitalize()} · {os.path.basename(os.getcwd())}"}))
            if old:
                notices.append(f"Your old screen is gone. You now have a new empty screen, "
                               f"DISPLAY={space['display']}. Start your apps again on "
                               f"DISPLAY={space['display']}.")
        return space["display"]


def current() -> dict:
    """A copy of this session's screen state, creating the screen if needed."""
    display()
    with lock:
        return dict(space)


def told(text: str = "ok") -> str:
    """A tool's reply, plus any notice the agent has not seen yet."""
    with lock:
        extra = notices[:]
        notices.clear()
    return "\n".join([text, *extra])


def run(*args: str, timeout: float = 30) -> bytes:
    """Runs a command on this session's screen and returns its stdout."""
    out = subprocess.run(args, env={**os.environ, "DISPLAY": display()}, capture_output=True, timeout=timeout)
    if out.returncode != 0:
        raise RuntimeError(out.stderr.decode(errors="replace").strip() or f"{args[0]} failed")
    # xdotool warns on both press and release but exits 0 and sends the other keys.
    if args[:2] == ("xdotool", "key") and b"No such key name" in out.stderr:
        warnings = dict.fromkeys(out.stderr.decode(errors="replace").splitlines())
        raise RuntimeError(told("\n".join(warnings) + "\nOther keys may have been pressed."))
    return out.stdout


def spawn(args: list[str]) -> str:
    """Starts a GUI program on this session's screen without waiting for it,
    in the session's working directory. In a space the daemon starts it inside
    the space's slice as a systemd unit; returns the unit name, or "" when the
    screen is shared."""
    if SHARED_DISPLAY:
        subprocess.Popen(args, env={**os.environ, "DISPLAY": SHARED_DISPLAY}, start_new_session=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return ""
    display()
    with lock:
        unit = f"t3os-space-{space['n']}-{uuid.uuid4().hex[:8]}.service"
        daemon({"op": "run", "argv": args, "cwd": os.getcwd(), "unit": unit})
    return unit


def xprop(d: str, *args: str) -> str | None:
    out = subprocess.run(["xprop", *args], env={**os.environ, "DISPLAY": d}, capture_output=True,
                         text=True, timeout=10)
    return out.stdout if out.returncode == 0 else None


def app_windows(d: str, first_only: bool = False) -> list[str] | None:
    """Top-level app windows on display d as "id x y width height title" lines,
    without the tint2 top bar. None if the window manager is not up yet.
    Windows that close during the scan are skipped. first_only stops at the
    first app window."""
    env = {**os.environ, "DISPLAY": d}
    out = xprop(d, "-root", "_NET_CLIENT_LIST")
    if out is None:
        raise RuntimeError(f"cannot read windows on {d}")
    if "window id" not in out:
        return None  # no _NET_CLIENT_LIST yet: openbox is still starting
    rows = []
    for wid in re.findall(r"0x[0-9a-f]+", out.split("#", 1)[1]):
        kind = xprop(d, "-id", wid, "_NET_WM_WINDOW_TYPE")
        if kind is None or "_NET_WM_WINDOW_TYPE_DOCK" in kind:
            continue
        if first_only:
            return [wid]
        name = subprocess.run(["xdotool", "getwindowname", wid], env=env, capture_output=True, text=True, timeout=5)
        # xdotool getwindowgeometry adds the title bar and border to the position twice.
        geo = subprocess.run(["xwininfo", "-id", wid], env=env, capture_output=True, text=True,
                             errors="replace", timeout=5)
        if name.returncode != 0 or geo.returncode != 0:
            continue
        place = re.findall(r"^  (?:Absolute upper-left [XY]|Width|Height): +(-?\d+)$", geo.stdout, re.M)
        if len(place) >= 4:
            rows.append(f"{wid} {' '.join(place[-4:])} {name.stdout.strip()}")
    return rows


# ------------------------------------------------------------------ tools

TOOLS: dict = {}


def tool(fn):
    """Registers fn as an MCP tool. Its docstring is the description, and its
    typed parameters are the input schema."""
    types = {int: "integer", float: "number", str: "string"}
    params = inspect.signature(fn).parameters.values()
    TOOLS[fn.__name__] = (fn, {
        "name": fn.__name__,
        "description": inspect.cleandoc(fn.__doc__ or ""),
        "inputSchema": {"type": "object",
                        "properties": {p.name: {"type": types[p.annotation]} for p in params},
                        "required": [p.name for p in params if p.default is inspect.Parameter.empty]},
    })
    return fn


def check_screen(d: str, kind: str) -> None:
    try:
        probe = subprocess.run(["xdpyinfo", "-display", d], capture_output=True, timeout=2)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"{kind.capitalize()} screen {d} did not answer X11 within 2 seconds.") from None
    if probe.returncode:
        raise RuntimeError(f"Cannot connect to {kind} screen {d}.")


def shared_on_tailnet(port: int) -> bool:
    # The daemon retries failed forwards when other screens open or close.
    try:
        status = subprocess.check_output(["tailscale", "serve", "status", "--json"],
                                         stderr=subprocess.DEVNULL, timeout=2)
        return json.loads(status)["TCP"][str(port)]["TCPForward"] == f"localhost:{port}"
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        return False


@tool
def screen_info() -> str:
    """Get the screen for this session. Call this before you start a GUI app.
    It returns DISPLAY and how a person can watch the screen. The reply also
    tells you how shell commands reach this screen."""
    if SHARED_DISPLAY:
        check_screen(SHARED_DISPLAY, "shared")
        return f"Shared screen DISPLAY={SHARED_DISPLAY}."
    s = current()
    d, host, port = s["display"], os.uname().nodename, s["port"]
    check_screen(d, "private")
    shell = f'Run `echo "$DISPLAY"` in the next shell. If it differs, prefix GUI commands with DISPLAY={d}.'
    if shared_on_tailnet(port):
        watch = f"To watch: vnc://{host}:{port} on the tailnet (without one, SSH tunnel to port {port})"
    else:
        watch = ("Could not confirm Tailscale sharing. To watch, use an SSH tunnel "
                 f"(`ssh -o ExitOnForwardFailure=yes -L {port}:localhost:{port} {host}`, then `vnc://localhost:{port}`)")
    return told(f"Private screen: space {s['n']}, DISPLAY={d}. {shell} {watch}, or t3os on the "
                f"main screen. The screen stops when this session ends.")


@tool
def screenshot():
    """Take a screenshot of the full screen (1440x900). Other tools use the
    pixel coordinates of this image. The bar at the bottom names the open
    windows. The one with a pink line gets the keys that you type."""
    image = Image(run("import", "-window", "root", "png:-"))
    if SHARED_DISPLAY:
        return image
    d = display()
    hint = ""
    try:
        if not app_windows(d, first_only=True):
            hint = (f"No app windows on this screen ({d}) yet. "
                    f"Check that the app started with DISPLAY={d}.")
    except Exception:  # the hint is optional; never fail the screenshot
        pass
    note = told(hint).strip()
    return [image, note] if note else image


def mouse(x: int, y: int, *args: str) -> str:
    with mouse_lock:
        run("xdotool", "mousemove", str(x), str(y), *args)
    return told()


@tool
def click(x: int, y: int, button: str = "left", count: int = 1) -> str:
    """Move the mouse to (x, y) and click. button: left, middle, or right.
    count: 2 gives a double click."""
    return mouse(x, y, "click", "--repeat", str(count), BUTTONS[button])


@tool
def move(x: int, y: int) -> str:
    """Move the mouse to (x, y) with no click. Use this for hover menus."""
    return mouse(x, y)


@tool
def drag(x1: int, y1: int, x2: int, y2: int) -> str:
    """Drag with the left button from (x1, y1) to (x2, y2)."""
    # Openbox starts the drag on the first motion. Give it a second one to move the window.
    return mouse(x1, y1, "mousedown", "1", "sleep", "0.02",
                 "mousemove", str((x1 + x2) // 2), str((y1 + y2) // 2), "sleep", "0.02",
                 "mousemove", str(x2), str(y2), "sleep", "0.02", "mouseup", "1")


def type_keys(text: str) -> None:
    # It types about 140 characters per second. Leave room for a busy box.
    run("xdotool", "type", "--delay", "12", "--", text, timeout=30 + len(text) / 30)


def set_keys(codes: list[str], names: list[str]) -> None:
    """Puts each key name on a keycode. An empty name frees the keycode."""
    run("xmodmap", *[a for code, name in zip(codes, names) for a in ("-e", f"keycode {code} = {name}")])


def type_with_spare_keys(text: str) -> None:
    # xdotool puts a character that has no key on a spare key, and takes it off
    # again right after the press. An app that reads the key later loses the
    # character. So put them on spare keys before typing, and leave them there
    # until the app is done. Type in parts if there are more than spare keys.
    spare = re.findall(r"^keycode +(\d+) =\s*$", run("xmodmap", "-pke").decode(), re.M)
    if not spare:
        raise RuntimeError("this screen has no spare keys for characters outside ASCII")
    try:
        while text:
            extra = list(dict.fromkeys(c for c in text if c > "\x9f"))
            end = text.index(extra[len(spare)]) if len(extra) > len(spare) else len(text)
            set_keys(spare, [f"U{ord(c):04X}" for c in extra[:len(spare)]])
            time.sleep(KEYS_WAIT)
            type_keys(text[:end])
            time.sleep(KEYS_WAIT)
            text = text[end:]
    finally:
        set_keys(spare, [""] * len(spare))


@tool
def type_text(text: str) -> str:
    """Type text into the window that has focus."""
    with type_lock:
        # A session that ends in the middle of a text does not free the spare keys. On a
        # private screen that is fine, but a shared screen would never get them back.
        if text.isascii() or SHARED_DISPLAY:
            type_keys(text)
        else:
            type_with_spare_keys(text)
    return told()


@tool
def key(keys: str) -> str:
    """Press keys. Use xdotool syntax. Examples: "Return", "ctrl+l", "alt+Tab".
    For keys in order, use "ctrl+a BackSpace"."""
    run("xdotool", "key", "--", *keys.split())
    return told()


@tool
def scroll(x: int, y: int, direction: str = "down", amount: int = 3) -> str:
    """Scroll at (x, y). direction: up, down, left, or right. amount: number of wheel steps."""
    return mouse(x, y, "click", "--repeat", str(amount), SCROLL[direction])


@tool
def windows() -> str:
    """List the app windows on this screen. Each row gives: id, x, y, width, height, title."""
    rows = app_windows(display())
    if rows is None:
        return told("no windows yet. The screen is still starting.")
    return told("\n".join(rows) or "no windows")


@tool
def open_url(url: str) -> str:
    """Open a URL in a new Google Chrome window on this screen. Each screen
    has its own new Chrome profile."""
    s = {} if SHARED_DISPLAY else current()
    profile = [f"--user-data-dir={os.path.expanduser('~')}/.cache/t3os/spaces/{s['n']}/chrome"] if s else []
    spawn([*CHROME, *profile, "--new-window", url])
    return told("opened. Wait for it to load. Then take a screenshot.")


@tool
def launch(command: str) -> str:
    """Start a GUI program on this screen. Examples: "xterm", an AppImage path,
    "pnpm dev:desktop". It runs in a login shell in your working directory.
    This tool does not wait for it. On a private screen, output goes to the
    journal. The reply then names the unit."""
    unit = spawn(["bash", "-lc", command])
    return told(f"started. Read output with: journalctl --user -u {unit}" if unit else "started")


@tool
def wait(seconds: float = 1.0) -> str:
    """Wait up to 30 seconds. Use this while a page or app loads."""
    time.sleep(min(seconds, 30))
    return told()


# ------------------------------------------------------------------ MCP over stdio

out_lock = threading.Lock()


def send(msg: dict) -> None:
    with out_lock:
        sys.stdout.write(json.dumps(msg) + "\n")
        sys.stdout.flush()


def content(result) -> list[dict]:
    """A tool's return value as MCP content blocks."""
    items = result if isinstance(result, list) else [result]
    return [{"type": "image", "data": base64.b64encode(i.data).decode(), "mimeType": "image/png"}
            if isinstance(i, Image) else {"type": "text", "text": str(i)} for i in items]


def call(rid, params: dict) -> None:
    """Runs one tool call and sends its result. Tool errors go back to the
    agent as an error result, not a protocol error."""
    key = (params.get("_meta") or {}).get("threadId")
    if key and not session["key"]:
        session["key"] = re.sub(r"[^A-Za-z0-9-]", "", str(key))[:64]
    try:
        fn = TOOLS[params["name"]][0]
        result = {"content": content(fn(**(params.get("arguments") or {})))}
    except Exception as e:
        result = {"content": [{"type": "text", "text": f"{type(e).__name__}: {e}"}], "isError": True}
    send({"jsonrpc": "2.0", "id": rid, "result": result})


def serve() -> None:
    """Reads JSON-RPC requests from stdin, one per line. Tool calls run in
    their own threads, so a long wait does not block a screenshot."""
    for line in sys.stdin:
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        rid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
        if rid is None or method is None:
            continue  # a notification, or a reply to us
        if method == "tools/call":
            threading.Thread(target=call, args=(rid, params), daemon=True).start()
            continue
        if method == "initialize":
            result = {"protocolVersion": params.get("protocolVersion", "2025-06-18"),
                      "capabilities": {"tools": {}}, "serverInfo": {"name": "desktop", "version": "1"},
                      "instructions": SHARED.format(d=SHARED_DISPLAY) if SHARED_DISPLAY else SCREENS}
        elif method == "tools/list":
            result = {"tools": [schema for _, schema in TOOLS.values()]}
        elif method == "ping":
            result = {}
        else:
            send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": f"no method {method}"}})
            continue
        send({"jsonrpc": "2.0", "id": rid, "result": result})


if __name__ == "__main__":
    serve()
