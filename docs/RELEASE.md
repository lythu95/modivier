# 发布指南（维护者向）

> 发布流程分两段：CI（[.github/workflows/release.yml](../.github/workflows/release.yml)）
> **推 tag 即完成「三平台编译 + GitHub Release」**，约 10~20 分钟；
> Gitee 同步在**本机一条命令**完成（`node scripts/sync-gitee.mjs <tag>`，约 1~3 分钟，原因见踩坑 #9）。
> 本文记录操作步骤、踩坑记录与排查方法。首次跑通 v0.1.0 用了 10 次运行迭代，坑都在这里。

## 快速发版（Happy Path）

1. **同步版本号（四处 + tag，必须一致）**：
   - `package.json`
   - `src-tauri/tauri.conf.json` ← **产物文件名由此决定**
   - `src-tauri/Cargo.toml`（改完可跑 `cargo check --manifest-path src-tauri/Cargo.toml` 顺带刷新 Cargo.lock）
   - `src/app-info.ts` 的 `APP_VERSION` ← **关于页显示的版本号，容易漏**（v0.2.0 就漏过一次）
2. commit 并推送 main 到两个远程：`git push github main && git push gitee main`
3. 打 tag 并**同时推两个远程**：

   ```bash
   git tag vX.y.z
   git push github vX.y.z
   git push gitee vX.y.z
   ```

4. 到 GitHub → Actions 看运行，全绿即 GitHub Release 完成（CI 不再同步 Gitee）。
5. **本机同步 Gitee**：`node scripts/sync-gitee.mjs vX.y.z`（幂等可续传，中断/部分失败重跑即可）。
6. 用下面的命令验证双平台资产；如产物命名/组合有变化，同步更新四份 README 的「下载与安装」章节。

**两条铁律**：

- tag 里带 `-`（如 `v0.2.0-rc.1`）会自动标记为 prerelease（GitHub 与 Gitee 都会）；正式版 tag 不要带 `-`。
- tag 必须同时推 Gitee：Gitee Release 需要 tag 关联 commit。本地同步脚本里有兜底推 tag（见踩坑 #3），但不要依赖它。

## 产物对照表

| 平台 | 文件名 | 体积参考 | 版本号来源 |
| --- | --- | --- | --- |
| Windows 安装包 | `modivier_<版本>_x64-setup.exe` | ~5.4MB | tauri.conf.json |
| Windows 便携单文件 | `modivier_<tag>_x64_portable.exe` | ~10MB | **tag**（workflow 里改名） |
| macOS 安装包 | `modivier_<版本>_universal.dmg` | ~10.6MB | tauri.conf.json |
| macOS 便携单文件 | `modivier_<tag>_macos_universal_portable` | ~10MB | **tag**（workflow 里改名） |
| Linux | `modivier_<版本>_amd64.deb` | ~5.7MB | tauri.conf.json |
| Linux | `modivier-<版本>-1.x86_64.rpm` | ~5.8MB | tauri.conf.json |
| Linux 便携单文件 | `modivier_<tag>_linux_x64_portable` | ~10MB | **tag**（workflow 里改名） |

便携单文件（`*_portable`）的名字取自 tag、其余取自 tauri.conf.json——**tag 与配置版本号不一致时文件名会对不上**，发布前务必核对。便携单文件上传 zip 后不保留执行位，下载后需 `chmod +x`（Release 说明里已写明）；运行仍需系统 WebView 运行时（Windows=WebView2 / macOS=WKWebView / Linux=WebKitGTK 4.1）。

平台打包行为由 `src-tauri/tauri.{windows,macos,linux}.conf.json` 控制（按平台自动合并，主配置 `bundle.targets` 留空）：
Windows=nsis、macOS=dmg（universal 双架构）、Linux=deb+rpm。

## 自动化流程（release.yml 做了什么）

1. **build 矩阵**（三平台并行）：Rust 缓存 + npm ci（postinstall 重建 vditor 资源）→ `npm run tauri build` → 产物 upload-artifact
   - 三平台各多一步"Stage portable executable"：复制主程序为便携单文件到 `bundles/`（Windows `modivier_<tag>_x64_portable.exe`、Linux `modivier_<tag>_linux_x64_portable`、macOS `modivier_<tag>_macos_universal_portable`，均 chmod +x）
2. **release 任务**（仅 tag 触发）：
   - 下载全部 artifact 并**摊平到 `dist/` 根目录**（见踩坑 #5）
   - GitHub Release：`softprops/action-gh-release@v3`（按 tag 复用/更新，重跑幂等；tag 带 `-` 自动 prerelease）
   - Gitee 同步已移出 CI（海外 runner 到 Gitee 上传过慢，见踩坑 #9），改由本机执行 `scripts/sync-gitee.mjs`：读 GitHub 产物清单 → 下载（API octet-stream + curl 断点续传）→ Gitee 建 Release / 补传缺失附件（幂等、并发 3、自动重试）→ 两侧清单核对
