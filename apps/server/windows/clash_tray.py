"""Operate only the installed Clash Verge tray menu on the logged-in desktop."""
import ctypes as c
from ctypes import wintypes as w
from contextlib import contextmanager
import os
import time
import json
import re
from pathlib import Path
from clash_control import executable

user = c.WinDLL("user32", use_last_error=True)
kernel = c.WinDLL("kernel32", use_last_error=True)


def api(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.argtypes = args
    fn.restype = result
    return fn


find = api(user, "FindWindowExW", w.HWND, w.HWND, w.HWND, w.LPCWSTR, w.LPCWSTR)
owner = api(user, "GetWindowThreadProcessId", w.DWORD, w.HWND, c.POINTER(w.DWORD))
post = api(user, "PostMessageW", w.BOOL, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
send = api(user, "SendMessageTimeoutW", w.LPARAM, w.HWND, w.UINT, w.WPARAM, w.LPARAM,
           w.UINT, w.UINT, c.POINTER(w.WPARAM))
open_process = api(kernel, "OpenProcess", w.HANDLE, w.DWORD, w.BOOL, w.DWORD)
query_image = api(kernel, "QueryFullProcessImageNameW", w.BOOL, w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD))
close = api(kernel, "CloseHandle", w.BOOL, w.HANDLE)
count = api(user, "GetMenuItemCount", c.c_int, w.HMENU)
label = api(user, "GetMenuStringW", c.c_int, w.HMENU, w.UINT, w.LPWSTR, c.c_int, w.UINT)
sub = api(user, "GetSubMenu", w.HMENU, w.HMENU, w.INT)
item_id = api(user, "GetMenuItemID", w.UINT, w.HMENU, w.INT)
state = api(user, "GetMenuState", w.UINT, w.HMENU, w.UINT, w.UINT)


def tray_window():
    path = executable()
    if not path:
        raise RuntimeError("Clash not installed")
    hwnd = None
    while True:
        hwnd = find(None, hwnd, "tray_icon_app", None)
        if not hwnd:
            raise RuntimeError("Clash tray unavailable")
        pid = w.DWORD()
        thread = owner(hwnd, c.byref(pid))
        handle = open_process(0x1000, False, pid.value)
        if not handle:
            continue
        try:
            image = c.create_unicode_buffer(32768)
            size = w.DWORD(len(image))
            if query_image(handle, 0, image, c.byref(size)) and os.path.normcase(os.path.realpath(image.value)) == os.path.normcase(path):
                return hwnd, thread
        finally:
            close(handle)


def popup(thread):
    window = None
    while True:
        window = find(None, window, "#32768", None)
        if not window or owner(window, None) == thread:
            return window


@contextmanager
def tray_menu():
    hwnd, thread = tray_window()
    # tray-icon 0.25 on Windows. Ask for the menu, never move or click the mouse.
    if popup(thread) or not post(hwnd, 6002, 0, 0x205):
        raise RuntimeError("Tray busy")
    try:
        for _ in range(60):
            time.sleep(.02)
            window = popup(thread)
            menu = w.WPARAM()
            if window and send(window, 0x1e1, 0, 0, 2, 200, c.byref(menu)) and count(menu.value) > 0:
                yield hwnd, menu.value
                return
        raise RuntimeError("Clash menu unavailable")
    finally:
        if popup(thread):
            result = w.WPARAM()
            send(hwnd, 0x1f, 0, 0, 2, 250, c.byref(result))


def entries(menu):
    for index in range(min(count(menu), 512)):
        value = c.create_unicode_buffer(512)
        if label(menu, index, value, len(value), 0x400):
            yield value.value.split("\t")[0].replace("&&", "&").strip(), sub(menu, index), item_id(menu, index), state(menu, index, 0x400)


def scalar(text):
    text = text.strip()
    if text.startswith('"'):
        try:
            value = json.loads(text)
            return value if isinstance(value, str) else ""
        except ValueError:
            return ""
    if text.startswith("'") and text.endswith("'"):
        return text[1:-1].replace("''", "'")
    return text


def profiles(local=False):
    folder = Path(os.environ["APPDATA"]) / "io.github.clash-verge-rev.clash-verge-rev"
    text = (folder / "profiles.yaml").read_text(encoding="utf-8-sig")
    return profile_preview(text, local)


def profile_preview(text, local=False):
    # Only the display name and local uid of existing entries, never URLs or YAML.
    current = ""
    rows = []
    for line in text.splitlines():
        if line.startswith("current:"):
            current = scalar(line[8:])
        elif line.startswith("- uid:"):
            rows.append({"id": scalar(line[6:])})
        elif rows and line.startswith(("  type:", "  name:")):
            key, _, value = line.strip().partition(":")
            rows[-1][key] = scalar(value)
    options = []
    for row in rows:
        name = row.get("name", "")
        uid = row["id"]
        if row.get("type") not in ("remote", "local") or not re.fullmatch(r"[\w-]{1,100}", uid, re.ASCII):
            continue
        if not name.strip() or name != name.strip() or not name.isprintable() or len(name) > 120:
            continue
        options.append({"id": uid, "name": name, "active": uid == current})
    unique = [p for p in options if sum(q["name"] == p["name"] or q["id"] == p["id"] for q in options) == 1]
    if not local:
        for index, option in enumerate(unique, 1):
            if re.search(r"(?i)://|[\\/?#@]|(?:key|token|password)\s*[:=]|[a-zA-Z0-9_-]{24,}", option["name"]):
                option["name"] = f"订阅 {index}（名称已隐藏）"
    return unique


def select_item(menu, kind, target, expected):
    if kind == "profile":
        options = profiles(local=True)
        desired = next((p for p in options if p["id"] == target), None)
        selected = next((p for p in options if p["active"]), None)
        if not desired or not selected or selected["id"] != expected:
            raise RuntimeError("Profile changed")
        menus = [child for name, child, _, _ in entries(menu) if child and name.lower() in ("订阅", "訂閱", "profiles")]
        if len(menus) != 1:
            raise RuntimeError("Profiles unavailable")
        choices = list(entries(menus[0]))
        if [name for name, _, _, flags in choices if flags & 8] != [selected["name"]]:
            raise RuntimeError("Profile state pending")
        matches = [item for item in choices if item[0] == desired["name"]]
    elif kind in ("system", "tun") and type(target) is bool:
        names = ("系统代理", "系統代理", "system proxy") if kind == "system" else ("tun 模式", "tun模式", "tun mode", "tun")
        matches = [item for item in entries(menu) if item[0].lower() in names]
    else:
        raise ValueError("Unknown tray action")
    if len(matches) != 1:
        raise RuntimeError("No unique menu item")
    _, child, command, flags = matches[0]
    if child or flags & 3 or not 0 < command < 65536:
        raise RuntimeError("Unavailable menu item")
    if bool(flags & 8) == (target if kind != "profile" else True):
        return None
    return command


def apply_tray(kind, target, expected):
    with tray_menu() as (hwnd, menu):
        command = select_item(menu, kind, target, expected)
        if command is None:
            return False
        # Resolve the item locally and check ownership again. No caller-supplied
        # command id or generic keystroke ever crosses the control boundary.
        if tray_window()[0] != hwnd or command != select_item(menu, kind, target, expected):
            raise RuntimeError("Tray changed")
    if tray_window()[0] != hwnd or not post(hwnd, 0x111, command, 0):
        raise RuntimeError("Tray command failed")
    return True
