/**
 * 動画キャンバス上の解析範囲（9分割枠および白・黒基準枠）の表示とタッチ/マウス操作
 */

export const AREA_LABELS = [
  "上-左", "上-中", "上-右",
  "中-左", "中-中", "中-右",
  "下-左", "下-中", "下-右"
];

export function createDefaultRoiState() {
  return {
    activeTarget: "main",
    main: { x: 0.15, y: 0.15, w: 0.70, h: 0.70 },
    white: { enabled: false, x: 0.04, y: 0.08, w: 0.09, h: 0.14 },
    black: { enabled: false, x: 0.87, y: 0.08, w: 0.09, h: 0.14 }
  };
}

export class RoiOverlayController {
  constructor(canvas, state, onChange) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.state = state;
    this.onChange = onChange;

    this.dragInfo = null;
    this.handleRadius = 11; // iPadでのタップ判定を広く確保

    this._bindEvents();
  }

  setState(newState) {
    this.state = newState;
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
    if (rect.width === 0 || rect.height === 0) return { nx: 0, ny: 0, px: 0, py: 0, w: 1, h: 1 };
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

  _hitTestBox(box, pt) {
    const x1 = box.x * pt.w;
    const y1 = box.y * pt.h;
    const x2 = (box.x + box.w) * pt.w;
    const y2 = (box.y + box.h) * pt.h;
    const r = this.handleRadius + 8;

    const corners = [
      { mode: "nw", cx: x1, cy: y1 },
      { mode: "ne", cx: x2, cy: y1 },
      { mode: "sw", cx: x1, cy: y2 },
      { mode: "se", cx: x2, cy: y2 }
    ];

    for (const c of corners) {
      if (Math.hypot(pt.px - c.cx, pt.py - c.cy) <= r) {
        return c.mode;
      }
    }

    if (pt.px >= x1 && pt.px <= x2 && pt.py >= y1 && pt.py <= y2) {
      return "move";
    }
    return null;
  }

  _onPointerDown(e) {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const pt = this._getNormalizedPoint(e.clientX, e.clientY);

    // 現在アクティブな枠を優先して判定し、それ以外も有効なら触れるようにする
    const targets = [this.state.activeTarget, "white", "black", "main"].filter(
      (v, idx, arr) => arr.indexOf(v) === idx
    );

    for (const target of targets) {
      const box = this.state[target];
      if (!box || (target !== "main" && !box.enabled)) continue;
      const mode = this._hitTestBox(box, pt);
      if (mode) {
        e.preventDefault();
        this.canvas.setPointerCapture(e.pointerId);
        this.state.activeTarget = target;
        this.dragInfo = {
          pointerId: e.pointerId,
          target,
          mode,
          startNx: pt.nx,
          startNy: pt.ny,
          origBox: { ...box }
        };
        if (this.onChange) this.onChange(this.state, true);
        this.draw();
        return;
      }
    }
  }

  _onPointerMove(e) {
    if (!this.dragInfo || e.pointerId !== this.dragInfo.pointerId) return;
    e.preventDefault();
    const pt = this._getNormalizedPoint(e.clientX, e.clientY);
    const dx = pt.nx - this.dragInfo.startNx;
    const dy = pt.ny - this.dragInfo.startNy;
    const orig = this.dragInfo.origBox;
    const box = this.state[this.dragInfo.target];
    const minSize = 0.04;

    if (this.dragInfo.mode === "move") {
      box.x = Math.min(1 - orig.w, Math.max(0, orig.x + dx));
      box.y = Math.min(1 - orig.h, Math.max(0, orig.y + dy));
    } else {
      let left = orig.x;
      let top = orig.y;
      let right = orig.x + orig.w;
      let bottom = orig.y + orig.h;

      if (this.dragInfo.mode.includes("w")) {
        left = Math.min(right - minSize, Math.max(0, orig.x + dx));
      }
      if (this.dragInfo.mode.includes("e")) {
        right = Math.max(left + minSize, Math.min(1, orig.x + orig.w + dx));
      }
      if (this.dragInfo.mode.includes("n")) {
        top = Math.min(bottom - minSize, Math.max(0, orig.y + dy));
      }
      if (this.dragInfo.mode.includes("s")) {
        bottom = Math.max(top + minSize, Math.min(1, orig.y + orig.h + dy));
      }
      box.x = left;
      box.y = top;
      box.w = right - left;
      box.h = bottom - top;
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

    drawRoiOnContext(ctx, w, h, this.state, true);
  }
}

/**
 * オーバーレイおよびキャプチャ写真生成の両方で使う共通描画関数
 */
export function drawRoiOnContext(ctx, w, h, state, showHandles = false) {
  const dpr = showHandles ? (window.devicePixelRatio || 1) : 1;
  const lineScale = Math.max(1, w / 640);

  // 1. メイン計測枠（9分割）
  const m = state.main;
  const mx = m.x * w;
  const my = m.y * h;
  const mw = m.w * w;
  const mh = m.h * h;

  // 外周の二重線（視認性確保）
  ctx.save();
  ctx.lineWidth = 3 * lineScale;
  ctx.strokeStyle = "rgba(28, 30, 27, 0.85)";
  ctx.strokeRect(mx, my, mw, mh);

  ctx.lineWidth = 1.5 * lineScale;
  ctx.strokeStyle = "#fbfbf9";
  ctx.strokeRect(mx, my, mw, mh);

  // 9分割の内線
  ctx.setLineDash([4 * lineScale, 4 * lineScale]);
  for (let i = 1; i <= 2; i++) {
    const vx = mx + (mw * i) / 3;
    const hy = my + (mh * i) / 3;

    ctx.lineWidth = 2 * lineScale;
    ctx.strokeStyle = "rgba(28, 30, 27, 0.7)";
    ctx.beginPath();
    ctx.moveTo(vx, my);
    ctx.lineTo(vx, my + mh);
    ctx.moveTo(mx, hy);
    ctx.lineTo(mx + mw, hy);
    ctx.stroke();

    ctx.lineWidth = 1 * lineScale;
    ctx.strokeStyle = "#fbfbf9";
    ctx.beginPath();
    ctx.moveTo(vx, my);
    ctx.lineTo(vx, my + mh);
    ctx.moveTo(mx, hy);
    ctx.lineTo(mx + mw, hy);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // 各セルのラベル
  const fontSize = Math.max(10, Math.round(11 * lineScale));
  ctx.font = `600 ${fontSize}px sans-serif`;
  ctx.textBaseline = "top";
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const idx = r * 3 + c;
      const cx = mx + (mw * c) / 3 + 4 * lineScale;
      const cy = my + (mh * r) / 3 + 4 * lineScale;
      const label = AREA_LABELS[idx];
      ctx.fillStyle = "rgba(28, 30, 27, 0.75)";
      const textW = ctx.measureText(label).width;
      ctx.fillRect(cx - 2, cy - 1, textW + 4, fontSize + 3);
      ctx.fillStyle = "#fbfbf9";
      ctx.fillText(label, cx, cy);
    }
  }

  if (showHandles && state.activeTarget === "main") {
    drawCornerHandles(ctx, mx, my, mw, mh, 6 * dpr, "#224b6e");
  }
  ctx.restore();

  // 2. 白基準枠
  if (state.white.enabled) {
    drawRefBox(ctx, w, h, state.white, "白基準", "#f5f5f2", showHandles && state.activeTarget === "white", dpr, lineScale);
  }

  // 3. 黒基準枠
  if (state.black.enabled) {
    drawRefBox(ctx, w, h, state.black, "黒基準", "#d9822b", showHandles && state.activeTarget === "black", dpr, lineScale);
  }
}

