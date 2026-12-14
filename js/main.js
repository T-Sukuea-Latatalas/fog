import {
  createDefaultRoiState,
  normalizeRoiState,
  RoiOverlayController
} from "./roi-overlay.js";
import { analyzeVideoFrames } from "./video-analyzer.js";
import {
  renderTimeSeriesSvg,
  computeCalibratedValue,
  getSeriesLabel
} from "./chart-renderer.js";
import {
  buildCsvText,
  triggerDownload,
  createZipBlob,
  readZipEntries
} from "./exporters.js";

const state = {
  currentStep: 1,
  videoFile: null,
  videoObjectUrl: null,
  videoName: "",
  videoDuration: 0,
  videoWidth: 0,
  videoHeight: 0,

  roi: createDefaultRoiState(),

  samples: [],
  photos: [],
  lastAnalysisMeta: null,
  inspectedTime: null,

  chart: {
    metric: "lum",
    calibration: "raw",
    autoScale: false,
    selectedSeries: new Set(["overall", "0", "1", "2", "3", "4", "5", "6", "7", "8"])
  },

  abortController: null
};

// DOM参照
const el = {
  workspace: document.getElementById("step-workspace"),
  stepperItems: document.querySelectorAll(".stepper-item"),
  goStepButtons: document.querySelectorAll("[data-go-step]"),
  videoPanelTitle: document.getElementById("video-panel-title"),
  step3SyncBadge: document.getElementById("step3-sync-badge"),
  step2VideoSummary: document.getElementById("step2-video-summary"),
  btnStep2Next: document.getElementById("btn-step2-next"),

  videoInput: document.getElementById("video-file-input"),
  importInput: document.getElementById("import-project-input"),
  videoMetaBar: document.getElementById("video-meta-bar"),
  videoEmpty: document.getElementById("video-empty-state"),
  videoWrapper: document.getElementById("video-wrapper"),
  video: document.getElementById("source-video"),
  roiCanvas: document.getElementById("roi-canvas"),
  fallbackPhotoStage: document.getElementById("fallback-photo-stage"),
  fallbackPhotoImg: document.getElementById("fallback-photo-img"),
  fallbackPhotoCaption: document.getElementById("fallback-photo-caption"),

  btnPlayToggle: document.getElementById("btn-play-toggle"),
  scrubber: document.getElementById("video-scrubber"),
  timeReadout: document.getElementById("time-readout"),
  trimStart: document.getElementById("trim-start"),
  trimEnd: document.getElementById("trim-end"),
  btnSetStart: document.getElementById("btn-set-start"),
  btnSetEnd: document.getElementById("btn-set-end"),

  targetTabs: document.querySelectorAll(".target-tab"),
  tabWhite: document.getElementById("tab-roi-white"),
  tabBlack: document.getElementById("tab-roi-black"),
  toggleWhiteRef: document.getElementById("toggle-white-ref"),
  toggleBlackRef: document.getElementById("toggle-black-ref"),
  roiCoordsPreview: document.getElementById("roi-coords-preview"),
  btnResetRoi: document.getElementById("btn-reset-roi"),

  sampleInterval: document.getElementById("sample-interval"),
  analysisResolution: document.getElementById("analysis-resolution"),
  photoMaxCount: document.getElementById("photo-max-count"),
  btnRunAnalysis: document.getElementById("btn-run-analysis"),
  btnCancelAnalysis: document.getElementById("btn-cancel-analysis"),
  progressWrapper: document.getElementById("progress-wrapper"),
  progressFill: document.getElementById("progress-fill"),
  progressText: document.getElementById("progress-text"),
  analysisStatus: document.getElementById("analysis-status"),
  skeletonPanel: document.getElementById("analysis-skeleton-panel"),

  notesDock: document.getElementById("notes-dock"),
  notesDockStatus: document.getElementById("notes-dock-status"),
  btnToggleNotes: document.getElementById("btn-toggle-notes"),
  notes: document.getElementById("experiment-notes"),

  chartMetric: document.getElementById("chart-metric"),
  chartCalibration: document.getElementById("chart-calibration"),
  chartAutoScale: document.getElementById("chart-auto-scale"),
  areaButtons: document.querySelectorAll("#area-grid-selector .grid-cell-btn"),
  btnSelectAllAreas: document.getElementById("btn-select-all-areas"),
  btnSelectVertical: document.getElementById("btn-select-vertical"),
  chartContainer: document.getElementById("chart-container"),
  chartInspector: document.getElementById("chart-inspector"),

  btnExportCsv: document.getElementById("btn-export-csv"),
  btnExportPdf: document.getElementById("btn-export-pdf"),
  btnExportJson: document.getElementById("btn-export-json"),
  btnExportZip: document.getElementById("btn-export-zip"),

  togglePhotoOverlay: document.getElementById("toggle-photo-overlay"),
  photoGallery: document.getElementById("photo-gallery"),
  resultsTableBody: document.getElementById("results-table-body"),

  pdfModal: document.getElementById("pdf-guide-modal"),
  btnClosePdfModal: document.getElementById("btn-close-pdf-modal"),
  btnCancelPdfModal: document.getElementById("btn-cancel-pdf-modal"),
  btnExecutePrint: document.getElementById("btn-execute-print"),
  printReport: document.getElementById("print-report")
};

