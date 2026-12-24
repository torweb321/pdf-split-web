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
  const dlDuplex   = $("#downloadDuplex");
  const cropBtn      = $("#crop");
  const gutterBtn    = $("#gutter");
  const cropOn       = $("#cropOn");
  let cropOnState = false;
  let gutterMode = false;   // 报纸模式：自动找中缝白线
  let cropPdfJsDoc = null;
  const statusEl   = $("#status");
  const summaryBox = $("#summary");
  const summaryTxt = $("#summaryText");
  const report     = $("#report");
  const splitPosInput = $("#splitPos");
  const splitPosValue = $("#splitPosValue");
  const splitPos2Input = $("#splitPos2");
  const splitPos2Value = $("#splitPos2Value");
  const colSeg        = $("#colSeg");
  const previewBox      = $("#preview");
  const previewCanvas   = $("#previewCanvas");
  const previewPageNo   = $("#previewPageNo");
  const previewPageInput = $("#previewPageInput");
  const prevPageBtn     = $("#prevPage");
  const nextPageBtn     = $("#nextPage");
  const previewThumbs   = $("#previewThumbs");
  const rangesInput   = $("#ranges");
  const cutMemBtn     = $("#clearCutMem");
  const printPlanBox  = $("#printPlan");
  const printPlanBody = $("#printPlanBody");
  const printPlanCopy = $("#printPlanCopy");

  let sourceBytes = null;
  let sourceName  = "document.pdf";
  let resultBytes = null;
  let resultName  = "split.pdf";
  let sourceIsImage = false;
  let splitPos = 50;
  let splitPos2 = 66;
  let splitPos3 = 66;
  let cutPcts = [50];
  const splitPos3Input = $("#splitPos3");
  const splitPos3Value = $("#splitPos3Value");
  const label3 = document.getElementById("splitPos3Label"); // 实际生效的切线（按 colCount）  let colCount = 2;   // 支持 2/3/4 栏，cutPcts = 该栏数的切线百分比
  let previewDoc = null;      // pdf.js 文档（拷贝的字节，避免 detached ArrayBuffer）
  let previewPage = 1;
  let previewTotal = 0;
  let previewSkipPage = 0;    // 页段起点：起点前的页不拆分，预览里标灰
  let sourceFingerprint = "";
  let resultIsZip = false;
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
    map[sourceFingerprint] = {
      colCount: colCount,
      cut1: splitPos,
      cut2: splitPos2,
      cut3: splitPos3,
      cutPcts: cutPcts.slice(),
    };
    try { localStorage.setItem(CUT_MEM_KEY, JSON.stringify(map)); } catch (_) {}
  }

  // 同步 cutPcts（按当前 colCount 取对应刀）
  function syncCutPcts() {
    if (colCount === 4) cutPcts = [splitPos, splitPos2, splitPos3];
    else if (colCount === 3) cutPcts = [splitPos, splitPos2];
    else cutPcts = [splitPos];
  }

  function setSplitPos(value, persist = true) {
    const num = Number(value);
    const minPos = colCount === 2 ? 40 : 10;
    const maxPos = colCount === 2 ? 60 : (colCount === 3 ? splitPos2 - 10 : splitPos2 - 10);
    splitPos = Number.isFinite(num) ? Math.min(maxPos, Math.max(minPos, num)) : (colCount === 2 ? 50 : 33);
    if (splitPosInput) splitPosInput.value = String(splitPos);
    if (splitPosValue) splitPosValue.textContent = splitPos + "%";
    syncCutPcts();
    if (persist) rememberCut();
    redrawPreview();
  }

  function setSplitPos2(value, persist = true) {
    const num = Number(value);
    const min2 = splitPos + 10;
    const max2 = colCount === 4 ? splitPos3 - 10 : 90;
    splitPos2 = Number.isFinite(num) ? Math.min(max2, Math.max(min2, num)) : (colCount === 4 ? 50 : 66);
    if (splitPos2Input) splitPos2Input.value = String(splitPos2);
    if (splitPos2Value) splitPos2Value.textContent = splitPos2 + "%";
    syncCutPcts();
    if (persist) rememberCut();
    redrawPreview();
  }

  function setSplitPos3(value, persist = true) {
    const num = Number(value);
    const min3 = splitPos2 + 10;
    splitPos3 = Number.isFinite(num) ? Math.min(90, Math.max(min3, num)) : 66;
    if (splitPos3Input) splitPos3Input.value = String(splitPos3);
    if (splitPos3Value) splitPos3Value.textContent = splitPos3 + "%";
    syncCutPcts();
    if (persist) rememberCut();
    redrawPreview();
  }

  // 兼容旧记忆（数字=两栏第一刀；旧对象只有 cut1/cut2）
  function storedCut(entry) {
    if (entry && typeof entry === "object") {
      const cc = [2,3,4].includes(entry.colCount) ? entry.colCount : 2;
      return {
        colCount: cc,
        cut1: Number.isFinite(entry.cut1) ? entry.cut1 : 50,
        cut2: Number.isFinite(entry.cut2) ? entry.cut2 : 66,
        cut3: Number.isFinite(entry.cut3) ? entry.cut3 : 66,
        cutPcts: Array.isArray(entry.cutPcts) ? entry.cutPcts.slice() : null,
      };
    }
    return { colCount: 2, cut1: Number.isFinite(entry) ? entry : 50, cut2: 66, cut3: 66, cutPcts: null };
  }

  function applyColCount(n, persist = false) {
    colCount = n === 4 ? 4 : n === 3 ? 3 : 2;
    const showSecond = colCount >= 3;
    const showThird = colCount === 4;
    if (colSeg) {
      colSeg.querySelectorAll("button").forEach((b) => {
        b.classList.toggle("active", Number(b.getAttribute("data-cols")) === colCount);
      });
    }
    if (splitPos2Input) splitPos2Input.hidden = !showSecond;
    if (splitPos2Value) splitPos2Value.hidden = !showSecond;
    const label2 = document.getElementById("splitPos2Label");
    if (label2) label2.hidden = !showSecond;
    if (splitPos3Input) splitPos3Input.hidden = !showThird;
    if (splitPos3Value) splitPos3Value.hidden = !showThird;
    if (label3) label3.hidden = !showThird;
    // 第一刀范围：两栏 40-60；三栏/四栏 10-…
    if (splitPosInput) {
      splitPosInput.min = String(colCount === 2 ? 40 : 10);
      if (colCount >= 3 && splitPos < 10) setSplitPos(33, false);
    }
    // 栏数默认值
    if (colCount === 4) {
      if (splitPos2 === 50) setSplitPos2(50, false); // 保持
      if (splitPos3 < splitPos2 + 10) setSplitPos3(splitPos2 + 16, false);
    }
    syncCutPcts();
    if (persist) rememberCut();
    redrawPreview();
  }

  function restoreStoredCut(fingerprint, label) {
    const entry = cutMemMap()[fingerprint];
    if (entry === undefined) {
      applyColCount(2, false);
      setSplitPos(50, false);
      setSplitPos2(66, false);
      setStatus(label + "已就绪，点击「开始拆分」", "ok");
      return;
    }
    const s = storedCut(entry);
    applyColCount(s.colCount, false);
    setSplitPos(s.cut1, false);
    if (s.colCount >= 3) setSplitPos2(s.cut2, false);
    if (s.colCount === 4) setSplitPos3(s.cut3, false);
    // 若记忆里有完整 cutPcts（四栏三刀），直接套用避免钳位
    if (s.cutPcts && s.cutPcts.length === s.colCount - 1) {
      splitPos = s.cutPcts[0];
      if (s.cutPcts[1] !== undefined) splitPos2 = s.cutPcts[1];
      if (s.cutPcts[2] !== undefined) splitPos3 = s.cutPcts[2];
      cutPcts = s.cutPcts.slice();
      if (splitPosInput) { splitPosInput.value = String(splitPos); splitPosValue.textContent = splitPos + "%"; }
      if (splitPos2Input) { splitPos2Input.value = String(splitPos2); splitPos2Value.textContent = splitPos2 + "%"; }
      if (splitPos3Input) { splitPos3Input.value = String(splitPos3); splitPos3Value.textContent = splitPos3 + "%"; }
    }
    const desc = "栏数 " + s.colCount + " 切线 " + cutPcts.join(" / ") + "%";
    setStatus("已套用记忆：" + desc + "，点击「开始拆分」", "ok");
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
    applyColCount(2, false);
    setSplitPos(50, false);
    setSplitPos2(66, false);
    setSplitPos3(66, false);
    splitPos3Input.hidden = true;
    if (splitPos3Value) splitPos3Value.hidden = true;
    if (label3) label3.hidden = true;
    previewPageData = null;
    previewImg = null;
    previewImgReady = false;
    if (previewDoc) { try { previewDoc.destroy(); } catch (_) {} previewDoc = null; }
    gutterMode = false;
    if (gutterBtn) gutterBtn.classList.remove("on");
        if (cropPdfJsDoc) { try { cropPdfJsDoc.destroy(); } catch (_) {} cropPdfJsDoc = null; }
    previewTotal = 0;
    previewPage = 1;
    if (previewBox) previewBox.hidden = true;
    if (previewThumbs) previewThumbs.innerHTML = "";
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

      // 指纹：图片 = 文件名+大小；PDF 额外带页数，避免同名不同书误命中
      if (sourceIsImage) {
        sourceFingerprint = "img|" + file.name + "|" + file.size;
        restoreStoredCut(sourceFingerprint, "图片");
        renderPreview();
      } else {
        // PDF 指纹用文件 名称+大小 作为稳定 key；页数只在拆分时解析，避免加载阶段失败
        sourceFingerprint = "pdf|" + file.name + "|" + file.size;
        restoreStoredCut(sourceFingerprint, "文件");
        renderPreview();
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

      // 每页按 colCount 切分：2 栏 = 一刀成 2 块；3 栏 = 两刀成 3 块。
      // 块按从左到右顺序输出，不旋转、不整体缩放。
      const cutPcts = colCount === 3 ? [splitPos, splitPos2] : [splitPos];
      const cutDesc = colCount === 4
        ? "四栏 " + cutPcts.map(p => p + "%").join(" / ")
        : colCount === 3
        ? "三栏 " + cutPcts.map(p => p + "%").join(" / ")
        : "两栏 " + splitPos + "%";
      const outSuffix = colCount === 4 ? "四栏拆分" : colCount === 3 ? "三栏拆分" : "左右拆分";
      for (const [a, b] of ranges) {
        const outDoc = await PDFDocument.create();
        for (let i = a - 1; i <= b - 1; i++) {
          let w = srcDoc.getPage(i).getSize().width;
          let h = srcDoc.getPage(i).getSize().height;
          const [embedded] = await outDoc.embedPdf(srcDoc, [i]);
          let cropRect = { x0: 0, y0: 0, x1: w, y1: h };
          // 报纸模式：两栏时自动找中缝白线，替代 50% 固定切线
          if (gutterMode && cropPdfJsDoc && colCount === 2) {
            // 页面 < 600pt 多为手机拍的窄版，中缝窄/留白少，放宽阈值与搜索带
            const narrow = w < 600;
            const g = await findGutter(cropPdfJsDoc, i, 240, narrow ? 0.40 : 0.85, narrow ? 0.40 : 0.10);
            if (g) {
              splitPos = Math.round(g.x / g.pageW * 100);
            } else {
              // 满版报纸：找内容密度谷值当版面缝
              const vals = await findContentValleys(cropPdfJsDoc, i);
              if (vals && vals.length) splitPos = vals[0]; // 取最靠前的谷值
            }
          }
          if (cropOnState && cropPdfJsDoc) {
            const cj = await cropWhiteEdges(cropPdfJsDoc, i);
            if (cj.fallback) {
              const m = 0.06; // 6% 留白
              cropRect = { x0: w * m, y0: h * m, x1: w * (1 - m), y1: h * (1 - m) };
              w = cropRect.x1 - cropRect.x0; h = cropRect.y1 - cropRect.y0;
            } else {
              cropRect = { x0: cj.cropX, y0: h - cj.cropY - cj.cropH, x1: cj.cropX + cj.cropW, y1: h - cj.cropY };
              w = cj.cropW; h = cj.cropH;
            }
          }

          // 计算切分点（页面坐标）
          const points = cutPcts.map((p) => w * (p / 100));
          const starts = [0].concat(points);
          const ends   = points.concat([w]);
          const baseIdx = outDoc.getPageCount();
          for (let k = 0; k < starts.length; k++) {
            const segW = ends[k] - starts[k];
            outDoc.addPage([segW, h]).drawPage(embedded, { x: cropRect.x0 - starts[k], y: cropRect.y0 });
          }
          const pageLabels = [];
          for (let k = 0; k < starts.length; k++) {
            pageLabels.push("第" + (k + 1) + "块→输出第 " + (baseIdx + k + 1) + " 页");
          }
          reportItem("原第 " + (i + 1) + " 页", pageLabels.join("，") + "（" + cutDesc + "）");
        }

        const segName = withSuffix(sourceName, singleRange ? outSuffix : "第" + a + "-" + b + "页_" + outSuffix);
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
          total + " 页输入 → " + segDocs[0].pages + " 页输出 · 每页" + cutDesc;
        showPrintPlan(segDocs[0].pages);
      } else {
        const zip = new globalThis.JSZip();
        for (const seg of segDocs) zip.file(seg.name, seg.bytes);
        const blob = await zip.generateAsync({ type: "blob" });
        // Node 测试环境没有 Blob，回退为 Uint8Array
        resultBytes = (typeof Blob !== "undefined") ? blob : new Uint8Array(await blob.arrayBuffer());
        resultName  = baseName(sourceName) + "_" + outSuffix + "_共" + ranges.length + "段.zip";
        resultIsZip = true;
        summaryTxt.textContent =
          total + " 页输入 → " + ranges.length + " 段 / " + segDocs.reduce((n, s) => n + s.pages, 0) +
          " 页输出（" + cutDesc + "），已打包 ZIP";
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

  // ===== 预览：画在 canvas 上，和 pdf-lib 拆分用同一套坐标，所见即所得 =====
  function previewCutPcts() {
    return cutPcts.slice();
  }

  function previewRangesParsed() {
    // 与 parseRanges 同规则，但允许 total 未知（预览阶段）
    if (!rangesInput) return [[1, Infinity]];
    const lines = rangesInput.value.split("\n").map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) return [[1, Infinity]];
    const out = [];
    for (const line of lines) {
      const m = line.match(/^(\d+)\s*[-~]\s*(\d+)$|^(\d+)$/);
      if (m[1]) out.push([Number(m[1]), Number(m[2])]);
      else out.push([Number(m[3]), Number(m[3])]);
    }
    out.sort((a, b) => a[0] - b[0]);
    return out;
  }

  function redrawPreview() {
    if (!previewCanvas) return;
    const ctx = previewCanvas.getContext("2d");
    const cw = previewCanvas.width, ch = previewCanvas.height;
    ctx.clearRect(0, 0, cw, ch);
    if (previewImgReady) {
      // 图片：按宽高比居中
      const r = Math.min(cw / previewImgW, ch / previewImgH, 1);
      const dw = Math.floor(previewImgW * r), dh = Math.floor(previewImgH * r);
      const dx = Math.floor((cw - dw) / 2), dy = Math.floor((ch - dh) / 2);
      ctx.fillStyle = "#fff";
      ctx.fillRect(dx - 3, dy - 3, dw + 6, dh + 6);
      ctx.drawImage(previewImg, dx, dy, dw, dh);
      drawCutHandles(ctx, dx, dw, ch, false);
    } else if (previewPageData) {
      const p = previewPageData;
      const r = Math.min(cw / p.vw, ch / p.vh, 1.4);
      const dw = Math.floor(p.vw * r), dh = Math.floor(p.vh * r);
      const dx = Math.floor((cw - dw) / 2), dy = Math.floor((ch - dh) / 2);
      ctx.fillStyle = "#fff";
      ctx.fillRect(dx - 3, dy - 3, dw + 6, dh + 6);
      ctx.drawImage(p.canvas, dx, dy, dw, dh);
      // 该页在页段起点之前（不会被拆分）：置灰提示
      if (previewSkipPage && previewPage < previewSkipPage) {
        ctx.fillStyle = "rgba(244,247,251,0.72)";
        ctx.fillRect(0, 0, cw, ch);
        ctx.fillStyle = "#52606d";
        ctx.font = "14px -apple-system, 'Segoe UI', 'PingFang SC', sans-serif";
        ctx.fillText("第 " + previewPage + " 页不在拆分范围（页段从第 " + previewSkipPage + " 页开始），此页原样保留", 12, 24);
      }
      drawCutHandles(ctx, dx, dw, ch, false);
    } else {
      ctx.fillStyle = "#f4f7fb";
      ctx.fillRect(0, 0, cw, ch);
    }
  }

  let previewImg = null, previewImgW = 0, previewImgH = 0, previewImgReady = false;
  let previewPageData = null; // { canvas, vw, vh }

  function drawCutHandles(ctx, pageLeft, pageW, canvasH, showPct) {
    const cuts = previewCutPcts();
    // 页段起点前的页：整个预览置灰，提示"此页不会被拆分"
    // 栏区高亮（浅色底）+ 红色切线把手
    const starts = [0].concat(cuts.map(c => pageLeft + pageW * c / 100));
    const ends = cuts.map(c => pageLeft + pageW * c / 100).concat([pageLeft + pageW]);
    ctx.save();
    for (let k = 0; k < starts.length; k++) {
      // 栏编号
      ctx.fillStyle = "rgba(21,94,239,0.06)";
      ctx.fillRect(starts[k], 0, ends[k] - starts[k], canvasH);
      ctx.fillStyle = "rgba(21,94,239,0.9)";
      ctx.font = "bold 14px -apple-system, 'Segoe UI', 'PingFang SC', sans-serif";
      ctx.fillText("栏" + (k + 1), starts[k] + 6, 20);
    }
    for (let k = 0; k < cuts.length; k++) {
      const x = pageLeft + pageW * cuts[k] / 100;
      ctx.strokeStyle = "#e11d2e";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvasH);
      ctx.stroke();
      ctx.setLineDash([]);
      // 把手
      const top = 8 + k * 26;
      ctx.fillStyle = "#e11d2e";
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x - 14, top, 28, 18, 4) : ctx.fillRect(x - 14, top, 28, 18);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = "11px -apple-system, 'Segoe UI', 'PingFang SC', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(cuts[k] + "%", x, top + 13);
      ctx.textAlign = "start";
    }
    ctx.restore();
  }

  async function renderPreview() {
    if (!previewBox || !sourceBytes) return;
    previewPage = 1;
    previewSkipPage = 0;
    previewPageData = null;
    previewImgReady = false;
    previewImg = null;

    // 同步页段起点（预览第 1 页若不在任何页段内 → 标记跳过）
    const ranges = previewRangesParsed();
    previewSkipPage = ranges.length ? Math.min(...ranges.map(r => r[0])) : 0;

    if (sourceIsImage) {
      // 图片：直接用 <img> 画
      const mime = sourceBytes[0] === 0xFF ? "image/jpeg" : "image/png";
      const url = URL.createObjectURL(new Blob([sourceBytes], { type: mime }));
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      previewImg = img;
      previewImgW = img.naturalWidth;
      previewImgH = img.naturalHeight;
      previewImgReady = true;
      previewTotal = 1;
      previewBox.hidden = false;
      buildPreviewThumbs(1, false);
      redrawPreview();
      URL.revokeObjectURL(url);
      return;
    }

    // PDF：pdf.js 渲染（用字节拷贝，防 detached ArrayBuffer）
    try {
      if (previewDoc) { try { await previewDoc.destroy(); } catch (_) {} previewDoc = null; }
      const task = pdfjsLib.getDocument({ data: sourceBytes.slice(0), disableWorker: true });
      const doc = await task;
      previewDoc = doc.getPage ? doc : (doc._capability ? await doc._capability.promise : doc);
      cropPdfJsDoc = previewDoc;
      previewTotal = previewDoc.numPages || 1;
      previewPageInput.max = String(previewTotal);
      buildPreviewThumbs(previewTotal, true);
      await showPreviewPage(previewPage);
      previewBox.hidden = false;
    } catch (err) {
      console.warn("preview render failed:", err);
      previewBox.hidden = true;
    }
  }

  async function showPreviewPage(n) {
    if (!previewDoc) return;
    n = Math.max(1, Math.min(previewTotal || 1, n));
    previewPage = n;
    if (previewPageNo) previewPageNo.textContent = "第 " + n + " 页 / " + previewTotal;
    if (previewPageInput) previewPageInput.value = String(n);
    if (prevPageBtn) prevPageBtn.disabled = n <= 1;
    if (nextPageBtn) nextPageBtn.disabled = n >= previewTotal;
    markThumbActive(n);
    try {
      const page = await previewDoc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const r = 2; // 预览清晰度
      const viewport = page.getViewport({ scale: r });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const task = page.render({ canvasContext: ctx, viewport });
      task.onGarbageCollecting = function () {};
      await task.promise;
      previewPageData = { canvas, vw: vp.width * r, vh: vp.height * r };
      redrawPreview();
    } catch (err) {
      console.warn("page render failed:", err);
      previewPageData = null;
      redrawPreview();
    }
  }

  function buildPreviewThumbs(total, isPdf) {
    if (!previewThumbs) return;
    previewThumbs.innerHTML = "";
    const limit = Math.min(total, 12);
    for (let i = 1; i <= limit; i++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "preview-thumb";
      b.textContent = String(i);
      b.setAttribute("data-page", String(i));
      b.addEventListener("click", () => showPreviewPage(i));
      previewThumbs.append(b);
    }
    if (total > limit) {
      const more = document.createElement("span");
      more.className = "preview-thumb skip";
      more.textContent = "…";
      more.title = "共 " + total + " 页，可用页码框跳转";
      previewThumbs.append(more);
    }
  }

  function markThumbActive(n) {
    if (!previewThumbs) return;
    previewThumbs.querySelectorAll(".preview-thumb[data-page]").forEach((b) => {
      b.classList.toggle("active", Number(b.getAttribute("data-page")) === n);
    });
  }

  function wirePreview() {
    if (prevPageBtn) prevPageBtn.addEventListener("click", () => showPreviewPage(previewPage - 1));
    if (nextPageBtn) nextPageBtn.addEventListener("click", () => showPreviewPage(previewPage + 1));
    if (previewPageInput) {
      previewPageInput.addEventListener("change", () => {
        const v = Number(previewPageInput.value);
        if (Number.isFinite(v)) showPreviewPage(Math.floor(v));
      });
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
    // 与 PDF 相同的切分规则：2 栏一刀 / 3 栏两刀，从左到右输出。
    const cutPcts = colCount === 3 ? [splitPos, splitPos2] : [splitPos];
    const points = cutPcts.map((p) => w * (p / 100));
    const starts = [0].concat(points);
    const ends   = points.concat([w]);
    const baseIdx = outDoc.getPageCount();
    for (let k = 0; k < starts.length; k++) {
      const page = outDoc.addPage([ends[k] - starts[k], h]);
      page.drawImage(embedded, { x: -starts[k], y: 0, width: ends[k] - starts[k], height: h });
    }
    const cutDesc = colCount === 4
      ? "四栏 " + cutPcts.map(p => p + "%").join(" / ")
      : colCount === 3
      ? "三栏 " + cutPcts.map(p => p + "%").join(" / ")
      : "两栏 " + splitPos + "%";
    const pageLabels = [];
    for (let k = 0; k < starts.length; k++) {
      pageLabels.push("第" + (k + 1) + "块→输出第 " + (baseIdx + k + 1) + " 页");
    }
    reportItem("图片 " + sourceName, w + "×" + h + " → " + pageLabels.join("，") + "（" + cutDesc + "）");

    resultBytes = await outDoc.save();
    resultName  = withSuffix(sourceName, colCount === 4 ? "四栏拆分" : colCount === 3 ? "三栏拆分" : "左右拆分");

    summaryTxt.textContent =
      "1 张图片 → " + outDoc.getPageCount() + " 页输出（" + cutDesc + "，" + (mime || "unknown") + "）";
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

  if (splitPos2Input) {
    splitPos2Input.addEventListener("input", function () {
      setSplitPos2(this.value);
    });
    splitPos2Input.addEventListener("change", function () {
      setSplitPos2(this.value);
    });
  }

  if (splitPos3Input) {
    splitPos3Input.addEventListener("input", function () {
      setSplitPos3(this.value);
    });
    splitPos3Input.addEventListener("change", function () {
      setSplitPos3(this.value);
    });
  }

  if (colSeg) {
    colSeg.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-cols]");
      if (btn) applyColCount(Number(btn.getAttribute("data-cols")));
    });
  }

  if (cutMemBtn) {
    cutMemBtn.addEventListener("click", () => {
      try { localStorage.removeItem(CUT_MEM_KEY); } catch (_) {}
      applyColCount(2, false);
      setSplitPos(50, false);
      setSplitPos2(66, false);
      setSplitPos3(66, false);
      setStatus("已清除切线记忆，恢复默认两栏 50%", "ok");
    });
  }

  // 把当前拆分结果重排成「双面打印版」：奇数页=正面，偶数页=反面，
  // 交错排列后双面打印机按 1→N、长边翻转即可正反面配对。
  // 去白边：渲染当前页 → 扫描四边白色 → 计算内容包围盒 → 用 pdf-lib 按 pt 裁切。
  // 返回裁切后的 PDF 字节。threshold 默认 245（>245 视为白）。
  async function cropWhiteEdges(pageDoc, pageIndex, threshold = 245) {
    if (!pageDoc || !pageDoc.getPage) {
      // 无法渲染：回退到 6% 四边留白
      return { fallback: true };
    }
    const page = await pageDoc.getPage(pageIndex + 1);
    const vp = page.getViewport({ scale: 1 });
    const scale = 1; // 1x 足够定位白边
    const renderVp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(renderVp.width);
    canvas.height = Math.floor(renderVp.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const W = canvas.width, H = canvas.height;
    const isWhite = (x, y) => {
      const i = (y * W + x) * 4;
      return data[i] > threshold && data[i+1] > threshold && data[i+2] > threshold;
    };
    let left = 0, right = W - 1, top = 0, bottom = H - 1;
    // 找内容边界：从外向内缩，直到遇到非白
    // 简化：逐行/列检测
    const colHasContent = (x) => { for (let y = 0; y < H; y += 2) if (!isWhite(x, y)) return true; return false; };
    const rowHasContent = (y) => { for (let x = 0; x < W; x += 2) if (!isWhite(x, y)) return true; return false; };
    while (left < right && !colHasContent(left)) left++;
    while (right > left && !colHasContent(right)) right--;
    while (top < bottom && !rowHasContent(top)) top++;
    while (bottom > top && !rowHasContent(bottom)) bottom--;
    // 像素 → pt（1x 渲染下 px≈pt 的 72/96？pdf.js viewport scale 1 = 72dpi，px 即 pt 近似）
    const pxToPt = vp.width / W;
    const cropX = left * pxToPt, cropY = top * pxToPt;
    const cropW = (right - left + 1) * pxToPt, cropH = (bottom - top + 1) * pxToPt;
    return { cropX, cropY, cropW, cropH, pageW: vp.width, pageH: vp.height };
  }

  // 报纸模式：自动找中缝白线。渲染页面 → 统计每列白色像素占比 →
  // 找占比最高的连续白色竖带（宽度 1%~8%、位置离页心 30% 以内），
  // 返回该白带的中心 x（pt）。找不到（满版排满）返回 null，调用方回退到均匀等分。
  // 版面自动识别（满版报纸）：统计每 5% 区间的内容密度，找密度谷值当版面缝。
  // 返回谷值百分比数组（升序），最多 3 个（对应四栏三刀）。空 = 没找到。
  async function findContentValleys(pageDoc, pageIndex, threshold = 240, valleyFactor = 0.7) {
    if (!pageDoc || !pageDoc.getPage) return null;
    const page = await pageDoc.getPage(pageIndex + 1);
    const vp = page.getViewport({ scale: 1 });
    const c2 = document.createElement("canvas");
    c2.width = Math.floor(vp.width); c2.height = Math.floor(vp.height);
    const ctx2 = c2.getContext("2d");
    ctx2.fillStyle = "#fff";
    ctx2.fillRect(0, 0, c2.width, c2.height);
    await page.render({ canvasContext: ctx2, viewport: page.getViewport({ scale: 1 }) }).promise;
    const data = ctx2.getImageData(0, 0, c2.width, c2.height).data;
    const W = c2.width, H = c2.height;
    const N = 20; // 20 个 5% 段
    const segs = new Array(N).fill(0);
    for (let seg = 0; seg < N; seg++) {
      const x0 = Math.floor(W * seg / N), x1 = Math.floor(W * (seg + 1) / N);
      let cnt = 0;
      for (let y = 0; y < H; y += 3) {
        for (let x = x0; x < x1; x += 2) {
          const i = (y * W + x) * 4;
          if (!(data[i] > threshold && data[i+1] > threshold && data[i+2] > threshold)) cnt++;
        }
      }
      segs[seg] = cnt;
    }
    const avg = segs.reduce((a, b) => a + b, 0) / N;
    // 谷值：局部最低且低于均值的 valleyFactor 倍
    const valleys = [];
    for (let i = 1; i < N - 1; i++) {
      if (segs[i] < segs[i-1] && segs[i] < segs[i+1] && segs[i] < avg * valleyFactor) {
        const pct = Math.round((i + 0.5) * 5); // 段中点百分比
        if (!valleys.some(v => Math.abs(v - pct) < 5)) valleys.push(pct);
      }
    }
    valleys.sort((a, b) => a - b);
    return valleys.length ? valleys : null;
  }

  async function findGutter(pageDoc, pageIndex, threshold = 240, minRatio = 0.85, span = 0.10) {
    if (!pageDoc || !pageDoc.getPage) return null;
    const page = await pageDoc.getPage(pageIndex + 1);
    const vp = page.getViewport({ scale: 1 });
    const renderVp = page.getViewport({ scale: 1 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(renderVp.width);
    canvas.height = Math.floor(renderVp.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const W = canvas.width, H = canvas.height;
    // 每列的白色像素数（步长 2 提速）
    const whiteCount = new Array(W).fill(0);
    for (let x = 0; x < W; x++) {
      let c = 0;
      for (let y = 0; y < H; y += 2) {
        const i = (y * W + x) * 4;
        if (data[i] > threshold && data[i+1] > threshold && data[i+2] > threshold) c++;
      }
      whiteCount[x] = c;
    }
    const halfH = Math.floor(H / 2);
    // 滑动窗口找「连续全白」竖带（窗口宽 = 页宽 2%），记录白带中心位置
    const winW = Math.max(2, Math.floor(W * 0.02));
    let best = null; // { centerX, score }
    // 搜索范围：页宽 (0.5 - span/2) ~ (0.5 + span/2)，默认 ±10%（满版无中缝时放宽）
    const minCenter = Math.floor(W * (0.5 - span / 2));
    const maxCenter = Math.ceil(W * (0.5 + span / 2));
    for (let cx = minCenter; cx <= maxCenter - winW; cx++) {
      const s = cx, e = cx + winW;
      // 白带内白色占比均值
      let sum = 0;
      for (let x = s; x < e; x++) sum += whiteCount[x];
      const avgRatio = sum / winW / halfH;
      // 白带两侧必须有内容（避免整页空白被误判）
      const leftContent = s > 0 ? whiteCount[s - 1] < halfH * 0.5 : false;
      const rightContent = e < W ? whiteCount[e] < halfH * 0.5 : false;
      if (avgRatio > minRatio && leftContent && rightContent) {
        if (!best || avgRatio > best.score) best = { centerX: (s + e) / 2, score: avgRatio };
      }
    }
    if (!best) return null;
    const pxToPt = vp.width / W;
    return { x: best.centerX * pxToPt, pageW: vp.width };
  }

  async function makeDuplexDoc() {
    if (!resultBytes) return null;
    const isBlob = (typeof Blob !== "undefined" && resultBytes instanceof Blob);
    const buf = isBlob ? new Uint8Array(await resultBytes.arrayBuffer()) : resultBytes;
    const srcDoc = await PDFDocument.load(buf, { ignoreErrors: true });
    const total = srcDoc.getPageCount();
    const fronts = [], backs = [];
    for (let i = 0; i < total; i++) (i % 2 === 0 ? fronts : backs).push(i);
    const duplexDoc = await PDFDocument.create();
    const pairCount = Math.max(fronts.length, backs.length);
    for (let k = 0; k < pairCount; k++) {
      const idxs = [];
      if (fronts[k] !== undefined) idxs.push(fronts[k]);
      if (backs[k]  !== undefined) idxs.push(backs[k]);
      for (const idx of idxs) {
        const [embedded] = await duplexDoc.embedPdf(srcDoc, [idx]);
        const sz = srcDoc.getPage(idx).getSize();
        duplexDoc.addPage([sz.width, sz.height]).drawPage(embedded, { x: 0, y: 0 });
      }
    }
    resultBytes = await duplexDoc.save();
    resultName  = baseName(sourceName) + "_双面打印版.pdf";
    resultIsZip = false;
    return { total, pairCount };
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
  if (cropOn && cropBtn) {
    cropBtn.addEventListener("click", () => {
      cropOnState = cropOn.checked;
      cropBtn.classList.toggle("on", cropOnState);
      setStatus(cropOnState ? "已开启去白边：拆分前先裁掉四周白色" : "已关闭去白边", "ok");
    });
  }
  if (gutterBtn) {
    gutterBtn.addEventListener("click", () => {
      gutterMode = !gutterMode;
      gutterBtn.classList.toggle("on", gutterMode);
      setStatus(gutterMode ? "已开启报纸模式：自动找中缝白线切分（找不到白缝则回退 50%）" : "已关闭报纸模式", "ok");
    });
  }
  if (dlDuplex) {
    dlDuplex.addEventListener("click", async () => {
      if (!resultBytes || resultIsZip) { setStatus("请先完成拆分（双面打印版只针对单段结果）", "warn"); return; }
      setStatus("正在生成双面打印版…");
      dlDuplex.disabled = true;
      try {
        const r = await makeDuplexDoc();
        summaryTxt.textContent = "已生成双面打印版：" + r.total + " 页 → " + r.pairCount + " 张纸";
        downloadResult();
        setStatus("双面打印版已下载，按 1→" + (r.pairCount * 2) + " 顺序、长边翻转打印", "ok");
      } catch (e) {
        console.error(e);
        setStatus("双面打印版生成失败：" + (e.message || e), "warn");
      } finally { dlDuplex.disabled = false; }
    });
  }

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

  wirePreview();
  resetState().catch(() => {});

})();
