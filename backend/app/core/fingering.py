"""Fingering optimization: choose a (string, fret) for every note.

Every note can usually be played on several strings. We generate all valid
candidates per event (single note or chord) and pick the sequence with the
lowest total cost using dynamic programming (Viterbi):

    total = sum_t  state_cost(c_t) + transition_cost(c_{t-1}, c_t)
"""
from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from itertools import combinations

from .instruments import Instrument, Tuning
from .quantizer import NoteEvent

MAX_CANDIDATES = 48

Candidate = tuple[tuple[int, int], ...]  # ((string_index, fret), ...) aligned with pitches


@dataclass(frozen=True)
class FingeringWeights:
    fret_height: float = 0.08          # per fret of hand position (prefer lower positions)
    high_fret: float = 0.4             # per fret above high_fret_threshold
    high_fret_threshold: int = 12      # fret above which high_fret penalty begins
    span: float = 0.4                  # per fret of chord stretch
    chord_gap: float = 0.8             # per skipped inner string inside a chord
    open_bonus: float = 0.3            # reward per open string
    open_transition: float = 0.3       # flat cost when moving to/from an all-open shape
    open_fret_scale: float = 0.0       # per-fret extra cost when jumping to/from an open string
    move_small: float = 0.25           # per fret of hand movement, up to 3 frets
    move_large: float = 1.0            # per fret of hand movement beyond 3 frets
    string_jump: float = 0.15          # per string of average string distance
    rest_relief: float = 0.5           # multiplier on movement cost after a rest >= 1 beat
    string1_penalty: float = 0.0       # extra cost per note placed on string 1
    string2_penalty: float = 0.0       # extra cost per note placed on string 2
    preferred_string_bonus: float = 0.0  # bonus per note placed on strings 3 or 4


PRESETS: dict[str, FingeringWeights] = {
    "balanced": FingeringWeights(),
    "low_position": FingeringWeights(fret_height=0.25, high_fret=1.0),
    "minimal_movement": FingeringWeights(fret_height=0.03, move_small=0.5, move_large=2.0),
    "prefer_34_strings": FingeringWeights(
        fret_height=0.02,
        high_fret=0.2,
        high_fret_threshold=15,
        open_bonus=0.15,
        open_transition=0.3,
        open_fret_scale=0.16,
        move_small=0.3,
        move_large=1.2,
        string1_penalty=2.6,
        string2_penalty=1.9,
        preferred_string_bonus=0.2,
    ),
}


@dataclass
class TabNote:
    pitch: int
    string: int   # 1 = highest string
    fret: int


@dataclass
class TabEvent:
    start: Fraction
    duration: Fraction
    notes: list[TabNote]


def _positions(pitch: int, tuning: Tuning, max_fret: int) -> list[tuple[int, int]]:
    return [
        (s, pitch - open_p)
        for s, open_p in enumerate(tuning.open_strings)
        if 0 <= pitch - open_p <= max_fret
    ]


def _span(frets: list[int]) -> int:
    fretted = [f for f in frets if f > 0]
    return max(fretted) - min(fretted) if fretted else 0


def _chord_candidates(
    pitches: list[int], tuning: Tuning, max_fret: int, max_span: int
) -> list[Candidate]:
    options = [_positions(p, tuning, max_fret) for p in pitches]
    results: list[Candidate] = []

    def rec(i: int, used: set[int], acc: list[tuple[int, int]]) -> None:
        if _span([f for _, f in acc]) > max_span:
            return
        if i == len(pitches):
            results.append(tuple(acc))
            return
        for s, f in options[i]:
            if s not in used:
                used.add(s)
                acc.append((s, f))
                rec(i + 1, used, acc)
                acc.pop()
                used.discard(s)

    rec(0, set(), [])
    return results


def _candidates_for(
    pitches: list[int], instrument: Instrument, tuning: Tuning
) -> tuple[list[int], list[Candidate]]:
    """Return (kept_pitches, candidates). Drops notes only if nothing is playable."""
    for span in (instrument.max_span, instrument.max_span + 3):
        cands = _chord_candidates(pitches, tuning, instrument.max_fret, span)
        if cands:
            return pitches, cands
    lowest, highest = pitches[0], pitches[-1]
    for k in range(len(pitches) - 1, 0, -1):
        subsets = sorted(
            combinations(pitches, k),
            key=lambda sub: (lowest not in sub, highest not in sub),
        )
        for sub in subsets:
            cands = _chord_candidates(list(sub), tuning, instrument.max_fret, instrument.max_span + 3)
            if cands:
                return list(sub), cands
    return [], []


