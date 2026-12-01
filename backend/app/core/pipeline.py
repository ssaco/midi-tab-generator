"""End-to-end conversion pipeline: MIDI bytes -> LilyPond source -> PDF."""
from __future__ import annotations

from dataclasses import dataclass, field

from .fingering import assign_fingering
from .instruments import get_instrument
from .lilypond import ScoreMeta, build_lilypond, render_pdf
from .midi_parser import parse_midi
from .notation import TimeSignature, build_measures
from .quantizer import quantize
from .range_fitter import fit_range


@dataclass
class ConvertOptions:
    part_id: str
    instrument: str = "guitar6"
    tuning: str = "E_STANDARD"
    quantize: str = "1/16"
    fingering_preset: str = "balanced"
    title: str | None = None


@dataclass
class ConvertResult:
    lilypond_source: str
    pdf: bytes | None
    warnings: list[str] = field(default_factory=list)
    stats: dict = field(default_factory=dict)


def convert(midi_bytes: bytes, opts: ConvertOptions, render: bool = True) -> ConvertResult:
    info = parse_midi(midi_bytes)
    part = info.get_part(opts.part_id)
    instrument = get_instrument(opts.instrument)
    tuning = instrument.get_tuning(opts.tuning)
    warnings = list(info.warnings)

    events = quantize(part.notes, info.ticks_per_beat, opts.quantize)
    if not events:
        raise ValueError("선택한 트랙에 변환할 음표가 없습니다.")

    events, w = fit_range(events, instrument, tuning)
    warnings += w
    tab_events, w = assign_fingering(events, instrument, tuning, opts.fingering_preset)
    warnings += w

    ts = TimeSignature(*info.time_signature)
    measures = build_measures(tab_events, ts)

    title = (opts.title or info.title or part.name or "Untitled").strip() or "Untitled"
    meta = ScoreMeta(
        title=title,
        subtitle=f"{instrument.display_name} · {tuning.display_name}",
        tempo_bpm=info.tempo_bpm,
        key_signature=info.key_signature,
    )
    source = build_lilypond(measures, ts, instrument, tuning, meta)
    pdf = render_pdf(source) if render else None

    return ConvertResult(
        lilypond_source=source,
        pdf=pdf,
        warnings=warnings,
        stats={
            "measures": len(measures),
            "events": len(tab_events),
            "notes": sum(len(e.notes) for e in tab_events),
        },
    )
