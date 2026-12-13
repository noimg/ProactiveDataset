const http = require("http");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { URL } = require("url");

const { spawn, execFile } = require("node:child_process");
const { loadProject, projectPaths } = require("./review");

const ROOT = __dirname;
const originals = path.resolve(ROOT, "../Videos-origin");
const DEFAULT_VIDEO_DIR = fs.existsSync(originals) ? originals : path.resolve(ROOT, "../Videos");
// Accept either `node server.js <directory>` or `node server.js --videos <directory>`.
const videoArgumentIndex = process.argv[2] === "--videos" ? 3 : 2;
const VIDEO_DIR_ARGUMENT = process.argv[videoArgumentIndex];
const VIDEO_DIR = VIDEO_DIR_ARGUMENT ? path.resolve(process.cwd(), VIDEO_DIR_ARGUMENT) : DEFAULT_VIDEO_DIR;
const ANNOTATIONS_DIR = path.resolve(ROOT, "../Annotations");
const PORT = Number(process.env.PORT) || 4173;
const MAX_BODY_SIZE = 8 * 1024 * 1024;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".ogg": "video/ogg",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
  ".mkv": "video/x-matroska",
  ".3gp": "video/3gpp",
  ".3g2": "video/3gpp2",
  ".flv": "video/x-flv",
  ".wmv": "video/x-ms-wmv",
  ".ts": "video/mp2t",
  ".m2ts": "video/mp2t",
  ".mts": "video/mp2t",
  ".f4v": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml"
};

const VIDEO_EXTENSIONS = new Set([
  ".mp4", ".m4v", ".webm", ".ogv", ".ogg", ".mov", ".avi", ".mkv",
  ".3gp", ".3g2", ".flv", ".wmv", ".ts", ".m2ts", ".mts", ".f4v"
]);

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  response.end(body);
}

function safeFileName(value) {
  return String(value || "user").trim().replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, "-").replace(/^-+|-+$/g, "") || "user";
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_SIZE) throw new Error("Request body is too large");
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(body || "{}");
}

function videoSource(relativePath) {
  return `/Videos/${relativePath.split(path.sep).map(encodeURIComponent).join("/")}`;
}

async function listVideos(directory, relativeDirectory = "") {
  let entries;
  try {
    entries = await fsp.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const videos = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name);
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      videos.push(...await listVideos(absolutePath, relativePath));
      continue;
    }
    if (!entry.isFile() || !VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    const stats = await fsp.stat(absolutePath);
    const normalizedPath = relativePath.split(path.sep).join("/");
    videos.push({
      id: `video-${Buffer.from(normalizedPath).toString("hex")}`,
      name: entry.name,
      relativePath: normalizedPath,
      src: videoSource(relativePath),
      size: stats.size,
      modifiedAt: stats.mtime.toISOString()
    });
  }
  return videos;
}

async function sendVideoList(response) {
  const videos = (await listVideos(VIDEO_DIR)).sort((a, b) => a.relativePath.localeCompare(b.relativePath, undefined, { sensitivity: "base" }));
  sendJson(response, 200, { directory: VIDEO_DIR, videos });
}

async function exportPerUser(payload) {
  const users = Array.isArray(payload.users) ? payload.users : [];
  const videos = Array.isArray(payload.videos) ? payload.videos : [];
  await fsp.mkdir(ANNOTATIONS_DIR, { recursive: true });
  const usedNames = new Set();
  const files = [];

  for (const user of users) {
    const base = safeFileName(user.name || user.id);
    let fileName = `${base}.json`;
    let index = 2;
    while (usedNames.has(fileName)) fileName = `${base}-${index++}.json`;
    usedNames.add(fileName);
    const userVideos = videos.map((video) => ({
      id: video.id,
      name: video.name,
      description: video.description || "",
      responses: (Array.isArray(video.responses) ? video.responses : []).filter((response) => response.mode === "non-personalize" || response.userId === user.id).map((response) => {
        const start = Math.max(0, Math.round(Number(response.start) || 0));
        const end = Math.max(start + 1, Math.round(Number(response.end) || start + 1));
        return { ...response, start, end };
      })
    }));
    const content = { project: payload.project || "Video annotation", exportedAt: payload.exportedAt || new Date().toISOString(), user: { id: user.id, name: user.name, profile: user.profile || "" }, videos: userVideos };
    await fsp.writeFile(path.join(ANNOTATIONS_DIR, fileName), `${JSON.stringify(content, null, 2)}\n`, "utf8");
    files.push(`../Annotations/${fileName}`);
  }
  return files;
}

