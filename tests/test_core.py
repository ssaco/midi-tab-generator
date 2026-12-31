"""Unit and integration tests for the MIDI -> TAB core pipeline."""
from __future__ import annotations

import io
from fractions import Fraction
from pathlib import Path

import mido
import pytest

from backend.app.core.fingering import assign_fingering
from backend.app.core.instruments import BASS4, GUITAR6, get_instrument
from backend.app.core.midi_parser import RawNote, parse_midi
from backend.app.core.notation import TimeSignature, build_measures
from backend.app.core.pipeline import ConvertOptions, convert
from backend.app.core.quantizer import NoteEvent, quantize
from backend.app.core.range_fitter import fit_range

SAMPLES_DIR = Path(__file__).resolve().parents[1] / "samples"


def _make_midi_bytes(notes: list[tuple[int, int, int, int]]) -> bytes:
    """notes: list of (channel, pitch, start_tick, end_tick)."""
    mid = mido.MidiFile(ticks_per_beat=480)
    track = mido.MidiTrack()
    mid.tracks.append(track)
    events = []
    for ch, pitch, start, end in notes:
        events.append((start, 1, mido.Message("note_on", channel=ch, note=pitch, velocity=90)))
        events.append((end, 0, mido.Message("note_off", channel=ch, note=pitch, velocity=0)))
    events.sort(key=lambda e: (e[0], e[1]))
    last = 0
    for tick, _, msg in events:
        track.append(msg.copy(time=tick - last))
        last = tick
    buf = io.BytesIO()
    mid.save(file=buf)
    return buf.getvalue()


def test_instrument_tunings_and_string_numbers():
    bass = get_instrument("bass4")
    assert bass.get_tuning("E_STANDARD").open_strings == (28, 33, 38, 43)
    assert bass.string_number(0) == 4  # E1 = 4th string
    assert bass.string_number(3) == 1  # G2 = 1st string

    guitar = get_instrument("guitar6")
    assert guitar.get_tuning("E_STANDARD").open_strings == (40, 45, 50, 55, 59, 64)
    assert guitar.string_number(0) == 6  # E2 = 6th string
    assert guitar.string_number(5) == 1  # E4 = 1st string


def test_midi_parser_filters_drums_and_splits_channels():
    raw = _make_midi_bytes([
        (0, 40, 0, 480),       # channel 1 (guitar range)
        (1, 28, 0, 480),       # channel 2 (bass range)
        (9, 36, 0, 480),       # channel 10 (drums -> ignored)
    ])
    info = parse_midi(raw)
    assert len(info.parts) == 2
    summaries = {p.channel: p.summary() for p in info.parts}
    assert summaries[0]["lowest_name"] == "E2"
    assert summaries[1]["lowest_name"] == "E1"
    assert summaries[1]["suggested_instrument"] == "bass4"


def test_quantize_snaps_jitter_and_groups_chords():
    notes = [
        RawNote(pitch=40, start=12, end=470, velocity=90),
        RawNote(pitch=47, start=18, end=465, velocity=90),
        RawNote(pitch=52, start=240, end=250, velocity=50),  # ghost note (< 1/4 grid) -> ignored
        RawNote(pitch=52, start=485, end=955, velocity=90),
    ]
    events = quantize(notes, ticks_per_beat=480, grid_name="1/16")
    assert len(events) == 2
    assert events[0] == NoteEvent(Fraction(0), Fraction(1), [40, 47])
    assert events[1] == NoteEvent(Fraction(1), Fraction(1), [52])


def test_range_fitter_shifts_octaves_and_trims_polyphony():
    # High violin/piano notes placed onto 4-string bass -> shifted down by octaves
    events = [
        NoteEvent(Fraction(0), Fraction(1), [64, 67, 71, 72, 76]),  # 5 notes -> trimmed to 4
    ]
    fitted, warnings = fit_range(events, BASS4, BASS4.get_tuning("E_STANDARD"))
    assert len(fitted) == 1
    assert len(fitted[0].pitches) == 4
    low, high = 28, 43 + BASS4.max_fret
    assert all(low <= p <= high for p in fitted[0].pitches)
    assert len(warnings) >= 2  # octave shift + dropped note


def test_fingering_pitch_integrity_and_distinct_strings():
    tuning = GUITAR6.get_tuning("E_STANDARD")
    # Em chord + scale run
    events = [
        NoteEvent(Fraction(0), Fraction(1), [40, 47, 52, 55, 59, 64]),
        NoteEvent(Fraction(1), Fraction(1, 2), [64]),
        NoteEvent(Fraction(3, 2), Fraction(1, 2), [67]),
        NoteEvent(Fraction(2), Fraction(1), [69]),
    ]
    tab_events, warnings = assign_fingering(events, GUITAR6, tuning, preset="balanced")
    assert not warnings
    assert len(tab_events) == 4
    for te, src in zip(tab_events, events):
        strings = [n.string for n in te.notes]
        assert len(strings) == len(set(strings))  # no two chord notes share a string
        for n in te.notes:
            s_idx = GUITAR6.num_strings - n.string
            assert tuning.open_strings[s_idx] + n.fret == n.pitch
            assert 0 <= n.fret <= GUITAR6.max_fret


