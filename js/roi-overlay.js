/**
 * 4点自由四角形による解析範囲（9分割枠および白・黒基準枠）の描画・操作モジュール
 * 頂点配列順: [0: 左上, 1: 右上, 2: 右下, 3: 左下]
 */

export const AREA_LABELS = [
  "上-左", "上-中", "上-右",
  "中-左", "中-中", "中-右",
  "下-左", "下-中", "下-右"
];

function rectToPoints(x, y, w, h) {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h }
  ];
}

export function createDefaultRoiState() {
  return {
    activeTarget: "main",
    main: {
      points: rectToPoints(0.15, 0.15, 0.70, 0.70)
    },
    white: {
      enabled: false,
      points: rectToPoints(0.04, 0.08, 0.09, 0.14)
    },
    black: {
      enabled: false,
      points: rectToPoints(0.87, 0.08, 0.09, 0.14)
    }
  };
}

/**
 * 旧フォーマット (x, y, w, h) の保存データを受け取った場合に 4点形式へ変換する
 */
export function normalizeRoiState(raw) {
  const def = createDefaultRoiState();
  if (!raw) return def;

  const convertBox = (src, fallback) => {
    if (!src) return fallback;
    if (Array.isArray(src.points) && src.points.length === 4) {
      return {
        ...fallback,
        ...src,
        points: src.points.map((p) => ({
          x: Math.min(1, Math.max(0, Number(p.x) || 0)),
          y: Math.min(1, Math.max(0, Number(p.y) || 0))
        }))
      };
    }
    if (typeof src.x === "number") {
      return {
        ...fallback,
        enabled: Boolean(src.enabled),
        points: rectToPoints(src.x, src.y, src.w, src.h)
      };
    }
    return fallback;
  };

  return {
    activeTarget: raw.activeTarget || "main",
    main: convertBox(raw.main, def.main),
    white: convertBox(raw.white, def.white),
    black: convertBox(raw.black, def.black)
  };
}

/**
 * 4点 [TL, TR, BR, BL] の双線形補間座標を返す
 */
export function bilinearPoint(points, u, v) {
  const [p0, p1, p2, p3] = points;
  const iu = 1 - u;
  const iv = 1 - v;
  return {
    x: iu * iv * p0.x + u * iv * p1.x + u * v * p2.x + iu * v * p3.x,
    y: iu * iv * p0.y + u * iv * p1.y + u * v * p2.y + iu * v * p3.y
  };
}

/**
 * 9分割の指定セル (row: 0..2, col: 0..2) の4頂点を返す
 */
export function getSubQuadPoints(points, row, col) {
  const u0 = col / 3;
  const u1 = (col + 1) / 3;
  const v0 = row / 3;
  const v1 = (row + 1) / 3;
  return [
    bilinearPoint(points, u0, v0),
    bilinearPoint(points, u1, v0),
    bilinearPoint(points, u1, v1),
    bilinearPoint(points, u0, v1)
  ];
}