// ROI コントローラー初期化
const roiController = new RoiOverlayController(el.roiCanvas, state.roi, (updatedRoi) => {
  syncRoiTabHighlight(updatedRoi.activeTarget);
  updateRoiCoordsPreview();
});

// 動画ラッパーのサイズ変化を監視してCanvasを同期
const resizeObserver = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const { width, height } = entry.contentRect;
    if (width > 0 && height > 0) {
      roiController.syncSize(width, height);
    }
  }
});
resizeObserver.observe(el.videoWrapper);

/* =========================================================================
 * ステッパー画面切り替え
 * ========================================================================= */
function setActiveStep(stepNum) {
  const step = Number(stepNum);
  state.currentStep = step;
  el.workspace.setAttribute("data-active-step", String(step));

  el.stepperItems.forEach((item) => {
    const itemStep = Number(item.dataset.stepBtn);
    const btn = item.querySelector(".stepper-btn");
    const isActive = itemStep === step;
    const isCompleted =
      (itemStep === 1 && Boolean(state.videoFile)) ||
      (itemStep === 2 && state.samples.length > 0) ||
      (itemStep === 3 && state.samples.length > 0 && step === 3);

    item.classList.toggle("is-active", isActive);
    item.classList.toggle("is-completed", !isActive && isCompleted);
    if (isActive) {
      btn.setAttribute("aria-current", "step");
    } else {
      btn.removeAttribute("aria-current");
    }
  });

  if (step === 1) {
    el.videoPanelTitle.textContent = "動画プレビューと4点範囲指定";
    roiController.setEditable(true);
    updateFallbackPhotoStage(null);
  } else if (step === 3) {
    el.videoPanelTitle.textContent = "グラフ選択時刻の連動プレビュー";
    roiController.setEditable(false);
    if (!state.videoFile && state.photos.length > 0) {
      updateFallbackPhotoStage(state.inspectedTime ?? state.photos[0].time);
    } else {
      updateFallbackPhotoStage(null);
    }
  }

  requestAnimationFrame(() => {
    const rect = el.videoWrapper.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      roiController.syncSize(rect.width, rect.height);
    }
  });
}

el.goStepButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    setActiveStep(btn.dataset.goStep);
  });
});

/* =========================================================================
 * 画面下部常駐メモ（PowerPointノート風：入力中のみ展開）
 * ========================================================================= */
function setNotesExpanded(expanded) {
  el.notesDock.classList.toggle("is-expanded", expanded);
  el.btnToggleNotes.textContent = expanded ? "閉じる" : "開く";
  el.btnToggleNotes.setAttribute("aria-expanded", String(expanded));
  el.notesDockStatus.textContent = expanded
    ? "編集中（外側をタップまたは「閉じる」で最小化）"
    : el.notes.value.trim()
      ? "記録済み（タップで拡大編集）"
      : "入力欄をタップすると拡大表示されます";
}

el.notes.addEventListener("focus", () => {
  setNotesExpanded(true);
});

el.notes.addEventListener("input", () => {
  if (!el.notesDock.classList.contains("is-expanded")) {
    setNotesExpanded(true);
  }
});

el.btnToggleNotes.addEventListener("click", () => {
  const nextExpanded = !el.notesDock.classList.contains("is-expanded");
  setNotesExpanded(nextExpanded);
  if (nextExpanded) {
    el.notes.focus();
  } else {
    el.notes.blur();
  }
});

document.addEventListener("pointerdown", (e) => {
  if (
    el.notesDock.classList.contains("is-expanded") &&
    !el.notesDock.contains(e.target)
  ) {
    el.notes.blur();
    setNotesExpanded(false);
  }
});

/* =========================================================================
 * 動画読み込み・シーク・ROI操作
 * ========================================================================= */
