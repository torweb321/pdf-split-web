// Browser-side PDF splitting using pdf-lib (UMD global `PDFLib`).
// No network calls, no server. All processing happens in the browser.

(function () {
  const { PDFDocument } = globalThis.PDFLib;
  const pdfjsLib = globalThis.pdfjsLib;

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
  const rangesInput   = $("#ranges");
  const cutMemBtn     = $("#clearCutMem");
  const printPlanBox  = $("#printPlan");
  const printPlanBody = $("#printPlanBody");
  const printPlanCopy = $("#printPlanCopy");
  const previewBox = $("#preview");
  const previewCanvas = $("#previewCanvas");
  const previewLine = $("#previewLine");
  const previewTag = $("#previewTag");
  const previewPageNo = $("#previewPageNo");
  const previewPageInput = $("#previewPageInput");
  const prevPageBtn = $("#prevPage");
  const nextPageBtn = $("#nextPage");
  const previewThumbs = $("#previewThumbs");

  let sourceBytes = null;
  let sourceName  = "document.pdf";
  let resultBytes = null;
  let resultName  = "split.pdf";
  let sourceIsImage = false;
  let splitPos = 50;
  let sourceFingerprint = "";
  let resultIsZip = false;
  let previewTotalPages = 0;
  let previewCurrentPage = 1;
  let previewPdfDoc = null;
  const CUT_MEM_KEY = "pdf-split-cut-positions";

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = "status";
    if (kind && kind !== "default") statusEl.classList.add(kind);
  }

  // 切线记忆：按 文件名+大小(+页数) 指纹存 localStorage，同文件下次自动回填
  function cutMemMap() {
    try { return JSON.parse(localStorage.getItem(CUT_MEM_KEY)) || {}; }
    catch (_) { return {}; }
  }

  function rememberCut() {
    if (!sourceFingerprint) return;
    const map = cutMemMap();
    map[sourceFingerprint] = splitPos;
    try { localStorage.setItem(CUT_MEM_KEY, JSON.stringify(map)); } catch (_) {}
  }

  function setSplitPos(value, persist = true) {
    const num = Number(value);
    splitPos = Number.isFinite(num) ? Math.min(60, Math.max(40, num)) : 50;
    if (splitPosInput) splitPosInput.value = String(splitPos);
    if (splitPosValue) splitPosValue.textContent = splitPos + "%";
    updatePreviewLine();
    if (persist) rememberCut();
  }

  let previewPageBox = { left: 0, right: 0 };

  function setPreviewPageBox(left, right) {
    previewPageBox = { left, right };
  }

  function syncPreviewLineBox() {
    if (!previewLine || !previewCanvas) return;
    const canvasCssH = previewCanvas.clientHeight || 0;
    if (canvasCssH > 0) {
      previewLine.style.top = "0";
      previewLine.style.height = canvasCssH + "px";
      previewLine.style.bottom = "auto";
    }
  }

  function updatePreviewLine() {
    if (!previewLine || !previewTag || !previewBox || previewBox.hidden || !previewCanvas) return;
    syncPreviewLineBox();
    const ratio = (previewCanvas.width || 1) / (previewCanvas.clientWidth || 1);
    // 切线参考系是 .preview-scroller（position:relative），
    // 切线百分比必须基于「canvas 在 scroller 中实际占据的宽度」，
    // 而不是 canvas.clientWidth（两者通常相等，但 DPR 缩放后可能不同）。
    // 用 canvas.getBoundingClientRect 拿真实 CSS 宽度最稳。
    const rect = previewCanvas.getBoundingClientRect();
    const canvasCssW = rect.width || 1;
    // previewPageBox 是 canvas 逻辑像素坐标（width=900 体系）
    const scaleToCss = canvasCssW / (previewCanvas.width || 1);
    const pageLeftCss  = previewPageBox.left * scaleToCss;
    const pageWidthCss = Math.max(1, (previewPageBox.right - previewPageBox.left) * scaleToCss);
    const xCss = pageLeftCss + pageWidthCss * (splitPos / 100);
    const percent = (xCss / canvasCssW) * 100;
    previewLine.style.left = percent + "%";
    previewTag.style.left = percent + "%";
    previewTag.textContent = "切线 " + splitPos + "%";
  }

  function baseName(name) {
    const dot = name.lastIndexOf(".");
    return dot === -1 ? name : name.slice(0, dot);
  }

  function withSuffix(name, suffix) {
    return baseName(name) + "_" + suffix + ".pdf";
  }


  async function resetState() {
    sourceBytes = null;
    sourceName  = "document.pdf";
    resultBytes = null;
    resultName  = "split.pdf";
    sourceIsImage = false;
    sourceFingerprint = "";
    setSplitPos(50, false);
    fileInput.value = "";
    fileline.hidden = true;
    filename.textContent = "";
    splitBtn.disabled    = true;
    downloadBtn.disabled = true;
    dlAgain.disabled     = true;
    summaryBox.hidden    = true;
    report.hidden        = true;
    report.innerHTML     = "";
    if (printPlanBox) printPlanBox.hidden = true;
    if (previewBox) previewBox.hidden = true;
    if (previewPdfDoc) {
      try { await previewPdfDoc.destroy(); } catch (_) {}
      previewPdfDoc = null;
    }
    previewTotalPages = 0;
    previewCurrentPage = 1;
    if (previewThumbs) previewThumbs.innerHTML = "";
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
      renderPreview();

      // 指纹：图片 = 文件名+大小；PDF 额外带页数，避免同名不同书误命中
      if (sourceIsImage) {
        sourceFingerprint = "img|" + file.name + "|" + file.size;
        const stored = cutMemMap()[sourceFingerprint];
        if (Number.isFinite(stored)) {
          setSplitPos(stored, false);
          setStatus("已套用记忆的切线 " + stored + "%，点击「开始拆分」", "ok");
        } else {
          setStatus("图片已就绪，点击「开始拆分」", "ok");
        }
      } else {
        // PDF 指纹用文件 名称+大小 作为稳定 key；页数只在拆分时解析，避免加载阶段失败
        sourceFingerprint = "pdf|" + file.name + "|" + file.size;
        const stored = cutMemMap()[sourceFingerprint];
        if (Number.isFinite(stored)) {
          setSplitPos(stored, false);
          setStatus("已套用记忆的切线 " + stored + "%，点击「开始拆分」", "ok");
        } else {
          setStatus("文件已就绪，点击「开始拆分」", "ok");
        }
      }
    } catch (err) {
      console.error(err);
      setStatus("读取文件失败，请换一个 PDF 再试", "warn");
    }
  }

  // 解析页段输入：每行「起始-结束」或「单页」，1 基；空 = 全书
  function parseRanges(total) {
    if (!rangesInput) return [[1, total]];
    const lines = rangesInput.value.split("\n").map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) return [[1, total]];
    const out = [];
    for (const line of lines) {
      const m = line.match(/^(\d+)\s*[-~]\s*(\d+)$|^(\d+)$/);
      let a, b;
      if (m[1]) { a = Number(m[1]); b = Number(m[2]); }
      else { a = b = Number(m[3]); }
      if (!a || !b || a < 1) { setStatus("页段设置有误：" + line + "（应为 1-20 或 5）", "warn"); return null; }
      if (b < a) { const t = a; a = b; b = t; }
      if (b > total) { setStatus("页段超出页数：" + line + "（共 " + total + " 页）", "warn"); return null; }
      out.push([a, b]);
    }
    return out;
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

      let srcDoc;
      try {
        srcDoc = await PDFDocument.load(sourceBytes, { ignoreErrors: true });
      } catch (loadErr) {
        // 更精确的错误提示：区分「文件不是 PDF」和「PDF 损坏/加密」
        const msg = loadErr.message || String(loadErr);
        if (msg.indexOf("No PDF header") !== -1 || msg.indexOf("Missing PDF header") !== -1) {
          const head = sourceBytes ? Array.from(sourceBytes.slice(0, 8)).map(b => b.toString(16).padStart(2, "0")).join(" ") : "";
          const looksEncrypted = sourceBytes && sourceBytes.length > 8 && sourceBytes[0] === 0x25 && sourceBytes[1] === 0x44 && sourceBytes[2] === 0x46 && sourceBytes[3] === 0x44;
          setStatus(
            "拆分失败：文件没有有效的 PDF 头。" +
            "如果文件开头是 " + head + "，" +
            (looksEncrypted ? "看起来是加密 PDF，请先解密再试。" : "文件可能已损坏或被截断，请重新导出。"),
            "warn"
          );
        } else {
          setStatus("拆分失败：" + msg + "。请确认文件是有效的 PDF", "warn");
        }
        splitBtn.disabled = false;
        return;
      }
      const total = srcDoc.getPageCount();
      const ranges = parseRanges(total);
      if (!ranges) { splitBtn.disabled = false; return; }

      const singleRange = ranges.length === 1 && ranges[0][0] === 1 && ranges[0][1] === total;
      const segDocs = [];

      // 固定规则：不判断横竖，每一页一律左右裁切；左半先输出，右半后输出。
      for (const [a, b] of ranges) {
        const outDoc = await PDFDocument.create();
        for (let i = a - 1; i <= b - 1; i++) {
          const w = srcDoc.getPage(i).getSize().width;
          const h = srcDoc.getPage(i).getSize().height;
          const cutX = w * splitPos / 100;
          const [embedded] = await outDoc.embedPdf(srcDoc, [i]);

          const leftIdx = outDoc.getPageCount();
          outDoc.addPage([cutX, h]).drawPage(embedded);

          outDoc.addPage([w - cutX, h]).drawPage(embedded, { x: -cutX, y: 0 });
          const rightIdx = outDoc.getPageCount() - 1;

          reportItem("原第 " + (i + 1) + " 页",
            "→ 左半第 " + (leftIdx + 1) + " 页，右半第 " + (rightIdx + 1) + " 页（" + splitPos + "%）");
        }

        const segName = withSuffix(sourceName, singleRange ? "左右拆分" : "第" + a + "-" + b + "页_左右拆分");
        const segBytes = await outDoc.save();
        segDocs.push({ name: segName, bytes: segBytes, pages: outDoc.getPageCount() });

        if (ranges.length > 1) {
          setStatus("已拆完第 " + a + "-" + b + " 段（共 " + ranges.length + " 段），继续…");
        }
      }

      if (ranges.length === 1) {
        resultBytes = segDocs[0].bytes;
        resultName  = segDocs[0].name;
        resultIsZip = false;
        summaryTxt.textContent =
          total + " 页输入 → " + segDocs[0].pages + " 页输出 · 每页一律左右拆分（" + splitPos + "%）";
        showPrintPlan(segDocs[0].pages);
      } else {
        const zip = new globalThis.JSZip();
        for (const seg of segDocs) zip.file(seg.name, seg.bytes);
        const blob = await zip.generateAsync({ type: "blob" });
        // Node 测试环境没有 Blob，回退为 Uint8Array
        resultBytes = (typeof Blob !== "undefined") ? blob : new Uint8Array(await blob.arrayBuffer());
        resultName  = baseName(sourceName) + "_左右拆分_共" + ranges.length + "段.zip";
        resultIsZip = true;
        summaryTxt.textContent =
          total + " 页输入 → " + ranges.length + " 段 / " + segDocs.reduce((n, s) => n + s.pages, 0) +
          " 页输出（" + splitPos + "%），已打包 ZIP";
        showPrintPlan(null);
      }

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

  // 功能 3：双面打印顺序表。输出 N 张：奇数张 = 正面（左半），偶数张 = 反面（右半）
  function showPrintPlan(totalPages) {
    if (!printPlanBox || !totalPages) {
      if (printPlanBox) printPlanBox.hidden = true;
      return;
    }
    const half = Math.ceil(totalPages / 2);
    const fronts = [];
    const backs  = [];
    for (let i = 1; i <= totalPages; i++) {
      if (i % 2 === 1) fronts.push(i);
      else backs.push(i);
    }
    printPlanBody.innerHTML = "";
    const p = document.createElement("p");
    p.textContent = "共 " + totalPages + " 张（" + half + " 张纸）：奇数张是左半（正面），偶数张是右半（反面）。";
    printPlanBody.append(p);

    const table = document.createElement("table");
    const thead = document.createElement("tr");
    thead.innerHTML = "<th>正面（左半）</th><th>反面（右半）</th>";
    const head = document.createElement("thead");
    head.append(thead);
    const tbody = document.createElement("tbody");
    for (let i = 0; i < half; i++) {
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      td1.textContent = "第 " + (i + 1) + " 张：第 " + fronts[i] + " 页";
      const td2 = document.createElement("td");
      td2.textContent = "第 " + (i + 1) + " 张：第 " + backs[i] + " 页";
      tr.append(td1, td2);
      tbody.append(tr);
    }
    table.append(head, tbody);
    printPlanBody.append(table);

    const tip = document.createElement("p");
    tip.className = "hint";
    tip.textContent = "双面打印机：直接按 1→" + totalPages + " 顺序打印，选长边翻转。单面打印机：先打印全部反面（" +
      backs.length + " 张），翻面后对齐再打印正面。";
    printPlanBody.append(tip);

    printPlanBox.hidden = false;
    printPlanCopy.onclick = async () => {
      const lines = ["双面打印顺序表（" + half + " 张纸）", ""];
      for (let i = 0; i < half; i++) {
        lines.push("第 " + (i + 1) + " 张：正面 第 " + fronts[i] + " 页（左半） / 反面 第 " + backs[i] + " 页（右半）");
      }
      lines.push("");
      lines.push("双面打印机：1→" + totalPages + " 顺序，长边翻转。");
      lines.push("单面打印机：先打反面（" + backs.join("、") + "），翻面后打正面（" + fronts.join("、") + "）。");
      const text = lines.join("\n");
      try {
        await navigator.clipboard.writeText(text);
        printPlanCopy.textContent = "已复制";
        setTimeout(() => { printPlanCopy.textContent = "复制打印清单"; }, 1500);
      } catch (_) {
        prompt("复制下面这段：", text);
      }
    };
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
    // 固定规则：不判断横竖，图片一律左右裁切，左半先输出，右半后输出。
    const cutX = w * splitPos / 100;

    const leftPage = outDoc.addPage([cutX, h]);
    leftPage.drawImage(embedded, { x: 0, y: 0, width: cutX, height: h });
    const leftIdx = outDoc.getPageCount() - 1;

    const rightPage = outDoc.addPage([w - cutX, h]);
    rightPage.drawImage(embedded, { x: -cutX, y: 0, width: w - cutX, height: h });
    const rightIdx = outDoc.getPageCount() - 1;

    reportItem("图片 " + sourceName,
      w + "×" + h + " → 左半第 " + (leftIdx + 1) + " 页，右半第 " + (rightIdx + 1) +
      " 页（" + splitPos + "%）");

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

  async function renderPreview() {
    if (!previewBox || !previewCanvas || !sourceBytes) return;
    previewCurrentPage = 1;
    previewTotalPages = sourceIsImage ? 1 : 0;

    if (previewPdfDoc) {
      try { await previewPdfDoc.destroy(); } catch (_) {}
      previewPdfDoc = null;
    }

    const ctx = previewCanvas.getContext("2d");
    const cw = previewCanvas.width;
    const ch = previewCanvas.height;
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#f4f7fb";
    ctx.fillRect(0, 0, cw, ch);

    try {
      if (sourceIsImage) {
        const blob = new Blob([sourceBytes], { type: sourceBytes[0] === 0xFF ? "image/jpeg" : "image/png" });
        const url = URL.createObjectURL(blob);
        const img = new Image();
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
          img.src = url;
        });
        const scale = Math.min(cw / img.width, ch / img.height, 1);
        const dw = Math.floor(img.width * scale);
        const dh = Math.floor(img.height * scale);
        const dx = Math.floor((cw - dw) / 2);
        const dy = Math.floor((ch - dh) / 2);
        ctx.fillStyle = "#fff";
        ctx.fillRect(dx - 4, dy - 4, dw + 8, dh + 8);
        ctx.drawImage(img, dx, dy, dw, dh);
        URL.revokeObjectURL(url);
        setPreviewPageBox(dx, dx + dw);
      } else {
        // 拷贝一份字节给 pdf.js：pdf.js 可能 transfer 底层 ArrayBuffer，
        // 之后 pdf-lib 再用 sourceBytes 会报 "detached ArrayBuffer"
        const task = pdfjsLib.getDocument({ data: sourceBytes.slice(0), disableWorker: true });
        const doc = await task;
        const pdfDoc = doc.getPage ? doc : (doc._capability ? await doc._capability.promise : doc);
        previewPdfDoc = pdfDoc;
        previewTotalPages = 0;
        await renderPreviewPage(previewCurrentPage);
      }

      updatePreviewPager();
      await buildPreviewThumbs();
      previewBox.hidden = false;
      updatePreviewLine();
      setStatus("已生成预览，可拖动查看任意页并调整切线", "ok");
    } catch (err) {
      console.warn(err);
      previewBox.hidden = true;
    }
  }

  async function renderPreviewPage(pageNo) {
    if (!previewPdfDoc || !previewCanvas) return;
    const pdfDoc = await resolvePdfDoc();
    if (!previewTotalPages) {
      try {
        await resolvePdfPage(1);
        previewTotalPages = pdfDoc.numPages || 1;
      } catch (_) {
        previewTotalPages = 1;
      }
    }
    pageNo = Math.max(1, Math.min(previewTotalPages, pageNo));
    previewCurrentPage = pageNo;

    let page;
    try {
      page = await resolvePdfPage(pageNo);
    } catch (err) {
      console.warn("preview: getPage failed, fallback to placeholder", err && err.message);
      page = null;
    }

    // 渲染失败时至少显示一个占位框，让用户知道当前在哪一页
    function drawPlaceholder() {
      ctx.fillStyle = "#f7f9fc";
      ctx.fillRect(dx, dy, dw, dh);
      ctx.strokeStyle = "#c9d4e0";
      ctx.lineWidth = 1;
      ctx.strokeRect(dx + 0.5, dy + 0.5, dw - 1, dh - 1);
      ctx.fillStyle = "#52606d";
      ctx.font = "13px -apple-system, 'Segoe UI', 'PingFang SC', sans-serif";
      ctx.fillText("第 " + pageNo + " 页  渲染失败，请翻页重试", dx + 12, dy + 24);
    }

    const ctx = previewCanvas.getContext("2d");
    const cw = previewCanvas.width;
    const ch = previewCanvas.height;
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#f4f7fb";
    ctx.fillRect(0, 0, cw, ch);
    let dw, dh, dx, dy, scale;
    if (page) {
      const baseViewport = page.getViewport({ scale: 1 });
      scale = Math.min(cw / baseViewport.width, ch / baseViewport.height, 1.5);
      const viewport = page.getViewport({ scale });
      dw = Math.floor(viewport.width);
      dh = Math.floor(viewport.height);
    } else {
      // 占位框：按画布 85% 居中
      dw = Math.floor(cw * 0.85);
      dh = Math.floor(ch * 0.85);
      scale = 1;
    }
    dx = Math.floor((cw - dw) / 2);
    dy = Math.floor((ch - dh) / 2);

    ctx.fillStyle = "#fff";
    ctx.fillRect(dx - 4, dy - 4, dw + 8, dh + 8);
    // 把切线高度同步到画布渲染后的 CSS 高度，避免切线溢出/不满
    syncPreviewLineBox();
    if (page) {
      try {
        const renderTask = page.render({ canvasContext: ctx, viewport: page.getViewport({ scale }) });
        renderTask.onGarbageCollecting = function () {};
        await renderTask.promise;
      } catch (err) {
        console.warn("preview render failed, fallback to placeholder", err && err.message);
        drawPlaceholder();
      }
    } else {
      drawPlaceholder();
    }

    setPreviewPageBox(dx, dx + dw);
    updatePreviewLine();
    updatePreviewPager();
  }

  // pdf.js getDocument 在不同版本/环境可能返回 doc 或带 _capability 的包装，统一拆包
  async function resolvePdfDoc() {
    if (!previewPdfDoc) return null;
    if (previewPdfDoc.getPage) {
      return previewPdfDoc;
    }
    if (previewPdfDoc._capability) {
      const d = await previewPdfDoc._capability.promise;
      previewPdfDoc = d;
      return d;
    }
    return previewPdfDoc;
  }

  async function resolvePdfPage(n) {
    const d = await resolvePdfDoc();
    if (!d) throw new Error("preview pdf not ready");
    return d.getPage(n);
  }

  function updatePreviewPager() {
    if (!previewPageNo || !previewPageInput || !prevPageBtn || !nextPageBtn) return;
    previewPageNo.textContent = "第 " + previewCurrentPage + " 页" + (previewTotalPages ? " / " + previewTotalPages : "");
    previewPageInput.max = String(previewTotalPages || 1);
    prevPageBtn.disabled = previewCurrentPage <= 1;
    nextPageBtn.disabled = previewTotalPages ? previewCurrentPage >= previewTotalPages : true;
  }

  async function buildPreviewThumbs() {
    if (!previewThumbs || !previewTotalPages) return;
    previewThumbs.innerHTML = "";

    // 用编号按钮代替像素缩略图：56 页文档也能秒开，且不用逐页渲染
    const limit = Math.min(previewTotalPages, 12);
    const frag = document.createDocumentFragment();
    for (let i = 1; i <= limit; i++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "preview-thumb" + (i === previewCurrentPage ? " active" : "");
      btn.setAttribute("data-page", String(i));
      btn.setAttribute("aria-label", "第 " + i + " 页");
      const no = document.createElement("span");
      no.className = "thumb-no";
      no.textContent = String(i);
      btn.append(no);
      frag.append(btn);
    }
    previewThumbs.append(frag);
  }

  wirePreviewControls();

  function wirePreviewControls() {
    // 窗口尺寸变化时同步切线位置
    if (previewCanvas && typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => { updatePreviewLine(); }).observe(previewCanvas);
    }
    window.addEventListener("resize", () => { updatePreviewLine(); });
    if (prevPageBtn) prevPageBtn.addEventListener("click", () => {
      if (previewCurrentPage > 1) renderPreviewPage(previewCurrentPage - 1).catch(function (e) { console.warn(e); });
    });
    if (nextPageBtn) nextPageBtn.addEventListener("click", () => {
      if (previewCurrentPage < (previewTotalPages || 1)) renderPreviewPage(previewCurrentPage + 1).catch(function (e) { console.warn(e); });
    });
    if (previewPageInput) {
      previewPageInput.addEventListener("change", () => {
        const v = Number(previewPageInput.value);
        if (Number.isFinite(v) && previewTotalPages) {
          const target = Math.max(1, Math.min(previewTotalPages, Math.floor(v)));
          previewPageInput.value = String(target);
          renderPreviewPage(target).catch(function (e) { console.warn(e); });
        }
      });
    }
    if (previewThumbs) {
      previewThumbs.addEventListener("click", (e) => {
        const btn = e.target.closest(".preview-thumb");
        if (!btn) return;
        const idx = Number(btn.getAttribute("data-page"));
        if (Number.isFinite(idx)) renderPreviewPage(idx).catch(function (err) { console.warn(err); });
      });
    }
  }

  if (cutMemBtn) {
    cutMemBtn.addEventListener("click", () => {
      try { localStorage.removeItem(CUT_MEM_KEY); } catch (_) {}
      setSplitPos(50, false);
      setStatus("已清除切线记忆，恢复默认 50%", "ok");
    });
  }

  function downloadResult() {
    if (!resultBytes) return;
    const isBlob = (typeof Blob !== "undefined" && resultBytes instanceof Blob);
    const blob = isBlob
      ? resultBytes
      : new Blob([resultBytes], { type: resultIsZip ? "application/zip" : "application/pdf" });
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
        setStatus("请拖入 PDF 或图片文件（JPG / PNG）", "warn");
      }
    }
  });

  resetState().catch(() => {});

})();
