import { AREA_LABELS } from "./roi-overlay.js";
import { computeCalibratedValue } from "./chart-renderer.js";

/**
 * CSV・JSON・ZIP（無圧縮STORE方式）の生成および読み込みモジュール
 */

function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvText(projectData) {
  const { meta, notes, samples } = projectData;
  const lines = [];

  lines.push(["# 霧濃度RGB計測データ"].map(escapeCsvCell).join(","));
  lines.push(["動画ファイル名", meta.videoName || "なし"].map(escapeCsvCell).join(","));
  lines.push(["計測日時", meta.createdAt || ""].map(escapeCsvCell).join(","));
  lines.push(["計測間隔(秒)", meta.interval].map(escapeCsvCell).join(","));
  lines.push(["白基準板", meta.useWhiteRef ? "使用" : "未使用"].map(escapeCsvCell).join(","));
  lines.push(["黒基準板", meta.useBlackRef ? "使用" : "未使用"].map(escapeCsvCell).join(","));
  lines.push(["実験条件・備考", notes || ""].map(escapeCsvCell).join(","));
  lines.push("");

  const headers = [
    "時刻(秒)",
    "全体_R", "全体_G", "全体_B", "全体_RGB平均", "全体_輝度"
  ];

  AREA_LABELS.forEach((label) => {
    headers.push(`${label}_R`, `${label}_G`, `${label}_B`, `${label}_輝度`);
  });

  if (meta.useWhiteRef) {
    headers.push("白基準_R", "白基準_G", "白基準_B", "白基準_輝度", "全体_白基準差(輝度)");
  }
  if (meta.useBlackRef) {
    headers.push("黒基準_R", "黒基準_G", "黒基準_B", "黒基準_輝度", "全体_黒基準差(輝度)");
  }
  if (meta.useWhiteRef && meta.useBlackRef) {
    headers.push("全体_白黒正規化輝度(%)");
    AREA_LABELS.forEach((label) => {
      headers.push(`${label}_白黒正規化輝度(%)`);
    });
  }

  lines.push(headers.map(escapeCsvCell).join(","));

  for (const s of samples) {
    const row = [
      s.time,
      s.overall.r, s.overall.g, s.overall.b, s.overall.avg, s.overall.lum
    ];

    for (const a of s.areas) {
      row.push(a.r, a.g, a.b, a.lum);
    }

    if (meta.useWhiteRef) {
      const w = s.whiteRef || { r: "", g: "", b: "", lum: "" };
      const diffW = s.whiteRef ? computeCalibratedValue(s, "overall", "lum", "diffWhite") : "";
      row.push(w.r, w.g, w.b, w.lum, diffW);
    }
    if (meta.useBlackRef) {
      const b = s.blackRef || { r: "", g: "", b: "", lum: "" };
      const diffB = s.blackRef ? computeCalibratedValue(s, "overall", "lum", "diffBlack") : "";
      row.push(b.r, b.g, b.b, b.lum, diffB);
    }
    if (meta.useWhiteRef && meta.useBlackRef) {
      row.push(computeCalibratedValue(s, "overall", "lum", "normalized") ?? "");
      for (let idx = 0; idx < 9; idx++) {
        row.push(computeCalibratedValue(s, String(idx), "lum", "normalized") ?? "");
      }
    }

    lines.push(row.map(escapeCsvCell).join(","));
  }

  // UTF-8 BOM付きで返却（Excel / Numbers での文字化け防止）
  return "\uFEFF" + lines.join("\r\n");
}

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* =========================================================================
 * 依存ゼロの ZIP (STORE無圧縮) ライター＆リーダー
 * 動画ファイルをチャンク読み込みでCRC32計算し、メモリ複製を抑えてZIP化する
 * ========================================================================= */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc, uint8Array) {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < uint8Array.length; i++) {
    c = CRC_TABLE[(c ^ uint8Array[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function computeBlobCrc32(blob) {
  const chunkSize = 2 * 1024 * 1024; // 2MBチャンク
  let crc = 0;
  for (let offset = 0; offset < blob.size; offset += chunkSize) {
    const slice = blob.slice(offset, Math.min(blob.size, offset + chunkSize));
    const buf = new Uint8Array(await slice.arrayBuffer());
    crc = crc32Update(crc, buf);
  }
  return crc >>> 0;
}

function getDosTimeDate(date = new Date()) {
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const year = Math.max(1980, date.getFullYear()) - 1980;
  const dosDate =
    ((year & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/**
 * entries: [{ name: string, blob: Blob }]
 */
export async function createZipBlob(entries) {
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = getDosTimeDate();

  const parts = [];
  const centralRecords = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const size = entry.blob.size;
    const crc = await computeBlobCrc32(entry.blob);

    // Local File Header (30 bytes + filename)
    const lfh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lfh);
    lv.setUint32(0, 0x04034b50, true); // signature
    lv.setUint16(4, 20, true);         // version needed
    lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
    lv.setUint16(8, 0, true);          // compression: 0 (STORE)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);         // extra length
    new Uint8Array(lfh, 30).set(nameBytes);

    parts.push(new Uint8Array(lfh));
    parts.push(entry.blob);

    // Central Directory Header (46 bytes + filename)
    const cdh = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(cdh);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);    // relative offset of local header
    new Uint8Array(cdh, 46).set(nameBytes);

    centralRecords.push(new Uint8Array(cdh));
    offset += 30 + nameBytes.length + size;
  }

  let cdSize = 0;
  for (const rec of centralRecords) {
    parts.push(rec);
    cdSize += rec.length;
  }

  // End of Central Directory Record (22 bytes)
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  parts.push(new Uint8Array(eocd));

  return new Blob(parts, { type: "application/zip" });
}

/**
 * ZIPファイルを読み込み、中のエントリを { name, getBlob() } の配列で返す
 */
export async function readZipEntries(zipFile) {
  const tailReadSize = Math.min(zipFile.size, 65536 + 22);
  const tailBuf = new Uint8Array(
    await zipFile.slice(zipFile.size - tailReadSize, zipFile.size).arrayBuffer()
  );
  const tailView = new DataView(tailBuf.buffer);

  let eocdPos = -1;
  for (let i = tailBuf.length - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error("有効なZIPファイルではありません。");
  }

  const totalEntries = tailView.getUint16(eocdPos + 10, true);
  const cdSize = tailView.getUint32(eocdPos + 12, true);
  const cdOffset = tailView.getUint32(eocdPos + 16, true);

  const cdBuf = new Uint8Array(
    await zipFile.slice(cdOffset, cdOffset + cdSize).arrayBuffer()
  );
  const cdView = new DataView(cdBuf.buffer);
  const decoder = new TextDecoder("utf-8");

  const entries = [];
  let ptr = 0;

  for (let i = 0; i < totalEntries && ptr + 46 <= cdBuf.length; i++) {
    if (cdView.getUint32(ptr, true) !== 0x02014b50) break;

    const method = cdView.getUint16(ptr + 10, true);
    const compSize = cdView.getUint32(ptr + 20, true);
    const nameLen = cdView.getUint16(ptr + 28, true);
    const extraLen = cdView.getUint16(ptr + 30, true);
    const commentLen = cdView.getUint16(ptr + 32, true);
    const localOffset = cdView.getUint32(ptr + 42, true);

    const name = decoder.decode(cdBuf.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    entries.push({
      name,
      method,
      getBlob: async () => {
        const lfhBuf = new Uint8Array(
          await zipFile.slice(localOffset, localOffset + 30).arrayBuffer()
        );
        const lfhView = new DataView(lfhBuf.buffer);
        const lNameLen = lfhView.getUint16(26, true);
        const lExtraLen = lfhView.getUint16(28, true);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const rawSlice = zipFile.slice(dataStart, dataStart + compSize);

        if (method === 0) {
          return rawSlice;
        }
        if (method === 8 && typeof DecompressionStream !== "undefined") {
          const ds = new DecompressionStream("deflate-raw");
          const stream = rawSlice.stream().pipeThrough(ds);
          return await new Response(stream).blob();
        }
        throw new Error(`未対応のZIP圧縮方式です (method=${method})`);
      }
    });
  }

  return entries;
}