@pytest.mark.parametrize("num,den", [(4, 4), (3, 4), (6, 8), (5, 4)])
def test_measure_durations_sum_exactly(num: int, den: int):
    ts = TimeSignature(num, den)
    tuning = BASS4.get_tuning("E_STANDARD")
    events = [
        NoteEvent(Fraction(1, 2), Fraction(7, 4), [28]),
        NoteEvent(Fraction(3), Fraction(5, 2), [33]),
    ]
    tab_events, _ = assign_fingering(events, BASS4, tuning)
    measures = build_measures(tab_events, ts)
    for m in measures:
        if not m.full_rest:
            assert sum(i.duration for i in m.items) == ts.measure_length


@pytest.mark.parametrize(
    "sample_file,part_id,inst",
    [
        ("demo_bass.mid", "1:1", "bass4"),
        ("demo_guitar.mid", "1:0", "guitar6"),
    ],
)
def test_end_to_end_pdf_generation(sample_file: str, part_id: str, inst: str):
    data = (SAMPLES_DIR / sample_file).read_bytes()
    res = convert(data, ConvertOptions(part_id=part_id, instrument=inst, title="테스트 곡"))
    assert res.pdf is not None
    assert res.pdf.startswith(b"%PDF-")
    assert "\\new TabStaff" in res.lilypond_source
    assert "\\new Staff" in res.lilypond_source
    assert res.stats["measures"] >= 8


def test_drop_d_tunings_and_one_finger_power_chords():
    bass_drop = BASS4.get_tuning("DROP_D")
    guitar_drop = GUITAR6.get_tuning("DROP_D")
    assert bass_drop.open_strings == (26, 33, 38, 43)
    assert guitar_drop.open_strings == (38, 45, 50, 55, 59, 64)

    # D5 (0-0-0), F5 (3-3-3), G5 (5-5-5) should all map cleanly onto strings 6, 5, 4
    events = [
        NoteEvent(Fraction(0), Fraction(1), [38, 45, 50]),
        NoteEvent(Fraction(1), Fraction(1), [41, 48, 53]),
        NoteEvent(Fraction(2), Fraction(1), [43, 50, 55]),
    ]
    tab_events, warnings = assign_fingering(events, GUITAR6, guitar_drop, preset="balanced")
    assert not warnings
    expected_frets = [0, 3, 5]
    for te, fret in zip(tab_events, expected_frets):
        assert [(n.string, n.fret) for n in te.notes] == [(6, fret), (5, fret), (4, fret)]


def test_drop_d_warning_when_converted_in_e_standard():
    events = [
        NoteEvent(Fraction(0), Fraction(1), [38]),  # D2 -> requires Drop D
        NoteEvent(Fraction(1), Fraction(1), [45]),
        NoteEvent(Fraction(2), Fraction(1), [50]),
        NoteEvent(Fraction(3), Fraction(1), [55]),
        NoteEvent(Fraction(4), Fraction(1), [59]),
    ]
    _, warnings = fit_range(events, GUITAR6, GUITAR6.get_tuning("E_STANDARD"))
    assert any("Drop D" in w for w in warnings)


@pytest.mark.parametrize(
    "part_id,inst,expected_tuning_ly",
    [
        ("1:0", "guitar6", "stringTuning <d, a, d g b e'>"),
        ("2:1", "bass4", "stringTuning <d,, a,, d, g,>"),
    ],
)
def test_drop_d_end_to_end_pdf_generation(part_id: str, inst: str, expected_tuning_ly: str):
    data = (SAMPLES_DIR / "demo_drop_d.mid").read_bytes()
    res = convert(
        data,
        ConvertOptions(part_id=part_id, instrument=inst, tuning="DROP_D", title="Drop D 테스트"),
    )
    assert res.pdf is not None
    assert res.pdf.startswith(b"%PDF-")
    assert not res.warnings
    assert expected_tuning_ly in res.lilypond_source
    assert "Drop D" in res.lilypond_source


def test_prefer_34_strings_uses_high_frets_on_strings_3_and_4():
    tuning = BASS4.get_tuning("E_STANDARD")
    # Mid-high bass melody (E2..B2): balanced plays mostly on strings 1 & 2 (low frets),
    # whereas prefer_34_strings plays smoothly on strings 3 & 4 high frets.
    pitches = [40, 43, 45, 47, 45, 43, 40, 38]
    events = [NoteEvent(Fraction(i, 2), Fraction(1, 2), [p]) for i, p in enumerate(pitches)]

    bal_tabs, _ = assign_fingering(events, BASS4, tuning, preset="balanced")
    p34_tabs, warnings = assign_fingering(events, BASS4, tuning, preset="prefer_34_strings")

    assert not warnings
    assert any(te.notes[0].string in (1, 2) for te in bal_tabs)
    assert all(te.notes[0].string in (3, 4) for te in p34_tabs)
    assert max(te.notes[0].fret for te in p34_tabs) >= 12
    for te in p34_tabs:
        n = te.notes[0]
        assert tuning.open_strings[BASS4.num_strings - n.string] + n.fret == n.pitch


