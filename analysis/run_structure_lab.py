#!/usr/bin/env python3
"""Local-only HTTP bridge to the optional All-In-One music structure analyzer."""
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs
import argparse, atexit, inspect, json, math, os, re, select, shutil, struct, subprocess, sys, tempfile, threading, time, traceback, wave, webbrowser

ROOT = Path(__file__).resolve().parent
PAGE = Path(os.environ.get("MASCOT_PAGE", ROOT / "desktop-beat-mascot-prototype.html"))
if "MASCOT_PAGE" not in os.environ and not PAGE.exists():
    PAGE = ROOT.parent.parent / "outputs" / "desktop-beat-mascot-prototype.html"
MODEL_LOCK = threading.Lock()
MAX_BYTES = 150 * 1024 * 1024
AUDIO_FORMATS = {"wav","wave","mp3","m4a","aac","flac","ogg","opus","aiff","aif"}

VOCAL_RATE = 22050
VOCAL_WORKER = Path(os.environ.get("MASCOT_VOCAL_WORKER", ROOT / ".vocal-stream"))
if "MASCOT_VOCAL_WORKER" not in os.environ and not VOCAL_WORKER.is_file():
    VOCAL_WORKER = ROOT.parent.parent / "outputs" / ".vocal-stream"
VOCAL_LOCK = threading.Lock()
VOCAL_SESSION = None

