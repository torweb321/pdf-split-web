import urllib.request, pathlib, sys
for url, out in [
    ("https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js", "pdf.min.js"),
    ("https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js", "pdf-lib.min.js"),
]:
    try:
        data = urllib.request.urlopen(url, timeout=15).read()
        pathlib.Path(out).write_bytes(data)
        print(out, len(data)//1024, "KB", "OK")
    except Exception as e:
        print(out, "FAILED:", e)
