"""MIDI file parsing.

Reads a MIDI file with `mido` and splits notes into *parts*: one part per
(track, channel) pair. This handles both Type 0 (single track, many channels)
and Type 1 (one track per instrument) files. Drum channel (10, index 9) is ignored.
"""
from __future__ import annotations

import io
from collections import defaultdict
from dataclasses import dataclass, field
from statistics import median

import mido

DRUM_CHANNEL = 9
_NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def midi_note_name(pitch: int) -> str:
    """Scientific pitch notation (MIDI 60 -> C4, MIDI 28 -> E1, MIDI 40 -> E2)."""
    return f"{_NOTE_NAMES[pitch % 12]}{pitch // 12 - 1}"

GM_FAMILIES = [
    "Piano", "Chromatic Percussion", "Organ", "Guitar", "Bass", "Strings",
    "Ensemble", "Brass", "Reed", "Pipe", "Synth Lead", "Synth Pad",
    "Synth Effects", "Ethnic", "Percussive", "Sound Effects",
]


@dataclass
class RawNote:
    pitch: int
    start: int      # ticks
    end: int        # ticks
    velocity: int


@dataclass
class Part:
    id: str
    track_index: int
    channel: int
    name: str
    program: int | None
    notes: list[RawNote] = field(default_factory=list)

    @property
    def family(self) -> str:
        return GM_FAMILIES[self.program // 8] if self.program is not None else "Unknown"

    def suggest_instrument(self) -> str:
        """Guess whether this part is better suited to bass or guitar."""
        if self.program is not None:
            if 32 <= self.program <= 39:
                return "bass4"
            if 24 <= self.program <= 31:
                return "guitar6"
        lname = self.name.lower()
        if "bass" in lname or "베이스" in lname:
            return "bass4"
        if "guitar" in lname or "gtr" in lname or "기타" in lname:
            return "guitar6"
        if self.notes and median(n.pitch for n in self.notes) < 48:
            return "bass4"
        return "guitar6"

    def suggest_tuning(self, instrument_key: str | None = None) -> str:
        """Suggest DROP_D or EB_STANDARD from track name or lowest note."""
        lname = self.name.lower()
        if "drop d" in lname or "drop-d" in lname or "드롭 d" in lname or "드랍 d" in lname:
            return "DROP_D"
        if any(tok in lname for tok in ("eb standard", "eb tuning", "eb ab db gb", "half step", "half-step", "반음 다운", "반음다운")):
            return "EB_STANDARD"
        if not self.notes:
            return "E_STANDARD"
        inst = instrument_key or self.suggest_instrument()
        low = min(n.pitch for n in self.notes)
        if inst == "bass4":
            if low == 26:
                return "DROP_D"
            if low == 27:
                return "EB_STANDARD"
        if inst == "guitar6":
            if low == 38:
                return "DROP_D"
            if low == 39:
                return "EB_STANDARD"
        return "E_STANDARD"

    def summary(self) -> dict:
        pitches = [n.pitch for n in self.notes]
        low = min(pitches) if pitches else None
        high = max(pitches) if pitches else None
        suggested_inst = self.suggest_instrument()
        return {
            "id": self.id,
            "track_index": self.track_index,
            "channel": self.channel + 1,
            "name": self.name or f"Track {self.track_index + 1}",
            "program": self.program,
            "family": self.family,
            "note_count": len(self.notes),
            "lowest": low,
            "highest": high,
            "lowest_name": midi_note_name(low) if low is not None else None,
            "highest_name": midi_note_name(high) if high is not None else None,
            "suggested_instrument": suggested_inst,
            "suggested_tuning": self.suggest_tuning(suggested_inst),
        }


@dataclass
class MidiInfo:
    ticks_per_beat: int
    tempo_bpm: float
    time_signature: tuple[int, int]
    key_signature: str | None
    title: str | None
    parts: list[Part]
    warnings: list[str] = field(default_factory=list)

    def get_part(self, part_id: str) -> Part:
        for p in self.parts:
            if p.id == part_id:
                return p
        raise ValueError(f"트랙을 찾을 수 없습니다: {part_id}")


def parse_midi(data: bytes) -> MidiInfo:
    try:
        mid = mido.MidiFile(file=io.BytesIO(data))
    except Exception as exc:  # mido raises various exception types
        raise ValueError(f"MIDI 파일을 읽을 수 없습니다: {exc}") from exc

    if mid.type == 2:
        raise ValueError("MIDI Type 2(비동기 다중 시퀀스)는 지원하지 않습니다.")

    tempos: list[tuple[int, int]] = []          # (tick, microseconds per beat)
    time_sigs: list[tuple[int, int, int]] = []  # (tick, numerator, denominator)
    key_sig: str | None = None
    title: str | None = None
    warnings: list[str] = []

    parts: dict[tuple[int, int], Part] = {}
    track_names: dict[int, str] = {}
    programs: dict[tuple[int, int], int] = {}

    for t_idx, track in enumerate(mid.tracks):
        tick = 0
        active: dict[tuple[int, int], list[tuple[int, int]]] = defaultdict(list)
        for msg in track:
            tick += msg.time
            if msg.is_meta:
                if msg.type == "set_tempo":
                    tempos.append((tick, msg.tempo))
                elif msg.type == "time_signature":
                    time_sigs.append((tick, msg.numerator, msg.denominator))
                elif msg.type == "key_signature" and key_sig is None:
                    key_sig = msg.key
                elif msg.type == "track_name":
                    name = msg.name.strip()
                    track_names.setdefault(t_idx, name)
                    if t_idx == 0 and name and title is None:
                        title = name
                continue

            if not hasattr(msg, "channel") or msg.channel == DRUM_CHANNEL:
                continue
            ch = msg.channel
            if msg.type == "program_change":
                programs.setdefault((t_idx, ch), msg.program)
            elif msg.type == "note_on" and msg.velocity > 0:
                active[(ch, msg.note)].append((tick, msg.velocity))
            elif msg.type == "note_off" or (msg.type == "note_on" and msg.velocity == 0):
                stack = active.get((ch, msg.note))
                if stack:
                    start, vel = stack.pop(0)
                    if tick > start:
                        part = parts.setdefault(
                            (t_idx, ch), Part(f"{t_idx}:{ch}", t_idx, ch, "", None)
                        )
                        part.notes.append(RawNote(msg.note, start, tick, vel))

        # Close any dangling note_on events missing a note_off at end-of-track
        for (ch, pitch), stack in active.items():
            for start, vel in stack:
                end = max(tick, start + max(1, mid.ticks_per_beat // 4))
                part = parts.setdefault(
                    (t_idx, ch), Part(f"{t_idx}:{ch}", t_idx, ch, "", None)
                )
                part.notes.append(RawNote(pitch, start, end, vel))

    result_parts = []
    for (t_idx, ch), part in sorted(parts.items()):
        part.name = track_names.get(t_idx, "")
        part.program = programs.get((t_idx, ch))
        part.notes.sort(key=lambda n: (n.start, n.pitch))
        result_parts.append(part)

    tempos.sort(key=lambda x: x[0])
    time_sigs.sort(key=lambda x: x[0])
    if tempos:
        first_tick = tempos[0][0]
        first_tempo = [t for tk, t in tempos if tk == first_tick][-1]
        tempo_bpm = round(mido.tempo2bpm(first_tempo), 2)
    else:
        tempo_bpm = 120.0

    if time_sigs:
        first_ts_tick = time_sigs[0][0]
        num, den = [(n, d) for tk, n, d in time_sigs if tk == first_ts_tick][-1]
        if den not in (1, 2, 4, 8, 16, 32) or num < 1:
            warnings.append(f"비표준 박자표({num}/{den})를 4/4로 대체했습니다.")
            ts = (4, 4)
        else:
            ts = (num, den)
    else:
        ts = (4, 4)

    if len({t for _, t in tempos}) > 1:
        warnings.append("템포 변경이 있습니다. 첫 템포만 악보에 표기됩니다.")
    if len({(n, d) for _, n, d in time_sigs}) > 1:
        warnings.append("박자표 변경이 있습니다. 첫 박자표 기준으로 마디를 나눕니다.")

    return MidiInfo(
        ticks_per_beat=mid.ticks_per_beat,
        tempo_bpm=tempo_bpm,
        time_signature=ts,
        key_signature=key_sig,
        title=title,
        parts=result_parts,
        warnings=warnings,
    )
