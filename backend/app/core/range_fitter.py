"""Fit note events into the playable range of the selected instrument."""
from __future__ import annotations

from .instruments import Instrument, Tuning
from .quantizer import NoteEvent


def playable_range(instrument: Instrument, tuning: Tuning) -> tuple[int, int]:
    return min(tuning.open_strings), max(tuning.open_strings) + instrument.max_fret


def _best_octave_shift(pitches: list[int], low: int, high: int) -> int:
    in_range = sum(1 for p in pitches if low <= p <= high)
    if in_range / len(pitches) >= 0.8:
        return 0
    best_shift, best_score = 0, -1
    for shift in (0, -1, 1, -2, 2, -3, 3):  # ordered so ties prefer the smallest move
        delta = shift * 12
        score = sum(1 for p in pitches if low <= p + delta <= high)
        if score > best_score:
            best_shift, best_score = shift, score
    return best_shift


def fit_range(
    events: list[NoteEvent], instrument: Instrument, tuning: Tuning
) -> tuple[list[NoteEvent], list[str]]:
    warnings: list[str] = []
    low, high = playable_range(instrument, tuning)
    all_pitches = [p for e in events for p in e.pitches]
    if not all_pitches:
        return events, warnings

    shift = _best_octave_shift(all_pitches, low, high)
    if shift:
        direction = "올려서" if shift > 0 else "내려서"
        warnings.append(f"악기 음역에 맞추기 위해 전체를 {abs(shift)}옥타브 {direction} 배치했습니다.")

    folded = 0
    dropped = 0
    result: list[NoteEvent] = []
    for e in events:
        pitches: set[int] = set()
        for p in e.pitches:
            p += shift * 12
            if p < low or p > high:
                folded += 1
                while p < low:
                    p += 12
                while p > high:
                    p -= 12
            pitches.add(p)
        ordered = sorted(pitches)
        if len(ordered) > instrument.num_strings:
            # keep bass and top voice, then fill from the top down
            keep = [ordered[0]] + ordered[-(instrument.num_strings - 1):]
            dropped += len(ordered) - len(keep)
            ordered = keep
        result.append(NoteEvent(e.start, e.duration, ordered))

    if folded:
        warnings.append(f"음역을 벗어난 {folded}개 음을 옥타브 이동했습니다.")
        shifted = [p + shift * 12 for p in all_pitches]
        eb_std = instrument.tunings.get("EB_STANDARD")
        drop_d = instrument.tunings.get("DROP_D")
        if tuning.key == "E_STANDARD":
            eb_low = min(eb_std.open_strings) if eb_std is not None else None
            drop_low = min(drop_d.open_strings) if drop_d is not None else None
            if eb_low is not None and any(eb_low <= p < low for p in shifted) and not any(p < eb_low for p in shifted):
                warnings.append(
                    "낮은 Eb(D#) 음이 포함되어 있습니다. Eb Standard (반음 다운) 튜닝을 선택하면 원음 그대로 연주할 수 있습니다."
                )
            elif drop_low is not None and any(drop_low <= p < low for p in shifted):
                warnings.append(
                    "낮은 D/D# 음이 포함되어 있습니다. Drop D 튜닝을 선택하면 원음 그대로 연주할 수 있습니다."
                )
        elif tuning.key == "EB_STANDARD" and drop_d is not None:
            drop_low = min(drop_d.open_strings)
            if any(drop_low <= p < low for p in shifted):
                warnings.append(
                    "낮은 D 음이 포함되어 있습니다. Drop D 튜닝을 선택하면 원음 그대로 연주할 수 있습니다."
                )
    if dropped:
        warnings.append(f"동시에 칠 수 있는 현 수를 초과한 {dropped}개 음을 제외했습니다.")
    return result, warnings