function formatClock(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

function updateTimeReadout() {
  el.timeReadout.textContent = `${formatClock(el.video.currentTime)} / ${formatClock(state.videoDuration)}`;
}

function syncRoiTabHighlight(activeTarget) {
  el.targetTabs.forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.roiTarget === activeTarget);
  });
}

function updateRoiCoordsPreview() {
  const targetKey = state.roi.activeTarget;
  const quad = state.roi[targetKey];
  if (!quad || !quad.points) return;

  const labels = ["左上", "右上", "右下", "左下"];
  const titleMap = { main: "計測枠", white: "白基準枠", black: "黒基準枠" };
  const ptsText = quad.points
    .map((p, i) => `${labels[i]}(${Math.round(p.x * 100)}%, ${Math.round(p.y * 100)}%)`)
    .join(" / ");
  el.roiCoordsPreview.textContent = `${titleMap[targetKey]}: ${ptsText}`;
}

function loadVideoBlob(fileOrBlob, fileName) {
  if (state.videoObjectUrl) {
    URL.revokeObjectURL(state.videoObjectUrl);
  }
  state.videoFile = fileOrBlob;
  state.videoName = fileName || "experiment_video.mp4";
  state.videoObjectUrl = URL.createObjectURL(fileOrBlob);

  el.video.src = state.videoObjectUrl;
  el.video.load();
}

el.videoInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  loadVideoBlob(file, file.name);
  el.analysisStatus.textContent = "動画を読み込みました。計測を開始できます。";
});

el.video.addEventListener("loadedmetadata", () => {
  state.videoDuration = el.video.duration || 0;
  state.videoWidth = el.video.videoWidth || 16;
  state.videoHeight = el.video.videoHeight || 9;

  el.videoEmpty.hidden = true;
  el.fallbackPhotoStage.hidden = true;
  el.videoWrapper.hidden = false;
  el.videoWrapper.style.aspectRatio = `${state.videoWidth} / ${state.videoHeight}`;

  const sizeMb = state.videoFile ? (state.videoFile.size / (1024 * 1024)).toFixed(1) : "-";
  el.videoMetaBar.textContent = `ファイル: ${state.videoName} ｜ 解像度: ${state.videoWidth}×${state.videoHeight} ｜ 長さ: ${state.videoDuration.toFixed(1)}秒 ｜ 容量: ${sizeMb} MB`;
  el.step2VideoSummary.textContent = `${state.videoName} (${state.videoDuration.toFixed(1)}秒)`;

  el.btnPlayToggle.disabled = false;
  el.scrubber.disabled = false;
  el.scrubber.max = String(state.videoDuration);
  el.scrubber.value = "0";

  el.trimStart.disabled = false;
  el.trimEnd.disabled = false;
  el.trimStart.max = String(state.videoDuration);
  el.trimEnd.max = String(state.videoDuration);
  el.trimStart.value = "0";
  el.trimEnd.value = state.videoDuration.toFixed(1);
  el.btnSetStart.disabled = false;
  el.btnSetEnd.disabled = false;

  el.btnRunAnalysis.disabled = false;
  updateExportButtonsState();
  updateTimeReadout();
  updateRoiCoordsPreview();

  requestAnimationFrame(() => {
    const rect = el.videoWrapper.getBoundingClientRect();
    roiController.syncSize(rect.width, rect.height);
  });
});

el.video.addEventListener("timeupdate", () => {
  if (!el.video.seeking) {
    el.scrubber.value = String(el.video.currentTime);
    updateTimeReadout();
  }
});

el.video.addEventListener("ended", () => {
  el.btnPlayToggle.textContent = "再生";
});

el.btnPlayToggle.addEventListener("click", async () => {
  if (el.video.paused) {
    await el.video.play();
    el.btnPlayToggle.textContent = "停止";
  } else {
    el.video.pause();
    el.btnPlayToggle.textContent = "再生";
  }
});

el.scrubber.addEventListener("input", () => {
  el.video.pause();
  el.btnPlayToggle.textContent = "再生";
  el.video.currentTime = Number(el.scrubber.value);
  updateTimeReadout();
});

el.btnSetStart.addEventListener("click", () => {
  el.trimStart.value = el.video.currentTime.toFixed(1);
});

el.btnSetEnd.addEventListener("click", () => {
  el.trimEnd.value = el.video.currentTime.toFixed(1);
});

el.targetTabs.forEach((btn) => {
  btn.addEventListener("click", () => {
    state.roi.activeTarget = btn.dataset.roiTarget;
    syncRoiTabHighlight(state.roi.activeTarget);
    updateRoiCoordsPreview();
    roiController.draw();
  });
});

