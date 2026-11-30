"""Local process and transaction fixtures for the real broker supervisor."""

import ctypes
import fcntl
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path


MONITOR = "deploy/broker/run-bounded.py"
CONTROLLER = "test/unit/fixtures/wiki-broker-lock.sh"
CANDIDATE = "1" * 40
PREVIOUS = "2" * 40


def wait_for(predicate, seconds=8):
    deadline = time.monotonic() + seconds
    while not predicate():
        if time.monotonic() >= deadline:
            raise TimeoutError("fixture condition did not become true")
        time.sleep(0.01)


def write_json(path, value):
    pending = path.with_suffix(".pending")
    pending.write_text(json.dumps(value))
    pending.replace(path)


def writer(root, scenario):
    group = {"sid": os.getsid(0), "pgid": os.getpgrp()}
    if scenario == "separate-session":
        child = os.fork()
        if child != 0:
            _, outcome = os.waitpid(child, 0)
            return os.waitstatus_to_exitcode(outcome)
        os.setsid()
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    write_json(root / "writer", {
        "pid": os.getpid(),
        "sid": os.getsid(0),
        "pgid": os.getpgrp(),
        "original": group,
    })
    while True:
        if (root / "permit-late-write").is_file():
            (root / "late-write").touch()
        time.sleep(0.01)


def try_lock(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        return None
    return fd


def alive(pid):
    return Path(f"/proc/{pid}").exists()


def reap_fixture():
    def no_children():
        try:
            os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return True
        return False

    wait_for(no_children, seconds=18)


def run_case(scenario, legacy=False):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory).resolve()
        lock = root / "var"
        lock.mkdir()
        ledger = lock / "verified-release"
        ledger.write_text(f"{PREVIOUS}\n")
        fence = lock / "recovery-required"
        current = root / "apps/wiki-arcana/current"
        releases = current.parent / "releases"
        for revision in (PREVIOUS, CANDIDATE):
            release = releases / revision
            release.mkdir(parents=True)
            (release / "build-revision.txt").write_text(f"{revision}\n")
        current.symlink_to(releases / PREVIOUS)
        guardian = [sys.executable, "-IBS", MONITOR, "--lock", lock, str(os.getpid())]
        shell = ["/bin/bash", CONTROLLER, root, scenario]
        if legacy:
            launched = shell + ["legacy"]
        elif scenario == "launcher-kill":
            launched = shell + ["launch"]
        else:
            launched = guardian + shell + ["forward"]
        with (root / "broker.log").open("w+") as output:
            controller = subprocess.Popen(launched, stdout=output, stderr=output)
            worker_pid = None
            try:
                wait_for((root / "writer").is_file)
                worker = json.loads((root / "writer").read_text())
                worker_pid = worker["pid"]
                assert alive(worker_pid)
                fd = try_lock(lock)
                if fd is not None:
                    os.close(fd)
                    raise AssertionError("contender acquired lock during deployment")
                if not legacy:
                    contender = subprocess.run(
                        guardian + shell + ["forward"], text=True, capture_output=True, timeout=5,
                    )
                    assert contender.returncode == 1
                    assert "another wiki-arcana deployment is running" in contender.stderr
                if scenario == "separate-session":
                    assert worker["sid"] != worker["original"]["sid"]
                    assert worker["pgid"] != worker["original"]["pgid"]
                    expected = 1  # deploy_release converts the bounded failure
                else:
                    if scenario == "uncertain-cutover":
                        assert current.readlink() == releases / CANDIDATE and fence.is_dir()
                    launcher_killed = scenario == "launcher-kill"
                    killed_pid = controller.pid if launcher_killed else int((root / "controller").read_text())
                    os.kill(killed_pid, signal.SIGKILL)
                    expected = -signal.SIGKILL if legacy or launcher_killed else 128 + signal.SIGKILL
                def acquire_when_released():
                    nonlocal fd
                    fd = try_lock(lock)
                    return fd is not None

                wait_for(acquire_when_released)
                try:
                    if alive(worker_pid):
                        (root / "permit-late-write").touch()
                        wait_for((root / "late-write").is_file)
                        raise AssertionError("prior writer mutated while a contender held the lock")
                finally:
                    os.close(fd)
                assert controller.wait(timeout=8) == expected

                assert ledger.read_text() == f"{PREVIOUS}\n"
                assert not (root / "late-write").exists()
                if scenario == "uncertain-cutover":
                    assert current.readlink() == releases / CANDIDATE and fence.is_dir()
                    assert subprocess.run(guardian + shell + ["forward"], timeout=5).returncode == 1
                    assert subprocess.run(guardian + shell + ["rollback"], timeout=5).returncode == 0
                    assert ledger.read_text() == f"{PREVIOUS}\n"
                assert current.readlink() == releases / PREVIOUS and not fence.exists()
                print(f"{scenario}: no writer survived lock release; release state verified")
            except Exception:
                output.seek(0)
                print(output.read(), file=sys.stderr)
                raise
            finally:
                if worker_pid is not None and alive(worker_pid):
                    os.kill(worker_pid, signal.SIGKILL)
                if controller.poll() is None:
                    controller.terminate()
                    controller.wait(timeout=5)
                reap_fixture()


if __name__ == "__main__":
    if sys.argv[1] == "writer":
        sys.exit(writer(Path(sys.argv[2]), sys.argv[3]))
    assert ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) == 0
    run_case(sys.argv[1], sys.argv[2:] == ["--legacy"])
