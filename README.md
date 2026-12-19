# PDF 横向拆分网页工具

这是一个纯浏览器本地处理的小工具，不需要后端，不需要上传文件。

## 本地打开

直接打开：

```bash
xdg-open /home/guoyan/pdf-split-web/index.html
```

如果浏览器提示网络受限或 CDN 无法加载，可以用本地静态服务器：

```bash
cd /home/guoyan/pdf-split-web
python3 -m http.server 8010
```

然后访问：

```text
http://127.0.0.1:8010
```

## 使用方式

1. 拖入 PDF 或选择文件。
2. 点击“开始拆分”。
3. 横向页会左右拆成两页，纵向页保持原样。
4. 点击“下载结果”。