function annotationPath(videoId) {
  const fileName = `${safeFileName(videoId)}.json`;
  return path.join(ANNOTATIONS_DIR, fileName);
}

async function readVideoAnnotation(videoId) {
  try {
    const content = await fsp.readFile(annotationPath(videoId), "utf8");
    return JSON.parse(content);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function writeVideoAnnotation(videoId, payload) {
  await fsp.mkdir(ANNOTATIONS_DIR, { recursive: true });
  const content = {
    id: payload.id || videoId,
    name: payload.name || "",
    description: payload.description || "",
    responses: Array.isArray(payload.responses) ? payload.responses : [],
    users: Array.isArray(payload.users) ? payload.users : [],
    savedAt: new Date().toISOString()
  };
  await fsp.writeFile(annotationPath(videoId), `${JSON.stringify(content, null, 2)}\n`, "utf8");
}

function streamFile(filePath, response, range) {
  const stream = fs.createReadStream(filePath, range);
  response.on("close", () => stream.destroy());
  stream.on("error", () => response.destroy());
  stream.pipe(response);
}

async function serveStatic(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(requestUrl.pathname);
  const isVideoRequest = pathname === "/Videos" || pathname.startsWith("/Videos/");
  const staticRoot = isVideoRequest ? VIDEO_DIR : ROOT;
  let relative = (isVideoRequest ? pathname.slice("/Videos".length) : pathname).replace(/^\/+/, "");
  if (!relative) relative = project ? "index.html" : "annotate.html";
  let filePath = path.resolve(staticRoot, relative);
  if (filePath !== staticRoot && !filePath.startsWith(`${staticRoot}${path.sep}`)) {
    response.writeHead(403); response.end("Forbidden"); return;
  }
  try {
    let stats = await fsp.stat(filePath);
    if (stats.isDirectory()) { filePath = path.join(filePath, "index.html"); stats = await fsp.stat(filePath); }
    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    const rangeHeader = request.headers.range;
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (match) {
        const start = match[1] ? Number(match[1]) : Math.max(0, stats.size - Number(match[2] || 0));
        const end = match[1] && match[2] ? Number(match[2]) : stats.size - 1;
        if (start <= end && start < stats.size) {
          const boundedEnd = Math.min(end, stats.size - 1);
          const length = boundedEnd - start + 1;
          response.writeHead(206, { "Content-Type": contentType, "Content-Length": length, "Content-Range": `bytes ${start}-${boundedEnd}/${stats.size}`, "Accept-Ranges": "bytes" });
          if (request.method === "HEAD") response.end();
          else streamFile(filePath, response, { start, end: boundedEnd });
          return;
        }
      }
      response.writeHead(416, { "Content-Range": `bytes */${stats.size}` });
      response.end();
      return;
    }
    response.writeHead(200, { "Content-Type": contentType, "Content-Length": stats.size, "Accept-Ranges": "bytes" });
    if (request.method === "HEAD") response.end();
    else streamFile(filePath, response);
  } catch (error) {
    if (error.code === "ENOENT") { response.writeHead(404); response.end("Not found"); }
    else { response.writeHead(500); response.end("Server error"); }
  }
}

let project;
let activeClips = 0;
function clip(response, id, key) {
  const group = project.get(id);
  const item = group.rows.find(row => row.candidate_id === key);
  if (!group.video || !item) return sendJson(response, 404, { error: "没有可用片段" });
  if (activeClips >= 4) return sendJson(response, 503, { error: "转码繁忙，稍后重试" });
  // Finalize WebM cues before delivery so that the browser can seek within the clip.
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "signal-clip-"));
  const file = path.join(tmp, "window.webm");
  const proc = spawn("ffmpeg", [
    "-nostdin", "-loglevel", "error", "-ss", String(item.start_sec), "-threads", "4",
    "-i", path.join(VIDEO_DIR, group.video.relativePath), "-t", "20",
    "-filter_threads", "2", "-vf", "fps=15,scale=800:-2", "-c:v", "libvpx", "-pix_fmt", "yuv420p",
    "-threads", "2", "-deadline", "realtime", "-cpu-used", "6", "-b:v", "1300k",
    "-c:a", "libopus", "-f", "webm", "-g", "15", file
  ], { timeout: 120000 });
  activeClips++;

  proc.stderr.on("data", chunk => console.error(chunk.toString()));
  proc.on("error", error => console.error(error.message));
  response.on("close", () => proc.kill());
  proc.on("close", code => {
    activeClips--;
    const cleanup = () => fs.rm(tmp, { recursive: true, force: true }, () => {});
    if (response.destroyed || code !== 0) {
      cleanup();
      if (!response.destroyed) sendJson(response, 500, { error: "转码失败" });
      return;
    }
    response.on("close", cleanup);
    response.writeHead(200, { "Content-Type": "video/webm" });
    streamFile(file, response);
  });
}