el.toggleWhiteRef.addEventListener("change", () => {
  state.roi.white.enabled = el.toggleWhiteRef.checked;
  el.tabWhite.disabled = !state.roi.white.enabled;
  if (state.roi.white.enabled) {
    state.roi.activeTarget = "white";
  } else if (state.roi.activeTarget === "white") {
    state.roi.activeTarget = "main";
  }
  syncRoiTabHighlight(state.roi.activeTarget);
  updateRoiCoordsPreview();
  roiController.draw();
});

el.toggleBlackRef.addEventListener("change", () => {
  state.roi.black.enabled = el.toggleBlackRef.checked;
  el.tabBlack.disabled = !state.roi.black.enabled;
  if (state.roi.black.enabled) {
    state.roi.activeTarget = "black";
  } else if (state.roi.activeTarget === "black") {
    state.roi.activeTarget = "main";
  }
  syncRoiTabHighlight(state.roi.activeTarget);
  updateRoiCoordsPreview();
  roiController.draw();
});

el.btnResetRoi.addEventListener("click", () => {
  const def = createDefaultRoiState();
  def.white.enabled = state.roi.white.enabled;
  def.black.enabled = state.roi.black.enabled;
  state.roi = def;
  roiController.setState(state.roi);
  syncRoiTabHighlight(state.roi.activeTarget);
  updateRoiCoordsPreview();
});

updateRoiCoordsPreview();

/* =========================================================================
 * グラフ連動による動画位置同期（スロットリング付き）
 * ========================================================================= */
let pendingSyncTime = null;
let isSyncSeeking = false;

function syncVideoToTime(targetTime) {
  state.inspectedTime = targetTime;
  el.step3SyncBadge.textContent = `連動時刻: ${targetTime.toFixed(1)} 秒`;

  if (!state.videoFile) {
    updateFallbackPhotoStage(targetTime);
    return;
  }

  el.video.pause();
  el.btnPlayToggle.textContent = "再生";

  pendingSyncTime = Math.min(state.videoDuration || targetTime, Math.max(0, targetTime));
  if (!isSyncSeeking) {
    processNextSyncSeek();
  }
}

function processNextSyncSeek() {
  if (pendingSyncTime === null) {
    isSyncSeeking = false;
    return;
  }
  const target = pendingSyncTime;
  pendingSyncTime = null;

  if (Math.abs(el.video.currentTime - target) < 0.02) {
    isSyncSeeking = false;
    return;
  }

  isSyncSeeking = true;
  const onDone = () => {
    clearTimeout(timer);
    el.video.removeEventListener("seeked", onDone);
    isSyncSeeking = false;
    if (pendingSyncTime !== null) {
      processNextSyncSeek();
    }
  };
  const timer = setTimeout(onDone, 400);
  el.video.addEventListener("seeked", onDone, { once: true });
  el.video.currentTime = target;
}

function updateFallbackPhotoStage(targetTime) {
  if (state.videoFile || targetTime === null || state.photos.length === 0) {
    el.fallbackPhotoStage.hidden = true;
    el.videoEmpty.hidden = Boolean(state.videoFile);
    return;
  }

  let nearest = state.photos[0];
  let bestDiff = Infinity;
  for (const p of state.photos) {
    const diff = Math.abs(p.time - targetTime);
    if (diff < bestDiff) {
      bestDiff = diff;
      nearest = p;
    }
  }

  el.videoEmpty.hidden = true;
  el.videoWrapper.hidden = true;
  el.fallbackPhotoStage.hidden = false;
  el.fallbackPhotoImg.src = el.togglePhotoOverlay.checked ? nearest.overlayUrl : nearest.rawUrl;
  el.fallbackPhotoCaption.textContent = `動画未読込のため抽出写真を表示: ${nearest.time.toFixed(1)}秒 (全体輝度 ${nearest.overallLum})`;
}

/* =========================================================================
 * 解析実行（スケルトンローディング制御含む）
 * ========================================================================= */
