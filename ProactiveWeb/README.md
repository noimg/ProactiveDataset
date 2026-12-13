# Signal 原区间标注工具

校对已有模型候选请看[项目首页](../README.md)。以下说明适用于 `/annotate.html`。若需使用 5 分钟切片，请在项目根目录执行 `bash split_videos.sh`，再从 ProactiveWeb 下执行 `node server.js --videos ../Videos`。

这是一个面向视频响应标注的单页网页应用。启动 Node 服务后，页面会自动扫描视频目录（包含子目录）并加载其中的所有支持格式的视频。左侧 `＋` 可以添加多个视频文件，文件夹按钮可以一次选择整个视频文件夹。

服务端按扩展名识别常见视频格式（包括 MP4、WebM、OGG、MOV、AVI、MKV、3GP、FLV、WMV、TS 等）；最终能否播放仍取决于浏览器的编解码器支持。

## 启动

需要 Node.js 18 或更高版本。在 `ProactiveWeb` 目录执行：

```bash
npm start
```

然后打开 <http://127.0.0.1:4173/annotate.html>。默认扫描 `../Videos-origin/`，不存在时扫描 `../Videos/`。

也可以直接运行：

```bash
node server.js
```

也可以在启动时传入视频文件夹（支持绝对路径或相对于当前命令行目录的路径）：

```bash
node server.js /path/to/videos
# 或
node server.js --videos /path/to/videos
```

## 标注流程

1. 右侧 `USERS` 区域可以新增或删除 user，并在每个 user 下填写 profile。响应编辑器中的 `Personalize` 下拉框用于指定响应归属，不再通过 users 列表选择。
2. 在中间视频下方的时间标尺上拖动可以直接定位播放时间；在任意 user 轨道的空白区域拖动可以创建一个 response 区间。
3. 点击已有区间可编辑；区间左右手柄可以拖动调整起止时间，编辑器中的删除按钮可以移除区间。新拖出的草稿区间会一直保留到保存或放弃。
4. 编辑器中的 `Start (s)` 和 `End (s)` 是可直接输入的整秒数，标注保存时以 1 秒为最小单位，响应区间最短为 1 秒。
5. `Non-personalize` 会把区间显示到所有 user；`Personalize` 需要选择一个 user，只显示在该 user 的轨道上。
6. 在右侧响应列表点击标签，可以跳转到对应的开始时间并打开编辑器。
7. 左侧点击视频后才会加载视频内容；顶部的 Save video JSON 只保存当前视频的描述、响应和 users。再次点击该视频时会自动读取对应的标注文件。

## 保存

点击 Save video JSON，服务端将当前视频及用户标注保存到 `../Annotations/video-<视频相对路径的十六进制编码>.json`。浏览器选取的文件只在当前页面会话中使用。旧版工具和首页校对台独立存储，旧版保存没有认领和版本冲突检查。