class NativeVocalStream:
    """One warm, isolated Sound Analysis stream. No audio files are written."""
    def __init__(self, stream_id, start):
        self.stream_id = stream_id
        self.base = start
        self.expected = start
        self.touched = time.monotonic()
        self.result = None
        self.ready = None
        self.error = None
        self.condition = threading.Condition()
        self.process = subprocess.Popen([str(VOCAL_WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
        os.set_blocking(self.process.stdin.fileno(), False)
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        try:
            for line in self.process.stdout:
                try:
                    data = json.loads(line)
                except (ValueError, UnicodeError):
                    continue
                with self.condition:
                    if data.get("kind") == "ready":
                        self.ready = data
                    elif data.get("kind") == "result":
                        end = data.get("end"); score = data.get("score")
                        if isinstance(end, (int, float)) and math.isfinite(end) and isinstance(score, (int, float)) and math.isfinite(score):
                            offset = self.base / VOCAL_RATE
                            self.result = {"end": end + offset, "start": data.get("start", end) + offset,
                                           "score": min(1, max(0, score)), "label": data.get("label", "")}
                    elif data.get("kind") == "error":
                        self.error = str(data.get("error", "Sound Analysis failed"))
                    self.condition.notify_all()
        except (OSError, ValueError):
            pass
        finally:
            with self.condition:
                if not self.error:
                    self.error = "Sound Analysis process stopped"
                self.condition.notify_all()

    def push(self, start, pcm):
        if self.error or self.process.poll() is not None:
            raise RuntimeError(self.error or "Sound Analysis process stopped")
        if start != self.expected:
            raise ValueError("discontinuous vocal audio")
        packet = struct.pack("<I", len(pcm) // 2) + pcm
        fd = self.process.stdin.fileno()
        deadline = time.monotonic() + 1.0
        sent = 0
        while sent < len(packet):
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([], [fd], [], remaining)[1]:
                raise RuntimeError("Sound Analysis audio queue is busy")
            try:
                sent += os.write(fd, packet[sent:])
            except BlockingIOError:
                continue
        self.expected = start + len(pcm) // 2
        self.touched = time.monotonic()
        # The native observer is asynchronous. Briefly allow a just-completed
        # result to arrive, but never block the music/structure pipeline.
        with self.condition:
            previous = self.result
            if not self.error:
                self.condition.wait_for(lambda: self.result is not previous or self.error, timeout=.10)
            if self.error:
                raise RuntimeError(self.error)
            return {"available": True, "window_seconds": (self.ready or {}).get("window"),
                    "result": self.result}

    def close(self):
        try:self.process.terminate()
        except OSError:pass
        try:self.process.wait(timeout=.5)
        except subprocess.TimeoutExpired:
            self.process.kill();self.process.wait(timeout=.5)
        for handle in (self.process.stdin, self.process.stdout):
            try:handle.close()
            except OSError:pass

def close_vocal_session():
    global VOCAL_SESSION
    if VOCAL_SESSION is not None:
        VOCAL_SESSION.close();VOCAL_SESSION = None

atexit.register(close_vocal_session)

def prune_vocal_session():
    while True:
        time.sleep(5)
        if VOCAL_LOCK.acquire(blocking=False):
            try:
                if VOCAL_SESSION is not None and time.monotonic()-VOCAL_SESSION.touched>15:
                    close_vocal_session()
            finally:VOCAL_LOCK.release()

def find_backend():
    # Prefer Apple Silicon-native MLX. The two ports use different CLIs.
    for name, backend in (("allin1-mlx", "mlx"), ("allin1", "upstream")):
        path = Path(sys.executable).parent / name
        executable = str(path) if path.is_file() else shutil.which(name)
        if executable:
            return executable, backend
    return None, None

def allin1_binary():
    return find_backend()[0]

def adapt_single_fold_call(model_class):
    """Compatibility for all-in-one-mlx 1.0.14's single-model call signature.

    Its inference helpers pass return_embeddings to both ensemble and single
    models, but the latter accepts only inputs/output_attentions. Adapt only
    when that keyword is absent. No package files or weights are modified.
    """
    original = model_class.__call__
    parameters = inspect.signature(original).parameters
    if "return_embeddings" in parameters or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in parameters.values()):
        return False
    def compatible_call(self, *args, return_embeddings=True, **kwargs):
        result = original(self, *args, **kwargs)
        if not return_embeddings:
            result.embeddings = None
        return result
    model_class.__call__ = compatible_call
    return True

def vocal_activity_from_stems(stems, sample_rate, hop_seconds=0.25):
    """Estimate vocal activity, not lyrics or a singing/speech classifier.

    Compute RMS on each separated stem; retain only coarse on/off states.
    Use an absolute floor relative to mix loudness and hysteresis on the
    vocal/accompaniment ratio to reject leakage and short breaths.
    """
    import numpy as np
    if not 0 < sample_rate <= 192000 or not 0.1 <= hop_seconds <= 1:
        raise ValueError("invalid vocal activity sampling rate")
    names = ("vocals", "bass", "drums", "other")
    arrays = []
    for name in names:
        a = np.asarray(stems[name], dtype=np.float32)
        if a.ndim == 1:
            a = a[None, :]
        elif a.ndim == 2 and a.shape[0] not in (1, 2) and a.shape[1] in (1, 2):
            a = a.T
        if a.ndim != 2 or a.shape[0] not in (1, 2):
            raise ValueError(f"invalid separated audio shape: {a.shape}")
        arrays.append(a)
    hop = max(1, round(sample_rate * hop_seconds))
    count = min(a.shape[1] for a in arrays) // hop
    if count < 1:
        return {"source": "demucs", "hop_seconds": hop / sample_rate, "frames": []}
    powers = []
    for a in arrays:
        frames = a[:, :count * hop].reshape(a.shape[0], count, hop)
        # Average power across channels instead of mixing to mono, so
        # opposite-phase stereo material does not look silent.
        power = np.mean(np.square(frames), axis=(0, 2), dtype=np.float64)
        powers.append(np.nan_to_num(power, nan=0.0, posinf=0.0, neginf=0.0))
    voice = np.sqrt(powers[0]); accompaniment = np.sqrt(sum(powers[1:]))
    mix = np.sqrt(sum(powers)); floor = max(0.0005, float(np.percentile(mix, 95)) * 0.015)
    high = np.maximum(floor, accompaniment * 0.18)
    low = np.maximum(floor * 0.6, accompaniment * 0.10)
    dt = hop / sample_rate
    on_frames, off_frames = max(1, int(np.ceil(0.5 / dt))), max(1, int(np.ceil(1.25 / dt)))
    state = None; on_count = off_count = 0; result = []
    for v, on, off in zip(voice, high, low):
        if v >= on:
            on_count += 1; off_count = 0
        elif v <= off:
            off_count += 1; on_count = 0
        else:
            on_count = off_count = 0
        if on_count >= on_frames:
            state = 1
        elif off_count >= off_frames:
            state = 0
        result.append(state)
    return {"source": "demucs", "hop_seconds": dt, "frames": result}

def attach_vocal_tap(analyze_module, trace_path):
    """Tap the existing in-memory stems before spectrogram computation.

    The child owns the temporary sidecar; no original audio or stems leave
    the process for this feature. A tap failure must not break structure inference.
    """
    original = analyze_module.spectrogram_from_stems
    def tapped(stems, sample_rate, *args, **kwargs):
        try:
            trace = vocal_activity_from_stems(stems, sample_rate)
            trace_path.write_text(json.dumps(trace, ensure_ascii=False), encoding="utf-8")
            print(f"[vocals] {len(trace['frames'])} activity frames", flush=True)
        except Exception as exc:
            print(f"[vocals] activity unavailable: {exc}", file=sys.stderr, flush=True)
        return original(stems, sample_rate, *args, **kwargs)
    analyze_module.spectrogram_from_stems = tapped

def read_vocal_trace(path):
    try:
        trace = json.loads(path.read_text(encoding="utf-8"))
        frames = trace.get("frames")
        hop = trace.get("hop_seconds")
        if trace.get("source") == "demucs" and isinstance(hop, (float, int)) and 0.1 <= hop <= 1 and isinstance(frames, list) and frames and all(v is None or type(v) is int and v in (0, 1) for v in frames):
            return trace
    except (OSError, ValueError, AttributeError, TypeError):
        pass
    return None

def mlx_cli():
    # Applied inside the isolated child process only. The ordinary server
    # never imports MLX or initializes Metal itself.
    from allin1_mlx.models.allinone_mlx import AllInOneMLX
    if adapt_single_fold_call(AllInOneMLX):
        print("[compat] single-fold return_embeddings adapter enabled", flush=True)
    trace_path = os.environ.get("MASCOT_VOCAL_TRACE_PATH")
    if trace_path:
        import importlib
        attach_vocal_tap(importlib.import_module("allin1_mlx.analyze"), Path(trace_path))
    from allin1_mlx.cli import main as cli_main
    sys.argv = ["allin1-mlx", *sys.argv[2:]]
    return cli_main()

def make_command(executable, backend, data_path, output, live=False):
    if backend == "mlx":
        # Use conservative batch/ensemble settings on a 24GB M-series Mac.
        command = [sys.executable, str(Path(__file__).resolve()), "--mlx-cli", str(data_path), "--out-dir", str(output), "--mlx-batch-size", "1", "--no-ensemble-parallel", "--mlx-in-memory"]
        if live:
            # A single trained fold rather than the eight-model ensemble.
            command += ["--model", "harmonix-fold0", "--no-multiprocess"]
        return command
    return [executable, str(data_path), "--out-dir", str(output), "--device", "cpu"]

def run_model(data_path, directory, live=False):
    executable, backend = find_backend()
    if not executable:
        raise RuntimeError("allin1-mlx が未インストールです。setup_and_launch.command を実行してください。")
    if live and backend != "mlx":
        raise RuntimeError("逐次推論はMLX版が必要です")
    output = directory / "struct"
    output.mkdir()
    env = os.environ.copy()
    trace_path = directory / "vocal-activity.json"
    if backend == "mlx":
        env["MASCOT_VOCAL_TRACE_PATH"] = str(trace_path)
    # Some Python builds cannot locate their trusted certificates. Keep TLS
    # verification enabled and use the standard certifi bundle when available.
    try:
        import certifi
        env.setdefault("SSL_CERT_FILE", certifi.where())
    except ImportError:
        pass
    began = time.monotonic()
    print(f"[model] {'rolling single fold' if live else 'full track'} · {backend}", flush=True)
    try:
        process = subprocess.run(make_command(executable, backend, data_path, output, live),
                                 cwd=directory, env=env, capture_output=True, text=True, timeout=240 if live else 900)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("MLXの解析がタイムアウトしました。初回の重み取得やGPUの状態を確認してください。") from exc
    vocal_trace = read_vocal_trace(trace_path)
    if process.returncode:
        details = ((process.stdout or "") + "\n" + (process.stderr or "")).strip()
        print(f"[model] exit {process.returncode}\n{details}", file=sys.stderr, flush=True)
        if vocal_trace:
            # Demucs succeeded but structural inference failed. Return the
            # usable activity evidence without pretending to know the section.
            return {"segments": [], "vocal_activity": vocal_trace, "backend": backend,
                    "runtime_seconds": time.monotonic() - began,
                    "structure_error": details[-4000:] or f"モデルの終了コード: {process.returncode}"}
        raise RuntimeError(details[-4000:] or f"モデルの終了コード: {process.returncode}")
    files = sorted(output.glob("*.json"))
    if len(files) != 1:
        raise RuntimeError("All-In-One が有効な構造JSONを生成しませんでした")
    result = json.loads(files[0].read_text(encoding="utf-8"))
    if not isinstance(result.get("segments"), list):
        raise RuntimeError("All-In-Oneの出力にsegmentsがありません")
    result.pop("path", None)
    result["backend"] = backend
    if vocal_trace:
        result["vocal_activity"] = vocal_trace
    result["runtime_seconds"] = time.monotonic() - began
    print(f"[model] done in {result['runtime_seconds']:.2f}s", flush=True)
    return result

class Handler(BaseHTTPRequestHandler):
    def _respond(self,status,payload,ctype):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length",str(len(payload)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.end_headers()
        self.wfile.write(payload)
    def send_json(self,status,data):
        self._respond(status,json.dumps(data,ensure_ascii=False).encode(),"application/json; charset=utf-8")
    def valid_host(self):
        return self.headers.get("Host","") in {f"127.0.0.1:{self.server.server_port}",f"localhost:{self.server.server_port}"}
    def do_GET(self):
        if not self.valid_host():
            return self.send_json(403,{"error":"Local host only"})
        path=urlsplit(self.path).path
        if path=="/api/status":
            executable, backend = find_backend()
            return self.send_json(200,{"available":bool(executable),"analyzer":backend or "unavailable","device":"mlx" if backend=="mlx" else "cpu","live":backend=="mlx","native_vocal":VOCAL_WORKER.is_file()})
        if path in {"/","/desktop-beat-mascot-prototype.html"} and PAGE.exists():
            return self._respond(200,PAGE.read_bytes(),"text/html; charset=utf-8")
        return self.send_json(404,{"error":"Not found"})
    def do_POST(self):
        if not self.valid_host():
            return self.send_json(403,{"error":"Local host only"})
        origin=self.headers.get("Origin","")
        if origin not in {f"http://127.0.0.1:{self.server.server_port}",f"http://localhost:{self.server.server_port}"}:
            return self.send_json(403,{"error":"Same-origin audio input only"})
        parsed=urlsplit(self.path)
        if parsed.path=="/api/vocal-stream":
            return self.do_vocal_post(parsed)
        if parsed.path!="/api/analyze":
            return self.send_json(404,{"error":"Not found"})
        query=parse_qs(parsed.query)
        fmt=query.get("format",["wav"])[0].lower()
        live=query.get("mode",["offline"])[0]=="live"
        if live and (fmt!="wav" or find_backend()[1]!="mlx"):
            return self.send_json(400,{"error":"逐次推論にはMLX版とPCM WAVが必要です"})
        if fmt not in AUDIO_FORMATS:
            return self.send_json(400,{"error":"未対応の音源形式です"})
        if not allin1_binary():
            return self.send_json(503,{"error":"allin1 is not installed"})
        try:
            n=int(self.headers.get("Content-Length",""))
            if not 0<n<=(2*1024*1024 if live else MAX_BYTES):
                raise ValueError()
        except ValueError:
            return self.send_json(413,{"error":"音源は150 MB以下にしてください"})
        if not MODEL_LOCK.acquire(blocking=False):
            return self.send_json(409,{"error":"別の解析が実行中です"})
        try:
            with tempfile.TemporaryDirectory(prefix="mascot-structure-") as tmp:
                directory=Path(tmp)
                track=directory / ("track."+fmt)
                remain=n
                with track.open("wb") as f:
                    while remain:
                        chunk=self.rfile.read(min(1024*1024,remain))
                        if not chunk: raise RuntimeError("音源の受信が途中で終了しました")
                        f.write(chunk);remain-=len(chunk)
                if live:
                    try:
                        with wave.open(str(track), "rb") as wav:
                            duration = wav.getnframes() / wav.getframerate()
                            if not 20 <= duration <= 30 or wav.getsampwidth()!=2 or wav.getnchannels()!=1:
                                raise ValueError("20〜30秒のモノラルPCM16 WAVが必要です")
                    except (ValueError, wave.Error, EOFError) as e:
                        return self.send_json(400,{"error":str(e) or "WAV形式が不正です"})
                result=run_model(track,directory,live)
                self.send_json(200,result)
        except (BrokenPipeError, ConnectionResetError):
            print("[model] client disconnected", flush=True)
        except Exception as e:
            traceback.print_exc()
            try:self.send_json(500,{"error":str(e)})
            except (BrokenPipeError,ConnectionResetError):pass
        finally:
            MODEL_LOCK.release()
    def do_vocal_post(self, parsed):
        global VOCAL_SESSION
        if not VOCAL_WORKER.is_file():
            return self.send_json(503,{"error":"Sound Analysis helper is not built. Restart setup_and_launch.command."})
        query=parse_qs(parsed.query)
        try:
            stream_id=query.get("session",[""])[0]
            start=int(query.get("start",["-1"])[0]);n=int(self.headers.get("Content-Length","0"))
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}",stream_id) or not 0<=start<=VOCAL_RATE*86400 or not 0<n<=VOCAL_RATE*2 or n%2:
                raise ValueError()
        except ValueError:
            return self.send_json(400,{"error":"Invalid vocal PCM packet"})
        if not VOCAL_LOCK.acquire(blocking=False):
            return self.send_json(409,{"error":"Native vocal stream busy"})
        try:
            pcm=self.rfile.read(n)
            if len(pcm)!=n:
                return self.send_json(400,{"error":"Truncated vocal PCM packet"})
            if VOCAL_SESSION is None or VOCAL_SESSION.stream_id!=stream_id or VOCAL_SESSION.expected!=start or VOCAL_SESSION.process.poll() is not None:
                close_vocal_session()
                VOCAL_SESSION=NativeVocalStream(stream_id,start)
            result=VOCAL_SESSION.push(start,pcm)
            return self.send_json(200,result)
        except (BrokenPipeError, ConnectionResetError):
            close_vocal_session()
        except Exception as exc:
            close_vocal_session()
            try:return self.send_json(500,{"error":str(exc)})
            except (BrokenPipeError, ConnectionResetError):pass
        finally:VOCAL_LOCK.release()

    def log_message(self,format,*args):
        if not getattr(self,"path", "").startswith("/api/vocal-stream") or (len(args)>1 and str(args[1])!="200"):
            print("Structure lab:",format%args,flush=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--port",type=int,default=8765)
    parser.add_argument("--no-browser",action="store_true")
    args=parser.parse_args()
    if not PAGE.is_file():raise SystemExit("HTMLファイルが見つかりません")
    with ThreadingHTTPServer(("127.0.0.1",args.port),Handler) as server:
        url=f"http://127.0.0.1:{server.server_port}/"
        print(url, "All-In-One backend:", find_backend()[1] or "not installed", "Native vocal:", "available" if VOCAL_WORKER.is_file() else "unavailable", flush=True)
        threading.Thread(target=prune_vocal_session,daemon=True).start()
        if not args.no_browser:webbrowser.open(url)
        try:server.serve_forever()
        except KeyboardInterrupt:pass

if __name__=="__main__":
    if len(sys.argv)>1 and sys.argv[1]=="--mlx-cli":
        sys.exit(mlx_cli())
    main()
