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
  const splitPosInput = $("#splitPos");
  const splitPosValue = $("#splitPosValue");

  let sourceBytes = null;
  let sourceName  = "document.pdf";
  let resultBytes = null;
  let resultName  = "split.pdf";
  let sourceIsImage = false;
  let splitPos = 50;

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = "status";
    if (kind && kind !== "default") statusEl.classList.add(kind);
  }

  function setSplitPos(value) {
    const num = Number(value);
    splitPos = Number.isFinite(num) ? Math.min(60, Math.max(40, num)) : 50;
    if (splitPosInput) splitPosInput.value = String(splitPos);
    if (splitPosValue) splitPosValue.textContent = splitPos + "%";
  }

  function baseName(name) {
    const dot = name.lastIndexOf(".");
    return dot === -1 ? name : name.slice(0, dot);
  }

  function withSuffix(name, suffix) {
    return baseName(name) + "_" + suffix + ".pdf";
  }


  function resetState() {
    sourceBytes = null;
    sourceName  = "document.pdf";
    resultBytes = null;
    resultName  = "split.pdf";
    sourceIsImage = false;
    setSplitPos(50);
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
      setStatus(sourceIsImage ? "图片已就绪，点击「开始拆分」" : "文件已就绪，点击「开始拆分」", "ok");
    } catch (err) {
      console.error(err);
      setStatus("读取文件失败，请换一个 PDF 再试", "warn");
    }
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

      for (let i = 0; i < pageCount; i++) {
        const srcPage = srcDoc.getPage(i);
        const size = srcPage.getSize();
        const w = size.width;
        const h = size.height;

        // 固定规则：纵向页左右裁切，先输出左半页，再输出右半页；横向页保持原样。
        const cutX = w * splitPos / 100;
        const [embedded] = await outDoc.embedPdf(srcDoc, [i]);

        if (h > w) {
          const leftPage = outDoc.addPage([cutX, h]);
          leftPage.drawPage(embedded);
          const leftIdx = outDoc.getPageCount() - 1;

          const rightPage = outDoc.addPage([w - cutX, h]);
          rightPage.drawPage(embedded, { x: -cutX, y: 0 });
          const rightIdx = outDoc.getPageCount() - 1;

          reportItem("原第 " + (i + 1) + " 页",
            "纵向 → 左半第 " + (leftIdx + 1) + " 页，右半第 " + (rightIdx + 1) + " 页（" + splitPos + "%）");
        } else {
          const page = outDoc.addPage([w, h]);
          page.drawPage(embedded);
          reportItem("原第 " + (i + 1) + " 页", "横向 → 保持第 " + outDoc.getPageCount() + " 页");
        }
      }

      resultBytes = await outDoc.save();
      resultName  = withSuffix(sourceName, "左右拆分");

      summaryTxt.textContent =
        pageCount + " 页输入 → " + outDoc.getPageCount() + " 页输出 · " +
        "纵向页左右拆分为 A4，横向页保持原样";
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
    // 固定规则：纵向图片左右裁切，先输出左半页，再输出右半页；横向图片保持原样。
    const cutX = w * splitPos / 100;

    if (h > w) {
      const leftPage = outDoc.addPage([cutX, h]);
      leftPage.drawImage(embedded, { x: 0, y: 0, width: cutX, height: h });
      const leftIdx = outDoc.getPageCount() - 1;

      const rightPage = outDoc.addPage([w - cutX, h]);
      rightPage.drawImage(embedded, { x: -cutX, y: 0, width: w - cutX, height: h });
      const rightIdx = outDoc.getPageCount() - 1;

      reportItem("图片 " + sourceName,
        "纵向 " + w + "×" + h + " → 左半第 " + (leftIdx + 1) + " 页，右半第 " + (rightIdx + 1) +
        " 页（" + splitPos + "%）");
    } else {
      const target = outDoc.addPage([w, h]);
      target.drawImage(embedded, { x: 0, y: 0, width: w, height: h });
      reportItem("图片 " + sourceName, "横向 " + w + "×" + h + " → 保持 1 页");
    }

    resultBytes = await outDoc.save();
    resultName  = withSuffix(sourceName, "左右拆分");

    summaryTxt.textContent =
      "1 张图片 → " + outDoc.getPageCount() + " 页输出（" + (mime || "unknown") + "）";
    summaryBox.hidden = false;
    downloadBtn.disabled = false;
    dlAgain.disabled     = false;
    setStatus("处理完成，点击「下载结果」保存", "ok");
  }

  if (splitPosInput) {
    splitPosInput.addEventListener("input", function () {
      setSplitPos(this.value);
    });
    splitPosInput.addEventListener("change", function () {
      setSplitPos(this.value);
    });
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
