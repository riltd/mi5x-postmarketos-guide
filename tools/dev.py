#!/usr/bin/env python3
"""MI 5X 远程执行器（SSH + doas）。
用法:
    set PHONE_HOST=192.168.1.48
    python dev.py raw  "<命令>"
    python dev.py root "<命令>"
"""
import os
import shlex
import sys
import time

import paramiko

HOST = os.environ.get("PHONE_HOST", "192.168.1.48")
PORT = int(os.environ.get("PHONE_PORT", "22"))
USER = os.environ.get("PHONE_USER", "user")
PASS = os.environ.get("PHONE_PASS", "147147")
DOAS_PASS = os.environ.get("PHONE_DOAS_PASS", PASS)


def run(cmd: str, want_root: bool) -> str:
    full = "doas sh -c " + shlex.quote(cmd) if want_root else cmd
    cli = paramiko.SSHClient()
    cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cli.connect(HOST, PORT, USER, PASS, timeout=20, banner_timeout=20, auth_timeout=20)

    chan = cli.get_transport().open_session()
    chan.get_pty()
    chan.exec_command(full)
    buf = []
    sent = False
    deadline = time.time() + 180
    while True:
        if chan.recv_ready():
            chunk = chan.recv(65536).decode("utf-8", "replace")
            buf.append(chunk)
            tail = "".join(buf)[-200:]
            if (not sent) and ("Password" in tail or "password" in tail):
                chan.send(DOAS_PASS + "\n")
                sent = True
        if chan.exit_status_ready() and not chan.recv_ready():
            break
        if time.time() > deadline:
            break
        time.sleep(0.05)
    while chan.recv_ready():
        buf.append(chan.recv(65536).decode("utf-8", "replace"))
    rc = chan.recv_exit_status()
    cli.close()
    out = "".join(buf)
    # 去掉 doas 回显的密码行噪音
    return out + "\n[rc=%d]" % rc


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "raw"
    command = sys.argv[2] if len(sys.argv) > 2 else "id"
    print(run(command, mode == "root"))