3. Gitee Release 页面自动附带的源码 `zip` / `tar.gz` 是 Gitee 官方行为，不是错误。

## 踩坑记录（现象 → 根因 → 解决）

### 1. Gitee 附件上传 400：multipart 字段名必须是 `file`

- **现象**：Release 创建成功但安装包全部缺失，`attach_files` 返回 400。
- **根因**：字段名写成 `attachment`；Gitee 要求 multipart 字段名必须是 `file`（从 release-sync 的可用实现里核实）。
- **解决**：`curl -F "access_token=$GITEE_TOKEN" -F "file=@dist/xxx"`。注意 token 放 form 字段即可，不需要 query。

### 2. Gitee 建 Release 400：`target_commitish` 必传

- **现象**：tag 已存在，创建 Release 仍失败。
- **根因**：Gitee 的 `POST /releases` 要求 `target_commitish`（commit/分支）必传，缺失即 400。
- **解决**：payload 里带 `target_commitish: <tag 指向的 commit sha>`。

### 3. Gitee tags REST API 不可信

- **现象**：tag 实际存在（`git ls-remote` / `git push` 可见），但 `GET /repos/{o}/{r}/tags/{tag}` 返回 404。
- **教训**：不要用这个接口判断 tag 是否存在。CI 里不依赖它，直接 `git push "https://oauth2:$TOKEN@gitee.com/..." HEAD:refs/tags/<tag> --force` 兜底（失败仅告警，不阻断）。

### 4. YuZhiYuanOrg/release-sync 不幂等，已弃用

- **现象**：同一 tag 重跑发布时，GitHub 侧报 422 already_exists。
- **根因**：其 README 声称"复用已有 Release、覆盖同名资产"，实现却是裸 `createRelease`，没有查重逻辑。
- **解决**：GitHub 发布改用 `softprops/action-gh-release@v3`（按 tag 复用、同名资产自动覆盖）；Gitee 同步用 workflow 里的自研步骤。第三方"同步双平台"类 action 引用前先读源码。

### 5. upload-artifact 目录层级导致通配失配

- **现象**：`dist/*.deb`、`dist/*.rpm` 匹配不到文件，Linux 资产没进 Release。
- **根因**：artifact 含多个文件时，upload-artifact 以公共祖先目录为根保留层级（`dist/deb/…`、`dist/rpm/…`），单文件 artifact 则平铺——通配 `dist/*.deb` 只对后者有效。
- **解决**：release 任务下载后统一摊平：`find dist -mindepth 2 -type f -exec mv {} dist/ \;` 再删空目录。

### 6. `git rebase` 解冲突时 `--theirs` 指自己（反直觉）

- **现象**：rebase 保冲突文件时"取远程版本"，结果远程配置被自己的旧版本覆盖，CI 缺 rpm。
- **根因**：rebase 语义与 merge 相反——`ours` = 变基onto的上游，`theirs` = 自己被重放的提交。
- **解决**：rebase 解冲突前先 `git show <remote>/<branch>:<file>` 看双方内容再动手；拿不准就 cat 出来对比。

### 7. actions 的 Node 20 弃用告警

- **现象**：每次运行刷一排 `Node.js 20 is deprecated … forced to run on Node.js 24` 警告。
- **解决**：升级 action 大版本（均为 2026-10 时点的 Node24 版本）：`actions/checkout@v7`、`actions/setup-node@v7`、`actions/upload-artifact@v7`、`actions/download-artifact@v8`、`softprops/action-gh-release@v3`。大版本升级后跑一次全流程验证输入参数兼容。

### 8. 中文路径参数导致应用"读取失败"

- **现象**（与 CI 无关，本地测试时发现）：向 `modivier.exe` 传含中文用户名的文件路径，报 `读取失败：系统找不到指定的路径。(os error 3)`。
- **根因**：命令行参数的编码处理在某处按窄字符截断/转码。
- **状态**：待修复（不影响发布流程，影响"打开方式"传含中文路径的场景）。

### 9. CI 里同步 Gitee 极慢（1h14m），已移出 CI