async function videoDuration(group) {
  if (!group.video) return;
  if (!group.probe) {
    group.probe = new Promise(resolve => {
      execFile("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration",
        "-of", "csv=p=0", path.join(VIDEO_DIR, group.video.relativePath)], { timeout: 10000 }, (err, output) => {
        if (!err && Number(output) > 0) group.duration = Number(output);
        resolve(group.duration);
      });
    });
  }
  return group.probe;
}

async function reviewRoute(request, response, url) {
  response.setHeader("Cache-Control", "no-store");
  if (!project) return sendJson(response, 503, { error: "未找到标注或画像配置，请检查 LABELS_FILE 和 CONFIG_FILE" });
  const id = url.searchParams.get("id");
  if (request.method === "GET") {
    if (url.pathname === "/api/review") return sendJson(response, 200, project.catalog());
    if (url.pathname === "/api/review/recording") {
      const group = project.get(id);
      const duration = await videoDuration(group);
      return sendJson(response, 200, { rows: group.rows, duration, ...group.state });
    }
    if (url.pathname === "/api/review/clip") return clip(response, id, url.searchParams.get("key"));
    if (url.pathname === "/api/review/export") {
      const mode = url.searchParams.get("mode");
      const rows = project.exportRows(mode);
      response.setHeader("Content-Disposition", `attachment; filename="occurrences_${mode}.json"`);
      return sendJson(response, 200, rows);
    }
  }
  if (request.method === "POST" && url.pathname === "/api/review/recording") {
    if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
      return sendJson(response, 415, { error: "请提交 JSON" });
    }
    const payload = await readJson(request);
    if (payload.edit?.reminder_range) await videoDuration(project.get(id));
    return sendJson(response, 200, project.update(id, payload));
  }
  sendJson(response, 404, { error: "未知校对接口" });
}

const server = http.createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (requestUrl.pathname.startsWith("/api/review")) {
      await reviewRoute(request, response, requestUrl);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/videos") {
      await sendVideoList(response);
      return;
    }
    const annotationMatch = /^\/api\/annotations\/([^/]+)$/.exec(requestUrl.pathname);
    if (annotationMatch && request.method === "GET") {
      const videoId = decodeURIComponent(annotationMatch[1]);
      const annotation = await readVideoAnnotation(videoId);
      if (!annotation) { response.writeHead(404); response.end("Not found"); return; }
      sendJson(response, 200, annotation);
      return;
    }
    if (annotationMatch && request.method === "POST") {
      const videoId = decodeURIComponent(annotationMatch[1]);
      await writeVideoAnnotation(videoId, await readJson(request));
      sendJson(response, 200, { ok: true });
      return;
    }
    if (request.method === "GET" || request.method === "HEAD") {
      await serveStatic(request, response);
      return;
    }
    response.writeHead(405, { Allow: "GET, HEAD, POST" });
    response.end("Method not allowed");
  } catch (error) {
    sendJson(response, error.status || 400, { error: error.message || "Invalid request" });
  }
});

async function start() {
  const { source, config, directory } = projectPaths();
  if (fs.existsSync(source) && fs.existsSync(config)) {
    project = loadProject({ source, config, directory, videos: await listVideos(VIDEO_DIR) });
    project.rebuildExports();
    const list = project.catalog().recordings;
    console.log(`Review: ${list.filter(v => v.src).length}/${list.length} recordings, progress in ${directory}`);
  }
  server.listen(PORT, process.env.HOST || "127.0.0.1", () => {
    console.log(`Signal video annotation running at http://127.0.0.1:${PORT}`);
  });
}

start().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