el.btnRunAnalysis.addEventListener("click", async () => {
  if (!state.videoFile) return;

  const startTime = Math.max(0, Number(el.trimStart.value) || 0);
  const endTime = Math.min(state.videoDuration, Number(el.trimEnd.value) || state.videoDuration);
  if (endTime <= startTime) {
    el.analysisStatus.textContent = "解析終了時間は開始時間より大きい値にしてください。";
    return;
  }

  const interval = Number(el.sampleInterval.value);
  const longSideResolution = Number(el.analysisResolution.value);
  const maxPhotos = Number(el.photoMaxCount.value);

  el.video.pause();
  el.btnPlayToggle.textContent = "再生";

  state.abortController = new AbortController();
  el.btnRunAnalysis.disabled = true;
  el.btnCancelAnalysis.hidden = false;
  el.progressWrapper.hidden = false;
  el.skeletonPanel.hidden = false;
  el.progressFill.style.width = "0%";
  el.progressText.textContent = "準備中...";
  el.analysisStatus.textContent = "フレームを解析しています...";

  const startedAt = performance.now();

  try {
    const { samples, photos } = await analyzeVideoFrames({
      video: el.video,
      roiState: state.roi,
      startTime,
      endTime,
      interval,
      longSideResolution,
      maxPhotos,
      signal: state.abortController.signal,
      onProgress: (done, total) => {
        const pct = Math.round((done / total) * 100);
        el.progressFill.style.width = `${pct}%`;
        el.progressText.textContent = `${done} / ${total} フレーム (${pct}%)`;
      }
    });

    const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(1);
    state.samples = samples;
    state.photos = photos;
    state.inspectedTime = samples.length > 0 ? samples[0].time : null;
    state.lastAnalysisMeta = {
      videoName: state.videoName,
      createdAt: new Date().toLocaleString("ja-JP"),
      interval,
      startTime,
      endTime,
      longSideResolution,
      useWhiteRef: state.roi.white.enabled,
      useBlackRef: state.roi.black.enabled
    };

    el.analysisStatus.textContent = `解析完了（${samples.length}点計測、処理時間 ${elapsedSec}秒）`;
    el.btnStep2Next.disabled = false;
    applyResultsToUi();

    // 解析完了後にグラフ・結果確認ステップへ自動遷移
    setActiveStep(3);
    if (state.inspectedTime !== null) {
      syncVideoToTime(state.inspectedTime);
    }
  } catch (err) {
    if (err.name === "AbortError") {
      el.analysisStatus.textContent = "解析を中断しました。";
    } else {
      el.analysisStatus.textContent = `解析エラー: ${err.message}`;
    }
  } finally {
    state.abortController = null;
    el.btnRunAnalysis.disabled = false;
    el.btnCancelAnalysis.hidden = true;
    el.skeletonPanel.hidden = true;
  }
});

el.btnCancelAnalysis.addEventListener("click", () => {
  if (state.abortController) {
    state.abortController.abort();
  }
});

/* =========================================================================
 * 結果描画・グラフ制御・テーブル・写真ギャラリー
 * ========================================================================= */
function applyResultsToUi() {
  updateCalibrationOptions();
  updateExportButtonsState();
  renderChart();
  renderPhotoGallery();
  renderTable();
  el.btnStep2Next.disabled = state.samples.length === 0;
}

function updateCalibrationOptions() {
  const hasWhite = state.samples.some((s) => s.whiteRef !== null);
  const hasBlack = state.samples.some((s) => s.blackRef !== null);

  const optBlack = el.chartCalibration.querySelector('option[value="diffBlack"]');
  const optWhite = el.chartCalibration.querySelector('option[value="diffWhite"]');
  const optNorm = el.chartCalibration.querySelector('option[value="normalized"]');

  optBlack.disabled = !hasBlack;
  optWhite.disabled = !hasWhite;
  optNorm.disabled = !(hasWhite && hasBlack);

  if (el.chartCalibration.selectedOptions[0]?.disabled) {
    el.chartCalibration.value = "raw";
    state.chart.calibration = "raw";
  }
}

function updateExportButtonsState() {
  const hasData = state.samples.length > 0;
  el.btnExportCsv.disabled = !hasData;
  el.btnExportPdf.disabled = !hasData;
  el.btnExportJson.disabled = !hasData;
  el.btnExportZip.disabled = !(hasData && state.videoFile);
  el.togglePhotoOverlay.disabled = state.photos.length === 0;
}

function showInspectorText(sample) {
  const parts = [];
  for (const k of state.chart.selectedSeries) {
    const val = computeCalibratedValue(sample, k, state.chart.metric, state.chart.calibration);
    parts.push(`${getSeriesLabel(k)}: ${val}`);
  }
  el.chartInspector.hidden = false;
  el.chartInspector.textContent = `選択時刻 ${sample.time.toFixed(1)}秒 ｜ ${parts.join(" ／ ")}`;
}