def _hand_position(c: Candidate) -> float | None:
    fretted = [f for _, f in c if f > 0]
    return min(fretted) if fretted else None


def _mean_string(c: Candidate) -> float:
    return sum(s for s, _ in c) / len(c)


def _state_cost(c: Candidate, w: FingeringWeights, num_strings: int) -> float:
    frets = [f for _, f in c]
    strings = [s for s, _ in c]
    skipped = (max(strings) - min(strings) + 1) - len(strings) if len(strings) > 1 else 0
    pos = _hand_position(c) or 0
    cost = w.fret_height * pos
    cost += w.high_fret * max(0, max(frets) - w.high_fret_threshold)
    cost += w.span * _span(frets)
    cost += w.chord_gap * skipped
    cost -= w.open_bonus * sum(1 for f in frets if f == 0)
    if w.string1_penalty or w.string2_penalty or w.preferred_string_bonus:
        for s in strings:
            sn = num_strings - s
            if sn == 1:
                cost += w.string1_penalty
            elif sn == 2:
                cost += w.string2_penalty
            elif sn in (3, 4):
                cost -= w.preferred_string_bonus
    return cost


def _transition_cost(
    prev: Candidate, cur: Candidate, gap: Fraction, w: FingeringWeights
) -> float:
    p1, p2 = _hand_position(prev), _hand_position(cur)
    if p1 is None or p2 is None:
        other = (p2 if p1 is None else p1) or 0
        move = w.open_transition + w.open_fret_scale * other
    else:
        d = abs(p1 - p2)
        move = w.move_small * min(d, 3) + w.move_large * max(0, d - 3)
    if gap >= 1:
        move *= w.rest_relief
    return move + w.string_jump * abs(_mean_string(prev) - _mean_string(cur))


def assign_fingering(
    events: list[NoteEvent],
    instrument: Instrument,
    tuning: Tuning,
    preset: str = "balanced",
) -> tuple[list[TabEvent], list[str]]:
    w = PRESETS.get(preset)
    if w is None:
        raise ValueError(f"지원하지 않는 운지 프리셋입니다: {preset}")

    num_strings = instrument.num_strings
    warnings: list[str] = []
    dropped = 0
    playable: list[tuple[NoteEvent, list[int], list[Candidate]]] = []
    for e in events:
        kept, cands = _candidates_for(e.pitches, instrument, tuning)
        dropped += len(e.pitches) - len(kept)
        if not kept:
            continue
        cands.sort(key=lambda c: _state_cost(c, w, num_strings))
        playable.append((e, kept, cands[:MAX_CANDIDATES]))
    if dropped:
        warnings.append(f"운지 배치가 불가능한 {dropped}개 음을 제외했습니다.")
    if not playable:
        return [], warnings

    # Viterbi
    first_cands = playable[0][2]
    costs = [_state_cost(c, w, num_strings) for c in first_cands]
    backptrs: list[list[int]] = []
    for t in range(1, len(playable)):
        prev_e, _, prev_cands = playable[t - 1]
        cur_e, _, cur_cands = playable[t]
        gap = cur_e.start - (prev_e.start + prev_e.duration)
        new_costs: list[float] = []
        bp: list[int] = []
        for c in cur_cands:
            sc = _state_cost(c, w, num_strings)
            best_i, best_v = 0, float("inf")
            for i, pc in enumerate(prev_cands):
                v = costs[i] + _transition_cost(pc, c, gap, w)
                if v < best_v:
                    best_i, best_v = i, v
            new_costs.append(best_v + sc)
            bp.append(best_i)
        costs = new_costs
        backptrs.append(bp)

    idx = min(range(len(costs)), key=costs.__getitem__)
    chosen = [idx]
    for bp in reversed(backptrs):
        idx = bp[idx]
        chosen.append(idx)
    chosen.reverse()

    result: list[TabEvent] = []
    for (e, kept, cands), ci in zip(playable, chosen):
        notes = [
            TabNote(pitch=p, string=instrument.string_number(s), fret=f)
            for p, (s, f) in zip(kept, cands[ci])
        ]
        result.append(TabEvent(e.start, e.duration, notes))
    return result, warnings
