/**
 * Browser-native MIDI -> Staff + TAB -> PDF engine for static hosting (GitHub Pages).
 *
 * Mirrors the Python backend pipeline 1-to-1:
 *   1. Binary Standard MIDI parser (Type 0 & Type 1, drum channel 10 excluded)
 *   2. Grid quantizer (1/8, 1/16, 1/32) & chord grouping
 *   3. Playable range fitter + Drop D range detection
 *   4. Viterbi DP fingering optimizer (balanced, low_position, minimal_movement, prefer_34_strings)
 *   5. Measure splitter, beat-aware rhythm decomposition, rests & ties
 *   6. High-DPI A4 Staff + TAB engraver + zero-dependency multi-page PDF 1.4 generator
 */
(function (global) {
  "use strict";

  // ------------------------------------------------------------------
  // 1. Instruments & Tunings
  // ------------------------------------------------------------------
  const INSTRUMENTS = {
    bass4: {
      key: "bass4",
      name: "베이스 (4현)",
      strings: 4,
      maxFret: 20,
      clef: "bass_8",
      maxSpan: 4,
      defaultTuning: "E_STANDARD",
      tunings: {
        E_STANDARD: {
          key: "E_STANDARD",
          name: "E Standard (E A D G)",
          openStrings: [28, 33, 38, 43],
          notesLabel: "E1 – A1 – D2 – G2",
        },
        EB_STANDARD: {
          key: "EB_STANDARD",
          name: "Eb Standard (Eb Ab Db Gb)",
          openStrings: [27, 32, 37, 42],
          notesLabel: "Eb1 – Ab1 – Db2 – Gb2",
        },
        DROP_D: {
          key: "DROP_D",
          name: "Drop D (D A D G)",
          openStrings: [26, 33, 38, 43],
          notesLabel: "D1 – A1 – D2 – G2",
        },
      },
    },
    guitar6: {
      key: "guitar6",
      name: "기타 (6현)",
      strings: 6,
      maxFret: 22,
      clef: "treble_8",
      maxSpan: 4,
      defaultTuning: "E_STANDARD",
      tunings: {
        E_STANDARD: {
          key: "E_STANDARD",
          name: "E Standard (E A D G B E)",
          openStrings: [40, 45, 50, 55, 59, 64],
          notesLabel: "E2 – A2 – D3 – G3 – B3 – E4",
        },
        EB_STANDARD: {
          key: "EB_STANDARD",
          name: "Eb Standard (Eb Ab Db Gb Bb Eb)",
          openStrings: [39, 44, 49, 54, 58, 63],
          notesLabel: "Eb2 – Ab2 – Db3 – Gb3 – Bb3 – Eb4",
        },
        DROP_D: {
          key: "DROP_D",
          name: "Drop D (D A D G B E)",
          openStrings: [38, 45, 50, 55, 59, 64],
          notesLabel: "D2 – A2 – D3 – G3 – B3 – E4",
        },
      },
    },
  };

  const SAMPLES_META = [
    {
      key: "demo_bass",
      file: "samples/demo_bass.mid",
      filename: "demo_bass.mid",
      label: "베이스 4현 그루브 샘플",
      description: "E minor 8마디 베이스 라인 (E Standard)",
    },
    {
      key: "demo_guitar",
      file: "samples/demo_guitar.mid",
      filename: "demo_guitar.mid",
      label: "기타 6현 아르페지오 & 코드 샘플",
      description: "아르페지오 · 스트럼 코드 · 멜로디 10마디",
    },
    {
      key: "demo_drop_d",
      file: "samples/demo_drop_d.mid",
      filename: "demo_drop_d.mid",
      label: "Drop D 리프 & 파워코드 샘플 (기타 + 베이스)",
      description: "D minor 파워코드 리프 8마디 (Drop D 튜닝 대응)",
    },
    {
      key: "demo_band",
      file: "samples/demo_band.mid",
      filename: "demo_band.mid",
      label: "밴드 멀티트랙 샘플 (기타 + 베이스 + 드럼)",
      description: "원하는 파트를 골라 TAB으로 변환 (드럼 자동 제외)",
    },
  ];

  const GM_FAMILIES = [
    "Piano", "Chromatic Percussion", "Organ", "Guitar", "Bass", "Strings",
    "Ensemble", "Brass", "Reed", "Pipe", "Synth Lead", "Synth Pad",
    "Synth Effects", "Ethnic", "Percussive", "Sound Effects",
  ];

  const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

  function midiNoteName(pitch) {
    return NOTE_NAMES[pitch % 12] + (Math.floor(pitch / 12) - 1);
  }

  // Exact integer ticks in units of 1/16th of a quarter note (= 64th note = 1 unit, quarter note = 16 units)
  const Q_UNITS = 16;
  const GRIDS = {
    "1/8": 8,
    "1/16": 4,
    "1/32": 2,
  };

  // Notatable durations in Q_UNITS (4*16=64 down to 1)
  const NOTATABLE = [96, 64, 48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];

  // ------------------------------------------------------------------
  // 2. Standard MIDI Binary Parser
  // ------------------------------------------------------------------
  const MAJOR_KEYS = {
    "-7": "Cb", "-6": "Gb", "-5": "Db", "-4": "Ab", "-3": "Eb", "-2": "Bb", "-1": "F",
    "0": "C", "1": "G", "2": "D", "3": "A", "4": "E", "5": "B", "6": "F#", "7": "C#",
  };
  const MINOR_KEYS = {
    "-7": "Abm", "-6": "Ebm", "-5": "Bbm", "-4": "Fm", "-3": "Cm", "-2": "Gm", "-1": "Dm",
    "0": "Am", "1": "Em", "2": "Bm", "3": "F#m", "4": "C#m", "5": "G#m", "6": "D#m", "7": "A#m",
  };

  function decodeUtf8(bytes) {
    try {
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/\0/g, "").trim();
    } catch (_) {
      return String.fromCharCode.apply(null, Array.from(bytes)).trim();
    }
  }

  function parseMidiBuffer(arrayBuffer) {
    const u8 = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    if (u8.length < 14 || String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) !== "MThd") {
      throw new Error("유효한 MIDI 파일이 아닙니다 (MThd 헤더 없음).");
    }
    const headerLen = view.getUint32(4);
    const format = view.getUint16(8);
    const numTracks = view.getUint16(10);
    const division = view.getUint16(12);
    if (format === 2) {
      throw new Error("MIDI Type 2(비동기 다중 시퀀스)는 지원하지 않습니다.");
    }
    if (division & 0x8000) {
      throw new Error("SMPTE 타임코드 기반 MIDI는 지원하지 않습니다.");
    }
    const ticksPerBeat = division;

    let pos = 8 + headerLen;
    const tempos = [];
    const timeSigs = [];
    let keySig = null;
    let title = null;
    const warnings = [];
    const partsMap = new Map();
    const trackNames = new Map();
    const programs = new Map();

    function readVarLen(state) {
      let val = 0;
      for (let i = 0; i < 4; i++) {
        if (state.p >= state.end) break;
        const b = u8[state.p++];
        val = (val << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) break;
      }
      return val;
    }

    for (let tIdx = 0; tIdx < numTracks && pos + 8 <= u8.length; tIdx++) {
      const chunkId = String.fromCharCode(u8[pos], u8[pos + 1], u8[pos + 2], u8[pos + 3]);
      const chunkLen = view.getUint32(pos + 4);
      pos += 8;
      const trackEnd = Math.min(u8.length, pos + chunkLen);
      if (chunkId !== "MTrk") {
        pos = trackEnd;
        continue;
      }

      const st = { p: pos, end: trackEnd };
      let tick = 0;
      let runningStatus = 0;
      const active = new Map();

      while (st.p < st.end) {
        tick += readVarLen(st);
        if (st.p >= st.end) break;
        let status = u8[st.p];
        if (status < 0x80) {
          if (!runningStatus) {
            st.p++;
            continue;
          }
          status = runningStatus;
        } else {
          st.p++;
          if (status < 0xf0) runningStatus = status;
        }

        if (status === 0xff) {
          if (st.p >= st.end) break;
          const metaType = u8[st.p++];
          const len = readVarLen(st);
          const dataStart = st.p;
          st.p = Math.min(st.end, st.p + len);
          if (metaType === 0x51 && len === 3 && dataStart + 3 <= st.end) {
            const mpqn = (u8[dataStart] << 16) | (u8[dataStart + 1] << 8) | u8[dataStart + 2];
            if (mpqn > 0) tempos.push([tick, mpqn]);
          } else if (metaType === 0x58 && len >= 2 && dataStart + 2 <= st.end) {
            const num = u8[dataStart];
            const den = 1 << u8[dataStart + 1];
            timeSigs.push([tick, num, den]);
          } else if (metaType === 0x59 && len >= 2 && dataStart + 2 <= st.end && keySig === null) {
            let sf = u8[dataStart];
            if (sf > 127) sf -= 256;
            const mi = u8[dataStart + 1];
            keySig = (mi ? MINOR_KEYS : MAJOR_KEYS)[String(sf)] || null;
          } else if (metaType === 0x03) {
            const name = decodeUtf8(u8.subarray(dataStart, dataStart + len));
            if (!trackNames.has(tIdx)) trackNames.set(tIdx, name);
            if (tIdx === 0 && name && title === null) title = name;
          }
          continue;
        }

        if (status === 0xf0 || status === 0xf7) {
          const len = readVarLen(st);
          st.p = Math.min(st.end, st.p + len);
          continue;
        }

        const high = status & 0xf0;
        const ch = status & 0x0f;
        const d1 = st.p < st.end ? u8[st.p++] : 0;
        const d2 = (high === 0xc0 || high === 0xd0) ? 0 : (st.p < st.end ? u8[st.p++] : 0);

        if (ch === 9) continue; // Drum channel 10 ignored

        const partKey = `${tIdx}:${ch}`;
        if (high === 0xc0) {
          if (!programs.has(partKey)) programs.set(partKey, d1);
        } else if (high === 0x90 && d2 > 0) {
          const aKey = `${ch}:${d1}`;
          if (!active.has(aKey)) active.set(aKey, []);
          active.get(aKey).push([tick, d2]);
        } else if (high === 0x80 || (high === 0x90 && d2 === 0)) {
          const aKey = `${ch}:${d1}`;
          const stack = active.get(aKey);
          if (stack && stack.length > 0) {
            const [start, vel] = stack.shift();
            if (tick > start) {
              if (!partsMap.has(partKey)) {
                partsMap.set(partKey, { id: partKey, trackIndex: tIdx, channel: ch, name: "", program: null, notes: [] });
              }
              partsMap.get(partKey).notes.push({ pitch: d1, start, end: tick, velocity: vel });
            }
          }
        }
      }

      // Close dangling note_on events
      for (const [aKey, stack] of active.entries()) {
        const [chStr, pitchStr] = aKey.split(":");
        const ch = Number(chStr);
        const pitch = Number(pitchStr);
        const partKey = `${tIdx}:${ch}`;
        for (const [start, vel] of stack) {
          const end = Math.max(tick, start + Math.max(1, Math.floor(ticksPerBeat / 4)));
          if (!partsMap.has(partKey)) {
            partsMap.set(partKey, { id: partKey, trackIndex: tIdx, channel: ch, name: "", program: null, notes: [] });
          }
          partsMap.get(partKey).notes.push({ pitch, start, end, velocity: vel });
        }
      }
      pos = trackEnd;
    }

    const parts = Array.from(partsMap.values()).sort(
      (a, b) => a.trackIndex - b.trackIndex || a.channel - b.channel
    );
    for (const part of parts) {
      part.name = trackNames.get(part.trackIndex) || "";
      part.program = programs.has(part.id) ? programs.get(part.id) : null;
      part.notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    }

    tempos.sort((a, b) => a[0] - b[0]);
    timeSigs.sort((a, b) => a[0] - b[0]);

    let tempoBpm = 120.0;
    if (tempos.length > 0) {
      const t0 = tempos[0][0];
      const sameTick = tempos.filter((x) => x[0] === t0);
      tempoBpm = Math.round((60000000 / sameTick[sameTick.length - 1][1]) * 100) / 100;
    }

    let ts = [4, 4];
    if (timeSigs.length > 0) {
      const s0 = timeSigs[0][0];
      const sameTick = timeSigs.filter((x) => x[0] === s0);
      const [, num, den] = sameTick[sameTick.length - 1];
      if (![1, 2, 4, 8, 16, 32].includes(den) || num < 1) {
        warnings.push(`비표준 박자표(${num}/${den})를 4/4로 대체했습니다.`);
      } else {
        ts = [num, den];
      }
    }

    if (new Set(tempos.map((t) => t[1])).size > 1) {
      warnings.push("템포 변경이 있습니다. 첫 템포만 악보에 표기됩니다.");
    }
    if (new Set(timeSigs.map((t) => `${t[1]}/${t[2]}`)).size > 1) {
      warnings.push("박자표 변경이 있습니다. 첫 박자표 기준으로 마디를 나눕니다.");
    }

    return { ticksPerBeat, tempoBpm, timeSignature: ts, keySignature: keySig, title, parts, warnings };
  }

  function suggestInstrument(part) {
    if (part.program !== null) {
      if (part.program >= 32 && part.program <= 39) return "bass4";
      if (part.program >= 24 && part.program <= 31) return "guitar6";
    }
    const lname = (part.name || "").toLowerCase();
    if (lname.includes("bass") || lname.includes("베이스")) return "bass4";
    if (lname.includes("guitar") || lname.includes("gtr") || lname.includes("기타")) return "guitar6";
    if (part.notes.length > 0) {
      const sorted = part.notes.map((n) => n.pitch).sort((a, b) => a - b);
      const med = sorted[Math.floor(sorted.length / 2)];
      if (med < 48) return "bass4";
    }
    return "guitar6";
  }

  function suggestTuning(part, instKey) {
    const lname = (part.name || "").toLowerCase();
    if (lname.includes("drop d") || lname.includes("drop-d") || lname.includes("드롭 d") || lname.includes("드랍 d")) {
      return "DROP_D";
    }
    if (
      lname.includes("eb standard") || lname.includes("eb tuning") || lname.includes("eb ab db gb") ||
      lname.includes("half step") || lname.includes("half-step") || lname.includes("반음 다운") || lname.includes("반음다운")
    ) {
      return "EB_STANDARD";
    }
    if (part.notes.length === 0) return "E_STANDARD";
    const low = Math.min.apply(null, part.notes.map((n) => n.pitch));
    if (instKey === "bass4") {
      if (low === 26) return "DROP_D";
      if (low === 27) return "EB_STANDARD";
    }
    if (instKey === "guitar6") {
      if (low === 38) return "DROP_D";
      if (low === 39) return "EB_STANDARD";
    }
    return "E_STANDARD";
  }

  function summarizePart(part) {
    const pitches = part.notes.map((n) => n.pitch);
    const low = pitches.length ? Math.min.apply(null, pitches) : null;
    const high = pitches.length ? Math.max.apply(null, pitches) : null;
    const inst = suggestInstrument(part);
    return {
      id: part.id,
      track_index: part.trackIndex,
      channel: part.channel + 1,
      name: part.name || `Track ${part.trackIndex + 1}`,
      program: part.program,
      family: part.program !== null ? GM_FAMILIES[Math.floor(part.program / 8)] || "Unknown" : "Unknown",
      note_count: part.notes.length,
      lowest: low,
      highest: high,
      lowest_name: low !== null ? midiNoteName(low) : null,
      highest_name: high !== null ? midiNoteName(high) : null,
      suggested_instrument: inst,
      suggested_tuning: suggestTuning(part, inst),
    };
  }

  // ------------------------------------------------------------------
  // 3. Quantizer & Range Fitter
  // ------------------------------------------------------------------
  function snapUnits(ticks, ticksPerBeat, gridUnits) {
    const rawUnits = (ticks * Q_UNITS) / ticksPerBeat;
    return Math.round(rawUnits / gridUnits) * gridUnits;
  }

  function quantizeNotes(notes, ticksPerBeat, gridName) {
    const grid = GRIDS[gridName] || 4;
    const minRaw = (grid * ticksPerBeat) / (Q_UNITS * 4);
    const byOnset = new Map();

    for (const n of notes) {
      if (n.end - n.start < minRaw) continue;
      const start = snapUnits(n.start, ticksPerBeat, grid);
      let end = snapUnits(n.end, ticksPerBeat, grid);
      if (end <= start) end = start + grid;
      if (!byOnset.has(start)) byOnset.set(start, new Map());
      const pitchMap = byOnset.get(start);
      pitchMap.set(n.pitch, Math.max(pitchMap.get(n.pitch) || 0, end));
    }

    const onsets = Array.from(byOnset.keys()).sort((a, b) => a - b);
    const events = [];
    for (let i = 0; i < onsets.length; i++) {
      const start = onsets[i];
      const pitchMap = byOnset.get(start);
      let end = Math.max.apply(null, Array.from(pitchMap.values()));
      if (i + 1 < onsets.length) end = Math.min(end, onsets[i + 1]);
      const pitches = Array.from(pitchMap.keys()).sort((a, b) => a - b);
      events.push({ start, duration: end - start, pitches });
    }
    return events;
  }

  function fitRange(events, instrument, tuning) {
    const warnings = [];
    const low = Math.min.apply(null, tuning.openStrings);
    const high = Math.max.apply(null, tuning.openStrings) + instrument.maxFret;
    const allPitches = [];
    for (const e of events) for (const p of e.pitches) allPitches.push(p);
    if (allPitches.length === 0) return { events, warnings };

    const inRange = allPitches.filter((p) => p >= low && p <= high).length;
    let shift = 0;
    if (inRange / allPitches.length < 0.8) {
      let bestScore = -1;
      for (const s of [0, -1, 1, -2, 2, -3, 3]) {
        const score = allPitches.filter((p) => p + s * 12 >= low && p + s * 12 <= high).length;
        if (score > bestScore) {
          bestScore = score;
          shift = s;
        }
      }
    }
    if (shift !== 0) {
      warnings.push(`악기 음역에 맞추기 위해 전체를 ${Math.abs(shift)}옥타브 ${shift > 0 ? "올려서" : "내려서"} 배치했습니다.`);
    }

    let folded = 0;
    let dropped = 0;
    const result = [];
    for (const e of events) {
      const set = new Set();
      for (let p of e.pitches) {
        p += shift * 12;
        if (p < low || p > high) {
          folded++;
          while (p < low) p += 12;
          while (p > high) p -= 12;
        }
        set.add(p);
      }
      let ordered = Array.from(set).sort((a, b) => a - b);
      if (ordered.length > instrument.strings) {
        const keep = [ordered[0]].concat(ordered.slice(-(instrument.strings - 1)));
        dropped += ordered.length - keep.length;
        ordered = keep;
      }
      result.push({ start: e.start, duration: e.duration, pitches: ordered });
    }

    if (folded > 0) {
      warnings.push(`음역을 벗어난 ${folded}개 음을 옥타브 이동했습니다.`);
      const shifted = allPitches.map((p) => p + shift * 12);
      const ebStd = instrument.tunings.EB_STANDARD;
      const dropD = instrument.tunings.DROP_D;
      if (tuning.key === "E_STANDARD") {
        const ebLow = ebStd ? Math.min.apply(null, ebStd.openStrings) : null;
        const dropLow = dropD ? Math.min.apply(null, dropD.openStrings) : null;
        if (ebLow !== null && shifted.some((p) => p >= ebLow && p < low) && !shifted.some((p) => p < ebLow)) {
          warnings.push("낮은 Eb(D#) 음이 포함되어 있습니다. Eb Standard (반음 다운) 튜닝을 선택하면 원음 그대로 연주할 수 있습니다.");
        } else if (dropLow !== null && shifted.some((p) => p >= dropLow && p < low)) {
          warnings.push("낮은 D/D# 음이 포함되어 있습니다. Drop D 튜닝을 선택하면 원음 그대로 연주할 수 있습니다.");
        }
      } else if (tuning.key === "EB_STANDARD" && dropD) {
        const dropLow = Math.min.apply(null, dropD.openStrings);
        if (shifted.some((p) => p >= dropLow && p < low)) {
          warnings.push("낮은 D 음이 포함되어 있습니다. Drop D 튜닝을 선택하면 원음 그대로 연주할 수 있습니다.");
        }
      }
    }
    if (dropped > 0) {
      warnings.push(`동시에 칠 수 있는 현 수를 초과한 ${dropped}개 음을 제외했습니다.`);
    }
    return { events: result, warnings };
  }

  // ------------------------------------------------------------------
  // 4. Viterbi DP Fingering Optimizer
  // ------------------------------------------------------------------
  const PRESETS = {
    balanced: { fretHeight: 0.08, highFret: 0.4, highFretThreshold: 12, span: 0.4, chordGap: 0.8, openBonus: 0.3, openTrans: 0.3, openFretScale: 0.0, moveSmall: 0.25, moveLarge: 1.0, stringJump: 0.15, restRelief: 0.5, string1Penalty: 0.0, string2Penalty: 0.0, preferredStringBonus: 0.0 },
    low_position: { fretHeight: 0.25, highFret: 1.0, highFretThreshold: 12, span: 0.4, chordGap: 0.8, openBonus: 0.3, openTrans: 0.3, openFretScale: 0.0, moveSmall: 0.25, moveLarge: 1.0, stringJump: 0.15, restRelief: 0.5, string1Penalty: 0.0, string2Penalty: 0.0, preferredStringBonus: 0.0 },
    minimal_movement: { fretHeight: 0.03, highFret: 0.4, highFretThreshold: 12, span: 0.4, chordGap: 0.8, openBonus: 0.3, openTrans: 0.3, openFretScale: 0.0, moveSmall: 0.5, moveLarge: 2.0, stringJump: 0.15, restRelief: 0.5, string1Penalty: 0.0, string2Penalty: 0.0, preferredStringBonus: 0.0 },
    prefer_34_strings: { fretHeight: 0.02, highFret: 0.2, highFretThreshold: 15, span: 0.4, chordGap: 0.8, openBonus: 0.15, openTrans: 0.3, openFretScale: 0.16, moveSmall: 0.3, moveLarge: 1.2, stringJump: 0.15, restRelief: 0.5, string1Penalty: 2.6, string2Penalty: 1.9, preferredStringBonus: 0.2 },
  };

  function calcSpan(frets) {
    const fretted = frets.filter((f) => f > 0);
    return fretted.length ? Math.max.apply(null, fretted) - Math.min.apply(null, fretted) : 0;
  }

  function chordCandidates(pitches, tuning, maxFret, maxSpan) {
    const options = pitches.map((p) => {
      const list = [];
      tuning.openStrings.forEach((openP, s) => {
        const f = p - openP;
        if (f >= 0 && f <= maxFret) list.push([s, f]);
      });
      return list;
    });
    const results = [];
    const used = new Set();
    const acc = [];

    function rec(i) {
      if (calcSpan(acc.map((x) => x[1])) > maxSpan) return;
      if (i === pitches.length) {
        results.push(acc.slice());
        return;
      }
      for (const [s, f] of options[i]) {
        if (!used.has(s)) {
          used.add(s);
          acc.push([s, f]);
          rec(i + 1);
          acc.pop();
          used.delete(s);
        }
      }
    }
    rec(0);
    return results;
  }

  function combinations(arr, k) {
    const out = [];
    function helper(start, combo) {
      if (combo.length === k) {
        out.push(combo.slice());
        return;
      }
      for (let i = start; i < arr.length; i++) {
        combo.push(arr[i]);
        helper(i + 1, combo);
        combo.pop();
      }
    }
    helper(0, []);
    return out;
  }

  function candidatesFor(pitches, instrument, tuning) {
    for (const span of [instrument.maxSpan, instrument.maxSpan + 3]) {
      const cands = chordCandidates(pitches, tuning, instrument.maxFret, span);
      if (cands.length) return [pitches, cands];
    }
    const lowest = pitches[0];
    const highest = pitches[pitches.length - 1];
    for (let k = pitches.length - 1; k > 0; k--) {
      const subs = combinations(pitches, k).sort((a, b) => {
        const sa = (a.includes(lowest) ? 0 : 2) + (a.includes(highest) ? 0 : 1);
        const sb = (b.includes(lowest) ? 0 : 2) + (b.includes(highest) ? 0 : 1);
        return sa - sb;
      });
      for (const sub of subs) {
        const cands = chordCandidates(sub, tuning, instrument.maxFret, instrument.maxSpan + 3);
        if (cands.length) return [sub, cands];
      }
    }
    return [[], []];
  }

  function handPos(c) {
    const fretted = c.map((x) => x[1]).filter((f) => f > 0);
    return fretted.length ? Math.min.apply(null, fretted) : null;
  }

  function meanString(c) {
    return c.reduce((acc, x) => acc + x[0], 0) / c.length;
  }

  function stateCost(c, w, numStrings) {
    const frets = c.map((x) => x[1]);
    const strings = c.map((x) => x[0]);
    const skipped = strings.length > 1 ? (Math.max.apply(null, strings) - Math.min.apply(null, strings) + 1) - strings.length : 0;
    const pos = handPos(c) || 0;
    let cost = w.fretHeight * pos;
    cost += w.highFret * Math.max(0, Math.max.apply(null, frets) - w.highFretThreshold);
    cost += w.span * calcSpan(frets);
    cost += w.chordGap * skipped;
    cost -= w.openBonus * frets.filter((f) => f === 0).length;
    if (w.string1Penalty || w.string2Penalty || w.preferredStringBonus) {
      for (const s of strings) {
        const sn = numStrings - s;
        if (sn === 1) cost += w.string1Penalty;
        else if (sn === 2) cost += w.string2Penalty;
        else if (sn === 3 || sn === 4) cost -= w.preferredStringBonus;
      }
    }
    return cost;
  }

  function transCost(prev, cur, gapUnits, w) {
    const p1 = handPos(prev);
    const p2 = handPos(cur);
    let move;
    if (p1 === null || p2 === null) {
      const other = p1 === null ? (p2 || 0) : p1;
      move = w.openTrans + w.openFretScale * other;
    } else {
      const d = Math.abs(p1 - p2);
      move = w.moveSmall * Math.min(d, 3) + w.moveLarge * Math.max(0, d - 3);
    }
    if (gapUnits >= Q_UNITS) move *= w.restRelief;
    return move + w.stringJump * Math.abs(meanString(prev) - meanString(cur));
  }

  function assignFingering(events, instrument, tuning, presetName) {
    const w = PRESETS[presetName] || PRESETS.balanced;
    const numStrings = instrument.strings;
    const warnings = [];
    let dropped = 0;
    const playable = [];

    for (const e of events) {
      const [kept, cands] = candidatesFor(e.pitches, instrument, tuning);
      dropped += e.pitches.length - kept.length;
      if (!kept.length) continue;
      cands.sort((a, b) => stateCost(a, w, numStrings) - stateCost(b, w, numStrings));
      playable.push([e, kept, cands.slice(0, 48)]);
    }
    if (dropped > 0) warnings.push(`운지 배치가 불가능한 ${dropped}개 음을 제외했습니다.`);
    if (!playable.length) return { tabEvents: [], warnings };

    let costs = playable[0][2].map((c) => stateCost(c, w, numStrings));
    const backptrs = [];
    for (let t = 1; t < playable.length; t++) {
      const [prevE, , prevCands] = playable[t - 1];
      const [curE, , curCands] = playable[t];
      const gap = curE.start - (prevE.start + prevE.duration);
      const newCosts = [];
      const bp = [];
      for (const c of curCands) {
        const sc = stateCost(c, w, numStrings);
        let bestI = 0;
        let bestV = Infinity;
        for (let i = 0; i < prevCands.length; i++) {
          const v = costs[i] + transCost(prevCands[i], c, gap, w);
          if (v < bestV) {
            bestV = v;
            bestI = i;
          }
        }
        newCosts.push(bestV + sc);
        bp.push(bestI);
      }
      costs = newCosts;
      backptrs.push(bp);
    }

    let idx = 0;
    for (let i = 1; i < costs.length; i++) if (costs[i] < costs[idx]) idx = i;
    const chosen = [idx];
    for (let t = backptrs.length - 1; t >= 0; t--) {
      idx = backptrs[t][idx];
      chosen.push(idx);
    }
    chosen.reverse();

    const tabEvents = playable.map(([e, kept, cands], idxPos) => {
      const cand = cands[chosen[idxPos]];
      const notes = kept.map((pitch, k) => ({
        pitch,
        string: instrument.strings - cand[k][0],
        fret: cand[k][1],
      }));
      return { start: e.start, duration: e.duration, notes };
    });
    return { tabEvents, warnings };
  }

  // ------------------------------------------------------------------
  // 5. Measure Splitting & LilyPond Source Builder
  // ------------------------------------------------------------------
  function largestNotatable(limit) {
    for (const d of NOTATABLE) if (d <= limit) return d;
    return 1;
  }

  function getBeatLength(num, den) {
    if (den === 8 && num % 3 === 0 && num > 3) return (3 * Q_UNITS) / 2;
    return Math.max(1, Math.round((4 * Q_UNITS) / den));
  }

  function splitInMeasure(offset, dur, mlen, beat, isCommonTime) {
    const half = mlen / 2;
    const pieces = [];
    while (dur > 0) {
      let allowed;
      if (offset % beat === 0) {
        allowed = dur;
        if (isCommonTime && offset > 0 && offset < half && offset + allowed > half) {
          allowed = half - offset;
        }
      } else {
        const nextBeat = (Math.floor(offset / beat) + 1) * beat;
        allowed = Math.min(dur, nextBeat - offset);
      }
      const piece = largestNotatable(allowed);
      pieces.push(piece);
      offset += piece;
      dur -= piece;
    }
    return pieces;
  }

  function buildMeasures(tabEvents, ts) {
    const [num, den] = ts;
    const mlen = Math.round((num * 4 * Q_UNITS) / den);
    const beat = getBeatLength(num, den);
    const isCommon = num === 4 && den === 4;
    if (!tabEvents.length) return [{ items: [], fullRest: true, mlen, beat }];

    const segments = [];
    let cursor = 0;
    for (const e of tabEvents) {
      if (e.start > cursor) segments.push([cursor, e.start - cursor, null]);
      segments.push([e.start, e.duration, e.notes]);
      cursor = e.start + e.duration;
    }
    const total = Math.ceil(cursor / mlen) * mlen;
    if (total > cursor) segments.push([cursor, total - cursor, null]);

    const numMeasures = Math.max(1, Math.round(total / mlen));
    const measures = Array.from({ length: numMeasures }, () => ({ items: [], fullRest: false, mlen, beat }));

    for (const [start, dur, notes] of segments) {
      let pos = start;
      let rem = dur;
      const pending = [];
      while (rem > 0) {
        const mIdx = Math.floor(pos / mlen);
        const offset = pos - mIdx * mlen;
        const chunk = Math.min(rem, mlen - offset);
        for (const piece of splitInMeasure(offset, chunk, mlen, beat, isCommon)) {
          pending.push([mIdx, { duration: piece, notes, tie: false, tiedFromPrev: false }]);
        }
        pos += chunk;
        rem -= chunk;
      }
      if (notes !== null) {
        for (let i = 0; i < pending.length - 1; i++) {
          pending[i][1].tie = true;
          pending[i + 1][1].tiedFromPrev = true;
        }
      }
      for (const [mIdx, item] of pending) {
        if (measures[mIdx]) measures[mIdx].items.push(item);
      }
    }

    for (const m of measures) {
      if (m.items.every((i) => i.notes === null)) {
        m.items = [];
        m.fullRest = true;
      }
    }
    return measures;
  }

  // LilyPond source string (for the "LilyPond 코드" viewer)
  const LY_SHARP = ["c", "cis", "d", "dis", "e", "f", "fis", "g", "gis", "a", "ais", "b"];
  const LY_FLAT = ["c", "des", "d", "ees", "e", "f", "ges", "g", "aes", "a", "bes", "b"];
  const LY_NEUTRAL = ["c", "cis", "d", "ees", "e", "f", "fis", "g", "gis", "a", "bes", "b"];
  const FLAT_KEYS = new Set(["F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb", "Dm", "Gm", "Cm", "Fm", "Bbm", "Ebm", "Abm"]);
  const LY_DUR = {
    64: "1", 96: "1.", 32: "2", 48: "2.", 16: "4", 24: "4.",
    8: "8", 12: "8.", 4: "16", 6: "16.", 2: "32", 3: "32.", 1: "64",
  };

  function lyPitch(pitch, spelling) {
    const oct = Math.floor(pitch / 12) - 4;
    const marks = oct > 0 ? "'".repeat(oct) : ",".repeat(-oct);
    return spelling[pitch % 12] + marks;
  }

  function buildLilypondSource(measures, ts, instrument, tuning, meta) {
    const spelling = meta.keySignature ? (FLAT_KEYS.has(meta.keySignature) ? LY_FLAT : LY_SHARP) : LY_NEUTRAL;
    const fullRest = ts[0] === 4 && ts[1] === 4 ? "R1" : `R1*${ts[0]}/${ts[1]}`;
    const bars = measures.map((m, idx) => {
      if (m.fullRest) return `  ${fullRest} | % ${idx + 1}`;
      const body = m.items.map((it) => {
        const d = LY_DUR[it.duration] || "16";
        if (!it.notes) return `r${d}`;
        const tie = it.tie ? "~" : "";
        if (it.notes.length === 1) {
          return `${lyPitch(it.notes[0].pitch, spelling)}${d}\\${it.notes[0].string}${tie}`;
        }
        const inner = it.notes.map((n) => `${lyPitch(n.pitch, spelling)}\\${n.string}`).join(" ");
        return `<${inner}>${d}${tie}`;
      }).join(" ");
      return `  ${body} |${idx + 1 < measures.length ? ((idx + 1) % 4 === 0 ? " \\break" : " \\noBreak") : ""} % ${idx + 1}`;
    });
    const tuningSpelling = tuning.key === "EB_STANDARD" ? LY_FLAT : LY_SHARP;
    const tuningStr = tuning.openStrings.map((p) => lyPitch(p, tuningSpelling)).join(" ");
    let pieceLine = "";
    if (tuning.key === "DROP_D") {
      pieceLine = `  piece = "Tuning: Drop D (${instrument.strings}번현 = D)"\n`;
    } else if (tuning.key === "EB_STANDARD") {
      pieceLine = `  piece = "Tuning: ${tuning.name}"\n`;
    }
    return `\\version "2.24.0"\n\\header {\n  title = "${meta.title.replace(/"/g, '\\"')}"\n  subtitle = "${meta.subtitle.replace(/"/g, '\\"')}"\n${pieceLine}  tagline = "Generated by TAB Generator"\n}\n\nmusic = {\n  \\time ${ts[0]}/${ts[1]}\n  \\tempo 4 = ${Math.round(meta.tempoBpm)}\n${bars.join("\n")}\n  \\bar "|."\n}\n\n\\score {\n  \\new StaffGroup <<\n    \\new Staff \\with { \\omit StringNumber } { \\clef "${instrument.clef}" \\music }\n    \\new TabStaff \\with { stringTunings = \\stringTuning <${tuningStr}> } { \\music }\n  >>\n}\n`;
  }

  // ------------------------------------------------------------------
  // 6. High-DPI A4 Staff + TAB Engraver & Native PDF 1.4 Generator
  // ------------------------------------------------------------------
  // Pitch spelling table: [letterIndex 0..6 (C..B), accidental (-1, 0, +1)]
  const SPELL_SHARP = [[0,0],[0,1],[1,0],[1,1],[2,0],[3,0],[3,1],[4,0],[4,1],[5,0],[5,1],[6,0]];
  const SPELL_FLAT  = [[0,0],[1,-1],[1,0],[2,-1],[2,0],[3,0],[4,-1],[4,0],[5,-1],[5,0],[6,-1],[6,0]];
  const SPELL_NEUT  = [[0,0],[0,1],[1,0],[2,-1],[2,0],[3,0],[3,1],[4,0],[4,1],[5,0],[6,-1],[6,0]];

  const KEY_SIG_FIFTHS = {
    Cb: -7, Gb: -6, Db: -5, Ab: -4, Eb: -3, Bb: -2, F: -1, C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, "F#": 6, "C#": 7,
    Abm: -7, Ebm: -6, Bbm: -5, Fm: -4, Cm: -3, Gm: -2, Dm: -1, Am: 0, Em: 1, Bm: 2, "F#m": 3, "C#m": 4, "G#m": 5, "D#m": 6, "A#m": 7,
  };
  // Order of sharp/flat letters (C=0..B=6)
  const SHARP_LETTERS = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B
  const FLAT_LETTERS  = [6, 2, 5, 1, 4, 0, 3]; // B E A D G C F
  // Staff position (0 = bottom line, 8 = top line) of key-signature symbols
  const TREBLE_SHARP_POS = [8, 5, 9, 6, 3, 7, 4];
  const TREBLE_FLAT_POS  = [4, 7, 3, 6, 2, 5, 1];
  const BASS_SHARP_POS   = [6, 3, 7, 4, 1, 5, 2];
  const BASS_FLAT_POS    = [2, 5, 1, 4, 0, 3, -1];

  // Duration metadata: { base: 1|2|4|8|16|32|64, dotted: bool, beams: 0..4 }
  const DUR_INFO = {
    96: { base: 1, dotted: true, beams: 0 },
    64: { base: 1, dotted: false, beams: 0 },
    48: { base: 2, dotted: true, beams: 0 },
    32: { base: 2, dotted: false, beams: 0 },
    24: { base: 4, dotted: true, beams: 0 },
    16: { base: 4, dotted: false, beams: 0 },
    12: { base: 8, dotted: true, beams: 1 },
    8:  { base: 8, dotted: false, beams: 1 },
    6:  { base: 16, dotted: true, beams: 2 },
    4:  { base: 16, dotted: false, beams: 2 },
    3:  { base: 32, dotted: true, beams: 3 },
    2:  { base: 32, dotted: false, beams: 3 },
    1:  { base: 64, dotted: false, beams: 4 },
  };

  function staffPosition(pitch, clef, spellTable) {
    const oct = Math.floor(pitch / 12) - 1;
    const [letter, acc] = spellTable[pitch % 12];
    const soundingStep = oct * 7 + letter;
    const writtenStep = soundingStep + 7; // both treble_8 and bass_8 write 1 octave above sounding
    const bottomLineStep = clef === "bass_8" ? 18 : 30; // G2 = 18, E4 = 30
    return { pos: writtenStep - bottomLineStep, step: writtenStep, letter, acc };
  }

  function defaultKeyAccidental(letter, fifths) {
    if (fifths > 0 && SHARP_LETTERS.slice(0, fifths).includes(letter)) return 1;
    if (fifths < 0 && FLAT_LETTERS.slice(0, -fifths).includes(letter)) return -1;
    return 0;
  }

  const BARS_PER_LINE = 4;

  function measureWeight(m) {
    if (m.fullRest) return 4.0;
    let raw = 0;
    for (const it of m.items) {
      raw += Math.max(0.65, Math.pow(it.duration / Q_UNITS, 0.52) * 1.4);
    }
    // Blend base width + note-density weight so 4 measures stay balanced on one line
    return 4.0 + Math.min(8.0, raw * 0.55);
  }

  function paginateSystems(measures) {
    // Strictly group 4 measures per line (remaining 1..3 measures on final line)
    const systems = [];
    for (let i = 0; i < measures.length; i += BARS_PER_LINE) {
      const line = [];
      for (let j = i; j < Math.min(measures.length, i + BARS_PER_LINE); j++) {
        line.push({ measure: measures[j], index: j });
      }
      systems.push(line);
    }

    const pages = [];
    let idx = 0;
    while (idx < systems.length) {
      const perPage = pages.length === 0 ? 6 : 7;
      pages.push(systems.slice(idx, idx + perPage));
      idx += perPage;
    }
    return pages;
  }

  function drawNotehead(ctx, x, y, filled) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.32);
    ctx.beginPath();
    ctx.ellipse(0, 0, 4.1, 3.0, 0, 0, Math.PI * 2);
    if (filled) {
      ctx.fill();
    } else {
      ctx.lineWidth = 1.65;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawWholeNote(ctx, x, y) {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, 4.9, 3.2, 0, 0, Math.PI * 2);
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
  }

  function drawRest(ctx, x, staffTop, staffSpace, info) {
    const midY = staffTop + 2 * staffSpace;
    ctx.save();
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = "#0f172a";
    if (info.base === 1) {
      ctx.fillRect(x - 6, staffTop + staffSpace, 12, staffSpace * 0.55);
    } else if (info.base === 2) {
      ctx.fillRect(x - 6, midY - staffSpace * 0.55, 12, staffSpace * 0.55);
    } else if (info.base === 4) {
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.moveTo(x - 2, midY - 10);
      ctx.lineTo(x + 3, midY - 4);
      ctx.lineTo(x - 3, midY + 2);
      ctx.lineTo(x + 2, midY + 7);
      ctx.quadraticCurveTo(x - 4, midY + 10, x - 1, midY + 13);
      ctx.stroke();
    } else {
      const count = info.beams || 1;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(x + 3, midY - 6 - (count - 1) * 4);
      ctx.lineTo(x - 3, midY + 10);
      ctx.stroke();
      for (let b = 0; b < count; b++) {
        const by = midY - 5 - b * 5;
        ctx.beginPath();
        ctx.arc(x - 1.5, by, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x - 1, by + 1);
        ctx.quadraticCurveTo(x + 1.5, by + 2, x + 3 - b * 1.1, by - 1);
        ctx.stroke();
      }
    }
    if (info.dotted) {
      ctx.beginPath();
      ctx.arc(x + 9, staffTop + 1.5 * staffSpace, 1.9, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawClef(ctx, x, staffTop, staffSpace, clef) {
    ctx.save();
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = "#0f172a";
    if (clef === "treble_8") {
      // Crisp stylized G-clef + octave "8" below
      ctx.font = "44px Georgia, 'Times New Roman', serif";
      ctx.fillText("𝄞", x - 2, staffTop + 3.65 * staffSpace);
      // Fallback/reinforcement if OS lacks U+1D11E glyph width: check measureText
      if (ctx.measureText("𝄞").width < 6) {
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(x + 8, staffTop + 4.6 * staffSpace);
        ctx.lineTo(x + 8, staffTop - 0.6 * staffSpace);
        ctx.bezierCurveTo(x + 17, staffTop - 0.3 * staffSpace, x + 16, staffTop + 1.8 * staffSpace, x + 5, staffTop + 2.3 * staffSpace);
        ctx.bezierCurveTo(x - 3, staffTop + 2.8 * staffSpace, x - 1, staffTop + 4.1 * staffSpace, x + 9, staffTop + 3.9 * staffSpace);
        ctx.bezierCurveTo(x + 16, staffTop + 3.7 * staffSpace, x + 15, staffTop + 2.5 * staffSpace, x + 9, staffTop + 2.6 * staffSpace);
        ctx.stroke();
      }
      ctx.font = "italic bold 10px Georgia, serif";
      ctx.textAlign = "center";
      ctx.fillText("8", x + 9, staffTop + 5.3 * staffSpace);
    } else {
      // Precision F-clef (bass_8)
      const fY = staffTop + 1 * staffSpace;
      ctx.beginPath();
      ctx.arc(x + 4, fY, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(x + 4, fY);
      ctx.bezierCurveTo(x + 4, staffTop - 2, x + 17, staffTop - 1, x + 17, staffTop + 1.3 * staffSpace);
      ctx.bezierCurveTo(x + 17, staffTop + 2.7 * staffSpace, x + 8, staffTop + 3.5 * staffSpace, x + 2, staffTop + 3.9 * staffSpace);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x + 21, staffTop + 0.65 * staffSpace, 1.8, 0, Math.PI * 2);
      ctx.arc(x + 21, staffTop + 1.35 * staffSpace, 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = "italic bold 10px Georgia, serif";
      ctx.textAlign = "center";
      ctx.fillText("8", x + 10, staffTop + 5.2 * staffSpace);
    }
    ctx.restore();
  }

  function renderScoreCanvases(measures, ts, instrument, tuning, meta) {
    // A4 in logical points: 794 x 1123 at 2x DPI = 1588 x 2246 px
    const W = 794;
    const H = 1123;
    const SCALE = 2;
    const MARGIN_X = 38;
    const STAFF_SPACE = 7.4;
    const TAB_SPACE = instrument.strings === 4 ? 9.2 : 7.4;
    const STAFF_TAB_GAP = 25;

    const fifths = meta.keySignature && KEY_SIG_FIFTHS[meta.keySignature] !== undefined
      ? KEY_SIG_FIFTHS[meta.keySignature]
      : 0;
    const spellTable = fifths < 0 ? SPELL_FLAT : (fifths > 0 ? SPELL_SHARP : SPELL_NEUT);
    const pages = paginateSystems(measures);
    const canvases = [];

    pages.forEach((pageSystems, pageIdx) => {
      const canvas = document.createElement("canvas");
      canvas.width = W * SCALE;
      canvas.height = H * SCALE;
      const ctx = canvas.getContext("2d");
      ctx.scale(SCALE, SCALE);

      // White paper background
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#0f172a";
      ctx.strokeStyle = "#0f172a";

      let cursorY = 52;
      if (pageIdx === 0) {
        ctx.save();
        ctx.textAlign = "center";
        ctx.font = "bold 24px Georgia, 'Apple SD Gothic Neo', 'Noto Sans KR', serif";
        ctx.fillText(meta.title, W / 2, cursorY + 14);
        ctx.font = "600 13.5px -apple-system, 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
        ctx.fillStyle = "#334155";
        ctx.fillText(meta.subtitle, W / 2, cursorY + 36);
        ctx.restore();
        cursorY = 128;

        if (tuning.key === "DROP_D" || tuning.key === "EB_STANDARD") {
          ctx.save();
          ctx.font = "600 11.5px -apple-system, 'Apple SD Gothic Neo', sans-serif";
          ctx.fillStyle = "#0f172a";
          const tuningHeader = tuning.key === "DROP_D"
            ? `Tuning: Drop D (${instrument.strings}번현 = D)`
            : `Tuning: ${tuning.name}`;
          ctx.fillText(tuningHeader, MARGIN_X, cursorY - 24);
          ctx.restore();
        }
        // Tempo mark
        ctx.save();
        drawNotehead(ctx, MARGIN_X + 6, cursorY - 8, true);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(MARGIN_X + 10.5, cursorY - 8);
        ctx.lineTo(MARGIN_X + 10.5, cursorY - 21);
        ctx.stroke();
        ctx.font = "bold 12.5px Georgia, sans-serif";
        ctx.fillText(`= ${Math.round(meta.tempoBpm)}`, MARGIN_X + 16, cursorY - 5);
        ctx.restore();
      } else {
        ctx.save();
        ctx.font = "11px -apple-system, sans-serif";
        ctx.fillStyle = "#64748b";
        ctx.textAlign = "right";
        ctx.fillText(`${meta.title} — p.${pageIdx + 1}`, W - MARGIN_X, 34);
        ctx.restore();
        cursorY = 64;
      }

      const sysHeight = 4 * STAFF_SPACE + STAFF_TAB_GAP + (instrument.strings - 1) * TAB_SPACE;
      const sysSpacing = pageIdx === 0 ? 44 : 42;

      pageSystems.forEach((sysMeasures, sysIdx) => {
        const staffTop = cursorY;
        const staffBottom = staffTop + 4 * STAFF_SPACE;
        const tabTop = staffBottom + STAFF_TAB_GAP;
        const tabBottom = tabTop + (instrument.strings - 1) * TAB_SPACE;
        const isFirstSystem = pageIdx === 0 && sysIdx === 0;
        const isLastSystem = pageIdx === pages.length - 1 && sysIdx === pageSystems.length - 1;

        // Measure number above system start
        const firstBarNum = sysMeasures[0].index + 1;
        if (firstBarNum > 1) {
          ctx.save();
          ctx.font = "italic 10.5px Georgia, sans-serif";
          ctx.fillStyle = "#475569";
          ctx.fillText(String(firstBarNum), MARGIN_X, staffTop - 7);
          ctx.restore();
        }

        const keyWidth = fifths !== 0 ? Math.abs(fifths) * 8.5 + 6 : 0;
        const timeWidth = isFirstSystem ? 24 : 6;
        const headerEnd = MARGIN_X + 38 + keyWidth + timeWidth;
        const fullAvailW = W - MARGIN_X - headerEnd;
        const availW = sysMeasures.length < BARS_PER_LINE
          ? fullAvailW * (sysMeasures.length / BARS_PER_LINE)
          : fullAvailW;
        const sysEndX = headerEnd + availW;

        // Draw 5 staff lines & N tab lines
        ctx.lineWidth = 0.85;
        ctx.strokeStyle = "#334155";
        for (let l = 0; l < 5; l++) {
          const y = staffTop + l * STAFF_SPACE;
          ctx.beginPath();
          ctx.moveTo(MARGIN_X, y);
          ctx.lineTo(sysEndX, y);
          ctx.stroke();
        }
        for (let s = 0; s < instrument.strings; s++) {
          const y = tabTop + s * TAB_SPACE;
          ctx.beginPath();
          ctx.moveTo(MARGIN_X, y);
          ctx.lineTo(sysEndX, y);
          ctx.stroke();
        }

        // Left system connector & bracket
        ctx.strokeStyle = "#0f172a";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(MARGIN_X, staffTop);
        ctx.lineTo(MARGIN_X, tabBottom);
        ctx.stroke();
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(MARGIN_X - 4, staffTop - 2);
        ctx.lineTo(MARGIN_X - 4, tabBottom + 2);
        ctx.stroke();

        // Clef + TAB letters
        let headerX = MARGIN_X + 8;
        drawClef(ctx, headerX, staffTop, STAFF_SPACE, instrument.clef);

        ctx.save();
        ctx.font = "bold 10.5px Georgia, serif";
        ctx.textAlign = "center";
        const tabMid = (tabTop + tabBottom) / 2;
        const tabStep = instrument.strings === 4 ? 9 : 10.5;
        ctx.fillText("T", headerX + 10, tabMid - tabStep + 3.5);
        ctx.fillText("A", headerX + 10, tabMid + 3.5);
        ctx.fillText("B", headerX + 10, tabMid + tabStep + 3.5);
        ctx.restore();
        headerX += 30;

        // Key signature
        if (fifths !== 0) {
          const count = Math.abs(fifths);
          const posArr = instrument.clef === "bass_8"
            ? (fifths > 0 ? BASS_SHARP_POS : BASS_FLAT_POS)
            : (fifths > 0 ? TREBLE_SHARP_POS : TREBLE_FLAT_POS);
          ctx.save();
          ctx.font = "bold 13px Georgia, serif";
          for (let k = 0; k < count; k++) {
            const ky = staffBottom - (posArr[k] * STAFF_SPACE) / 2;
            ctx.fillText(fifths > 0 ? "♯" : "♭", headerX + k * 8.5, ky + 4.2);
          }
          ctx.restore();
          headerX += count * 8.5 + 6;
        }

        // Time signature on very first system
        if (isFirstSystem) {
          ctx.save();
          ctx.font = "bold 17px Georgia, serif";
          ctx.textAlign = "center";
          ctx.fillText(String(ts[0]), headerX + 10, staffTop + 1.85 * STAFF_SPACE);
          ctx.fillText(String(ts[1]), headerX + 10, staffTop + 3.85 * STAFF_SPACE);
          ctx.restore();
          headerX += 24;
        } else {
          headerX += 6;
        }

        // Allocate measure widths proportionally across the 4-bar line
        const weights = sysMeasures.map((sm) => measureWeight(sm.measure));
        const totalWeight = weights.reduce((a, b) => a + b, 0);

        let barX = headerX;
        let prevTieAnchor = null;

        sysMeasures.forEach((sm, mLocalIdx) => {
          const m = sm.measure;
          const mW = (availW * weights[mLocalIdx]) / totalWeight;
          const barEnd = barX + mW;

          if (m.fullRest) {
            const rx = barX + mW / 2;
            ctx.fillStyle = "#0f172a";
            ctx.fillRect(rx - 7, staffTop + STAFF_SPACE, 14, STAFF_SPACE * 0.55);
          } else {
            const itemWeights = m.items.map((it) => Math.max(0.75, Math.pow(it.duration / Q_UNITS, 0.5) * 1.8));
            const sumIW = itemWeights.reduce((a, b) => a + b, 0);
            const leftPad = 10;
            const rightPad = 6;
            const innerW = Math.max(20, mW - leftPad - rightPad);

            const accidentalState = new Map();
            const rendered = [];
            let curX = barX + leftPad;
            let curUnits = 0;

            m.items.forEach((it, itIdx) => {
              const slotW = (innerW * itemWeights[itIdx]) / sumIW;
              const x = curX + Math.min(7, slotW * 0.25);
              const info = DUR_INFO[it.duration] || DUR_INFO[16];
              const beatIdx = Math.floor(curUnits / m.beat);

              if (!it.notes) {
                drawRest(ctx, x, staffTop, STAFF_SPACE, info);
                rendered.push({ x, info, isRest: true, beatIdx });
                prevTieAnchor = null;
              } else {
                const noteSpecs = it.notes.map((n) => {
                  const sp = staffPosition(n.pitch, instrument.clef, spellTable);
                  const y = staffBottom - (sp.pos * STAFF_SPACE) / 2;
                  return { ...n, ...sp, y };
                });

                // Ledger lines on Staff
                const minPos = Math.min.apply(null, noteSpecs.map((ns) => ns.pos));
                const maxPos = Math.max.apply(null, noteSpecs.map((ns) => ns.pos));
                ctx.strokeStyle = "#0f172a";
                ctx.lineWidth = 0.95;
                for (let lp = -2; lp >= minPos; lp -= 2) {
                  const ly = staffBottom - (lp * STAFF_SPACE) / 2;
                  ctx.beginPath();
                  ctx.moveTo(x - 6.8, ly);
                  ctx.lineTo(x + 6.8, ly);
                  ctx.stroke();
                }
                for (let lp = 10; lp <= maxPos; lp += 2) {
                  const ly = staffBottom - (lp * STAFF_SPACE) / 2;
                  ctx.beginPath();
                  ctx.moveTo(x - 6.8, ly);
                  ctx.lineTo(x + 6.8, ly);
                  ctx.stroke();
                }

                // Noteheads & accidentals
                ctx.fillStyle = "#0f172a";
                noteSpecs.forEach((ns) => {
                  const expectedAcc = accidentalState.has(ns.step)
                    ? accidentalState.get(ns.step)
                    : defaultKeyAccidental(ns.letter, fifths);
                  if (ns.acc !== expectedAcc) {
                    accidentalState.set(ns.step, ns.acc);
                    ctx.save();
                    ctx.font = "bold 11px Georgia, serif";
                    const sym = ns.acc === 1 ? "♯" : (ns.acc === -1 ? "♭" : "♮");
                    ctx.fillText(sym, x - 10.5, ns.y + 3.8);
                    ctx.restore();
                  }

                  if (info.base === 1) {
                    drawWholeNote(ctx, x, ns.y);
                  } else {
                    drawNotehead(ctx, x, ns.y, info.base >= 4);
                  }

                  if (info.dotted) {
                    const dotY = ns.pos % 2 === 0 ? ns.y - STAFF_SPACE * 0.35 : ns.y;
                    ctx.beginPath();
                    ctx.arc(x + 7.0, dotY, 1.5, 0, Math.PI * 2);
                    ctx.fill();
                  }
                });

                // TAB fret numbers (hide intra-system tied continuations; parenthesize after system break)
                const isFirstOnSystem = mLocalIdx === 0 && itIdx === 0;
                if (!it.tiedFromPrev || isFirstOnSystem) {
                  ctx.save();
                  ctx.font = "bold 9.2px -apple-system, 'Helvetica Neue', Arial, sans-serif";
                  ctx.textAlign = "center";
                  ctx.textBaseline = "middle";
                  noteSpecs.forEach((ns) => {
                    const ty = tabTop + (ns.string - 1) * TAB_SPACE;
                    const label = it.tiedFromPrev ? `(${ns.fret})` : String(ns.fret);
                    const tw = ctx.measureText(label).width + 2.8;
                    ctx.fillStyle = "#ffffff";
                    ctx.fillRect(x - tw / 2, ty - 4.6, tw, 9.2);
                    ctx.fillStyle = "#0f172a";
                    ctx.fillText(label, x, ty + 0.4);
                  });
                  ctx.restore();
                }

                // Incoming tie curve
                if (it.tiedFromPrev) {
                  const startX = prevTieAnchor ? prevTieAnchor.x + 6 : barX - 8;
                  const endX = x - 6;
                  ctx.save();
                  ctx.strokeStyle = "#0f172a";
                  ctx.lineWidth = 1.3;
                  noteSpecs.forEach((ns) => {
                    const dir = ns.pos >= 4 ? -1 : 1;
                    const cy = ns.y + dir * 8;
                    ctx.beginPath();
                    ctx.moveTo(startX, ns.y + dir * 3);
                    ctx.quadraticCurveTo((startX + endX) / 2, cy, endX, ns.y + dir * 3);
                    ctx.stroke();
                  });
                  ctx.restore();
                }

                // Outgoing tie across system break
                if (it.tie && mLocalIdx === sysMeasures.length - 1 && itIdx === m.items.length - 1) {
                  ctx.save();
                  ctx.strokeStyle = "#0f172a";
                  ctx.lineWidth = 1.3;
                  noteSpecs.forEach((ns) => {
                    const dir = ns.pos >= 4 ? -1 : 1;
                    ctx.beginPath();
                    ctx.moveTo(x + 6, ns.y + dir * 3);
                    ctx.quadraticCurveTo(x + 15, ns.y + dir * 8, barEnd - 2, ns.y + dir * 3);
                    ctx.stroke();
                  });
                  ctx.restore();
                }

                const avgPos = (minPos + maxPos) / 2;
                rendered.push({
                  x,
                  info,
                  isRest: false,
                  beatIdx,
                  minY: Math.min.apply(null, noteSpecs.map((n) => n.y)),
                  maxY: Math.max.apply(null, noteSpecs.map((n) => n.y)),
                  avgPos,
                });
                prevTieAnchor = it.tie ? { x } : null;
              }

              curX += slotW;
              curUnits += it.duration;
            });

            // Group stems & beams per beat
            let i = 0;
            while (i < rendered.length) {
              const r = rendered[i];
              if (r.isRest || r.info.base === 1) {
                i++;
                continue;
              }
              if (r.info.beams > 0) {
                let j = i;
                while (
                  j + 1 < rendered.length &&
                  !rendered[j + 1].isRest &&
                  rendered[j + 1].info.beams > 0 &&
                  rendered[j + 1].beatIdx === r.beatIdx
                ) {
                  j++;
                }
                if (j > i) {
                  const group = rendered.slice(i, j + 1);
                  const meanPos = group.reduce((s, g) => s + g.avgPos, 0) / group.length;
                  const stemUp = meanPos < 4;
                  const stemX = (g) => (stemUp ? g.x + 3.7 : g.x - 3.7);
                  const anchorY = stemUp
                    ? Math.min.apply(null, group.map((g) => g.minY)) - 21
                    : Math.max.apply(null, group.map((g) => g.maxY)) + 21;
                  const firstG = group[0];
                  const lastG = group[group.length - 1];
                  const rawSlope = ((stemUp ? lastG.minY - firstG.minY : lastG.maxY - firstG.maxY) /
                    Math.max(20, stemX(lastG) - stemX(firstG)));
                  const slope = Math.max(-0.18, Math.min(0.18, rawSlope));
                  const x0 = stemX(firstG);
                  const beamY = (gx) => anchorY + slope * (gx - x0);

                  ctx.strokeStyle = "#0f172a";
                  ctx.lineWidth = 1.4;
                  group.forEach((g) => {
                    const gx = stemX(g);
                    const startY = stemUp ? g.maxY : g.minY;
                    ctx.beginPath();
                    ctx.moveTo(gx, startY);
                    ctx.lineTo(gx, beamY(gx));
                    ctx.stroke();
                  });

                  const maxBeams = Math.max.apply(null, group.map((g) => g.info.beams));
                  const dir = stemUp ? 1 : -1;
                  ctx.fillStyle = "#0f172a";
                  for (let b = 1; b <= maxBeams; b++) {
                    const offset = (b - 1) * 5.2 * dir;
                    for (let k = 0; k < group.length; k++) {
                      if (group[k].info.beams < b) continue;
                      const gx1 = stemX(group[k]);
                      if (k + 1 < group.length && group[k + 1].info.beams >= b) {
                        const gx2 = stemX(group[k + 1]);
                        ctx.beginPath();
                        ctx.moveTo(gx1, beamY(gx1) + offset);
                        ctx.lineTo(gx2, beamY(gx2) + offset);
                        ctx.lineTo(gx2, beamY(gx2) + offset + 3.2 * dir);
                        ctx.lineTo(gx1, beamY(gx1) + offset + 3.2 * dir);
                        ctx.closePath();
                        ctx.fill();
                      } else if (k === 0 || group[k - 1].info.beams < b) {
                        // Partial beamlet
                        const stub = k > 0 ? -8 : 8;
                        ctx.beginPath();
                        ctx.moveTo(gx1, beamY(gx1) + offset);
                        ctx.lineTo(gx1 + stub, beamY(gx1 + stub) + offset);
                        ctx.lineTo(gx1 + stub, beamY(gx1 + stub) + offset + 3.2 * dir);
                        ctx.lineTo(gx1, beamY(gx1) + offset + 3.2 * dir);
                        ctx.closePath();
                        ctx.fill();
                      }
                    }
                  }
                  i = j + 1;
                  continue;
                }
              }

              // Single stem (+ flags if 8th/16th/32nd)
              const stemUp = r.avgPos < 4;
              const sx = stemUp ? r.x + 3.7 : r.x - 3.7;
              const yStart = stemUp ? r.maxY : r.minY;
              const yEnd = stemUp ? r.minY - 22 : r.maxY + 22;
              ctx.strokeStyle = "#0f172a";
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.moveTo(sx, yStart);
              ctx.lineTo(sx, yEnd);
              ctx.stroke();

              for (let f = 0; f < r.info.beams; f++) {
                const fy = stemUp ? yEnd + f * 6 : yEnd - f * 6;
                ctx.lineWidth = 1.6;
                ctx.beginPath();
                ctx.moveTo(sx, fy);
                if (stemUp) {
                  ctx.bezierCurveTo(sx + 6, fy + 4, sx + 9, fy + 10, sx + 5, fy + 16);
                } else {
                  ctx.bezierCurveTo(sx + 6, fy - 4, sx + 9, fy - 10, sx + 5, fy - 16);
                }
                ctx.stroke();
              }
              i++;
            }
          }

          // End-of-measure barline across Staff and TAB
          const isVeryLastBar = isLastSystem && mLocalIdx === sysMeasures.length - 1;
          ctx.strokeStyle = "#0f172a";
          if (isVeryLastBar) {
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(barEnd - 4.5, staffTop);
            ctx.lineTo(barEnd - 4.5, staffBottom);
            ctx.moveTo(barEnd - 4.5, tabTop);
            ctx.lineTo(barEnd - 4.5, tabBottom);
            ctx.stroke();
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.moveTo(barEnd - 1, staffTop);
            ctx.lineTo(barEnd - 1, staffBottom);
            ctx.moveTo(barEnd - 1, tabTop);
            ctx.lineTo(barEnd - 1, tabBottom);
            ctx.stroke();
          } else {
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(barEnd, staffTop);
            ctx.lineTo(barEnd, staffBottom);
            ctx.moveTo(barEnd, tabTop);
            ctx.lineTo(barEnd, tabBottom);
            ctx.stroke();
          }

          barX = barEnd;
        });

        cursorY += sysHeight + sysSpacing;
      });

      // Footer tagline on last page
      if (pageIdx === pages.length - 1) {
        ctx.save();
        ctx.font = "11px Georgia, serif";
        ctx.fillStyle = "#64748b";
        ctx.textAlign = "center";
        ctx.fillText("Generated by TAB Generator", W / 2, H - 28);
        ctx.restore();
      }

      canvases.push(canvas);
    });

    return canvases;
  }

  function dataUrlToBytes(dataUrl) {
    const base64 = dataUrl.split(",")[1];
    const bin = atob(base64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function canvasesToPdfBlob(canvases) {
    // Zero-dependency PDF 1.4 builder embedding A4 high-DPI JPEG streams
    const PAGE_W = 595.28;
    const PAGE_H = 841.89;
    const enc = new TextEncoder();
    const chunks = [];
    let offset = 0;
    const offsets = [0]; // 1-indexed object byte offsets

    function pushStr(str) {
      const b = enc.encode(str);
      chunks.push(b);
      offset += b.length;
    }
    function pushBytes(b) {
      chunks.push(b);
      offset += b.length;
    }

    pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");

    const n = canvases.length;
    // Object IDs:
    // 1: Catalog, 2: Pages
    // For page i (0..n-1): imgId = 3 + i*3, contentId = 4 + i*3, pageId = 5 + i*3
    const pageIds = [];
    for (let i = 0; i < n; i++) pageIds.push(5 + i * 3);

    // 1: Catalog
    offsets[1] = offset;
    pushStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    // 2: Pages
    offsets[2] = offset;
    pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${n} >>\nendobj\n`);

    for (let i = 0; i < n; i++) {
      const canvas = canvases[i];
      const jpg = dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.94));
      const imgId = 3 + i * 3;
      const contentId = 4 + i * 3;
      const pageId = 5 + i * 3;

      offsets[imgId] = offset;
      pushStr(
        `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`
      );
      pushBytes(jpg);
      pushStr("\nendstream\nendobj\n");

      const contentStream = `q\n${PAGE_W.toFixed(2)} 0 0 ${PAGE_H.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
      offsets[contentId] = offset;
      pushStr(`${contentId} 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`);

      offsets[pageId] = offset;
      pushStr(
        `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
      );
    }

    const totalObjs = 2 + n * 3;
    const xrefPos = offset;
    pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
    for (let id = 1; id <= totalObjs; id++) {
      pushStr(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
    }
    pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

    return new Blob(chunks, { type: "application/pdf" });
  }

  // ------------------------------------------------------------------
  // 7. Public Static Engine API (drop-in replacement when /api is absent)
  // ------------------------------------------------------------------
  const fileStore = new Map();

  function getOptions() {
    return {
      instruments: Object.values(INSTRUMENTS).map((i) => ({
        key: i.key,
        name: i.name,
        strings: i.strings,
        default_tuning: i.defaultTuning,
        tunings: Object.values(i.tunings).map((t) => ({
          key: t.key,
          name: t.name,
          notes_label: t.notesLabel,
        })),
      })),
      quantize: Object.keys(GRIDS),
      fingering_presets: Object.keys(PRESETS),
    };
  }

  function getSamples() {
    return SAMPLES_META.map((s) => ({ key: s.key, label: s.label, description: s.description }));
  }

  function analyzeBuffer(arrayBuffer, filename) {
    const info = parseMidiBuffer(arrayBuffer);
    if (!info.parts.length) {
      throw new Error("변환할 수 있는 음표 트랙이 없습니다. (드럼 트랙은 제외됩니다)");
    }
    const fileId = "local_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
    fileStore.set(fileId, info);
    const stem = filename.replace(/\.(mid|midi)$/i, "");
    return {
      file_id: fileId,
      filename,
      title: info.title || stem,
      tempo_bpm: info.tempoBpm,
      time_signature: `${info.timeSignature[0]}/${info.timeSignature[1]}`,
      key_signature: info.keySignature,
      tracks: info.parts.map(summarizePart),
      warnings: info.warnings,
    };
  }

  async function uploadFile(file) {
    const name = file.name || "upload.mid";
    if (!/\.(mid|midi)$/i.test(name)) {
      throw new Error("MIDI 파일(.mid, .midi)만 업로드할 수 있습니다.");
    }
    if (file.size > 5 * 1024 * 1024) {
      throw new Error("파일이 너무 큽니다. (최대 5MB)");
    }
    const buf = await file.arrayBuffer();
    return analyzeBuffer(buf, name);
  }

  async function loadSample(sampleKey) {
    const meta = SAMPLES_META.find((s) => s.key === sampleKey);
    if (!meta) throw new Error("샘플을 찾을 수 없습니다.");
    const res = await fetch(meta.file);
    if (!res.ok) throw new Error("샘플 MIDI 파일을 불러오지 못했습니다.");
    const buf = await res.arrayBuffer();
    return analyzeBuffer(buf, meta.filename);
  }

  function convertLoaded(opts) {
    const info = fileStore.get(opts.file_id);
    if (!info) throw new Error("업로드된 파일을 찾을 수 없습니다. 다시 선택해 주세요.");
    const part = info.parts.find((p) => p.id === opts.part_id);
    if (!part) throw new Error("선택한 트랙을 찾을 수 없습니다.");
    const instrument = INSTRUMENTS[opts.instrument] || INSTRUMENTS.guitar6;
    const tuning = instrument.tunings[opts.tuning] || instrument.tunings[instrument.defaultTuning];
    const warnings = info.warnings.slice();

    const qEvents = quantizeNotes(part.notes, info.ticksPerBeat, opts.quantize || "1/16");
    if (!qEvents.length) throw new Error("선택한 트랙에 변환할 음표가 없습니다.");

    const fitted = fitRange(qEvents, instrument, tuning);
    warnings.push(...fitted.warnings);

    const fingered = assignFingering(fitted.events, instrument, tuning, opts.fingering_preset || "balanced");
    warnings.push(...fingered.warnings);

    const measures = buildMeasures(fingered.tabEvents, info.timeSignature);
    const title = (opts.title || info.title || part.name || "Untitled").trim() || "Untitled";
    const meta = {
      title,
      subtitle: `${instrument.name} · ${tuning.name}`,
      tempoBpm: info.tempoBpm,
      keySignature: info.keySignature,
    };

    const lySource = buildLilypondSource(measures, info.timeSignature, instrument, tuning, meta);
    const canvases = renderScoreCanvases(measures, info.timeSignature, instrument, tuning, meta);
    const pdfBlob = canvasesToPdfBlob(canvases);

    const safeTitle = title.replace(/[^\w\-가-힣 ]+/g, "_").slice(0, 60) || "tab";
    const tuningSuffix = tuning.key === "E_STANDARD" ? "" : `_${tuning.key.toLowerCase()}`;
    const filename = `${safeTitle}_${instrument.key}${tuningSuffix}.pdf`;

    return {
      pdfBlob,
      lySource,
      filename,
      warnings,
      stats: {
        measures: measures.length,
        events: fingered.tabEvents.length,
        notes: fingered.tabEvents.reduce((s, e) => s + e.notes.length, 0),
      },
    };
  }

  global.StaticTabEngine = {
    getOptions,
    getSamples,
    uploadFile,
    loadSample,
    convertLoaded,
  };
})(window);
