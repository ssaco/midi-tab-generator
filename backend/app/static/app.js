(() => {
  const TUNING_INFO = {
    bass4: {
      E_STANDARD: { label: "E Standard", notes: "E1 – A1 – D2 – G2" },
      EB_STANDARD: { label: "Eb Standard", notes: "Eb1 – Ab1 – Db2 – Gb2" },
      DROP_D: { label: "Drop D", notes: "D1 – A1 – D2 – G2" },
    },
    guitar6: {
      E_STANDARD: { label: "E Standard", notes: "E2 – A2 – D3 – G3 – B3 – E4" },
      EB_STANDARD: { label: "Eb Standard", notes: "Eb2 – Ab2 – Db3 – Gb3 – Bb3 – Eb4" },
      DROP_D: { label: "Drop D", notes: "D2 – A2 – D3 – G3 – B3 – E4" },
    },
  };

  const PRESET_HINTS = {
    balanced: "프렛 높이와 손 이동 거리를 균형 있게 배치합니다.",
    low_position: "개방현과 로우 프렛(0~5프렛) 위주로 배치합니다.",
    minimal_movement: "왼손 포지션 이동이 최소화되도록 배치합니다.",
    prefer_34_strings: "손 이동이 난잡해지지 않는 선에서 1·2번줄 대신 3·4번줄 하이프렛을 우선 사용합니다.",
  };

  const state = {
    staticMode: false,      // true when running on GitHub Pages without FastAPI
    optionsMeta: null,
    upload: null,           // response from /api/uploads or StaticTabEngine
    instrument: "guitar6",
    tuning: "E_STANDARD",
    selectedPartId: null,
    userPinnedTrack: false,
    userPinnedTuning: false,
    currentJobId: null,
    pollTimer: null,
    lyCache: null,
    blobUrl: null,
  };

  // Elements
  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("file-input");
  const dropTitle = document.getElementById("dropzone-title");
  const dropSub = document.getElementById("dropzone-sub");
  const samplesWrap = document.getElementById("samples-wrap");
  const samplesList = document.getElementById("samples-list");
  const uploadError = document.getElementById("upload-error");

  const configCard = document.getElementById("config-card");
  const midiSummaryLine = document.getElementById("midi-summary-line");
  const midiBadges = document.getElementById("midi-badges");
  const uploadWarnings = document.getElementById("upload-warnings");
  const instCards = document.querySelectorAll(".inst-card");
  const bassTuningLine = document.getElementById("bass-tuning-line");
  const guitarTuningLine = document.getElementById("guitar-tuning-line");
  const tuningCards = document.querySelectorAll(".tuning-card");
  const tuningNotesStd = document.getElementById("tuning-notes-std");
  const tuningNotesEb = document.getElementById("tuning-notes-eb");
  const tuningNotesDropD = document.getElementById("tuning-notes-dropd");
  const tuningNotice = document.getElementById("tuning-notice");
  const trackList = document.getElementById("track-list");
  const titleInput = document.getElementById("title-input");
  const quantizeSelect = document.getElementById("quantize-select");
  const presetSelect = document.getElementById("preset-select");
  const presetHint = document.getElementById("preset-hint");
  const convertBtn = document.getElementById("convert-btn");

  const resultSubtitle = document.getElementById("result-subtitle");
  const resultActions = document.getElementById("result-actions");
  const downloadPdfBtn = document.getElementById("download-pdf-btn");
  const openPdfBtn = document.getElementById("open-pdf-btn");
  const toggleLyBtn = document.getElementById("toggle-ly-btn");
  const jobStats = document.getElementById("job-stats");
  const jobWarnings = document.getElementById("job-warnings");
  const jobError = document.getElementById("job-error");
  const previewEmpty = document.getElementById("preview-empty");
  const previewLoading = document.getElementById("preview-loading");
  const loadingTitle = document.getElementById("loading-title");
  const lyViewer = document.getElementById("ly-viewer");
  const pdfFrame = document.getElementById("pdf-frame");

  function setAlertList(el, messages) {
    if (!messages || messages.length === 0) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    const ul = document.createElement("ul");
    for (const msg of messages) {
      const li = document.createElement("li");
      li.textContent = msg;
      ul.appendChild(li);
    }
    el.innerHTML = "";
    el.appendChild(ul);
    el.hidden = false;
  }

  function showError(el, msg) {
    if (!msg) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.textContent = msg;
    el.hidden = false;
  }

  function suggestedTuningForTrack(track, instKey) {
    if (!track) return "E_STANDARD";
    if (track.suggested_instrument === instKey && (track.suggested_tuning === "DROP_D" || track.suggested_tuning === "EB_STANDARD")) {
      return track.suggested_tuning;
    }
    if (track.lowest == null) return "E_STANDARD";
    if (instKey === "bass4") {
      if (track.lowest === 26) return "DROP_D";
      if (track.lowest === 27) return "EB_STANDARD";
    } else {
      if (track.lowest === 38) return "DROP_D";
      if (track.lowest === 39) return "EB_STANDARD";
    }
    return "E_STANDARD";
  }

  function getSelectedTrack() {
    if (!state.upload || !state.selectedPartId) return null;
    return state.upload.tracks.find((t) => t.id === state.selectedPartId) || null;
  }

  function updateTuningUI() {
    const curMap = TUNING_INFO[state.instrument] || TUNING_INFO.guitar6;
    tuningNotesStd.textContent = curMap.E_STANDARD.notes;
    if (tuningNotesEb) tuningNotesEb.textContent = curMap.EB_STANDARD.notes;
    tuningNotesDropD.textContent = curMap.DROP_D.notes;

    const bassCur = TUNING_INFO.bass4[state.tuning] || TUNING_INFO.bass4.E_STANDARD;
    const gtrCur = TUNING_INFO.guitar6[state.tuning] || TUNING_INFO.guitar6.E_STANDARD;
    bassTuningLine.textContent = `${bassCur.label} · ${bassCur.notes}`;
    guitarTuningLine.textContent = `${gtrCur.label} · ${gtrCur.notes}`;

    tuningCards.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tuning === state.tuning);
    });

    const curTrack = getSelectedTrack();
    const recTuning = suggestedTuningForTrack(curTrack, state.instrument);
    tuningNotice.innerHTML = "";
    if (recTuning === "DROP_D" && state.tuning !== "DROP_D") {
      const msg = document.createElement("span");
      msg.textContent = "선택한 트랙에 낮은 D 음역(Drop D)이 포함되어 있습니다.";
      const switchBtn = document.createElement("button");
      switchBtn.type = "button";
      switchBtn.className = "tuning-notice-btn";
      switchBtn.textContent = "Drop D로 전환";
      switchBtn.addEventListener("click", () => setTuning("DROP_D", true));
      tuningNotice.appendChild(msg);
      tuningNotice.appendChild(switchBtn);
      tuningNotice.hidden = false;
    } else if (recTuning === "DROP_D" && state.tuning === "DROP_D") {
      const msg = document.createElement("span");
      msg.textContent = "트랙의 낮은 D 음역에 맞춰 Drop D 튜닝이 적용됩니다.";
      tuningNotice.appendChild(msg);
      tuningNotice.hidden = false;
    } else if (recTuning === "EB_STANDARD" && state.tuning === "E_STANDARD") {
      const msg = document.createElement("span");
      msg.textContent = "선택한 트랙에 낮은 Eb 음역이 포함되어 있습니다.";
      const switchBtn = document.createElement("button");
      switchBtn.type = "button";
      switchBtn.className = "tuning-notice-btn";
      switchBtn.textContent = "Eb Standard로 전환";
      switchBtn.addEventListener("click", () => setTuning("EB_STANDARD", true));
      tuningNotice.appendChild(msg);
      tuningNotice.appendChild(switchBtn);
      tuningNotice.hidden = false;
    } else if (recTuning === "EB_STANDARD" && state.tuning === "EB_STANDARD") {
      const msg = document.createElement("span");
      msg.textContent = "트랙의 낮은 Eb 음역에 맞춰 Eb Standard (반음 다운) 튜닝이 적용됩니다.";
      tuningNotice.appendChild(msg);
      tuningNotice.hidden = false;
    } else {
      tuningNotice.hidden = true;
    }
  }

  function setTuning(tuningKey, manual = false) {
    state.tuning = tuningKey;
    if (manual) state.userPinnedTuning = true;
    updateTuningUI();
  }

  function syncAutoTuning() {
    if (state.userPinnedTuning) {
      updateTuningUI();
      return;
    }
    const curTrack = getSelectedTrack();
    state.tuning = suggestedTuningForTrack(curTrack, state.instrument);
    updateTuningUI();
  }

  function setInstrument(instKey, autoPickTrack = false) {
    state.instrument = instKey;
    instCards.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.inst === instKey);
    });

    if (autoPickTrack && state.upload && !state.userPinnedTrack) {
      const match = state.upload.tracks.find((t) => t.suggested_instrument === instKey);
      if (match) {
        state.selectedPartId = match.id;
      }
    }
    syncAutoTuning();
    renderTracks();
  }

  function renderTracks() {
    trackList.innerHTML = "";
    if (!state.upload) return;

    for (const tr of state.upload.tracks) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "track-item" + (tr.id === state.selectedPartId ? " active" : "");

      const main = document.createElement("div");
      main.className = "track-main";

      const name = document.createElement("div");
      name.className = "track-name";
      name.textContent = `${tr.name} (채널 ${tr.channel})`;

      const meta = document.createElement("div");
      meta.className = "track-meta";
      const rangeStr = tr.lowest_name && tr.highest_name ? `${tr.lowest_name} ~ ${tr.highest_name}` : "-";
      meta.textContent = `악기군: ${tr.family} · 음표 ${tr.note_count}개 · 음역 ${rangeStr}`;

      main.appendChild(name);
      main.appendChild(meta);
      btn.appendChild(main);

      const badges = document.createElement("div");
      badges.className = "track-badges";

      if (tr.suggested_tuning === "DROP_D" || tr.suggested_tuning === "EB_STANDARD") {
        const tuningBadge = document.createElement("span");
        tuningBadge.className = "track-dropd";
        tuningBadge.textContent = tr.suggested_tuning === "DROP_D" ? "Drop D" : "Eb Standard";
        badges.appendChild(tuningBadge);
      }

      const rec = document.createElement("span");
      rec.className = "track-recommend";
      rec.textContent = tr.suggested_instrument === "bass4" ? "베이스 추천" : "기타 추천";
      badges.appendChild(rec);

      btn.appendChild(badges);

      btn.addEventListener("click", () => {
        state.selectedPartId = tr.id;
        state.userPinnedTrack = true;
        syncAutoTuning();
        renderTracks();
      });

      trackList.appendChild(btn);
    }
  }

  function applyUploadResult(data) {
    state.upload = data;
    state.userPinnedTrack = false;
    state.userPinnedTuning = false;
    showError(uploadError, null);

    dropTitle.textContent = `선택된 파일: ${data.filename}`;
    dropSub.textContent = "다른 MIDI 파일로 바꾸려면 다시 클릭하거나 드롭하세요";

    midiSummaryLine.textContent = `${data.filename} · 트랙 ${data.tracks.length}개 감지됨`;

    midiBadges.innerHTML = "";
    const badges = [
      `템포 ♩ = ${data.tempo_bpm}`,
      `박자 ${data.time_signature}`,
      data.key_signature ? `조표 ${data.key_signature}` : "조표 없음(다장조/가단조)",
    ];
    for (const text of badges) {
      const span = document.createElement("span");
      span.className = "meta-badge";
      span.textContent = text;
      midiBadges.appendChild(span);
    }

    setAlertList(uploadWarnings, data.warnings);
    titleInput.value = data.title || "";

    const firstTrack = data.tracks[0];
    state.selectedPartId = firstTrack.id;
    const initialInst = data.tracks.length === 1
      ? firstTrack.suggested_instrument
      : (data.tracks.find((t) => t.suggested_instrument === state.instrument)
          ? state.instrument
          : firstTrack.suggested_instrument);

    const matchingTrack = data.tracks.find((t) => t.suggested_instrument === initialInst);
    if (matchingTrack) state.selectedPartId = matchingTrack.id;

    setInstrument(initialInst, false);
    configCard.hidden = false;
  }

  async function handleFileUpload(file) {
    if (!file) return;
    showError(uploadError, null);
    dropTitle.textContent = `${file.name} 분석 중...`;

    try {
      let payload;
      if (state.staticMode) {
        payload = await window.StaticTabEngine.uploadFile(file);
      } else {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch("./api/uploads", { method: "POST", body: fd });
        payload = await res.json();
        if (!res.ok) throw new Error(payload.detail || "업로드에 실패했습니다.");
      }
      applyUploadResult(payload);
    } catch (err) {
      dropTitle.textContent = "클릭하거나 MIDI 파일을 이곳에 드롭하세요";
      showError(uploadError, err.message);
    }
  }

  async function loadSample(sampleKey) {
    showError(uploadError, null);
    try {
      let payload;
      if (state.staticMode) {
        payload = await window.StaticTabEngine.loadSample(sampleKey);
      } else {
        const res = await fetch(`./api/samples/${encodeURIComponent(sampleKey)}`, { method: "POST" });
        payload = await res.json();
        if (!res.ok) throw new Error(payload.detail || "샘플 로드에 실패했습니다.");
      }
      applyUploadResult(payload);
    } catch (err) {
      showError(uploadError, err.message);
    }
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function renderFinishedResult(instKey, tuningKey, stats, warnings, inlineUrl, downloadUrl, downloadFilename) {
    const instLabel = instKey === "bass4" ? "베이스 4현" : "기타 6현";
    const tuningMeta = (TUNING_INFO[instKey] && TUNING_INFO[instKey][tuningKey]) || TUNING_INFO.guitar6.E_STANDARD;
    const tuningLabel = tuningMeta.label;
    resultSubtitle.textContent = `${instLabel} · ${tuningLabel} 오선보 + TAB 악보가 완성되었습니다`;

    jobStats.innerHTML = "";
    if (stats) {
      const items = [
        `총 ${stats.measures}마디`,
        `이벤트 ${stats.events}개`,
        `음표 ${stats.notes}개`,
      ];
      for (const text of items) {
        const span = document.createElement("span");
        span.className = "meta-badge";
        span.textContent = text;
        jobStats.appendChild(span);
      }
      jobStats.hidden = false;
    }

    setAlertList(jobWarnings, warnings);

    downloadPdfBtn.href = downloadUrl;
    if (downloadFilename) {
      downloadPdfBtn.setAttribute("download", downloadFilename);
    } else {
      downloadPdfBtn.setAttribute("download", "");
    }
    openPdfBtn.href = inlineUrl;
    resultActions.hidden = false;

    pdfFrame.src = inlineUrl;
    pdfFrame.hidden = false;
  }

  async function startConversion() {
    if (!state.upload || !state.selectedPartId) return;
    stopPolling();
    state.lyCache = null;

    convertBtn.disabled = true;
    resultActions.hidden = true;
    jobStats.hidden = true;
    jobWarnings.hidden = true;
    showError(jobError, null);
    lyViewer.hidden = true;
    pdfFrame.hidden = true;
    previewEmpty.hidden = true;
    previewLoading.hidden = false;
    loadingTitle.textContent = "운지 최적화 및 악보 조판 중...";
    resultSubtitle.textContent = "변환 작업을 처리하고 있습니다...";

    const body = {
      file_id: state.upload.file_id,
      part_id: state.selectedPartId,
      instrument: state.instrument,
      tuning: state.tuning,
      quantize: quantizeSelect.value,
      fingering_preset: presetSelect.value,
      title: titleInput.value.trim() || null,
    };

    if (state.staticMode) {
      // Allow UI spinner to paint before running synchronous canvas engraving
      await new Promise((r) => setTimeout(r, 40));
      try {
        const res = window.StaticTabEngine.convertLoaded(body);
        if (state.blobUrl) URL.revokeObjectURL(state.blobUrl);
        state.blobUrl = URL.createObjectURL(res.pdfBlob);
        state.lyCache = res.lySource;
        state.currentJobId = "static";
        previewLoading.hidden = true;
        convertBtn.disabled = false;
        renderFinishedResult(body.instrument, body.tuning, res.stats, res.warnings, state.blobUrl, state.blobUrl, res.filename);
      } catch (err) {
        previewLoading.hidden = true;
        previewEmpty.hidden = false;
        convertBtn.disabled = false;
        showError(jobError, err.message || "악보 생성 중 오류가 발생했습니다.");
      }
      return;
    }

    try {
      const res = await fetch("./api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const job = await res.json();
      if (!res.ok) throw new Error(job.detail || "변환 요청에 실패했습니다.");
      state.currentJobId = job.id;
      pollJob(job.id, Date.now());
    } catch (err) {
      previewLoading.hidden = true;
      previewEmpty.hidden = false;
      convertBtn.disabled = false;
      showError(jobError, err.message);
    }
  }

  async function pollJob(jobId, startedAt) {
    try {
      const res = await fetch(`./api/jobs/${jobId}`);
      const job = await res.json();
      if (!res.ok) throw new Error(job.detail || "작업 상태 조회에 실패했습니다.");

      if (job.status === "queued" || job.status === "processing") {
        const sec = ((Date.now() - startedAt) / 1000).toFixed(1);
        loadingTitle.textContent = `운지 최적화 및 악보 조판 중... (${sec}초)`;
        state.pollTimer = setTimeout(() => pollJob(jobId, startedAt), 350);
        return;
      }

      previewLoading.hidden = true;
      convertBtn.disabled = false;

      if (job.status === "failed") {
        previewEmpty.hidden = false;
        resultSubtitle.textContent = "변환 중 오류가 발생했습니다";
        showError(jobError, job.error || "알 수 없는 오류로 실패했습니다.");
        return;
      }

      const jobInst = (job.options && job.options.instrument) || state.instrument;
      const jobTuning = (job.options && job.options.tuning) || state.tuning;
      const pdfBase = job.pdf_url.startsWith("/") ? `.${job.pdf_url}` : job.pdf_url;
      const inlineUrl = `${pdfBase}?t=${Date.now()}`;
      const downloadUrl = `${pdfBase}?download=true`;
      renderFinishedResult(jobInst, jobTuning, job.stats, job.warnings, inlineUrl, downloadUrl, null);
    } catch (err) {
      previewLoading.hidden = true;
      previewEmpty.hidden = false;
      convertBtn.disabled = false;
      showError(jobError, err.message);
    }
  }

  async function toggleLilyPondSource() {
    if (!lyViewer.hidden) {
      lyViewer.hidden = true;
      return;
    }
    if (!state.currentJobId) return;
    if (state.lyCache === null && !state.staticMode) {
      const res = await fetch(`./api/jobs/${state.currentJobId}/ly`);
      if (res.ok) {
        state.lyCache = await res.text();
      } else {
        state.lyCache = "LilyPond 코드를 불러올 수 없습니다.";
      }
    }
    lyViewer.textContent = state.lyCache || "";
    lyViewer.hidden = false;
  }

  function populateSamples(samples) {
    if (!samples || samples.length === 0) return;
    samplesList.innerHTML = "";
    for (const s of samples) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sample-btn";
      const info = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = s.label;
      const span = document.createElement("span");
      span.textContent = s.description;
      info.appendChild(strong);
      info.appendChild(span);

      const arrow = document.createElement("span");
      arrow.className = "sample-arrow";
      arrow.textContent = "불러오기 →";

      btn.appendChild(info);
      btn.appendChild(arrow);
      btn.addEventListener("click", () => loadSample(s.key));
      samplesList.appendChild(btn);
    }
    samplesWrap.hidden = false;
  }

  // Wire up events
  fileInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) handleFileUpload(file);
    fileInput.value = "";
  });

  ["dragenter", "dragover"].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
  });

  ["dragleave", "drop"].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
    });
  });

  dropzone.addEventListener("drop", (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleFileUpload(file);
  });

  instCards.forEach((btn) => {
    btn.addEventListener("click", () => {
      setInstrument(btn.dataset.inst, true);
    });
  });

  tuningCards.forEach((btn) => {
    btn.addEventListener("click", () => {
      setTuning(btn.dataset.tuning, true);
    });
  });

  function updatePresetHint() {
    if (!presetHint) return;
    presetHint.textContent = PRESET_HINTS[presetSelect.value] || "";
  }

  presetSelect.addEventListener("change", updatePresetHint);
  convertBtn.addEventListener("click", startConversion);
  toggleLyBtn.addEventListener("click", toggleLilyPondSource);

  // Detect backend availability -> fallback to browser StaticTabEngine on GitHub Pages
  async function init() {
    updateTuningUI();
    updatePresetHint();
    try {
      const health = await fetch("./api/health", { cache: "no-store" }).catch(() => null);
      const isApiLive = Boolean(
        health &&
        health.ok &&
        (health.headers.get("content-type") || "").includes("application/json")
      );

      if (isApiLive) {
        state.staticMode = false;
        const [optRes, sampRes] = await Promise.all([
          fetch("./api/options"),
          fetch("./api/samples"),
        ]);
        if (optRes.ok) state.optionsMeta = await optRes.json();
        if (sampRes.ok) populateSamples(await sampRes.json());
      } else if (window.StaticTabEngine) {
        state.staticMode = true;
        state.optionsMeta = window.StaticTabEngine.getOptions();
        populateSamples(window.StaticTabEngine.getSamples());
      }
    } catch (_) {
      if (window.StaticTabEngine) {
        state.staticMode = true;
        state.optionsMeta = window.StaticTabEngine.getOptions();
        populateSamples(window.StaticTabEngine.getSamples());
      }
    }
  }

  init();
})();
