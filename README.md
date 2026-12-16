# ProactiveDataset · 视频提醒标注与校对

数据集覆盖 **58 段视频**，每条提醒包含文本、画面依据和 5 个用户画像的判断。直接使用校对结果时，下载 [合并版 JSON](labeled_occurrences_full.modified.json) 即可，无需启动校对台。

## 数据版本

| 文件 | 条数 | 用途 |
| --- | ---: | --- |
| [labeled_occurrences_full.modified.json](labeled_occurrences_full.modified.json) | 23,624 | 校对合并版，保留原始顺序和事件 ID |
| [labeled_occurrences_full.json](labeled_occurrences_full.json) | 23,754 | 英文候选，Signal 校对台默认读取此文件 |
| [labeled_occurrences_full.origin.json](labeled_occurrences_full.origin.json) | 23,754 | 翻译前的原始候选，供对照查阅 |

合并版按 `candidate_id` 应用校对结果，剔除 130 条已删除提醒，更新 28 条文本和 1 条提醒区间。所有保留项均标记为 `human_verified: true`，其中包括自动保存和批量保留的条目。

三个文件均为 JSON 数组。`recording_id` 对应视频文件名（不含扩展名），`candidate_id` 唯一标识一条提醒。`profile_judgments` 记录各画像的判断和理由，`N` 表示现在提醒，`W` 表示稍后提醒，`R` 表示拒绝，`U` 表示不确定。各画像的判断独立于整条提醒的去留。详见 [run_config.json](run_config.json)。

[翻译脚本](translate_occurrences.py) 使用 `HY-MT1.5-1.8B` 将 `text` 和 `reason` 中的 4,977 处中文译为英文。以上统计均已排除 [delete_list.txt](delete_list.txt) 中的 5 段视频及其 2,195 条标注。

## 文件结构

```text
ProactiveDataset/
├── labeled_occurrences_full.origin.json    # 翻译前的候选提醒
├── labeled_occurrences_full.json           # 校对台默认读取的英文候选
├── labeled_occurrences_full.modified.json  # 汇总各视频校对结果的快照
├── run_config.json                        # 模型参数、用户画像和判断代码
├── delete_list.txt                        # 已从数据集移除的视频
├── missing_videos.csv                     # 上次核对时缺少的原片
├── translate_occurrences.py               # 翻译提醒文本和画像判断理由
├── organize_videos.py                     # 将 MP4 原片整理到 Videos-origin/
├── split_videos.sh                        # 将原片切成约 5 分钟的片段
├── ProactiveWeb/                          # 校对台和区间标注工具
│   ├── index.html                         # 校对候选提醒
│   ├── annotate.html                      # 创建响应区间和用户轨道
│   ├── server.js                          # 启动服务，提供视频和标注接口
│   ├── review.js                          # 校验修改、保存进度和导出结果
│   └── progress.js                        # 备份与恢复校对进度
├── Videos-origin/                         # 本地原片，按 recording_id 匹配
├── Videos/                                # 本地切片，按需生成
├── Reviews/                               # 本地校对进度，按视频保存
│   └── clean/                             # 已完成校对的视频对应的清洗版 JSON
└── Annotations/                           # 本地区间标注结果
```

`Videos-origin/`、`Videos/`、`Reviews/` 和 `Annotations/` 由 Git 忽略，克隆仓库后需自行准备或在使用时生成。校对已有提醒可直接使用原片，无需切片。

## 启动校对台

需要 Node.js 18 或更高版本和 npm，无需安装项目依赖。建议安装 FFmpeg 和 ffprobe，用于读取视频时长和兼容播放。