def test_prefer_34_strings_avoids_chaotic_jumps_and_falls_back_when_needed():
    tuning = BASS4.get_tuning("E_STANDARD")
    # Rapid octave bounce G1(31) <-> G2(43): jumping fret 3 <-> fret 10 every 8th note is chaotic,
    # so the optimizer keeps a clean octave box using string 2 fret 5 instead.
    oct_events = [NoteEvent(Fraction(i, 2), Fraction(1, 2), [31 if i % 2 == 0 else 43]) for i in range(6)]
    oct_tabs, _ = assign_fingering(oct_events, BASS4, tuning, preset="prefer_34_strings")
    positions = [te.notes[0].fret for te in oct_tabs]
    assert max(abs(b - a) for a, b in zip(positions, positions[1:])) <= 3
    assert [(te.notes[0].string, te.notes[0].fret) for te in oct_tabs[:2]] == [(4, 3), (2, 5)]

    # Notes above string 3 max fret (G3 = 55 > 33 + 20) still fall back cleanly to string 1/2.
    high_events = [NoteEvent(Fraction(0), Fraction(1), [55])]
    high_tabs, warnings = assign_fingering(high_events, BASS4, tuning, preset="prefer_34_strings")
    assert not warnings
    assert len(high_tabs) == 1
    assert high_tabs[0].notes[0].string in (1, 2)


def test_prefer_34_strings_reduces_strings_1_and_2_on_demo_samples():
    bass_data = (SAMPLES_DIR / "demo_bass.mid").read_bytes()
    info = parse_midi(bass_data)
    events = quantize(info.get_part("1:1").notes, info.ticks_per_beat, "1/16")
    tuning = BASS4.get_tuning("E_STANDARD")
    events, _ = fit_range(events, BASS4, tuning)

    bal_tabs, _ = assign_fingering(events, BASS4, tuning, preset="balanced")
    p34_tabs, _ = assign_fingering(events, BASS4, tuning, preset="prefer_34_strings")
    bal_s12 = sum(1 for e in bal_tabs for n in e.notes if n.string in (1, 2))
    p34_s12 = sum(1 for e in p34_tabs for n in e.notes if n.string in (1, 2))
    assert p34_s12 < bal_s12

    # Also verify guitar6 upper-mid melody prefers strings 3 & 4 over 1 & 2
    gtr_tuning = GUITAR6.get_tuning("E_STANDARD")
    gtr_events = [NoteEvent(Fraction(i, 2), Fraction(1, 2), [p]) for i, p in enumerate([55, 57, 59, 60, 62, 64, 62, 60])]
    gtr_tabs, _ = assign_fingering(gtr_events, GUITAR6, gtr_tuning, preset="prefer_34_strings")
    assert all(te.notes[0].string in (3, 4) for te in gtr_tabs)


def test_eb_standard_tunings_open_strings_and_auto_suggest():
    bass_eb = BASS4.get_tuning("EB_STANDARD")
    guitar_eb = GUITAR6.get_tuning("EB_STANDARD")
    assert bass_eb.open_strings == (27, 32, 37, 42)
    assert guitar_eb.open_strings == (39, 44, 49, 54, 58, 63)

    # Open strings Eb1, Ab1, Db2, Gb2 map directly to fret 0 on strings 4, 3, 2, 1
    events = [
        NoteEvent(Fraction(i), Fraction(1), [p])
        for i, p in enumerate([27, 32, 37, 42])
    ]
    tab_events, warnings = assign_fingering(events, BASS4, bass_eb, preset="balanced")
    assert not warnings
    assert [(te.notes[0].string, te.notes[0].fret) for te in tab_events] == [
        (4, 0), (3, 0), (2, 0), (1, 0),
    ]

    # MIDI dipping to Eb1 (27) without D1 (26) suggests EB_STANDARD and warns in E_STANDARD
    raw = _make_midi_bytes([
        (1, 27, 0, 480),
        (1, 32, 480, 960),
        (1, 37, 960, 1440),
        (1, 42, 1440, 1920),
    ])
    info = parse_midi(raw)
    assert info.parts[0].summary()["suggested_tuning"] == "EB_STANDARD"

    fit_events = events + [NoteEvent(Fraction(4), Fraction(1), [44])]
    _, e_std_warnings = fit_range(fit_events, BASS4, BASS4.get_tuning("E_STANDARD"))
    assert any("Eb Standard" in w for w in e_std_warnings)

    res = convert(raw, ConvertOptions(part_id="0:1", instrument="bass4", tuning="EB_STANDARD", title="Eb 테스트"))
    assert res.pdf is not None
    assert res.pdf.startswith(b"%PDF-")
    assert not res.warnings
    assert "stringTuning <ees,, aes,, des, ges,>" in res.lilypond_source
    assert "Eb Standard (Eb Ab Db Gb)" in res.lilypond_source
