"""File storage and background job management.

MVP implementation: files on local disk, job state in memory, conversions run in
a small thread pool. Can be swapped for S3 + Redis/RQ without touching the API.
"""
from __future__ import annotations

import json
import re
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from pathlib import Path

from .core.lilypond import LilyPondError
from .core.pipeline import ConvertOptions, convert

DATA_DIR = Path(__file__).resolve().parents[2] / "data"
UPLOAD_DIR = DATA_DIR / "uploads"
JOB_DIR = DATA_DIR / "jobs"
RETENTION_SECONDS = 24 * 3600
_ID_RE = re.compile(r"^[0-9a-f]{32}$")

for d in (UPLOAD_DIR, JOB_DIR):
    d.mkdir(parents=True, exist_ok=True)


def valid_id(value: str) -> bool:
    return bool(_ID_RE.match(value))


# ---------------------------------------------------------------- uploads
def save_upload(data: bytes, filename: str) -> str:
    file_id = uuid.uuid4().hex
    (UPLOAD_DIR / f"{file_id}.mid").write_bytes(data)
    (UPLOAD_DIR / f"{file_id}.json").write_text(json.dumps({"filename": filename}), encoding="utf-8")
    return file_id


def load_upload(file_id: str) -> tuple[bytes, dict]:
    if not valid_id(file_id):
        raise FileNotFoundError(file_id)
    path = UPLOAD_DIR / f"{file_id}.mid"
    meta_path = UPLOAD_DIR / f"{file_id}.json"
    if not path.exists():
        raise FileNotFoundError(file_id)
    meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
    return path.read_bytes(), meta


def cleanup_old_files() -> None:
    cutoff = time.time() - RETENTION_SECONDS
    for d in (UPLOAD_DIR, JOB_DIR):
        for p in d.iterdir():
            try:
                if p.stat().st_mtime < cutoff:
                    if p.is_dir():
                        for child in p.iterdir():
                            child.unlink()
                        p.rmdir()
                    else:
                        p.unlink()
            except OSError:
                pass


# ---------------------------------------------------------------- jobs
@dataclass
class Job:
    id: str
    file_id: str
    options: dict
    status: str = "queued"           # queued | processing | done | failed
    error: str | None = None
    warnings: list[str] = field(default_factory=list)
    stats: dict = field(default_factory=dict)
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None

    def public(self) -> dict:
        d = asdict(self)
        d["pdf_url"] = f"/api/jobs/{self.id}/pdf" if self.status == "done" else None
        d["ly_url"] = f"/api/jobs/{self.id}/ly" if self.status == "done" else None
        return d

    @property
    def dir(self) -> Path:
        return JOB_DIR / self.id

    def save_meta(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        (self.dir / "job.json").write_text(json.dumps(asdict(self), ensure_ascii=False), encoding="utf-8")


class JobManager:
    def __init__(self, workers: int = 2) -> None:
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="tabgen")

    def submit(self, file_id: str, opts: ConvertOptions) -> Job:
        job = Job(id=uuid.uuid4().hex, file_id=file_id, options=asdict(opts))
        job.save_meta()
        with self._lock:
            self._jobs[job.id] = job
        self._pool.submit(self._run, job, opts)
        return job

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None:
                return job
        meta_path = JOB_DIR / job_id / "job.json"
        if valid_id(job_id) and meta_path.exists():
            data = json.loads(meta_path.read_text(encoding="utf-8"))
            job = Job(**data)
            with self._lock:
                self._jobs[job_id] = job
            return job
        return None

    def _run(self, job: Job, opts: ConvertOptions) -> None:
        job.status = "processing"
        job.save_meta()
        try:
            midi_bytes, _ = load_upload(job.file_id)
            result = convert(midi_bytes, opts)
            job.dir.mkdir(parents=True, exist_ok=True)
            (job.dir / "score.ly").write_text(result.lilypond_source, encoding="utf-8")
            (job.dir / "score.pdf").write_bytes(result.pdf or b"")
            job.warnings = result.warnings
            job.stats = result.stats
            job.status = "done"
        except (ValueError, FileNotFoundError, LilyPondError) as exc:
            job.status, job.error = "failed", str(exc)
        except Exception as exc:  # unexpected: keep the server alive, log the trace
            traceback.print_exc()
            job.status, job.error = "failed", f"알 수 없는 오류: {exc}"
        finally:
            job.finished_at = time.time()
            job.save_meta()


jobs = JobManager()
