"""Instrument and tuning definitions.

String numbering convention used throughout the project:
    string 1 = highest-pitched string, string N = lowest-pitched string.
`open_strings` is always ordered from the LOWEST string to the HIGHEST.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Tuning:
    key: str
    display_name: str
    open_strings: tuple[int, ...]  # MIDI note numbers, low -> high
    notes_label: str = ""


@dataclass(frozen=True)
class Instrument:
    key: str
    display_name: str
    num_strings: int
    max_fret: int
    clef: str              # LilyPond clef (octave-transposing)
    max_span: int          # max fret distance inside one chord shape
    tunings: dict[str, Tuning]
    default_tuning: str

    def get_tuning(self, key: str | None) -> Tuning:
        return self.tunings[key or self.default_tuning]

    def string_number(self, string_index: int) -> int:
        """Convert low->high index (0 = lowest) to string number (1 = highest)."""
        return self.num_strings - string_index


BASS4 = Instrument(
    key="bass4",
    display_name="베이스 (4현)",
    num_strings=4,
    max_fret=20,
    clef="bass_8",
    max_span=4,
    tunings={
        "E_STANDARD": Tuning("E_STANDARD", "E Standard (E A D G)", (28, 33, 38, 43), "E1 – A1 – D2 – G2"),
        "EB_STANDARD": Tuning("EB_STANDARD", "Eb Standard (Eb Ab Db Gb)", (27, 32, 37, 42), "Eb1 – Ab1 – Db2 – Gb2"),
        "DROP_D": Tuning("DROP_D", "Drop D (D A D G)", (26, 33, 38, 43), "D1 – A1 – D2 – G2"),
    },
    default_tuning="E_STANDARD",
)

GUITAR6 = Instrument(
    key="guitar6",
    display_name="기타 (6현)",
    num_strings=6,
    max_fret=22,
    clef="treble_8",
    max_span=4,
    tunings={
        "E_STANDARD": Tuning("E_STANDARD", "E Standard (E A D G B E)", (40, 45, 50, 55, 59, 64), "E2 – A2 – D3 – G3 – B3 – E4"),
        "EB_STANDARD": Tuning("EB_STANDARD", "Eb Standard (Eb Ab Db Gb Bb Eb)", (39, 44, 49, 54, 58, 63), "Eb2 – Ab2 – Db3 – Gb3 – Bb3 – Eb4"),
        "DROP_D": Tuning("DROP_D", "Drop D (D A D G B E)", (38, 45, 50, 55, 59, 64), "D2 – A2 – D3 – G3 – B3 – E4"),
    },
    default_tuning="E_STANDARD",
)

INSTRUMENTS: dict[str, Instrument] = {i.key: i for i in (BASS4, GUITAR6)}


def get_instrument(key: str) -> Instrument:
    try:
        return INSTRUMENTS[key]
    except KeyError as exc:
        raise ValueError(f"지원하지 않는 악기입니다: {key}") from exc