function renderChart() {
  if (state.samples.length === 0) {
    el.chartInspector.hidden = true;
  }

  renderTimeSeriesSvg(el.chartContainer, {
    samples: state.samples,
    selectedSeries: state.chart.selectedSeries,
    metric: state.chart.metric,
    calibration: state.chart.calibration,
    autoScale: state.chart.autoScale,
    inspectedTime: state.inspectedTime,
    onInspect: (sample) => {
      showInspectorText(sample);
      syncVideoToTime(sample.time);
    }
  });
}

function renderPhotoGallery() {
  if (state.photos.length === 0) {
    el.photoGallery.innerHTML = `<p class="text-muted">抽出された写真はありません。</p>`;
    return;
  }

  const showOverlay = el.togglePhotoOverlay.checked;
  el.photoGallery.innerHTML = "";

  for (const p of state.photos) {
    const card = document.createElement("figure");
    card.className = "photo-card";

    const img = document.createElement("img");
    img.src = showOverlay ? p.overlayUrl : p.rawUrl;
    img.alt = `${p.time.toFixed(1)}秒時点の記録画像`;

    const cap = document.createElement("figcaption");
    cap.className = "photo-caption tabular-nums";
    cap.textContent = `${p.time.toFixed(1)}s ｜ 全体輝度 ${p.overallLum}`;

    card.appendChild(img);
    card.appendChild(cap);
    el.photoGallery.appendChild(card);
  }
}

