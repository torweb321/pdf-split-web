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
  const splitPos2Input = $("#splitPos2");
  const splitPos2Value = $("#splitPos2Value");
  const colSeg        = $("#colSeg");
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
  let colCount = 2;   // 2 = 两栏（一刀），3 = 三栏（两刀）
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
    map[sourceFingerprint] = { colCount: colCount, cut1: splitPos, cut2: splitPos2 };
    try { localStorage.setItem(CUT_MEM_KEY, JSON.stringify(map)); } catch (_) {}
  }

  function setSplitPos(value, persist = true) {
    const num = Number(value);
    const minPos = colCount === 3 ? 10 : 40;
    splitPos = Number.isFinite(num) ? Math.min(60, Math.max(minPos, num)) : 50;
    // 三栏时第一刀必须与第二刀保持至少 10% 间隔
    if (colCount === 3 && splitPos >= splitPos2 - 10) splitPos = Math.max(minPos, splitPos2 - 10);
    if (splitPosInput) splitPosInput.value = String(splitPos);
    if (splitPosValue) splitPosValue.textContent = splitPos + "%";
    if (persist) rememberCut();
  }

  function setSplitPos2(value, persist = true) {
    const num = Number(value);
    splitPos2 = Number.isFinite(num) ? Math.min(90, Math.max(30, num)) : 66;
    // 第二刀必须明显在第一刀右侧
    if (splitPos2 <= splitPos + 10) splitPos2 = Math.min(90, splitPos + 10);
    if (splitPos2Input) splitPos2Input.value = String(splitPos2);
    if (splitPos2Value) splitPos2Value.textContent = splitPos2 + "%";
    if (persist) rememberCut();
  }

  // 兼容旧记忆（数字=两栏第一刀）
  function storedCut(entry) {
    if (entry && typeof entry === "object") {
      return {
        colCount: entry.colCount === 3 ? 3 : 2,
        cut1: Number.isFinite(entry.cut1) ? entry.cut1 : 50,
        cut2: Number.isFinite(entry.cut2) ? entry.cut2 : 66,
      };
    }
    return { colCount: 2, cut1: Number.isFinite(entry) ? entry : 50, cut2: 66 };
  }

  function applyColCount(n, persist = false) {
    colCount = n === 3 ? 3 : 2;
    const showSecond = colCount === 3;
    if (colSeg) {
      colSeg.querySelectorAll("button").forEach((b) => {
        b.classList.toggle("active", Number(b.getAttribute("data-cols")) === colCount);
      });
    }
    if (splitPos2Input) splitPos2Input.hidden = !showSecond;
    if (splitPos2Value) splitPos2Value.hidden = !showSecond;
    const label2 = document.getElementById("splitPos2Label");
    if (label2) label2.hidden = !showSecond;
    // 第一刀取值范围：两栏 40-60；三栏 20-60
    if (splitPosInput) {
      splitPosInput.min = String(colCount === 3 ? 10 : 40);
      if (colCount === 3 && splitPos < 10) setSplitPos(33, false);
    }
    if (persist) rememberCut();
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
    if (s.colCount === 3) setSplitPos2(s.cut2, false);
    const desc = s.colCount === 3
      ? "三栏 切线 " + s.cut1 + "% / " + s.cut2 + "%"
      : "两栏 切线 " + s.cut1 + "%";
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
      } else {
        // PDF 指纹用文件 名称+大小 作为稳定 key；页数只在拆分时解析，避免加载阶段失败
        sourceFingerprint = "pdf|" + file.name + "|" + file.size;
        restoreStoredCut(sourceFingerprint, "文件");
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
      const cutDesc = colCount === 3
        ? "三栏 " + splitPos + "% / " + splitPos2 + "%"
        : "两栏 " + splitPos + "%";
      const outSuffix = colCount === 3 ? "三栏拆分" : "左右拆分";
      for (const [a, b] of ranges) {
        const outDoc = await PDFDocument.create();
        for (let i = a - 1; i <= b - 1; i++) {
          const w = srcDoc.getPage(i).getSize().width;
          const h = srcDoc.getPage(i).getSize().height;
          const [embedded] = await outDoc.embedPdf(srcDoc, [i]);

          // 计算切分点（页面坐标）
          const points = cutPcts.map((p) => w * (p / 100));
          const starts = [0].concat(points);
          const ends   = points.concat([w]);
          const baseIdx = outDoc.getPageCount();
          for (let k = 0; k < starts.length; k++) {
            const segW = ends[k] - starts[k];
            outDoc.addPage([segW, h]).drawPage(embedded, { x: -starts[k], y: 0 });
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
    const cutDesc = colCount === 3
      ? "三栏 " + splitPos + "% / " + splitPos2 + "%"
      : "两栏 " + splitPos + "%";
    const pageLabels = [];
    for (let k = 0; k < starts.length; k++) {
      pageLabels.push("第" + (k + 1) + "块→输出第 " + (baseIdx + k + 1) + " 页");
    }
    reportItem("图片 " + sourceName, w + "×" + h + " → " + pageLabels.join("，") + "（" + cutDesc + "）");

    resultBytes = await outDoc.save();
    resultName  = withSuffix(sourceName, colCount === 3 ? "三栏拆分" : "左右拆分");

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
      setStatus("已清除切线记忆，恢复默认两栏 50%", "ok");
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
