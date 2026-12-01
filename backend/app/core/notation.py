"""Notation layout: turn timed tab events into measures of notatable items.

Handles measure splitting, ties, rest filling, and simple engraving rules
(notes that start off the beat are split at the next beat; in 4/4 a note that
starts after beat 1 does not cross the middle of the bar).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from fractions import Fraction

from .fingering import TabEvent, TabNote

_BASES = [Fraction(4), Fraction(2), Fraction(1), Fraction(1, 2), Fraction(1, 4), Fraction(1, 8), Fraction(1, 16)]
NOTATABLE: list[Fraction] = sorted({d for b in _BASES for d in (b, b * Fraction(3, 2))}, reverse=True)


@dataclass
class NotationItem:
    duration: Fraction              # quarter notes; always a value in NOTATABLE
    notes: list[TabNote] | None     # None = rest
    tie: bool = False               # tie to the next item


@dataclass
class Measure:
    items: list[NotationItem] = field(default_factory=list)
    full_rest: bool = False


@dataclass
class TimeSignature:
    numerator: int
    denominator: int

    @property
    def measure_length(self) -> Fraction:
        return Fraction(self.numerator * 4, self.denominator)

    @property
    def beat_length(self) -> Fraction:
        if self.denominator == 8 and self.numerator % 3 == 0 and self.numerator > 3:
            return Fraction(3, 2)  # compound meter: dotted-quarter beat
        return Fraction(4, self.denominator)


def _largest_notatable(limit: Fraction) -> Fraction:
    for d in NOTATABLE:
        if d <= limit:
            return d
    raise ValueError(f"표기할 수 없는 길이입니다: {limit}")


def split_in_measure(offset: Fraction, dur: Fraction, ts: TimeSignature) -> list[Fraction]:
    """Split a duration (fully inside one measure) into notatable pieces."""
    beat = ts.beat_length
    half = ts.measure_length / 2
    common_time = ts.numerator == 4 and ts.denominator == 4
    pieces: list[Fraction] = []
    while dur > 0:
        if offset % beat == 0:
            allowed = dur
            if common_time and 0 < offset < half < offset + allowed:
                allowed = half - offset
        else:
            next_beat = (offset // beat + 1) * beat
            allowed = min(dur, next_beat - offset)
        piece = _largest_notatable(allowed)
        pieces.append(piece)
        offset += piece
        dur -= piece
    return pieces


def build_measures(events: list[TabEvent], ts: TimeSignature) -> list[Measure]:
    mlen = ts.measure_length
    if not events:
        return [Measure(full_rest=True)]

    # 1) timeline segments including rests
    segments: list[tuple[Fraction, Fraction, list[TabNote] | None]] = []
    cursor = Fraction(0)
    for e in events:
        if e.start > cursor:
            segments.append((cursor, e.start - cursor, None))
        segments.append((e.start, e.duration, e.notes))
        cursor = e.start + e.duration
    total = -(-cursor // mlen) * mlen  # round up to full measures
    if total > cursor:
        segments.append((cursor, total - cursor, None))

    measures = [Measure() for _ in range(int(total / mlen))]

    # 2) split segments across bar lines and into notatable values
    for start, dur, notes in segments:
        pos, remaining = start, dur
        pending: list[tuple[int, NotationItem]] = []
        while remaining > 0:
            m_idx = int(pos // mlen)
            offset = pos - m_idx * mlen
            chunk = min(remaining, mlen - offset)
            for piece in split_in_measure(offset, chunk, ts):
                pending.append((m_idx, NotationItem(piece, notes)))
            pos += chunk
            remaining -= chunk
        if notes is not None:
            for _, item in pending[:-1]:
                item.tie = True
        for m_idx, item in pending:
            measures[m_idx].items.append(item)

    # 3) collapse all-rest measures into whole-measure rests
    for m in measures:
        if all(i.notes is None for i in m.items):
            m.items = []
            m.full_rest = True
    return measures
