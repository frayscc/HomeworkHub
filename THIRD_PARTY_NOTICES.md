# 第三方资源

HomeworkHub 自有代码和文档采用 [MIT](./LICENSE)。第三方资源保留各自的许可条款。

## QQ 扫码接入

- [@tencent-connect/qqbot-connector](https://www.npmjs.com/package/@tencent-connect/qqbot-connector) 1.2.0，npm 元数据标为 UNLICENSED，未随本项目授予 MIT 许可。对外分发包含该 SDK 的镜像前请向腾讯确认许可范围。
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 2.0.4，Kazuhiko Arase，MIT。用于服务端本地生成二维码。

## 网页字体

`fonts/LXGWWenKai-UI.woff2` 是霞鹜文楷 1.522 的网页字形子集，供界面标题使用。正文使用访问设备的系统字体。

- Copyright 2021-2026 LXGW (https://github.com/lxgw/LxgwWenKai)
- Copyright 2020 The Klee Project Authors (https://github.com/fontworks-fonts/Klee)
- [上游版本](https://github.com/lxgw/LxgwWenKai/tree/v1.522) · [随附的 SIL Open Font License 1.1](./fonts/LICENSE-LXGW.txt)

分发这个子集时，请同时保留字体版权声明和完整 OFL 文本。在线部署可从站点的 `/fonts/LICENSE-LXGW.txt` 读取。字体不适用项目的 MIT 许可证。

## 图标与依赖

学科图标由 `public/board-tools.js` 中的内联 SVG 路径绘制。发布包不包含早期的独立学科 SVG 素材集。

服务端依赖和开发工具的具体版本及许可标识见 `package-lock.json`。重新分发依赖时请保留相应的软件包及其版权、许可文件。

## Workers 密码兼容模块

Workers 构建包含 [@noble/hashes](https://github.com/paulmillr/noble-hashes) 的 PBKDF2 和 SHA-256 实现，许可全文如下。

The MIT License (MIT)

Copyright (c) 2022 Paul Miller (https://paulmillr.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the “Software”), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.