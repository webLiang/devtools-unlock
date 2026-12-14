## v1.3.0

Compared to `v1.1.0`.

### Changes

- **chore: block commits that publish a personal email** (`b171138`)
- **feat(docs/chrome-web-store): add promotional content and support information to README** (`02e2cd4`)
- **chore(repo): add configuration files and initial setup for project structure** (`e505510`)
- **feat(extension): implement iframe host merging and unlock script injection** (`41cceae`)
- **feat(blob): read me md** (`c91adec`)

### Release highlights

### English

- Published on the Chrome Web Store; README and docs now link to the official listing.
- Enabling unlock also covers cross-origin iframe hosts found on the page (e.g. video players).
- implement iframe host merging and unlock script injection
- read me md

### 简体中文

- 已上架 Chrome 网上应用店；README 与文档已同步官方商店链接。
- 开启时一并解锁页面上发现的跨域 iframe 主机（例如视频播放器）。

### Install

Download `.zip` (Chrome) or `.firefox.zip` (Firefox 128+) from [GitHub Releases](https://github.com/webLiang/devtools-unlock/releases).

Chrome: `chrome://extensions/` → **Developer mode** → **Load unpacked** on `dist/chrome` (or unzip the Chrome zip; upload that zip to Chrome Web Store).

Firefox (temporary): `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → `manifest.json` from the unzipped Firefox build.

AMO reviewers: download `.firefox-sources.zip`, then `pnpm install` && `pnpm build:firefox` (see `SOURCE.md` in that archive).
