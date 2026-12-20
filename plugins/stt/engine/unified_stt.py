#!/usr/bin/env python3
# coding: utf-8
"""
FORGE // STT Studio — Unified Single-End Engine (两端二合一 · Windows & macOS)

Merges CapsWriter-Offline's Client (hotkey / mic / hotwords / window rules / LLM /
text output) and ASR Worker (Qwen3-ASR / Fun-ASR-Nano / SenseVoice / Paraformer)
into ONE local entry process with ONE crash-isolated inference subprocess.

What is eliminated vs. upstream dual-end mode:
  - NO WebSocket server or client (`ws://0.0.0.0:6016` gone, zero open ports)
  - NO JSON serialization on audio messages
  - NO LAN exposure / Windows firewall prompts
  - NO UDP broadcast / UDP control sockets
  - NO duplicate server/client tray icons (FORGE owns the single tray icon)
  - NO Linux-specific branches or 80k-line `export/` GGUF conversion scripts

Model weights reuse:
  Reads `weights_dir` from `<src>/.forge-fork.json` or `FORGE_STT_WEIGHTS_DIR`
  env var so existing 2 GB `Qwen3-ASR` weights are reused without copying.

Usage:
  python unified_stt.py [--src <forked_capswriter_src>] [--weights-dir <models_dir>]
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import queue
import signal
import sys
import time
import types
from multiprocessing import Manager, Process, Queue, freeze_support
from pathlib import Path
from typing import Any, Optional

LOCAL_SOCKET_ID = "local"


def _install_pruned_shims(src_dir: Path) -> None:
    """
    Install tiny no-op modules for subsystems pruned by fork-capswriter:
      - core.client.udp.{udp_broadcaster, udp_control}
      - core.client.manager.tray_manager
      - core.server.ui.tray_manager
      - core.server.worker.gpu_boost
    Only registered if the file was pruned so upstream unpruned forks work too.
    """
    def _ensure_pkg(name: str) -> types.ModuleType:
        mod = sys.modules.get(name)
        if mod is None:
            mod = types.ModuleType(name)
            mod.__path__ = []  # type: ignore[attr-defined]
            sys.modules[name] = mod
        return mod

    if not (src_dir / "core" / "client" / "udp" / "udp_broadcaster.py").is_file():
        _ensure_pkg("core.client.udp")
        b = types.ModuleType("core.client.udp.udp_broadcaster")
        b.broadcast_output_udp = lambda *_a, **_kw: None  # type: ignore[attr-defined]
        sys.modules["core.client.udp.udp_broadcaster"] = b

    if not (src_dir / "core" / "client" / "udp" / "udp_control.py").is_file():
        _ensure_pkg("core.client.udp")
        c = types.ModuleType("core.client.udp.udp_control")

        class _NoopUDPController:
            def __init__(self, *_a: Any, **_kw: Any) -> None:
                pass
            def start(self) -> None:
                pass
            def stop(self) -> None:
                pass

        c.UDPController = _NoopUDPController  # type: ignore[attr-defined]
        sys.modules["core.client.udp.udp_control"] = c

    class _NoopTrayManager:
        def __init__(self, *_a: Any, **_kw: Any) -> None:
            pass
        def start(self) -> None:
            pass
        def stop(self) -> None:
            pass

    if not (src_dir / "core" / "client" / "manager" / "tray_manager.py").is_file():
        mt = types.ModuleType("core.client.manager.tray_manager")
        mt.TrayManager = _NoopTrayManager  # type: ignore[attr-defined]
        sys.modules["core.client.manager.tray_manager"] = mt

    if not (src_dir / "core" / "server" / "ui" / "tray_manager.py").is_file():
        _ensure_pkg("core.server.ui")
        st = types.ModuleType("core.server.ui.tray_manager")
        st.TrayManager = _NoopTrayManager  # type: ignore[attr-defined]
        sys.modules["core.server.ui.tray_manager"] = st

    if not (src_dir / "core" / "server" / "worker" / "gpu_boost.py").is_file():
        gb = types.ModuleType("core.server.worker.gpu_boost")

        class _NoopGpuBoost:
            def __init__(self, *_a: Any, **_kw: Any) -> None:
                pass
            def check_idle(self) -> None:
                pass
            def handle_command(self, *_a: Any, **_kw: Any) -> None:
                pass

        gb.GpuBoostManager = _NoopGpuBoost  # type: ignore[attr-defined]
        sys.modules["core.server.worker.gpu_boost"] = gb


def _patch_model_paths(weights_dir: str) -> None:
    """Redirect config_server.ModelPaths attributes to an external models/ dir."""
    if not weights_dir:
        return
    wpath = Path(weights_dir).expanduser().resolve()
    if not wpath.is_dir():
        return
    import config_server

    mp = config_server.ModelPaths
    old_root = Path(mp.model_dir)

    def _remap(val: Any) -> Any:
        if isinstance(val, Path):
            try:
                rel = val.relative_to(old_root)
                return wpath / rel
            except ValueError:
                if val.name == "models":
                    return wpath
        return val

    mp.model_dir = wpath
    for attr in dir(mp):
        if attr.startswith("_") or attr == "model_dir":
            continue
        try:
            cur = getattr(mp, attr)
            remapped = _remap(cur)
            if remapped is not cur:
                setattr(mp, attr, remapped)
        except Exception:
            pass

    # Rebuild string paths inside model arg classes that captured ModelPaths at import time
    for cls_name in (
        "ParaformerArgs",
        "SenseVoiceArgs",
        "FunASRNanoArgs",
        "FunASRNanoGGUFArgs",
        "Qwen3ASRArgs",
        "Qwen3ASRGGUFArgs",
        "ForceAlignerArgs",
        "ForceAlignerGGUFArgs",
    ):
        cls = getattr(config_server, cls_name, None)
        if cls is None:
            continue
        for attr in dir(cls):
            if attr.startswith("_"):
                continue
            try:
                cur = getattr(cls, attr)
                if isinstance(cur, str):
                    norm = cur.replace("\\", "/")
                    if norm.startswith("models/"):
                        rel = norm[len("models/"):]
                        setattr(cls, attr, (wpath / rel).as_posix())
                    elif norm == "models":
                        setattr(cls, attr, wpath.as_posix())
            except Exception:
                pass


def _ensure_llama_bin_link(src_dir: Path, weights_dir: str) -> None:
    """Link shared llama.cpp native DLL/dylib dir without copying ~95 MB binaries."""
    if not weights_dir:
        return
    orig_bin = Path(weights_dir).expanduser().resolve().parent / "core" / "server" / "engines" / "llama" / "bin"
    if not orig_bin.is_dir():
        return
    for target in (
        src_dir / "core" / "server" / "engines" / "llama" / "bin",
        src_dir / "core" / "server" / "engines" / "qwen_asr_gguf" / "inference" / "bin",
    ):
        if target.exists():
            # Replace stub directory lacking native ggml/llama libraries (e.g. only .txt readme left behind)
            has_native = any(
                p.suffix.lower() in (".dll", ".dylib", ".so") for p in target.iterdir()
            ) if target.is_dir() else True
            if target.is_dir() and not has_native:
                import shutil
                try:
                    shutil.rmtree(target)
                except OSError:
                    continue
            else:
                continue
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            if sys.platform == "win32":
                import _winapi
                _winapi.CreateJunction(str(orig_bin), str(target))
            else:
                os.symlink(str(orig_bin), str(target))
        except Exception as exc:
            print(f"[unified_stt] Note: could not link llama bin {target}: {exc}", file=sys.stderr, flush=True)


def _attach_shared_runtime_libs(weights_dir: str) -> None:
    """
    If running on matching Python ABI and a sibling `internal/` directory exists
    next to the shared `models/` dir, append it as a read-only site-packages fallback
    so users do not have to reinstall onnxruntime/sherpa-onnx/sounddevice/keyboard.
    """
    if not weights_dir:
        return
    env_libs = os.environ.get("FORGE_STT_RUNTIME_LIBS", "").strip()
    candidate = Path(env_libs) if env_libs else (Path(weights_dir).expanduser().resolve().parent / "internal")
    if not candidate.is_dir():
        return
    # Guard ABI compatibility against bundled pythonXY.dll when present
    expected_dll = f"python{sys.version_info.major}{sys.version_info.minor}.dll"
    py_dlls = list(candidate.glob("python3*.dll"))
    if py_dlls and not any(p.name.lower() == expected_dll.lower() for p in py_dlls):
        print(
            f"[unified_stt] ABI mismatch: running Python {sys.version_info.major}.{sys.version_info.minor}, "
            f"but {candidate} contains {[p.name for p in py_dlls]}. Set FORGE_STT_PYTHON to matching Python.",
            file=sys.stderr,
            flush=True,
        )
        return
    cstr = str(candidate)
    if cstr not in sys.path:
        sys.path.append(cstr)
    # Include pywin32 sub-paths normally registered via pywin32.pth (restores win32gui/win32process/window detection)
    if sys.platform == "win32":
        for sub in ("win32", os.path.join("win32", "lib"), "Pythonwin"):
            sub_dir = candidate / sub
            if sub_dir.is_dir():
                sstr = str(sub_dir)
                if sstr not in sys.path:
                    sys.path.append(sstr)
        sys32_dir = candidate / "pywin32_system32"
        if sys32_dir.is_dir():
            s32 = str(sys32_dir)
            if s32 not in os.environ.get("PATH", ""):
                os.environ["PATH"] = s32 + os.pathsep + os.environ.get("PATH", "")
            if hasattr(os, "add_dll_directory"):
                try:
                    os.add_dll_directory(s32)
                except OSError:
                    pass


def _run_worker_process(
    src_dir: str,
    weights_dir: str,
    queue_in: Queue,
    queue_out: Queue,
    sockets_id: Any,
) -> None:
    """Target function for the crash-isolated local ASR inference subprocess."""
    os.chdir(src_dir)
    if src_dir not in sys.path:
        sys.path.insert(0, src_dir)

    _attach_shared_runtime_libs(weights_dir)
    _ensure_llama_bin_link(Path(src_dir), weights_dir)
    _install_pruned_shims(Path(src_dir))

    # Align stale qwen_asr_gguf/inference/llama.py ctypes struct ABI with engines/llama/llama.py
    llama_shared_py = Path(src_dir) / "core" / "server" / "engines" / "llama" / "llama.py"
    qwen_llama_py = Path(src_dir) / "core" / "server" / "engines" / "qwen_asr_gguf" / "inference" / "llama.py"
    if llama_shared_py.is_file() and qwen_llama_py.is_file():
        try:
            shared_txt = llama_shared_py.read_text(encoding="utf-8", errors="ignore")
            qwen_txt = qwen_llama_py.read_text(encoding="utf-8", errors="ignore")
            if "ctx_type" in shared_txt and "ctx_type" not in qwen_txt:
                import importlib
                shared_llama = importlib.import_module("core.server.engines.llama.llama")
                sys.modules["core.server.engines.qwen_asr_gguf.inference.llama"] = shared_llama
        except Exception as exc:
            print(f"[unified_stt] Note: could not alias shared llama binding: {exc}", file=sys.stderr, flush=True)
    import config_server

    config_server.ServerConfig.enable_tray = False
    config_server.ServerConfig.gpu_boost_enabled = False
    _patch_model_paths(weights_dir)

    # Also ensure hot-server.txt resolves inside the forked src directory
    hot_server = Path(src_dir) / "hot-server.txt"
    if hot_server.exists():
        config_server.ServerConfig.hotwords_path = hot_server

    from core.server.worker.worker import RecognizerWorker

    worker = RecognizerWorker(queue_in, queue_out, sockets_id, stdin_fn=None)
    worker.run()


class _LocalSentinel:
    """Lightweight sentinel so ClientState.is_connected evaluates True."""
    closed = False


class _LocalAudioCache:
    """In-memory audio segment buffer (mirrors upstream segment/overlap semantics)."""

    def __init__(self, bytes_per_sec: int) -> None:
        self.chunks = b""
        self.offset = 0.0
        self.byte_count = 0
        self._bps = max(1, bytes_per_sec)

    @property
    def duration(self) -> float:
        return len(self.chunks) / self._bps

    @property
    def total_duration(self) -> float:
        return self.byte_count / self._bps

    def reset(self) -> None:
        self.chunks = b""
        self.offset = 0.0
        self.byte_count = 0


class LocalQueueBridge:
    """
    Drop-in replacement for WebSocketManager using multiprocessing.Queue directly.
    Exposes identical async interface: connect(), send(), receive(), close(), close_sync().
    """

    def __init__(self, app: Any, queue_in: Queue, queue_out: Queue, worker_proc: Process) -> None:
        self.app = app
        self.queue_in = queue_in
        self.queue_out = queue_out
        self.worker_proc = worker_proc
        self._sentinel = _LocalSentinel()
        self._closed = False

        from core.constants import AudioFormat
        from core.protocol import RecognitionMessage
        from core.server.schema import Task

        self._AudioFormat = AudioFormat
        self._RecognitionMessage = RecognitionMessage
        self._Task = Task
        self._cache = _LocalAudioCache(int(AudioFormat.seconds_to_bytes(1.0)))

    @property
    def state(self) -> Any:
        return self.app.state

    @property
    def is_connected(self) -> bool:
        return (not self._closed) and self.worker_proc.is_alive() and (self.state.websocket is not None)

    async def connect(self) -> bool:
        if self._closed or not self.worker_proc.is_alive():
            self.state.websocket = None
            return False
        self._sentinel.closed = False
        self.state.websocket = self._sentinel
        return True

    async def send(self, message: Any) -> bool:
        if not self.is_connected:
            return False
        raw = base64.b64decode(message.data) if message.data else b""
        self._cache.chunks += raw
        self._cache.byte_count += len(raw)

        seg_threshold = message.seg_duration + message.seg_overlap * 2
        if not message.is_final:
            segment_bytes = self._AudioFormat.seconds_to_bytes(message.seg_duration + message.seg_overlap)
            stride_bytes = self._AudioFormat.seconds_to_bytes(message.seg_duration)
            while self._cache.duration >= seg_threshold:
                seg_data = self._cache.chunks[:segment_bytes]
                self._cache.chunks = self._cache.chunks[stride_bytes:]
                self.queue_in.put(
                    self._Task(
                        type=message.source,
                        data=seg_data,
                        offset=self._cache.offset,
                        task_id=message.task_id,
                        socket_id=LOCAL_SOCKET_ID,
                        overlap=message.seg_overlap,
                        is_final=False,
                        time_start=message.time_start,
                        time_submit=time.time(),
                        context=message.context,
                        language=message.language,
                    )
                )
                self._cache.offset += message.seg_duration
        else:
            self.queue_in.put(
                self._Task(
                    type=message.source,
                    data=self._cache.chunks,
                    offset=self._cache.offset,
                    task_id=message.task_id,
                    socket_id=LOCAL_SOCKET_ID,
                    overlap=message.seg_overlap,
                    is_final=True,
                    time_start=message.time_start,
                    time_submit=time.time(),
                    context=message.context,
                    language=message.language,
                )
            )
            self._cache.reset()
        return True

    async def receive(self) -> Optional[Any]:
        while not self._closed:
            if not self.worker_proc.is_alive():
                self.state.websocket = None
                return None
            try:
                result = await asyncio.to_thread(self.queue_out.get, True, 0.25)
            except queue.Empty:
                continue
            except Exception:
                return None
            if result is None:
                return None
            if result is True:
                continue
            return self._RecognitionMessage(
                task_id=result.task_id,
                is_final=result.is_final,
                duration=result.duration,
                time_start=result.time_start,
                time_submit=result.time_submit,
                time_complete=result.time_complete,
                text=result.text,
                text_accu=result.text_accu,
                tokens=result.tokens,
                timestamps=result.timestamps,
            )
        return None

    async def close(self) -> None:
        self._closed = True
        self._sentinel.closed = True
        self.state.websocket = None

    def close_sync(self) -> None:
        self._closed = True
        self._sentinel.closed = True
        self.state.websocket = None


def _resolve_weights_dir(src_dir: Path, cli_weights: str) -> str:
    if cli_weights:
        return str(Path(cli_weights).expanduser())
    env_w = os.environ.get("FORGE_STT_WEIGHTS_DIR", "").strip()
    if env_w:
        return env_w
    meta_file = src_dir / ".forge-fork.json"
    if meta_file.exists():
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            if meta.get("weights_dir"):
                return str(meta["weights_dir"])
        except Exception:
            pass
    local_models = src_dir / "models"
    if local_models.is_dir():
        return str(local_models)
    return ""


def _wait_worker_ready(proc: Process, queue_out: Queue, timeout_s: float = 180.0) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if not proc.is_alive():
            print(f"[unified_stt] ASR worker exited early (code={proc.exitcode})", file=sys.stderr, flush=True)
            return False
        try:
            msg = queue_out.get(timeout=0.2)
            if msg is True:
                return True
        except queue.Empty:
            continue
    print("[unified_stt] Timed out waiting for ASR model to load.", file=sys.stderr, flush=True)
    return False


def main() -> int:
    freeze_support()

    parser = argparse.ArgumentParser(description="FORGE Unified Single-End STT Engine (Win/macOS)")
    parser.add_argument("--src", default="", help="Path to forked CapsWriter-Offline source dir")
    parser.add_argument("--weights-dir", default="", help="Shared models/ directory (avoids duplicating 2 GB weights)")
    args = parser.parse_args()

    if sys.platform not in ("win32", "darwin"):
        print(f"[unified_stt] Warning: platform '{sys.platform}' is outside the Windows/macOS primary target.", file=sys.stderr)

    default_src = Path(__file__).resolve().parent / "src"
    src_dir = Path(args.src).expanduser().resolve() if args.src else default_src.resolve()
    if not src_dir.is_dir() or not (src_dir / "core").is_dir():
        print(f"[unified_stt] Forked engine source not found at: {src_dir}", file=sys.stderr)
        print("[unified_stt] Run scripts/fork-capswriter.ps1 (Windows) or scripts/fork-capswriter.sh (macOS) first.", file=sys.stderr)
        return 2

    weights_dir = _resolve_weights_dir(src_dir, args.weights_dir)
    print(f"[unified_stt] Mode: two-in-one local queue (no WebSocket/UDP/LAN)", flush=True)
    print(f"[unified_stt] Source : {src_dir}", flush=True)
    print(f"[unified_stt] Weights: {weights_dir or '<default models/>'}", flush=True)

    os.chdir(str(src_dir))
    if str(src_dir) not in sys.path:
        sys.path.insert(0, str(src_dir))

    # Install zero-overhead shims for pruned UDP / duplicate tray / GPU boost modules
    _attach_shared_runtime_libs(weights_dir)
    _install_pruned_shims(src_dir)

    # Strip unnecessary dual-end / network / tray subsystems for single-machine desktop use
    import config_client
    import config_server

    config_client.ClientConfig.enable_tray = False
    config_client.ClientConfig.udp_broadcast = False
    config_client.ClientConfig.udp_control = False
    config_server.ServerConfig.enable_tray = False
    config_server.ServerConfig.gpu_boost_enabled = False
    _patch_model_paths(weights_dir)

    manager = Manager()
    sockets_id = manager.list([LOCAL_SOCKET_ID])
    queue_in: Queue = Queue()
    queue_out: Queue = Queue()

    worker_proc = Process(
        target=_run_worker_process,
        args=(str(src_dir), weights_dir, queue_in, queue_out, sockets_id),
        daemon=True,
        name="forge-stt-asr-worker",
    )
    worker_proc.start()
    print(f"[unified_stt] ASR worker spawned (PID {worker_proc.pid}); loading model...", flush=True)

    def _stop_worker() -> None:
        if worker_proc.is_alive():
            try:
                queue_in.put_nowait(None)
            except Exception:
                pass
            worker_proc.join(timeout=2.5)
            if worker_proc.is_alive():
                worker_proc.terminate()
                worker_proc.join(timeout=1.5)

    if not _wait_worker_ready(worker_proc, queue_out):
        _stop_worker()
        return 1

    print("[unified_stt] ASR model ready. Starting local client loop...", flush=True)

    from core.client.app import CapsWriterClient

    client = CapsWriterClient()
    client.ws = LocalQueueBridge(client, queue_in, queue_out, worker_proc)

    def _handle_signal(_sig: int, _frame: Any) -> None:
        print("[unified_stt] Shutdown signal received.", flush=True)
        try:
            client.stop()
        except Exception:
            pass
        _stop_worker()

    signal.signal(signal.SIGINT, _handle_signal)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_signal)

    # Clear CLI args so CapsWriterClient.start() enters MicRunner (not FileRunner on --src/--weights-dir)
    sys.argv = [sys.argv[0]]
    try:
        client.start()
    finally:
        _stop_worker()
        try:
            manager.shutdown()
        except Exception:
            pass

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
