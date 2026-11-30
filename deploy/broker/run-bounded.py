"""Supervise a locked broker transaction or a command with a hard deadline."""

import ctypes
import fcntl
import os
import signal
import subprocess
import sys
import time
from pathlib import Path


PR_SET_CHILD_SUBREAPER = 36
TERMINATION_GRACE_SECONDS = 1
POLL_SECONDS = 0.05


def reap_exited():
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return True
        if pid == 0:
            return False


def stop_and_reap(children):
    # Reparenting to this subreaper follows ancestry, regardless of session or
    # process group. Keep sweeping as each killed parent exposes its descendants.
    grace = time.monotonic() + TERMINATION_GRACE_SECONDS
    while not reap_exited():
        signum = signal.SIGTERM if time.monotonic() < grace else signal.SIGKILL
        try:
            child_pids = children.read_text().split()
        except OSError:
            # Even without procfs, never release ownership ahead of our writers.
            print("Cannot enumerate broker children; waiting for them to exit", file=sys.stderr)
            while True:
                try:
                    os.waitpid(-1, 0)
                except ChildProcessError:
                    return
        for pid in child_pids:
            try:
                # The child cannot be PID-reused before we reap it.
                os.kill(int(pid), signum)
            except ProcessLookupError:
                pass
        time.sleep(POLL_SECONDS)


def run(argv, seconds=None, parent_pid=None):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        print("Could not enable broker child reaping", file=sys.stderr)
        return 1
    children = Path(f"/proc/self/task/{os.getpid()}/children")
    children.read_text()  # Require enumeration before launching any child.
    interrupted = 0

    def interrupt(signum, _frame):
        nonlocal interrupted
        interrupted = signum

    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(signum, interrupt)

    def parent_exited():
        return parent_pid is not None and os.getppid() != parent_pid

    if parent_exited() or interrupted:
        return 128 + (interrupted or signal.SIGTERM)
    deadline = None if seconds is None else time.monotonic() + seconds
    process = subprocess.Popen(argv, start_new_session=True)
    try:
        while not interrupted:
            if parent_exited():
                print("Broker caller exited during the transaction", file=sys.stderr)
                return 128 + signal.SIGTERM
            remaining = POLL_SECONDS if deadline is None else deadline - time.monotonic()
            if remaining <= 0:
                print("Broker command deadline expired", file=sys.stderr)
                return 124
            try:
                result = process.wait(timeout=min(remaining, POLL_SECONDS))
            except subprocess.TimeoutExpired:
                continue
            if not interrupted and not parent_exited():
                return result if result >= 0 else 128 - result
        print("Broker command wait interrupted", file=sys.stderr)
        return 128 + interrupted
    finally:
        stop_and_reap(children)


def run_locked(directory, parent_pid, argv):
    # Only the guardian holds this descriptor. A worker cannot close it early
    # or inadvertently leak it to a process outside the watched tree.
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("another wiki-arcana deployment is running", file=sys.stderr)
            return 1
        return run(argv, parent_pid=parent_pid)
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        if sys.argv[1] == "--lock":
            sys.exit(run_locked(sys.argv[2], int(sys.argv[3]), sys.argv[4:]))
        sys.exit(run(sys.argv[2:], float(sys.argv[1])))
    except OSError as error:
        print(f"Broker supervisor failed: {error}", file=sys.stderr)
        sys.exit(1)
