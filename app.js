// Browser-side PDF splitting using pdf-lib (UMD global `PDFLib`).
// No network calls, no server. All processing happens in the browser.

(function () {
  const { PDFDocument } = globalThis.PDFLib;

  const $ = (sel) => document.querySelector(sel);
  const fileInput  = $("#file");
  const dropzone   = $("#dropzone");
  const fileline   = $("#fileline");
  const filename   = $("#filename");
  const clearBtn   = $("#clear");
  const splitBtn   = $("#split");
  const downloadBtn= $("#download");
  const dlAgain    = $("#downloadAgain");
  const statusEl   = $("#status");
  const summaryBox = $("#summary");
  const summaryTxt = $("#summaryText");
  const report     = $("#report");

  let sourceBytes = null;
  let sourceName  = "document.pdf";
  let resultBytes = null;
  let resultName  = "split.pdf";
  let sourceIsImage = false;

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = "status";
    if (kind && kind !== "default") statusEl.classList.add(kind);
  }

  function baseName(name) {
    const dot = name.lastIndexOf(".");
    return dot === -1 ? name : name.slice(0, dot);
  }

  function withSuffix(name, suffix) {
    return baseName(name) + "_" + suffix + ".pdf";
  }

  // 从 JPEG 字节里解析 EXIF 旋转（0/90/180/270），纯 JS 实现，无外部依赖
  // 简化版：只处理 APP1 EXIF 段（手机拍照最常见）
  function readJpegExifRotation(bytes) {
    if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return 0;
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let offset = 2;
    while (offset + 4 < u8.length) {
      if (u8[offset] !== 0xFF) return 0;
      const marker = u8[offset + 1];
      if (marker === 0xD9) break;
      // 没有长度的标记
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { offset += 2; continue; }
      const segLen = u8[offset + 2] * 256 + u8[offset + 3];
      const segStart = offset + 4;
      if (marker === 0xE1) {
        // EXIF header: "Exif\0\0" + TIFF
        if (u8[segStart] === 0x45 && u8[segStart + 1] === 0x78 &&
            u8[segStart + 2] === 0x69 && u8[segStart + 3] === 0x66) {
          const tiffStart = segStart + 6;
          const isBig = u8[tiffStart] === 0x4d; // MM (big endian)
          const read16 = (p) => isBig
            ? u8[p] * 256 + u8[p + 1]
            : u8[p + 1] * 256 + u8[p];
          const ifdOffset = read16(tiffStart + 4);
          const ifdBase = tiffStart + ifdOffset;
          const numEntries = read16(ifdBase);
          const ORIENT_TAG = 0x0112;
          for (let i = 0; i < numEntries; i++) {
            const e = ifdBase + 2 + i * 12;
            const tag = read16(e);
            if (tag === ORIENT_TAG) {
              const rot = read16(e + 8);
              if (rot === 6) return 90;
              if (rot === 8) return 270;
              if (rot === 3) return 180;
              return 0;
            }
          }
        }
      }
      if (marker === 0xDA) break;
      offset += 2 + segLen;
    }
    return 0;
  }

  function resetState() {
    sourceBytes = null;
    sourceName  = "document.pdf";
    resultBytes = null;
    resultName  = "split.pdf";
    sourceIsImage = false;
    fileInput.value = "";
    fileline.hidden = true;
    filename.textContent = "";
    splitBtn.disabled    = true;
    downloadBtn.disabled = true;
    dlAgain.disabled     = true;
    summaryBox.hidden    = true;
    report.hidden        = true;
    report.innerHTML     = "";
  }

  function reportItem(label, value) {
    const li   = document.createElement("li");
    const left = document.createElement("span");
    const right = document.createElement("span");
    left.textContent  = label;
    right.textContent = value;
    li.append(left, right);
    report.append(li);
  }

  async function handleFile(file) {
    if (!file) return;
    resetState();
    sourceName = file.name;
    filename.textContent = file.name + " · " + (file.size / 1048576).toFixed(1) + " MB";
    fileline.hidden = false;
    setStatus("正在读取文件");
    try {
      sourceBytes = new Uint8Array(await file.arrayBuffer());
      splitBtn.disabled = false;
      sourceIsImage = file.type && file.type.indexOf("image/") === 0;
      setStatus(sourceIsImage ? "图片已就绪（EXIF " + (readJpegExifRotation(sourceBytes)||0) + "°，像素 " + (sourceIsImage ? "待处理" : "n/a") + "），点击「开始拆分」" : "文件已就绪，点击「开始拆分」", "ok");
    } catch (err) {
      console.error(err);
      setStatus("读取文件失败，请换一个 PDF 再试", "warn");
    }
  }

  // Check if a page is landscape by inspecting its MediaBox + /Rotate.
  function isLandscape(page) {
    const w = page.getSize().width;
    const h = page.getSize().height;
    const rot = page.getRotation().angle % 360;
    if (rot === 90 || rot === 270) return h > w;
    return w > h;
  }

  async function splitPdf() {
    if (!sourceBytes) return;

    splitBtn.disabled = true;
    downloadBtn.disabled = true;
    dlAgain.disabled    = true;
    summaryBox.hidden   = true;
    report.hidden       = true;
    report.innerHTML    = "";
    setStatus("正在拆分，大文件可能需要几分钟");

    try {
      if (sourceIsImage) {
        await splitImage();
        return;
      }

      const srcDoc = await PDFDocument.load(sourceBytes, { ignoreErrors: true });
      const outDoc = await PDFDocument.create();
      const pageCount = srcDoc.getPageCount();
      let landscapeCount = 0;
      let portraitCount  = 0;

      for (let i = 0; i < pageCount; i++) {
        const srcPage = srcDoc.getPage(i);
        const w = srcPage.getSize().width;
        const h = srcPage.getSize().height;
        const landscape = isLandscape(srcPage);

        if (landscape) {
          landscapeCount++;

          const [embedded] = await outDoc.embedPdf(srcDoc, [i]);
          const halfW = w / 2;

          // Left half: page is halfW wide; draw embedded page at origin.
          // The page boundary clips the right portion automatically.
          const leftPage = outDoc.addPage([halfW, h]);
          leftPage.drawPage(embedded);
          const leftIdx = outDoc.getPageCount() - 1;

          // Right half: shift embedded page left by halfW so the right
          // portion of the original page fills the visible area.
          const rightPage = outDoc.addPage([halfW, h]);
          rightPage.drawPage(embedded, { x: -halfW, y: 0 });
          const rightIdx = outDoc.getPageCount() - 1;

          reportItem("原第 " + (i + 1) + " 页", "横向 → 拆成第 " + (leftIdx + 1) + " / " + (rightIdx + 1) + " 页");
        } else {
          portraitCount++;
          const [embedded] = await outDoc.embedPdf(srcDoc, [i]);
          const target = outDoc.addPage([w, h]);
          target.drawPage(embedded);
          reportItem("原第 " + (i + 1) + " 页", "纵向 → 保持第 " + (outDoc.getPageCount()) + " 页");
        }
      }

      resultBytes = await outDoc.save();
      resultName  = withSuffix(sourceName, "纵向拆分");

      summaryTxt.textContent =
        pageCount + " 页输入 → " + outDoc.getPageCount() + " 页输出 · " +
        "横向拆分 " + landscapeCount + " 页，纵向保留 " + portraitCount + " 页";
      summaryBox.hidden = false;
      report.hidden = report.children.length === 0;
      downloadBtn.disabled = false;
      dlAgain.disabled     = false;
      setStatus("拆分完成，点击「下载结果」保存", "ok");
    } catch (err) {
      console.error(err);
      setStatus("拆分失败：" + (err.message || err) + "。请确认文件是有效的 PDF", "warn");
    } finally {
      splitBtn.disabled = false;
    }
  }

  // Handle a single image (photo scan of an exam sheet).
  // Embed it as a PDF page at its native pixel size, then split left/right
  // if landscape, or keep as-is if portrait. Output is a PDF.
  async function splitImage() {
    setStatus("正在处理图片");
    const isJpeg = sourceBytes[0] === 0xFF && sourceBytes[1] === 0xD8;
    const isPng  = sourceBytes[0] === 0x89 && sourceBytes[1] === 0x50;
    const mime = isJpeg ? "image/jpeg" : isPng ? "image/png" : null;

    let embedded;
    const outDoc = await PDFDocument.create();
    if (isJpeg) {
      embedded = await outDoc.embedJpg(sourceBytes);
    } else if (isPng) {
      embedded = await outDoc.embedPng(sourceBytes);
    } else {
      // 未知格式：先尝试 JPEG，再试 PNG，都不行就原样嵌入
      try { embedded = await outDoc.embedJpg(sourceBytes); }
      catch (e) {
        try { embedded = await outDoc.embedPng(sourceBytes); }
        catch (e2) {
          setStatus("无法识别图片格式，请传 JPG 或 PNG", "warn");
          splitBtn.disabled = false;
          return;
        }
      }
    }

    const w = embedded.width;
    const h = embedded.height;
    // 手机拍照可能带 EXIF 旋转（0/90/180/270），按真实显示方向判断横/竖
    let exifRot = 0;
    try { exifRot = readJpegExifRotation(sourceBytes); } catch (_) {}
    const exifSwaps = exifRot % 180 === 90;
    // 真实显示方向：
    //   - 像素横 (w>h) + 无旋转  → 横向，左右拆
    //   - 像素纵 (w<h) + EXIF 90/270 → 显示成横向，先转 90° 再左右拆
    //   - 其余情况 → 纵向，保持 1 页
    let sw = w, sh = h;
    let needsRotate = false;
    let finalLandscape = false;

    if (w > h) {
      // 像素横：直接左右拆
      finalLandscape = true;
    } else if (w < h && exifSwaps) {
      // 像素纵 + EXIF 旋转 90/270：先转 90°，再左右拆
      finalLandscape = true;
      needsRotate = true;
      sw = h; sh = w; // 旋转后 w/h 互换
    } else if (w < h && !exifSwaps) {
      // 像素纵 + 无 EXIF 旋转：手机相册可能已把 EXIF 旋转"拍平"进像素，
      // 肉眼是横版但像素是纵版。按 EXIF 90° 纠正后再左右拆。
      finalLandscape = true;
      needsRotate = true;
      sw = h; sh = w;
      exifRot = 90; // 标记已纠正，便于状态栏显示
    } else {
      // 像素纵 + EXIF 180：真纵向，保持 1 页
      finalLandscape = false;
    }

    if (finalLandscape) {
      const halfW = sw / 2;
      // 页面尺寸 = 半宽 × 显示高度（sh 是"显示方向"的高度）
      // 不旋转时 sh = h（原高）；旋转 90° 时 sh = w（原宽变成显示高）
      const drawOpts = needsRotate
        ? { x: 0, y: 0, width: sh, height: sw, rotation: 90 }
        : { x: 0, y: 0, width: sw, height: sh };

      const leftPage = outDoc.addPage([halfW, sh]);
      leftPage.drawImage(embedded, drawOpts);
      const leftIdx = outDoc.getPageCount() - 1;

      const rightPage = outDoc.addPage([halfW, sh]);
      rightPage.drawImage(embedded, needsRotate
        ? { x: -halfW, y: 0, width: sh, height: sw, rotation: 90 }
        : { x: -halfW, y: 0, width: sw, height: sh });
      const rightIdx = outDoc.getPageCount() - 1;

      reportItem("图片 " + sourceName,
        "横向 " + sw + "×" + sh + (needsRotate ? "（EXIF " + exifRot + "°，已纠正）" : "") +
        " → 拆成第 " + (leftIdx + 1) + " / " + (rightIdx + 1) + " 页");
    } else {
      const target = outDoc.addPage([w, h]);
      target.drawImage(embedded, { x: 0, y: 0, width: w, height: h });
      reportItem("图片 " + sourceName, "纵向 " + w + "×" + h + " → 保持 1 页");
    }

    resultBytes = await outDoc.save();
    resultName  = withSuffix(sourceName, "纵向拆分");

    summaryTxt.textContent =
      "1 张图片 → " + outDoc.getPageCount() + " 页输出（" + (mime || "unknown") + "，EXIF " + exifRot + "°）";
    summaryBox.hidden = false;
    downloadBtn.disabled = false;
    dlAgain.disabled     = false;
    setStatus("处理完成，点击「下载结果」保存", "ok");
  }

  function downloadResult() {
    if (!resultBytes) return;
    const blob = new Blob([resultBytes], { type: "application/pdf" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href     = url;
    a.download = resultName;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  fileInput.addEventListener("change", () => handleFile(fileInput.files[0]));

  clearBtn.addEventListener("click", () => {
    resetState();
    setStatus("等待文件");
  });

  splitBtn.addEventListener("click", splitPdf);
  downloadBtn.addEventListener("click", downloadResult);
  dlAgain.addEventListener("click", downloadResult);

  ["dragenter", "dragover"].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.add("drag");
    });
  });

  ["dragleave", "drop"].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.remove("drag");
    });
  });

  dropzone.addEventListener("drop", (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) {
      const lower = file.name.toLowerCase();
      const isImage = file.type && file.type.indexOf("image/") === 0;
      if (lower.endsWith(".pdf") || isImage) handleFile(file);
      else {
        resetState();
        setStatus("请拖入 PDF 或图片文件（JPG / PNG）", "warn");
      }
    }
  });

  resetState();
})();
