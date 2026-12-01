"""Quantization: raw tick-based notes -> grid-aligned note events.

Time is expressed in quarter notes using `Fraction` so that arithmetic stays exact.
Overlapping notes are converted into a single-voice texture: notes that start
together become a chord, and every event is cut off at the next onset.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from fractions import Fraction

from .midi_parser import RawNote

# grid name -> grid size in quarter notes
GRIDS: dict[str, Fraction] = {
    "1/8": Fraction(1, 2),
    "1/16": Fraction(1, 4),
    "1/32": Fraction(1, 8),
}


@dataclass
class NoteEvent:
    start: Fraction          # in quarter notes
    duration: Fraction       # in quarter notes
    pitches: list[int]       # sorted ascending


def _snap(value: Fraction, grid: Fraction) -> Fraction:
    return round(value / grid) * grid


def quantize(notes: list[RawNote], ticks_per_beat: int, grid_name: str = "1/16") -> list[NoteEvent]:
    if grid_name not in GRIDS:
        raise ValueError(f"지원하지 않는 퀀타이즈 단위입니다: {grid_name}")
    grid = GRIDS[grid_name]
    min_raw = grid * ticks_per_beat / 4  # ignore ghost notes shorter than 1/4 grid

    by_onset: dict[Fraction, dict[int, Fraction]] = defaultdict(dict)
    for n in notes:
        if n.end - n.start < min_raw:
            continue
        start = _snap(Fraction(n.start, ticks_per_beat), grid)
        end = _snap(Fraction(n.end, ticks_per_beat), grid)
        if end <= start:
            end = start + grid
        prev = by_onset[start].get(n.pitch)
        by_onset[start][n.pitch] = max(prev, end) if prev is not None else end

    onsets = sorted(by_onset)
    events: list[NoteEvent] = []
    for i, start in enumerate(onsets):
        ends = by_onset[start]
        end = max(ends.values())
        if i + 1 < len(onsets):
            end = min(end, onsets[i + 1])
        events.append(NoteEvent(start, end - start, sorted(ends)))
    return events