function drawRefBox(ctx, w, h, box, label, accentColor, active, dpr, lineScale) {
  const bx = box.x * w;
  const by = box.y * h;
  const bw = box.w * w;
  const bh = box.h * h;

  ctx.save();
  ctx.lineWidth = 3 * lineScale;
  ctx.strokeStyle = "rgba(28, 30, 27, 0.9)";
  ctx.strokeRect(bx, by, bw, bh);

  ctx.lineWidth = 1.5 * lineScale;
  ctx.strokeStyle = accentColor;
  ctx.strokeRect(bx, by, bw, bh);

  const fontSize = Math.max(10, Math.round(11 * lineScale));
  ctx.font = `700 ${fontSize}px sans-serif`;
  const textW = ctx.measureText(label).width;
  ctx.fillStyle = "rgba(28, 30, 27, 0.85)";
  ctx.fillRect(bx, Math.max(0, by - fontSize - 4), textW + 8, fontSize + 4);
  ctx.fillStyle = accentColor;
  ctx.textBaseline = "top";
  ctx.fillText(label, bx + 4, Math.max(1, by - fontSize - 2));

  if (active) {
    drawCornerHandles(ctx, bx, by, bw, bh, 6 * dpr, accentColor);
  }
  ctx.restore();
}

function drawCornerHandles(ctx, x, y, w, h, size, fill) {
  const corners = [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h]
  ];
  for (const [cx, cy] of corners) {
    ctx.fillStyle = fill;
    ctx.strokeStyle = "#1c1e1b";
    ctx.lineWidth = 1.5;
    ctx.fillRect(cx - size, cy - size, size * 2, size * 2);
    ctx.strokeRect(cx - size, cy - size, size * 2, size * 2);
  }
}