function isPointInPolygon(px, py, polygonPx) {
  let inside = false;
  for (let i = 0, j = polygonPx.length - 1; i < polygonPx.length; j = i++) {
    const xi = polygonPx[i].x;
    const yi = polygonPx[i].y;
    const xj = polygonPx[j].x;
    const yj = polygonPx[j].y;

    const intersect =
      (yi > py) !== (yj > py) &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export class RoiOverlayController {
  constructor(canvas, state, onChange) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.state = state;
    this.onChange = onChange;

    this.editable = true;
    this.dragInfo = null;
    this.handleHitRadius = 26; // iPadの指操作向けに広めに設定

    this._bindEvents();
  }

  setState(newState) {
    this.state = newState;
    this.draw();
  }

  setEditable(editable) {
    this.editable = editable;
    if (!editable) {
      this.dragInfo = null;
    }
    this.draw();
  }

  syncSize(width, height) {
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.draw();
  }

  _bindEvents() {
    this.canvas.addEventListener("pointerdown", (e) => this._onPointerDown(e));
    window.addEventListener("pointermove", (e) => this._onPointerMove(e));
    window.addEventListener("pointerup", (e) => this._onPointerUp(e));
    window.addEventListener("pointercancel", (e) => this._onPointerUp(e));
  }

  _getNormalizedPoint(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return { nx: 0, ny: 0, px: 0, py: 0, w: 1, h: 1 };
    }
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    return {
      nx: Math.min(1, Math.max(0, px / rect.width)),
      ny: Math.min(1, Math.max(0, py / rect.height)),
      px,
      py,
      w: rect.width,
      h: rect.height
    };
  }

  _hitTestQuad(quad, pt) {
    const ptsPx = quad.points.map((p) => ({ x: p.x * pt.w, y: p.y * pt.h }));

    // 1. 4頂点のハンドルを優先判定
    let bestVertex = -1;
    let bestDist = Infinity;
    for (let i = 0; i < 4; i++) {
      const dist = Math.hypot(pt.px - ptsPx[i].x, pt.py - ptsPx[i].y);
      if (dist <= this.handleHitRadius && dist < bestDist) {
        bestDist = dist;
        bestVertex = i;
      }
    }
    if (bestVertex !== -1) {
      return { mode: "vertex", vertexIndex: bestVertex };
    }

    // 2. 四角形の内側判定（4点まとめて平行移動）
    if (isPointInPolygon(pt.px, pt.py, ptsPx)) {
      return { mode: "move", vertexIndex: -1 };
    }
    return null;
  }

  _onPointerDown(e) {
    if (!this.editable) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;

    const pt = this._getNormalizedPoint(e.clientX, e.clientY);
    const targets = [this.state.activeTarget, "white", "black", "main"].filter(
      (v, idx, arr) => arr.indexOf(v) === idx
    );

    for (const target of targets) {
      const quad = this.state[target];
      if (!quad || (target !== "main" && !quad.enabled)) continue;

      const hit = this._hitTestQuad(quad, pt);
      if (hit) {
        e.preventDefault();
        this.canvas.setPointerCapture(e.pointerId);
        this.state.activeTarget = target;
        this.dragInfo = {
          pointerId: e.pointerId,
          target,
          mode: hit.mode,
          vertexIndex: hit.vertexIndex,
          startNx: pt.nx,
          startNy: pt.ny,
          origPoints: quad.points.map((p) => ({ ...p }))
        };
        if (this.onChange) this.onChange(this.state, true);
        this.draw();
        return;
      }
    }
  }

  _onPointerMove(e) {
    if (!this.editable || !this.dragInfo || e.pointerId !== this.dragInfo.pointerId) return;
    e.preventDefault();

    const pt = this._getNormalizedPoint(e.clientX, e.clientY);
    const quad = this.state[this.dragInfo.target];

    if (this.dragInfo.mode === "vertex") {
      quad.points[this.dragInfo.vertexIndex] = {
        x: Math.min(1, Math.max(0, pt.nx)),
        y: Math.min(1, Math.max(0, pt.ny))
      };
    } else if (this.dragInfo.mode === "move") {
      let dx = pt.nx - this.dragInfo.startNx;
      let dy = pt.ny - this.dragInfo.startNy;

      const xs = this.dragInfo.origPoints.map((p) => p.x);
      const ys = this.dragInfo.origPoints.map((p) => p.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);

      dx = Math.min(1 - maxX, Math.max(-minX, dx));
      dy = Math.min(1 - maxY, Math.max(-minY, dy));

      quad.points = this.dragInfo.origPoints.map((p) => ({
        x: p.x + dx,
        y: p.y + dy
      }));
    }

    this.draw();
    if (this.onChange) this.onChange(this.state, false);
  }

  _onPointerUp(e) {
    if (!this.dragInfo || e.pointerId !== this.dragInfo.pointerId) return;
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    this.dragInfo = null;
    if (this.onChange) this.onChange(this.state, true);
  }

  draw() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    drawRoiOnContext(ctx, w, h, this.state, this.editable);
  }
}

/**
 * 4点自由四角形＆9分割ラインの描画（オーバーレイ・キャプチャ画像共通）
 */
