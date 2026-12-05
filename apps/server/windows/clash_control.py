"""Read the Clash installation and manage the current user's WinINet proxy."""
import ctypes as c
from ctypes import wintypes as w
import os
import winreg

INTERNET_SETTINGS = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings"
UNINSTALL = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Clash Verge"


def executable():
    candidates = [os.environ.get("CMR_CLASH_VERGE_BIN")]
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY):
            try:
                with winreg.OpenKey(hive, UNINSTALL, 0, winreg.KEY_READ | view) as key:
                    if winreg.QueryValueEx(key, "DisplayName")[0] in ("Clash Verge", "Clash Verge Rev"):
                        folder = winreg.QueryValueEx(key, "InstallLocation")[0]
                        candidates.append(os.path.join(os.path.expandvars(folder.strip('" ')), "clash-verge.exe"))
            except OSError:
                continue
    for path in candidates:
        if path and os.path.isabs(path) and len(os.path.splitdrive(path)[0]) == 2:
            if os.path.basename(path).lower() == "clash-verge.exe" and os.path.isfile(path):
                return os.path.realpath(path)
    return None


def read_registry(hive, path, name, fallback):
    try:
        with winreg.OpenKey(hive, path) as key:
            return winreg.QueryValueEx(key, name)[0]
    except FileNotFoundError:
        return fallback


def proxy_status():
    user = winreg.HKEY_CURRENT_USER
    return {
        "enabled": read_registry(user, INTERNET_SETTINGS, "ProxyEnable", 0) == 1,
        "server": read_registry(user, INTERNET_SETTINGS, "ProxyServer", ""),
        "pac": bool(read_registry(user, INTERNET_SETTINGS, "AutoConfigURL", "")),
        "perUser": read_registry(winreg.HKEY_LOCAL_MACHINE, r"Software\Policies\Microsoft\Windows\CurrentVersion\Internet Settings",
                                 "ProxySettingsPerUser", 1) != 0,
    }


class OptionValue(c.Union):
    _fields_ = [("number", w.DWORD), ("text", w.LPWSTR), ("time", w.FILETIME)]


class Option(c.Structure):
    _fields_ = [("key", w.DWORD), ("value", OptionValue)]


class OptionList(c.Structure):
    _fields_ = [("size", w.DWORD), ("connection", w.LPWSTR), ("count", w.DWORD),
                ("error", w.DWORD), ("options", c.POINTER(Option))]


def set_proxy(enabled, endpoint, expected_enabled, expected_server):
    # Refuse concurrent edits instead of replacing another application's proxy.
    current = proxy_status()
    if not current["perUser"] or current["pac"]:
        raise RuntimeError("Windows proxy is managed by policy or PAC.")
    if current["enabled"] != expected_enabled or current["server"] != expected_server:
        raise RuntimeError("Windows proxy changed before the update.")
    wininet = c.WinDLL("wininet", use_last_error=True)
    query = wininet.InternetQueryOptionW
    query.argtypes = [w.HANDLE, w.DWORD, c.c_void_p, c.POINTER(w.DWORD)]
    query.restype = w.BOOL
    set_option = wininet.InternetSetOptionW
    set_option.argtypes = [w.HANDLE, w.DWORD, c.c_void_p, w.DWORD]
    set_option.restype = w.BOOL

    # Preserve auto-detection and bypass settings. Update the proxy server only
    # when enabling or restoring a previously saved server.
    flags = (Option * 1)(Option(1, OptionValue()))
    query_options = OptionList(c.sizeof(OptionList), None, 1, 0, flags)
    size = w.DWORD(c.sizeof(query_options))
    if not query(None, 75, c.byref(query_options), c.byref(size)):
        raise c.WinError(c.get_last_error())
    new_flags = (flags[0].value.number | 1) & ~2
    if enabled:
        new_flags |= 2
    values = [Option(1, OptionValue(number=new_flags))]
    if endpoint is not None and endpoint != current["server"]:
        values.append(Option(2, OptionValue(text=endpoint)))
    options = (Option * len(values))(*values)
    setting = OptionList(c.sizeof(OptionList), None, len(values), 0, options)
    if not set_option(None, 75, c.byref(setting), c.sizeof(setting)):
        raise c.WinError(c.get_last_error())
    set_option(None, 39, None, 0)  # INTERNET_OPTION_SETTINGS_CHANGED
    set_option(None, 37, None, 0)  # INTERNET_OPTION_REFRESH
    return proxy_status()
