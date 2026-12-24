"""FastAPI application: REST API + static web frontend."""
from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .core.fingering import PRESETS
from .core.instruments import INSTRUMENTS
from .core.midi_parser import parse_midi
from .core.pipeline import ConvertOptions
from .core.quantizer import GRIDS
from .storage import cleanup_old_files, jobs, load_upload, save_upload, valid_id

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
STATIC_DIR = Path(__file__).resolve().parent / "static"
SAMPLES_DIR = Path(__file__).resolve().parents[2] / "samples"
STATIC_DIR.mkdir(parents=True, exist_ok=True)

SAMPLES_META = {
    "demo_bass": {
        "file": "demo_bass.mid",
        "label": "베이스 4현 그루브 샘플",
        "description": "E minor 8마디 베이스 라인 (E Standard)",
    },
    "demo_guitar": {
        "file": "demo_guitar.mid",
        "label": "기타 6현 아르페지오 & 코드 샘플",
        "description": "아르페지오 · 스트럼 코드 · 멜로디 10마디",
    },
    "demo_drop_d": {
        "file": "demo_drop_d.mid",
        "label": "Drop D 리프 & 파워코드 샘플 (기타 + 베이스)",
        "description": "D minor 파워코드 리프 8마디 (Drop D 튜닝 대응)",
    },
    "demo_band": {
        "file": "demo_band.mid",
        "label": "밴드 멀티트랙 샘플 (기타 + 베이스 + 드럼)",
        "description": "원하는 파트를 골라 TAB으로 변환 (드럼 자동 제외)",
    },
}

app = FastAPI(title="MIDI → TAB Generator", version="0.1.0")


class JobRequest(BaseModel):
    file_id: str
    part_id: str
    instrument: Literal["bass4", "guitar6"] = "guitar6"
    tuning: str = "E_STANDARD"
    quantize: Literal["1/8", "1/16", "1/32"] = "1/16"
    fingering_preset: Literal["balanced", "low_position", "minimal_movement", "prefer_34_strings"] = "balanced"
    title: str | None = Field(default=None, max_length=120)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok"}


@app.get("/api/options")
def options() -> dict:
    return {
        "instruments": [
            {
                "key": i.key,
                "name": i.display_name,
                "strings": i.num_strings,
                "tunings": [
                    {"key": t.key, "name": t.display_name, "notes_label": t.notes_label}
                    for t in i.tunings.values()
                ],
                "default_tuning": i.default_tuning,
            }
            for i in INSTRUMENTS.values()
        ],
        "quantize": list(GRIDS),
        "fingering_presets": list(PRESETS),
    }


def _build_upload_response(data: bytes, filename: str) -> dict:
    try:
        info = parse_midi(data)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if not info.parts:
        raise HTTPException(400, "변환할 수 있는 음표 트랙이 없습니다. (드럼 트랙은 제외됩니다)")

    file_id = save_upload(data, filename)
    stem = re.sub(r"\.(mid|midi)$", "", filename, flags=re.I)
    return {
        "file_id": file_id,
        "filename": filename,
        "title": info.title or stem,
        "tempo_bpm": info.tempo_bpm,
        "time_signature": f"{info.time_signature[0]}/{info.time_signature[1]}",
        "key_signature": info.key_signature,
        "tracks": [p.summary() for p in info.parts],
        "warnings": info.warnings,
    }


@app.get("/api/samples")
def list_samples() -> list[dict]:
    return [
        {"key": k, "label": v["label"], "description": v["description"]}
        for k, v in SAMPLES_META.items()
        if (SAMPLES_DIR / v["file"]).exists()
    ]


@app.post("/api/samples/{sample_key}")
def load_sample(sample_key: str) -> dict:
    cleanup_old_files()
    meta = SAMPLES_META.get(sample_key)
    if meta is None:
        raise HTTPException(404, "샘플을 찾을 수 없습니다.")
    path = SAMPLES_DIR / meta["file"]
    if not path.exists():
        raise HTTPException(404, "샘플 파일이 존재하지 않습니다.")
    return _build_upload_response(path.read_bytes(), meta["file"])


@app.post("/api/uploads")
async def upload(file: UploadFile = File(...)) -> dict:
    cleanup_old_files()
    filename = file.filename or "upload.mid"
    if not filename.lower().endswith((".mid", ".midi")):
        raise HTTPException(400, "MIDI 파일(.mid, .midi)만 업로드할 수 있습니다.")
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "파일이 너무 큽니다. (최대 5MB)")
    return _build_upload_response(data, filename)


@app.post("/api/jobs", status_code=202)
def create_job(req: JobRequest) -> dict:
    try:
        load_upload(req.file_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, "업로드된 파일을 찾을 수 없습니다. 다시 업로드해 주세요.") from exc
    if req.tuning not in INSTRUMENTS[req.instrument].tunings:
        raise HTTPException(400, f"지원하지 않는 튜닝입니다: {req.tuning}")
    opts = ConvertOptions(
        part_id=req.part_id,
        instrument=req.instrument,
        tuning=req.tuning,
        quantize=req.quantize,
        fingering_preset=req.fingering_preset,
        title=req.title,
    )
    return jobs.submit(req.file_id, opts).public()


def _get_job(job_id: str):
    job = jobs.get(job_id) if valid_id(job_id) else None
    if job is None:
        raise HTTPException(404, "작업을 찾을 수 없습니다.")
    return job


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> dict:
    return _get_job(job_id).public()


@app.get("/api/jobs/{job_id}/pdf")
def get_pdf(job_id: str, download: bool = False):
    job = _get_job(job_id)
    pdf = job.dir / "score.pdf"
    if job.status != "done" or not pdf.exists():
        raise HTTPException(409, "PDF가 아직 준비되지 않았습니다.")
    title = (job.options.get("title") or "tab").strip() or "tab"
    safe = re.sub(r"[^\w\-가-힣 ]+", "_", title)[:60]
    tuning_key = job.options.get("tuning", "E_STANDARD")
    tuning_suffix = "" if tuning_key == "E_STANDARD" else f"_{tuning_key.lower()}"
    return FileResponse(
        pdf,
        media_type="application/pdf",
        filename=f"{safe}_{job.options['instrument']}{tuning_suffix}.pdf",
        content_disposition_type="attachment" if download else "inline",
    )


@app.get("/api/jobs/{job_id}/ly", response_class=PlainTextResponse)
def get_lilypond(job_id: str) -> str:
    job = _get_job(job_id)
    ly = job.dir / "score.ly"
    if not ly.exists():
        raise HTTPException(409, "아직 준비되지 않았습니다.")
    return ly.read_text(encoding="utf-8")


app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
