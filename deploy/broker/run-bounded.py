"""Run one broker command in its own process group with a hard deadline."""

import ctypes
import os
import signal
import subprocess
import sys
import time


PR_SET_CHILD_SUBREAPER = 36
TERMINATION_GRACE_SECONDS = 1


def signal_group(process, signum):
    try:
        os.killpg(process.pid, signum)
    except ProcessLookupError:
        pass


def stop_and_reap(process):
    signal_group(process, signal.SIGTERM)
    try:
        process.wait(timeout=TERMINATION_GRACE_SECONDS)
    except subprocess.TimeoutExpired:
        pass
    # A descendant can outlive the group leader or ignore SIGTERM.
    signal_group(process, signal.SIGKILL)
    process.wait()
    while True:
        try:
            os.waitpid(-process.pid, 0)
        except ChildProcessError:
            return


def run(seconds, argv):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        print("Could not enable broker child reaping", file=sys.stderr)
        return 1
    interrupted = 0

    def interrupt(signum, _frame):
        nonlocal interrupted
        interrupted = signum

    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(signum, interrupt)

    deadline = time.monotonic() + seconds
    process = subprocess.Popen(argv, start_new_session=True)
    try:
        while not interrupted:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                print("Broker command deadline expired", file=sys.stderr)
                return 124
            try:
                result = process.wait(timeout=min(remaining, 0.1))
            except subprocess.TimeoutExpired:
                continue
            if not interrupted:
                return result
        print("Broker command wait interrupted", file=sys.stderr)
        return 128 + interrupted
    finally:
        stop_and_reap(process)


if __name__ == "__main__":
    sys.exit(run(float(sys.argv[1]), sys.argv[2:]))
