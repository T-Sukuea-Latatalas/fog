import { drawRoiOnContext } from "./roi-overlay.js";

/**
 * 動画フレーム高速解析エンジン
 * - 指定長辺サイズへ縮小してピクセル走査負荷を削減
 * - iOS Safari でのシーク停止を防止するプライミング処理内蔵
 */

function computeRegionAverage(data, imgW, imgH, normBox) {
  const xStart = Math.max(0, Math.floor(normBox.x * imgW));
  const yStart = Math.max(0, Math.floor(normBox.y * imgH));
  const xEnd = Math.min(imgW, Math.ceil((normBox.x + normBox.w) * imgW));
  const yEnd = Math.min(imgH, Math.ceil((normBox.y + normBox.h) * imgH));

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;

  for (let y = yStart; y < yEnd; y++) {
    let rowOffset = (y * imgW + xStart) * 4;
    for (let x = xStart; x < xEnd; x++) {
      rSum += data[rowOffset];
      gSum += data[rowOffset + 1];
      bSum += data[rowOffset + 2];
      count++;
      rowOffset += 4;
    }
  }

  if (count === 0) {
    return { r: 0, g: 0, b: 0, avg: 0, lum: 0 };
  }

  const r = rSum / count;
  const g = gSum / count;
  const b = bSum / count;
  const avg = (r + g + b) / 3;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;

  return {
    r: round2(r),
    g: round2(g),
    b: round2(b),
    avg: round2(avg),
    lum: round2(lum)
  };
}

function round2(val) {
  return Math.round(val * 100) / 100;
}

function seekVideoTo(video, targetTime) {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - targetTime) < 0.005) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener("seeked", onSeeked);
      clearTimeout(timer);
      resolve();
    };

    const onSeeked = () => finish();
    const timer = setTimeout(finish, 2500);

    video.addEventListener("seeked", onSeeked, { once: true });
    video.currentTime = targetTime;
  });
}

export async function analyzeVideoFrames({
  video,
  roiState,
  startTime,
  endTime,
  interval,
  longSideResolution,
  maxPhotos,
  signal,
  onProgress
}) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) {
    throw new Error("動画の解像度を取得できませんでした。");
  }

  // iOS Safari 対策：再生状態を経由してフレームデコーダーを起こす
  video.muted = true;
  try {
    await video.play();
    video.pause();
  } catch {
    // すでに再生可能な環境では無視して続行
  }

  // 解析用縮小キャンバス
  const scale = Math.min(1, longSideResolution / Math.max(vw, vh));
  const aw = Math.max(30, Math.round(vw * scale));
  const ah = Math.max(30, Math.round(vh * scale));
  const analysisCanvas = document.createElement("canvas");
  analysisCanvas.width = aw;
  analysisCanvas.height = ah;
  const actx = analysisCanvas.getContext("2d", { willReadFrequently: true });

  // レポート写真用キャンバス（長辺540px）
  const photoScale = Math.min(1, 540 / Math.max(vw, vh));
  const pw = Math.max(160, Math.round(vw * photoScale));
  const ph = Math.max(90, Math.round(vh * photoScale));

  const rawCanvas = document.createElement("canvas");
  rawCanvas.width = pw;
  rawCanvas.height = ph;
  const rctx = rawCanvas.getContext("2d");

  const overlayCanvas = document.createElement("canvas");
  overlayCanvas.width = pw;
  overlayCanvas.height = ph;
  const octx = overlayCanvas.getContext("2d");

  // タイムスタンプ列生成
  const timestamps = [];
  const safeEnd = Math.min(video.duration || endTime, Math.max(startTime, endTime));
  for (let t = startTime; t <= safeEnd + 0.0001; t += interval) {
    timestamps.push(Math.min(safeEnd, round2(t)));
  }
  if (timestamps.length === 0) {
    timestamps.push(round2(startTime));
  }

  // 写真をキャプチャするインデックスを均等配分で決定
  const photoIndices = new Set();
  const actualPhotoCount = Math.min(maxPhotos, timestamps.length);
  if (actualPhotoCount === 1) {
    photoIndices.add(0);
  } else if (actualPhotoCount > 1) {
    for (let i = 0; i < actualPhotoCount; i++) {
      const idx = Math.round((i * (timestamps.length - 1)) / (actualPhotoCount - 1));
      photoIndices.add(idx);
    }
  }

  // 9分割座標の事前計算
  const areaBoxes = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      areaBoxes.push({
        x: roiState.main.x + (roiState.main.w * col) / 3,
        y: roiState.main.y + (roiState.main.h * row) / 3,
        w: roiState.main.w / 3,
        h: roiState.main.h / 3
      });
    }
  }

  const samples = [];
  const photos = [];

  for (let i = 0; i < timestamps.length; i++) {
    if (signal && signal.aborted) {
      throw new DOMException("解析が中断されました。", "AbortError");
    }

    const t = timestamps[i];
    await seekVideoTo(video, t);

    actx.drawImage(video, 0, 0, aw, ah);
    const imgData = actx.getImageData(0, 0, aw, ah).data;

    const areas = areaBoxes.map((box) => computeRegionAverage(imgData, aw, ah, box));
    const overall = computeRegionAverage(imgData, aw, ah, roiState.main);
    const whiteRef = roiState.white.enabled
      ? computeRegionAverage(imgData, aw, ah, roiState.white)
      : null;
    const blackRef = roiState.black.enabled
      ? computeRegionAverage(imgData, aw, ah, roiState.black)
      : null;

    samples.push({
      time: t,
      overall,
      areas,
      whiteRef,
      blackRef
    });

    if (photoIndices.has(i)) {
      rctx.drawImage(video, 0, 0, pw, ph);
      const rawUrl = rawCanvas.toDataURL("image/jpeg", 0.76);

      octx.drawImage(rawCanvas, 0, 0);
      drawRoiOnContext(octx, pw, ph, roiState, false);
      const overlayUrl = overlayCanvas.toDataURL("image/jpeg", 0.76);

      photos.push({
        time: t,
        overallLum: overall.lum,
        rawUrl,
        overlayUrl
      });
    }

    if (onProgress) {
      onProgress(i + 1, timestamps.length);
    }
  }

  return { samples, photos };
}