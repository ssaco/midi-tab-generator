"""API integration tests using FastAPI TestClient."""
from __future__ import annotations

import io
import time
from pathlib import Path

import mido
from fastapi.testclient import TestClient

from backend.app.main import app

SAMPLES_DIR = Path(__file__).resolve().parents[1] / "samples"
client = TestClient(app)


def test_frontend_and_options_endpoints():
    r = client.get("/")
    assert r.status_code == 200
    assert "MIDI → TAB 악보 변환기" in r.text

    opts = client.get("/api/options").json()
    inst_keys = [i["key"] for i in opts["instruments"]]
    assert inst_keys == ["bass4", "guitar6"]
    assert "prefer_34_strings" in opts["fingering_presets"]


def test_rejects_invalid_and_drum_only_uploads():
    r = client.post("/api/uploads", files={"file": ("bad.txt", b"hello", "text/plain")})
    assert r.status_code == 400

    # Drum-only MIDI (channel 9)
    mid = mido.MidiFile(ticks_per_beat=480)
    tr = mido.MidiTrack()
    mid.tracks.append(tr)
    tr.append(mido.Message("note_on", channel=9, note=36, velocity=100, time=0))
    tr.append(mido.Message("note_off", channel=9, note=36, velocity=0, time=480))
    buf = io.BytesIO()
    mid.save(file=buf)

    r2 = client.post("/api/uploads", files={"file": ("drums.mid", buf.getvalue(), "audio/midi")})
    assert r2.status_code == 400
    assert "드럼" in r2.json()["detail"]


def test_full_job_flow_for_bass_and_guitar():
    # 1) Load band sample via /api/samples/demo_band
    up = client.post("/api/samples/demo_band")
    assert up.status_code == 200
    info = up.json()
    assert len(info["tracks"]) == 2  # Guitar + Bass (Drums excluded)

    bass_track = next(t for t in info["tracks"] if t["suggested_instrument"] == "bass4")

    # 2) Submit Bass 4-string job with Korean title
    job_res = client.post(
        "/api/jobs",
        json={
            "file_id": info["file_id"],
            "part_id": bass_track["id"],
            "instrument": "bass4",
            "tuning": "E_STANDARD",
            "quantize": "1/16",
            "fingering_preset": "balanced",
            "title": "베이스 테스트 악보",
        },
    )
    assert job_res.status_code == 202
    job_id = job_res.json()["id"]

    # 3) Poll until completion
    deadline = time.time() + 30
    status_data = None
    while time.time() < deadline:
        status_data = client.get(f"/api/jobs/{job_id}").json()
        if status_data["status"] in ("done", "failed"):
            break
        time.sleep(0.2)

    assert status_data is not None
    assert status_data["status"] == "done", status_data.get("error")

    # 4) Fetch inline PDF, attachment PDF, and LilyPond source
    pdf_inline = client.get(f"/api/jobs/{job_id}/pdf")
    assert pdf_inline.status_code == 200
    assert pdf_inline.headers["content-type"] == "application/pdf"
    assert pdf_inline.content.startswith(b"%PDF-")
    assert "inline" in pdf_inline.headers["content-disposition"]

    pdf_dl = client.get(f"/api/jobs/{job_id}/pdf?download=true")
    assert pdf_dl.status_code == 200
    assert "attachment" in pdf_dl.headers["content-disposition"]

    ly = client.get(f"/api/jobs/{job_id}/ly")
    assert ly.status_code == 200
    assert 'clef "bass_8"' in ly.text


def test_drop_d_sample_and_job_flow():
    opts = client.get("/api/options").json()
    for inst in opts["instruments"]:
        tuning_keys = [t["key"] for t in inst["tunings"]]
        assert tuning_keys == ["E_STANDARD", "EB_STANDARD", "DROP_D"]

    up = client.post("/api/samples/demo_drop_d")
    assert up.status_code == 200
    info = up.json()
    gtr_track = next(t for t in info["tracks"] if t["suggested_instrument"] == "guitar6")
    bass_track = next(t for t in info["tracks"] if t["suggested_instrument"] == "bass4")
    assert gtr_track["suggested_tuning"] == "DROP_D"
    assert bass_track["suggested_tuning"] == "DROP_D"

    job_res = client.post(
        "/api/jobs",
        json={
            "file_id": info["file_id"],
            "part_id": gtr_track["id"],
            "instrument": "guitar6",
            "tuning": "DROP_D",
            "quantize": "1/16",
            "fingering_preset": "balanced",
            "title": "Drop D 리프",
        },
    )
    assert job_res.status_code == 202
    job_id = job_res.json()["id"]

    deadline = time.time() + 30
    status_data = None
    while time.time() < deadline:
        status_data = client.get(f"/api/jobs/{job_id}").json()
        if status_data["status"] in ("done", "failed"):
            break
        time.sleep(0.2)

    assert status_data is not None
    assert status_data["status"] == "done", status_data.get("error")
    pdf_dl = client.get(f"/api/jobs/{job_id}/pdf?download=true")
    assert pdf_dl.status_code == 200
    assert "drop_d.pdf" in pdf_dl.headers["content-disposition"]


def test_prefer_34_strings_preset_job_flow():
    up = client.post("/api/samples/demo_bass")
    assert up.status_code == 200
    info = up.json()
    bass_track = info["tracks"][0]

    job_res = client.post(
        "/api/jobs",
        json={
            "file_id": info["file_id"],
            "part_id": bass_track["id"],
            "instrument": "bass4",
            "tuning": "E_STANDARD",
            "quantize": "1/16",
            "fingering_preset": "prefer_34_strings",
            "title": "3·4번줄 하이프렛 테스트",
        },
    )
    assert job_res.status_code == 202
    job_id = job_res.json()["id"]

    deadline = time.time() + 30
    status_data = None
    while time.time() < deadline:
        status_data = client.get(f"/api/jobs/{job_id}").json()
        if status_data["status"] in ("done", "failed"):
            break
        time.sleep(0.2)

    assert status_data is not None
    assert status_data["status"] == "done", status_data.get("error")
    ly = client.get(f"/api/jobs/{job_id}/ly")
    assert ly.status_code == 200
    # Verify 1st string (\1) is avoided on demo_bass with prefer_34_strings
    assert "\\1" not in ly.text


def test_eb_standard_tuning_job_flow():
    up = client.post("/api/samples/demo_bass")
    assert up.status_code == 200
    info = up.json()
    bass_track = info["tracks"][0]

    job_res = client.post(
        "/api/jobs",
        json={
            "file_id": info["file_id"],
            "part_id": bass_track["id"],
            "instrument": "bass4",
            "tuning": "EB_STANDARD",
            "quantize": "1/16",
            "fingering_preset": "balanced",
            "title": "Eb 튜닝 테스트",
        },
    )
    assert job_res.status_code == 202
    job_id = job_res.json()["id"]

    deadline = time.time() + 30
    status_data = None
    while time.time() < deadline:
        status_data = client.get(f"/api/jobs/{job_id}").json()
        if status_data["status"] in ("done", "failed"):
            break
        time.sleep(0.2)

    assert status_data is not None
    assert status_data["status"] == "done", status_data.get("error")
    pdf_dl = client.get(f"/api/jobs/{job_id}/pdf?download=true")
    assert pdf_dl.status_code == 200
    assert "eb_standard.pdf" in pdf_dl.headers["content-disposition"]
    ly = client.get(f"/api/jobs/{job_id}/ly")
    assert ly.status_code == 200
    assert "stringTuning <ees,, aes,, des, ges,>" in ly.text
