"""Generate demo MIDI files into ./samples for manual and automated testing.

Usage:  .venv/bin/python scripts/make_samples.py
"""
from __future__ import annotations

import random
from pathlib import Path

import mido

TPB = 480
OUT = Path(__file__).resolve().parents[1] / "samples"


def _track(name: str, channel: int, program: int, notes: list[tuple[float, float, int]],
           humanize: int = 0) -> mido.MidiTrack:
    """notes: (start_beats, length_beats, pitch)"""
    rnd = random.Random(42)
    msgs = []
    for start, length, pitch in notes:
        jitter = rnd.randint(-humanize, humanize) if humanize else 0
        on = max(0, int(start * TPB) + jitter)
        off = max(on + 1, int((start + length) * TPB) - 10 + jitter)
        msgs.append((on, 1, mido.Message("note_on", channel=channel, note=pitch, velocity=90)))
        msgs.append((off, 0, mido.Message("note_off", channel=channel, note=pitch, velocity=0)))
    msgs.sort(key=lambda m: (m[0], m[1]))
    track = mido.MidiTrack()
    track.append(mido.MetaMessage("track_name", name=name, time=0))
    track.append(mido.Message("program_change", channel=channel, program=program, time=0))
    last = 0
    for tick, _, msg in msgs:
        track.append(msg.copy(time=tick - last))
        last = tick
    return track


def _conductor(title: str, bpm: int, num: int = 4, den: int = 4, key: str = "Em") -> mido.MidiTrack:
    t = mido.MidiTrack()
    t.append(mido.MetaMessage("track_name", name=title, time=0))
    t.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(bpm), time=0))
    t.append(mido.MetaMessage("time_signature", numerator=num, denominator=den, time=0))
    t.append(mido.MetaMessage("key_signature", key=key, time=0))
    return t


def bass_line() -> list[tuple[float, float, int]]:
    # E minor groove: E1 A1 D2 G2 area, 8 bars of 8th notes with some variation
    pattern = [28, 28, 40, 28, 31, 33, 35, 38]
    roots = [0, 0, 5, 5, 3, 3, 7, 7]  # E E A A G G B B
    notes = []
    for bar, root in enumerate(roots[:7]):
        for i, p in enumerate(pattern):
            notes.append((bar * 4 + i * 0.5, 0.5, p + root))
    notes.append((28.0, 4.0, 28))  # final whole note on open E
    return notes


def guitar_part() -> list[tuple[float, float, int]]:
    chords = {
        "Em": [40, 47, 52, 55, 59, 64],
        "C": [48, 52, 55, 60, 64],
        "G": [43, 47, 50, 55, 59, 67],
        "D": [50, 57, 62, 66],
    }
    prog = ["Em", "C", "G", "D"]
    notes = []
    # bars 1-4: arpeggios (8th notes)
    for bar, name in enumerate(prog):
        c = chords[name]
        order = c + c[-2:0:-1]
        for i in range(8):
            notes.append((bar * 4 + i * 0.5, 0.5, order[i % len(order)]))
    # bars 5-8: strummed chords, quarter + 8ths rhythm
    rhythm = [(0, 1), (1, 0.5), (1.5, 1), (2.5, 0.5), (3, 1)]
    for bar, name in enumerate(prog, start=4):
        for start, length in rhythm:
            for p in chords[name]:
                notes.append((bar * 4 + start, length, p))
    # melody bars 9-10 with syncopation and a triplet-free run
    melody = [(0, 0.5, 64), (0.5, 0.5, 67), (1, 1.5, 69), (2.5, 0.5, 67), (3, 1, 64),
              (4, 0.25, 62), (4.25, 0.25, 64), (4.5, 0.5, 67), (5, 1, 71), (6, 2, 76)]
    for start, length, p in melody:
        notes.append((32 + start, length, p))
    return notes


def drop_d_guitar() -> list[tuple[float, float, int]]:
    """8-bar Drop D riff: 1-finger power chords (0-0-0, 3-3-3, 5-5-5, 8-8-8) + low D chugs."""
    def power(fret: int) -> list[int]:
        return [38 + fret, 45 + fret, 50 + fret]

    notes: list[tuple[float, float, int]] = []
    # Bars 1-4: heavy Drop D riff in D minor
    riff = [
        (0.0, 0.5, power(0)), (0.5, 0.5, [38]), (1.0, 0.5, power(3)), (1.5, 0.5, [38]),
        (2.0, 0.5, power(5)), (2.5, 0.5, power(6)), (3.0, 1.0, power(5)),
    ]
    for bar in range(4):
        for st, ln, pitches in riff:
            for p in pitches:
                notes.append((bar * 4 + st, ln, p))
    # Bars 5-7: sustained Drop D power chords (D5 -> Bb5 -> C5)
    for bar, fret in [(4, 0), (5, 8), (6, 10)]:
        for st, ln in [(0.0, 1.5), (1.5, 1.5), (3.0, 1.0)]:
            for p in power(fret):
                notes.append((bar * 4 + st, ln, p))
    # Bar 8: full 6-string Drop D chord (0-0-0-2-3-2)
    for p in [38, 45, 50, 57, 62, 66]:
        notes.append((28.0, 4.0, p))
    return notes


def drop_d_bass() -> list[tuple[float, float, int]]:
    """8-bar Drop D 4-string bass groove down to D1 (MIDI 26)."""
    notes: list[tuple[float, float, int]] = []
    bar_pattern = [
        (0.0, 0.5, 26), (0.5, 0.5, 26), (1.0, 0.5, 29), (1.5, 0.5, 26),
        (2.0, 0.5, 31), (2.5, 0.5, 32), (3.0, 1.0, 31),
    ]
    for bar in range(4):
        for st, ln, p in bar_pattern:
            notes.append((bar * 4 + st, ln, p))
    for bar, root in [(4, 26), (5, 34), (6, 36)]:
        for i in range(8):
            notes.append((bar * 4 + i * 0.5, 0.5, root))
    notes.append((28.0, 4.0, 26))
    return notes


def main() -> None:
    OUT.mkdir(exist_ok=True)

    m = mido.MidiFile(ticks_per_beat=TPB)
    m.tracks.append(_conductor("Demo Bass Groove", 110))
    m.tracks.append(_track("Electric Bass", 1, 33, bass_line(), humanize=25))
    m.save(OUT / "demo_bass.mid")

    m = mido.MidiFile(ticks_per_beat=TPB)
    m.tracks.append(_conductor("Demo Guitar", 96, key="G"))
    m.tracks.append(_track("Acoustic Guitar", 0, 25, guitar_part(), humanize=15))
    m.save(OUT / "demo_guitar.mid")

    m = mido.MidiFile(ticks_per_beat=TPB)
    m.tracks.append(_conductor("Demo Drop D Riff", 124, key="Dm"))
    m.tracks.append(_track("Drop D Guitar", 0, 30, drop_d_guitar()))
    m.tracks.append(_track("Drop D Bass", 1, 34, drop_d_bass()))
    m.save(OUT / "demo_drop_d.mid")

    m = mido.MidiFile(ticks_per_beat=TPB)
    m.tracks.append(_conductor("Demo Band", 110))
    m.tracks.append(_track("Guitar", 0, 29, guitar_part()))
    m.tracks.append(_track("Bass", 1, 33, bass_line()))
    drums = [(i * 0.5, 0.25, 42) for i in range(64)]
    m.tracks.append(_track("Drums", 9, 0, drums))
    m.save(OUT / "demo_band.mid")
    print(f"Samples written to {OUT}")


if __name__ == "__main__":
    main()