- **现象**：release job 其余步骤都是秒级/10s 级，`Sync Release to Gitee` 单步 1h15m（7 个附件 ~61MB 全部 201 成功，但总时长感人）。
- **根因**：GitHub 托管 runner 在海外，到 Gitee 的上传路由只有十几 KB/s，且逐个串行上传；并行化只能线性缓解、还可能触发限流，Actions 内无解。
- **解决**：Gitee 同步移出 CI，改为本机脚本 `scripts/sync-gitee.mjs <tag>`（国内到 Gitee 上传很快）：幂等补传（按附件名+大小判断缺失）、curl 断点续传、上传并发 3 + 自动重试、结束核对清单。附件 multipart 字段名 `file`（踩坑 #1）与 `target_commitish` 必传（踩坑 #2）沿用。
- **附带坑（凭据侧）**：`git credential fill` 拿到的是 git 密码（能 push 不能调 API），API 必须用 PAT——401 "Access token does not exist" 就是 token 不对。
- **附带坑（下载侧）**：本机/国内网络下 `github.com` 的 release 下载端点经常 504，而 `api.github.com` 的 octet-stream（`GET /releases/assets/{id}`，Accept: application/octet-stream）直连可用——脚本已默认走该路线；它计入 GitHub API 匿名限额（60/小时），量大时配置 `GITHUB_TOKEN` 环境变量提升到 5000。

### 10. echarts 渲染报 EvalError：CSP 需要放开 unsafe-eval

- **现象**：````echarts` 代码块渲染为 `vditor-reset--error`，错误内容为 `EvalError: Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not allowed`；markmap/mermaid/katex 均正常。
- **根因**：echarts 内部存在字符串求值路径，被 Tauri 默认 CSP（`script-src 'self' 'wasm-unsafe-eval'`）拦截。KaTeX/mermaid 不触发该路径，所以只有 echarts 报错。
- **解决**：tauri.conf.json 的 CSP `script-src` 追加 `'unsafe-eval'`。应用对 Markdown 渲染开了 sanitize、内容以本地文件为主，风险可控（VSCode 的 webview 亦如此）。

### 11. macOS build job 被 cancelled：runner 容量排队（v0.3.2 首轮遇到）

- **现象**：Linux / Windows job 全绿，macOS job 跑了 15 分钟后被 `cancelled`，且 **steps 列表为空**（一个步骤都没启动）；release job 因 build 未全成功而 skipped。
- **根因**：GitHub 注解写明 `Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times`——`macos-15` runner 容量不足，排队超时被系统取消，与代码无关。
- **排查**：`GET /actions/runs/{id}/jobs` 看 job 的 `steps` 为空数组即"没分到 runner"，区别于步骤中途失败。
- **解决**：`gh run rerun <run-id> --failed` 只重跑失败的 macOS job（Linux / Windows 复用已成功的产物），成功后 release job 照常执行。

## 失败排查手册

**定位**：GitHub → Actions → 看红掉的 job/step。三平台 build 失败多为代码/依赖问题；release 任务失败多为双平台 API 问题。日志需登录网页查看（API 拉日志要 admin token，匿名 403）。

**重跑**：修完代码提交后强制移 tag 重推即可（GitHub 复用 Release 更新资产）：

```bash
git tag -f vX.y.z
git push -f github vX.y.z
git push -f gitee vX.y.z
```

Gitee 侧不用重跑 CI：直接重跑 `node scripts/sync-gitee.mjs vX.y.z`，已上传的附件自动跳过。

**发布状态检查**（匿名可用的验证命令）：

```bash
# GitHub Release 及资产
curl -s https://api.github.com/repos/lythu95/modivier/releases/tags/vX.y.z | jq '.name, .prerelease, .assets[].name'

# Gitee Release 及资产
curl -s https://gitee.com/api/v5/repos/lythu/modivier/releases/tags/vX.y.z | jq '.name, .assets[].name'

# workflow 运行状态
curl -s "https://api.github.com/repos/lythu95/modivier/actions/runs?per_page=3" | jq '.workflow_runs[] | {id, head_branch, status, conclusion}'
```

**配置速查**：

| 项 | 值 |
| --- | --- |
| GitHub 仓库 | `lythu95/modivier`（默认分支 main） |
| Gitee 仓库 | `lythu/modivier`（默认分支 main，注意 owner 与 GitHub 不同） |
| Gitee token | PAT（gitee.com → 设置 → 私人令牌，需 projects 权限；与 CI 时代 GitHub Secrets 里的 `GITEE_TOKEN` 同一份即可）。环境变量 `GITEE_TOKEN` 或脚本 `--token` 参数。**注意**：git push 用的账号密码存在凭据管理器里，但它不能调 API（401 Access token does not exist） |
| 手动测试 | workflow 支持 `workflow_dispatch`（只编译不发布） |
| 测试标签惯例 | `vX.Y.Z-test.N`（自动 prerelease，验证后删除） |