function renderTable() {
  if (state.samples.length === 0) {
    el.resultsTableBody.innerHTML = `<tr><td colspan="7" class="text-muted">データがありません</td></tr>`;
    return;
  }

  el.resultsTableBody.innerHTML = "";
  const frag = document.createDocumentFragment();

  for (const s of state.samples) {
    const topAvg = ((s.areas[0].lum + s.areas[1].lum + s.areas[2].lum) / 3).toFixed(1);
    const midAvg = ((s.areas[3].lum + s.areas[4].lum + s.areas[5].lum) / 3).toFixed(1);
    const botAvg = ((s.areas[6].lum + s.areas[7].lum + s.areas[8].lum) / 3).toFixed(1);

    const refParts = [];
    if (s.whiteRef) refParts.push(`白:${s.whiteRef.lum}`);
    if (s.blackRef) refParts.push(`黒:${s.blackRef.lum}`);

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${s.time.toFixed(1)}</td>
      <td>${s.overall.r} / ${s.overall.g} / ${s.overall.b}</td>
      <td>${s.overall.lum}</td>
      <td>${topAvg}</td>
      <td>${midAvg}</td>
      <td>${botAvg}</td>
      <td>${refParts.length ? refParts.join(" ") : "未使用"}</td>
    `;
    frag.appendChild(tr);
  }
  el.resultsTableBody.appendChild(frag);
}

// グラフコントロールイベント
el.chartMetric.addEventListener("change", () => {
  state.chart.metric = el.chartMetric.value;
  renderChart();
});

el.chartCalibration.addEventListener("change", () => {
  state.chart.calibration = el.chartCalibration.value;
  renderChart();
});

el.chartAutoScale.addEventListener("change", () => {
  state.chart.autoScale = el.chartAutoScale.checked;
  renderChart();
});

el.togglePhotoOverlay.addEventListener("change", () => {
  renderPhotoGallery();
  if (!state.videoFile && state.currentStep === 3) {
    updateFallbackPhotoStage(state.inspectedTime);
  }
});

function syncAreaButtonsUi() {
  el.areaButtons.forEach((btn) => {
    btn.classList.toggle("is-selected", state.chart.selectedSeries.has(btn.dataset.series));
  });
}

el.areaButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const key = btn.dataset.series;
    if (state.chart.selectedSeries.has(key)) {
      state.chart.selectedSeries.delete(key);
    } else {
      state.chart.selectedSeries.add(key);
    }
    syncAreaButtonsUi();
    renderChart();
  });
});

el.btnSelectAllAreas.addEventListener("click", () => {
  state.chart.selectedSeries = new Set(["overall", "0", "1", "2", "3", "4", "5", "6", "7", "8"]);
  syncAreaButtonsUi();
  renderChart();
});

el.btnSelectVertical.addEventListener("click", () => {
  state.chart.selectedSeries = new Set(["overall", "1", "4", "7"]);
  syncAreaButtonsUi();
  renderChart();
});

/* =========================================================================
 * 保存・エクスポート・再読み込み（CSV / JSON / ZIP / PDF）
 * ========================================================================= */
function buildProjectPayload() {
  return {
    schemaVersion: 2,
    meta: state.lastAnalysisMeta || {
      videoName: state.videoName,
      createdAt: new Date().toLocaleString("ja-JP"),
      interval: Number(el.sampleInterval.value),
      useWhiteRef: state.roi.white.enabled,
      useBlackRef: state.roi.black.enabled
    },
    notes: el.notes.value,
    roi: state.roi,
    samples: state.samples,
    photos: state.photos
  };
}

function getFileBaseName() {
  const raw = (state.videoName || "fog_experiment").replace(/\.[^/.]+$/, "");
  const safe = raw.replace(/[\\/:*?"<>|]/g, "_");
  return `${safe}_rgb`;
}

el.btnExportCsv.addEventListener("click", () => {
  const payload = buildProjectPayload();
  const csvText = buildCsvText(payload);
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  triggerDownload(blob, `${getFileBaseName()}.csv`);
});

el.btnExportJson.addEventListener("click", () => {
  const payload = buildProjectPayload();
  const jsonText = JSON.stringify(payload, null, 2);
  const blob = new Blob([jsonText], { type: "application/json" });
  triggerDownload(blob, `${getFileBaseName()}.json`);
});

el.btnExportZip.addEventListener("click", async () => {
  if (!state.videoFile) return;
  const originalText = el.btnExportZip.textContent;
  el.btnExportZip.disabled = true;
  el.btnExportZip.textContent = "ZIP作成中...";

  try {
    const payload = buildProjectPayload();
    const jsonBlob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const csvBlob = new Blob([buildCsvText(payload)], { type: "text/csv;charset=utf-8;" });

    const zipBlob = await createZipBlob([
      { name: "experiment_data.json", blob: jsonBlob },
      { name: "experiment_data.csv", blob: csvBlob },
      { name: state.videoName || "video.mp4", blob: state.videoFile }
    ]);

    triggerDownload(zipBlob, `${getFileBaseName()}_bundle.zip`);
  } catch (err) {
    alert(`ZIPの作成に失敗しました: ${err.message}`);
  } finally {
    el.btnExportZip.textContent = originalText;
    updateExportButtonsState();
  }
});

// プロジェクトファイル再読み込み（JSON または ZIP）
el.importInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;

  try {
    if (file.name.toLowerCase().endsWith(".zip")) {
      const entries = await readZipEntries(file);
      const jsonEntry = entries.find((item) => item.name.toLowerCase().endsWith(".json"));
      if (!jsonEntry) {
        throw new Error("ZIP内に計測データ (JSON) が見つかりませんでした。");
      }
      const jsonText = await (await jsonEntry.getBlob()).text();
      restoreFromJsonData(JSON.parse(jsonText));

      const videoEntry = entries.find((item) =>
        /\.(mp4|mov|m4v|webm|avi)$/i.test(item.name)
      );
      if (videoEntry) {
        const videoBlob = await videoEntry.getBlob();
        loadVideoBlob(videoBlob, videoEntry.name);
        el.analysisStatus.textContent = "ZIPから計測データと動画を復元しました。";
      } else {
        el.analysisStatus.textContent = "ZIPから計測データを復元しました（動画ファイルなし）。";
      }
    } else {
      const text = await file.text();
      restoreFromJsonData(JSON.parse(text));
      el.analysisStatus.textContent = "JSONから計測データを復元しました。";
    }
    setActiveStep(3);
  } catch (err) {
    alert(`読み込みエラー: ${err.message}`);
  } finally {
    el.importInput.value = "";
  }
});

function restoreFromJsonData(data) {
  if (!data || !Array.isArray(data.samples)) {
    throw new Error("計測データの形式が正しくありません。");
  }

  state.samples = data.samples;
  state.photos = Array.isArray(data.photos) ? data.photos : [];
  state.lastAnalysisMeta = data.meta || null;
  state.videoName = data.meta?.videoName || state.videoName;
  state.inspectedTime = state.samples.length > 0 ? state.samples[0].time : null;
  el.notes.value = data.notes || "";
  setNotesExpanded(false);

  if (data.roi) {
    state.roi = normalizeRoiState(data.roi);
    roiController.setState(state.roi);
    el.toggleWhiteRef.checked = Boolean(state.roi.white?.enabled);
    el.toggleBlackRef.checked = Boolean(state.roi.black?.enabled);
    el.tabWhite.disabled = !el.toggleWhiteRef.checked;
    el.tabBlack.disabled = !el.toggleBlackRef.checked;
    syncRoiTabHighlight(state.roi.activeTarget || "main");
    updateRoiCoordsPreview();
  }

  applyResultsToUi();
  if (state.inspectedTime !== null) {
    el.step3SyncBadge.textContent = `連動時刻: ${state.inspectedTime.toFixed(1)} 秒`;
  }
}

/* =========================================================================
 * PDFレポート組み立て＆印刷ダイアログ
 * ========================================================================= */
function buildPrintReportDom() {
  const meta = state.lastAnalysisMeta || {};
  const metricName = el.chartMetric.selectedOptions[0]?.textContent || "輝度";
  const calibName = el.chartCalibration.selectedOptions[0]?.textContent || "補正なし";
  const showOverlay = el.togglePhotoOverlay.checked;

  const chartSvg = el.chartContainer.querySelector("svg");
  const chartHtml = chartSvg ? chartSvg.outerHTML : "<p>グラフなし</p>";

  const photosHtml = state.photos
    .map(
      (p) => `
      <div class="print-photo-item">
        <img src="${showOverlay ? p.overlayUrl : p.rawUrl}" alt="${p.time}s">
        <div class="print-photo-caption">${p.time.toFixed(1)}秒 / 全体輝度 ${p.overallLum}</div>
      </div>`
    )
    .join("");

  const step = Math.max(1, Math.ceil(state.samples.length / 40));
  const tableRows = state.samples
    .filter((_, idx) => idx % step === 0 || idx === state.samples.length - 1)
    .map((s) => {
      const top = ((s.areas[0].lum + s.areas[1].lum + s.areas[2].lum) / 3).toFixed(1);
      const mid = ((s.areas[3].lum + s.areas[4].lum + s.areas[5].lum) / 3).toFixed(1);
      const bot = ((s.areas[6].lum + s.areas[7].lum + s.areas[8].lum) / 3).toFixed(1);
      const refStr = [
        s.whiteRef ? `白:${s.whiteRef.lum}` : "",
        s.blackRef ? `黒:${s.blackRef.lum}` : ""
      ].filter(Boolean).join(" ") || "-";
      return `
        <tr>
          <td>${s.time.toFixed(1)}</td>
          <td>${s.overall.r} / ${s.overall.g} / ${s.overall.b}</td>
          <td>${s.overall.lum}</td>
          <td>${top}</td>
          <td>${mid}</td>
          <td>${bot}</td>
          <td>${refStr}</td>
        </tr>`;
    })
    .join("");

  el.printReport.innerHTML = `
    <header class="print-header">
      <h1>霧濃度 RGB 時系列計測レポート</h1>
      <div class="print-meta">
        <span>動画: ${escapeHtml(meta.videoName || state.videoName || "保存データ")}</span>
        <span>計測日時: ${escapeHtml(meta.createdAt || new Date().toLocaleString("ja-JP"))}</span>
        <span>計測間隔: ${meta.interval ?? "-"}秒</span>
        <span>表示指標: ${escapeHtml(metricName)}（${escapeHtml(calibName)}）</span>
      </div>
    </header>

    <section class="print-section">
      <h2>実験条件・備考メモ</h2>
      <div class="print-notes">${escapeHtml(el.notes.value || "（記載なし）")}</div>
    </section>

    <section class="print-section">
      <h2>時系列変化グラフ</h2>
      <div class="print-chart-box">${chartHtml}</div>
    </section>

    <section class="print-section">
      <h2>各タイミングの記録写真</h2>
      <div class="print-photo-grid">${photosHtml || "<p>写真なし</p>"}</div>
    </section>

    <section class="print-section">
      <h2>計測数値データ${step > 1 ? `（全${state.samples.length}件から抜粋）` : ""}</h2>
      <table class="print-table">
        <thead>
          <tr>
            <th>時刻(s)</th>
            <th>全体(R/G/B)</th>
            <th>全体輝度</th>
            <th>上段平均</th>
            <th>中段平均</th>
            <th>下段平均</th>
            <th>白黒基準</th>
          </tr>
        </thead>
        <tbody>${tableRows}</tbody>
      </table>
    </section>
  `;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

el.btnExportPdf.addEventListener("click", () => {
  buildPrintReportDom();
  el.pdfModal.hidden = false;
});

function closePdfModal() {
  el.pdfModal.hidden = true;
}

el.btnClosePdfModal.addEventListener("click", closePdfModal);
el.btnCancelPdfModal.addEventListener("click", closePdfModal);
el.btnExecutePrint.addEventListener("click", () => {
  closePdfModal();
  setTimeout(() => window.print(), 100);
});
