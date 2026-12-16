# 第三方组件

Discord Gateway 与 REST 客户端使用 discord.js（Apache-2.0）及其依赖。识图直连的代理支持使用 undici（MIT）。实际依赖版本、来源与许可标识见 package-lock.json。手动安装包的 node_modules 目录保留相应软件包内的版权和许可证文件。Discord 名称和 API 属于各自权利人。

语音频道使用 @discordjs/voice 和 @snazzah/davey 连接 Discord 并处理 DAVE 加密。OpusScript / libopus 处理 Opus，mpg123-decoder / libmpg123 解码 MP3。源代码与构建说明见 [OpusScript](https://github.com/abalabahaha/opusscript)、[wasm-audio-decoders](https://github.com/eshaz/wasm-audio-decoders) 和 [mpg123](https://www.mpg123.de/)。

本地人声检测使用 [@ozymandiasthegreat/vad 2.0.7](https://github.com/OzymandiasTheGreat/libfvad-wasm) 的 WebAssembly 封装（包声明 MIT）和 [libfvad](https://github.com/dpirch/libfvad) 中的 WebRTC VAD。WebRTC 与 libfvad 的 BSD 许可和专利说明随包保存在 `node_modules/@ozymandiasthegreat/vad/` 的 LICENSE、AUTHORS 和 PATENTS 中。
