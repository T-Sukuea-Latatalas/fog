import { AREA_LABELS } from "./roi-overlay.js";

/**
 * 依存ゼロのSVG時系列グラフ描画モジュール
 * タップ/ドラッグによる検査時刻選択と動画フレーム連動対応
 */

const SERIES_COLORS = {
  overall: "#1c1e1b",
  0: "#1d4ed8", // 上左
  1: "#2563eb", // 上中
  2: "#60a5fa", // 上右
  3: "#0f766e", // 中左
  4: "#14b8a6", // 中中
  5: "#5eead4", // 中右
  6: "#9a3412", // 下左
  7: "#d97706", // 下中
  8: "#f59e0b"  // 下右
};

export function computeCalibratedValue(sample, seriesKey, metric, calibration) {
  const target = seriesKey === "overall" ? sample.overall : sample.areas[Number(seriesKey)];
  if (!target) return null;
  const val = target[metric];

  if (calibration === "raw") return val;
  if (calibration === "diffBlack" && sample.blackRef) {
    return Math.round((val - sample.blackRef[metric]) * 100) / 100;
  }
  if (calibration === "diffWhite" && sample.whiteRef) {
    return Math.round((sample.whiteRef[metric] - val) * 100) / 100;
  }
  if (calibration === "normalized" && sample.whiteRef && sample.blackRef) {
    const span = sample.whiteRef[metric] - sample.blackRef[metric];
    if (Math.abs(span) < 0.01) return 0;
    return Math.round((((val - sample.blackRef[metric]) / span) * 100) * 100) / 100;
  }
  return val;
}

export function getSeriesLabel(key) {
  return key === "overall" ? "全体平均" : AREA_LABELS[Number(key)];
}