export function drawRoiOnContext(ctx, w, h, state, showHandles = false) {
  const dpr = showHandles ? (window.devicePixelRatio || 1) : 1;
  const lineScale = Math.max(1, w / 640);

  // 1. メイン計測枠（9分割）
  const mainPts = state.main.points.map((p) => ({ x: p.x * w, y: p.y * h }));

  ctx.save();
  // 外周二重線
  ctx.beginPath();
  ctx.moveTo(mainPts[0].x, mainPts[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(mainPts[i].x, mainPts[i].y);
  ctx.closePath();

  ctx.lineWidth = 3 * lineScale;
  ctx.strokeStyle = "rgba(28, 30, 27, 0.85)";
  ctx.stroke();

  ctx.lineWidth = 1.5 * lineScale;
  ctx.strokeStyle = "#fbfbf9";
  ctx.stroke();

  // 9分割の対辺3等分ライン（双線形補間）
  ctx.setLineDash([4 * lineScale, 4 * lineScale]);
  for (let i = 1; i <= 2; i++) {
    const ratio = i / 3;
    const topPt = bilinearPoint(mainPts, ratio, 0);
    const botPt = bilinearPoint(mainPts, ratio, 1);
    const leftPt = bilinearPoint(mainPts, 0, ratio);
    const rightPt = bilinearPoint(mainPts, 1, ratio);

    ctx.lineWidth = 2 * lineScale;
    ctx.strokeStyle = "rgba(28, 30, 27, 0.72)";
    ctx.beginPath();
    ctx.moveTo(topPt.x, topPt.y);
    ctx.lineTo(botPt.x, botPt.y);
    ctx.moveTo(leftPt.x, leftPt.y);
    ctx.lineTo(rightPt.x, rightPt.y);
    ctx.stroke();

    ctx.lineWidth = 1 * lineScale;
    ctx.strokeStyle = "#fbfbf9";
    ctx.beginPath();
    ctx.moveTo(topPt.x, topPt.y);
    ctx.lineTo(botPt.x, botPt.y);
    ctx.moveTo(leftPt.x, leftPt.y);
    ctx.lineTo(rightPt.x, rightPt.y);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // 各セルの中心にラベル描画
  const fontSize = Math.max(10, Math.round(11 * lineScale));
  ctx.font = `600 ${fontSize}px sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";

  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const idx = r * 3 + c;
      const center = bilinearPoint(mainPts, (c + 0.5) / 3, (r + 0.5) / 3);
      const label = AREA_LABELS[idx];
      const textW = ctx.measureText(label).width;
      ctx.fillStyle = "rgba(28, 30, 27, 0.72)";
      ctx.fillRect(center.x - textW / 2 - 3, center.y - fontSize / 2 - 2, textW + 6, fontSize + 4);
      ctx.fillStyle = "#fbfbf9";
      ctx.fillText(label, center.x, center.y);
    }
  }

  if (showHandles && state.activeTarget === "main") {
    drawVertexHandles(ctx, mainPts, 7.5 * dpr, "#224b6e");
  }
  ctx.restore();

  // 2. 白基準枠
  if (state.white.enabled) {
    drawRefQuad(
      ctx,
      w,
      h,
      state.white,
      "白基準",
      "#f5f5f2",
      showHandles && state.activeTarget === "white",
      dpr,
      lineScale
    );
  }

  // 3. 黒基準枠
  if (state.black.enabled) {
    drawRefQuad(
      ctx,
      w,
      h,
      state.black,
      "黒基準",
      "#d9822b",
      showHandles && state.activeTarget === "black",
      dpr,
      lineScale
    );
  }
}

function drawRefQuad(ctx, w, h, quad, label, accentColor, active, dpr, lineScale) {
  const pts = quad.points.map((p) => ({ x: p.x * w, y: p.y * h }));

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();

  ctx.lineWidth = 3 * lineScale;
  ctx.strokeStyle = "rgba(28, 30, 27, 0.9)";
  ctx.stroke();

  ctx.lineWidth = 1.5 * lineScale;
  ctx.strokeStyle = accentColor;
  ctx.stroke();

  const fontSize = Math.max(10, Math.round(11 * lineScale));
  ctx.font = `700 ${fontSize}px sans-serif`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  const textW = ctx.measureText(label).width;
  const lx = pts[0].x;
  const ly = Math.max(0, pts[0].y - fontSize - 6);
  ctx.fillStyle = "rgba(28, 30, 27, 0.85)";
  ctx.fillRect(lx, ly, textW + 8, fontSize + 4);
  ctx.fillStyle = accentColor;
  ctx.fillText(label, lx + 4, ly + 2);

  if (active) {
    drawVertexHandles(ctx, pts, 7 * dpr, accentColor);
  }
  ctx.restore();
}

function drawVertexHandles(ctx, pts, radius, fill) {
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#fbfbf9";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(p.x, p.y, radius + 1.5, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#1c1e1b";
    ctx.stroke();
  }
}