1. 将原片放入 `Videos-origin/`，文件名使用 `<recording_id>.mp4`。若 MP4 散放在仓库根目录，可先运行 `python3 organize_videos.py` 预览，再加 `--apply` 移动。
2. 从仓库根目录启动服务，打开 [Signal 校对台](http://127.0.0.1:4173/)。

   ```bash
   cd ProactiveWeb
   npm start
   ```

启动日志显示 `Review: 58/58 recordings` 时，表示全部原片匹配成功。缺失或重名的视频只能查看标注，修正后请重启服务。[missing_videos.csv](missing_videos.csv) 在上次核对时仅含表头，当前匹配情况以首页「视频异常」为准。

如需从视频创建响应区间和用户轨道，请使用[区间标注工具](http://127.0.0.1:4173/annotate.html)。该工具独立保存到 `Annotations/`，操作和切片步骤见 [ProactiveWeb 使用说明](ProactiveWeb/README.md)。

## 校对与导出

1. **认领视频**。填写唯一昵称，选择视频并点击「认领视频」。关闭页面会保留认领，交接时请点击「释放视频」。
2. **核对提醒**。点击候选或时间轴色块，核对文本、画面依据、目标 ID、帧索引和画像判断。点击「保存」（`Ctrl + Enter` 或 `⌘ + Enter`）或「删除」进入下一条。切换条目时会自动保存。
3. **调整区间**。拖动色块两端或输入原片的绝对秒数。系统按 20 秒窗口和 `frames` 估算区间，只有手动调整或点击「确认区间」后才写入 `reminder_range`。窗口起点 `start_sec` 和帧索引保持不变。
4. **完成审阅**。处理完所有条目后，服务自动生成该视频的清洗版。点击「完成审阅」并确认会批量保留剩余条目。

误删后可在「已删除」中选中条目并保存。「恢复原标注」只还原当前条目，保留备注。**「全部恢复」会清空整段视频的修改、备注和删除记录，移除清洗版，网页内无法撤销。**

每段视频的认领信息、修订号、校对人、备注和修改记录保存在 `Reviews/<recording_id>.json`。完成审阅后，后续修改会自动同步到 `Reviews/clean/<recording_id>.json`。

根目录的合并版是一次导出的快照，不会随校对进度更新。服务运行时，可在本机下载[当前清洗版](http://127.0.0.1:4173/api/review/export?mode=clean)或[含校对记录的完整版本](http://127.0.0.1:4173/api/review/export?mode=full)。清洗版只包含当前已保留的条目。更新合并版前，请确认所有视频均已完成审阅，再将下载的 `occurrences_clean.json` 重命名为 `labeled_occurrences_full.modified.json`。

## 协作与配置

在 `ProactiveWeb/` 运行 `HOST=0.0.0.0 PORT=4173 npm start`，团队成员通过服务器 IP 访问。服务仅用昵称区分校对人，没有账号认证，请限制在可信内网使用。每个进度目录只运行一个写入服务。

| 配置项 | 默认值或用法 |
| --- | --- |
| `HOST`、`PORT` | `127.0.0.1`、`4173` |
| `LABELS_FILE` | 仓库根目录的 `labeled_occurrences_full.json` |
| `CONFIG_FILE` | 与标注文件同目录的 `run_config.json` |
| `REVIEW_DIR` | 仓库根目录下的 `Reviews/` |
| `node server.js --videos /path/to/videos` | 指定原片目录，默认使用 `Videos-origin/`，不存在时使用 `Videos/` |

校对进度与标注和配置文件的内容绑定，改动换行符也会改变数据指纹。继续已有校对时，请保持这两个文件不变。若要以合并版开始新一轮校对，请同时指定新的 `REVIEW_DIR`。

## 备份与恢复

在 `ProactiveWeb/` 使用本机 Git 凭据，将校对进度备份到专用的 ModelScope 私有数据集仓库。

```bash
export MODELSCOPE_GIT_URL='替换为私有进度仓库的 Git 克隆地址'
npm run backup
```

备份只上传 `signal-progress.snapshot`，不含视频、完整标注或清洗版。远端进度较新、同版本内容冲突或数据指纹不匹配时，备份会停止。

恢复前先停止服务，沿用备份时的标注、配置和 `MODELSCOPE_GIT_URL`。指定一个尚不存在的目录，保留原进度以便核对。

```bash
npm run restore -- ../Reviews-restored
export REVIEW_DIR="$PWD/../Reviews-restored"
npm start
```

核对无误后，后续启动和备份都使用新的 `REVIEW_DIR`。如需运行测试，在 `ProactiveWeb/` 执行 `npm test`。