export function renderTimeSeriesSvg(container, options) {
  const {
    samples,
    selectedSeries,
    metric,
    calibration,
    autoScale,
    inspectedTime,
    onInspect
  } = options;

  container.innerHTML = "";
  if (!samples || samples.length === 0) {
    container.innerHTML = `<p class="chart-placeholder">表示できる計測データがありません。</p>`;
    return null;
  }

  const activeKeys = Array.from(selectedSeries);
  if (activeKeys.length === 0) {
    container.innerHTML = `<p class="chart-placeholder">表示区画が選択されていません。上の区画ボタンから1つ以上選択してください。</p>`;
    return null;
  }

  const width = 760;
  const height = 360;
  const margin = { top: 20, right: 24, bottom: 56, left: 54 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;

  const tMin = samples[0].time;
  const tMax = samples[samples.length - 1].time;
  const tSpan = Math.max(0.01, tMax - tMin);

  // Y軸範囲の計算
  let yMin = 0;
  let yMax = calibration === "normalized" ? 100 : 255;

  if (autoScale || calibration === "diffBlack" || calibration === "diffWhite") {
    let minVal = Infinity;
    let maxVal = -Infinity;
    for (const s of samples) {
      for (const k of activeKeys) {
        const v = computeCalibratedValue(s, k, metric, calibration);
        if (v !== null) {
          if (v < minVal) minVal = v;
          if (v > maxVal) maxVal = v;
        }
      }
    }
    if (minVal !== Infinity) {
      const pad = Math.max(2, (maxVal - minVal) * 0.1);
      yMin = autoScale ? Math.floor(minVal - pad) : Math.min(0, Math.floor(minVal - pad));
      yMax = Math.ceil(maxVal + pad);
      if (yMax <= yMin) yMax = yMin + 10;
    }
  }

  const ySpan = Math.max(0.01, yMax - yMin);
  const toX = (t) => margin.left + ((t - tMin) / tSpan) * plotW;
  const toY = (v) => margin.top + plotH - ((v - yMin) / ySpan) * plotH;

  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "RGB・輝度の時系列変化グラフ");

  // グリッドとY軸目盛
  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const val = yMin + (ySpan * i) / yTicks;
    const py = toY(val);

    const gridLine = document.createElementNS(ns, "line");
    gridLine.setAttribute("x1", margin.left);
    gridLine.setAttribute("x2", width - margin.right);
    gridLine.setAttribute("y1", py);
    gridLine.setAttribute("y2", py);
    gridLine.setAttribute("stroke", "#e1e4de");
    gridLine.setAttribute("stroke-width", "1");
    svg.appendChild(gridLine);

    const label = document.createElementNS(ns, "text");
    label.setAttribute("x", margin.left - 8);
    label.setAttribute("y", py + 4);
    label.setAttribute("text-anchor", "end");
    label.setAttribute("font-size", "11");
    label.setAttribute("fill", "#525650");
    label.textContent = Math.round(val * 10) / 10;
    svg.appendChild(label);
  }

  // X軸目盛
  const xTicks = Math.min(6, Math.max(2, samples.length - 1));
  for (let i = 0; i <= xTicks; i++) {
    const tVal = tMin + (tSpan * i) / xTicks;
    const px = toX(tVal);

    const tickLine = document.createElementNS(ns, "line");
    tickLine.setAttribute("x1", px);
    tickLine.setAttribute("x2", px);
    tickLine.setAttribute("y1", margin.top + plotH);
    tickLine.setAttribute("y2", margin.top + plotH + 5);
    tickLine.setAttribute("stroke", "#9fa59a");
    svg.appendChild(tickLine);

    const label = document.createElementNS(ns, "text");
    label.setAttribute("x", px);
    label.setAttribute("y", margin.top + plotH + 18);
    label.setAttribute("text-anchor", "middle");
    label.setAttribute("font-size", "11");
    label.setAttribute("fill", "#525650");
    label.textContent = `${tVal.toFixed(1)}s`;
    svg.appendChild(label);
  }

  // 軸線
  const axis = document.createElementNS(ns, "path");
  axis.setAttribute("d", `M ${margin.left} ${margin.top} V ${margin.top + plotH} H ${width - margin.right}`);
  axis.setAttribute("fill", "none");
  axis.setAttribute("stroke", "#525650");
  axis.setAttribute("stroke-width", "1.2");
  svg.appendChild(axis);

  // Y軸タイトル
  const yUnit = calibration === "normalized" ? "正規化値 (%)" : "値";
  const yAxisTitle = document.createElementNS(ns, "text");
  yAxisTitle.setAttribute("x", 14);
  yAxisTitle.setAttribute("y", margin.top + plotH / 2);
  yAxisTitle.setAttribute("transform", `rotate(-90 14 ${margin.top + plotH / 2})`);
  yAxisTitle.setAttribute("text-anchor", "middle");
  yAxisTitle.setAttribute("font-size", "11");
  yAxisTitle.setAttribute("fill", "#525650");
  yAxisTitle.textContent = yUnit;
  svg.appendChild(yAxisTitle);

  // X軸タイトル
  const xAxisTitle = document.createElementNS(ns, "text");
  xAxisTitle.setAttribute("x", margin.left + plotW / 2);
  xAxisTitle.setAttribute("y", height - 20);
  xAxisTitle.setAttribute("text-anchor", "middle");
  xAxisTitle.setAttribute("font-size", "11");
  xAxisTitle.setAttribute("fill", "#525650");
  xAxisTitle.textContent = "経過時間 (秒)";
  svg.appendChild(xAxisTitle);

  // 折れ線パス描画
  for (const key of activeKeys) {
    const pts = [];
    for (const s of samples) {
      const val = computeCalibratedValue(s, key, metric, calibration);
      if (val !== null) {
        pts.push(`${toX(s.time).toFixed(1)},${toY(val).toFixed(1)}`);
      }
    }
    if (pts.length === 0) continue;

    const poly = document.createElementNS(ns, "polyline");
    poly.setAttribute("fill", "none");
    poly.setAttribute("stroke", SERIES_COLORS[key] || "#224b6e");
    poly.setAttribute("stroke-width", key === "overall" ? "2.6" : "1.6");
    if (key === "overall") {
      poly.setAttribute("stroke-dasharray", "5,3");
    }
    poly.setAttribute("points", pts.join(" "));
    svg.appendChild(poly);
  }

  // 凡例（グラフ下部）
  const legendGroup = document.createElementNS(ns, "g");
  let lx = margin.left;
  const ly = height - 6;
  for (const key of activeKeys) {
    const labelText = getSeriesLabel(key);
    const chip = document.createElementNS(ns, "line");
    chip.setAttribute("x1", lx);
    chip.setAttribute("x2", lx + 14);
    chip.setAttribute("y1", ly - 4);
    chip.setAttribute("y2", ly - 4);
    chip.setAttribute("stroke", SERIES_COLORS[key]);
    chip.setAttribute("stroke-width", key === "overall" ? "2.6" : "2");
    if (key === "overall") chip.setAttribute("stroke-dasharray", "4,2");
    legendGroup.appendChild(chip);

    const text = document.createElementNS(ns, "text");
    text.setAttribute("x", lx + 18);
    text.setAttribute("y", ly);
    text.setAttribute("font-size", "10.5");
    text.setAttribute("fill", "#1c1e1b");
    text.textContent = labelText;
    legendGroup.appendChild(text);

    lx += 18 + labelText.length * 11 + 12;
  }
  svg.appendChild(legendGroup);

  // 検査用ガイドライン（選択位置を視覚化）
  const guideLine = document.createElementNS(ns, "line");
  guideLine.setAttribute("y1", margin.top);
  guideLine.setAttribute("y2", margin.top + plotH);
  guideLine.setAttribute("stroke", "#224b6e");
  guideLine.setAttribute("stroke-width", "1.6");
  guideLine.setAttribute("stroke-dasharray", "3,3");
  if (typeof inspectedTime === "number") {
    const gx = toX(Math.min(tMax, Math.max(tMin, inspectedTime)));
    guideLine.setAttribute("x1", gx);
    guideLine.setAttribute("x2", gx);
    guideLine.setAttribute("visibility", "visible");
  } else {
    guideLine.setAttribute("visibility", "hidden");
  }
  svg.appendChild(guideLine);

  const hitOverlay = document.createElementNS(ns, "rect");
  hitOverlay.setAttribute("x", margin.left);
  hitOverlay.setAttribute("y", margin.top);
  hitOverlay.setAttribute("width", plotW);
  hitOverlay.setAttribute("height", plotH);
  hitOverlay.setAttribute("fill", "transparent");
  hitOverlay.style.cursor = "crosshair";
  svg.appendChild(hitOverlay);

  let isDragging = false;
  const inspectAt = (clientX) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * width;
    const ratio = Math.min(1, Math.max(0, (svgX - margin.left) / plotW));
    const targetTime = tMin + ratio * tSpan;

    let nearest = samples[0];
    let minDiff = Infinity;
    for (const s of samples) {
      const diff = Math.abs(s.time - targetTime);
      if (diff < minDiff) {
        minDiff = diff;
        nearest = s;
      }
    }

    const gx = toX(nearest.time);
    guideLine.setAttribute("x1", gx);
    guideLine.setAttribute("x2", gx);
    guideLine.setAttribute("visibility", "visible");

    if (onInspect) {
      onInspect(nearest);
    }
  };

  hitOverlay.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    isDragging = true;
    hitOverlay.setPointerCapture(e.pointerId);
    inspectAt(e.clientX);
  });

  hitOverlay.addEventListener("pointermove", (e) => {
    if (isDragging || e.pointerType === "mouse") {
      inspectAt(e.clientX);
    }
  });

  const endDrag = (e) => {
    if (!isDragging) return;
    isDragging = false;
    try {
      hitOverlay.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };
  hitOverlay.addEventListener("pointerup", endDrag);
  hitOverlay.addEventListener("pointercancel", endDrag);

  container.appendChild(svg);
  return svg;
}
