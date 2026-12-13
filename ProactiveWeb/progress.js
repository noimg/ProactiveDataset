// Back up one shared server to a dedicated dataset repository. Never stage the dataset itself.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { loadProject, projectPaths } = require("./review");

function sync(mode, destination) {
  const remote = process.env.MODELSCOPE_GIT_URL;
  if (!remote || !(mode === "push" || (mode === "restore" && destination))) {
    throw new Error("请设置 MODELSCOPE_GIT_URL，执行 node progress.js push 或 node progress.js restore <新目录>");
  }
  if (mode === "restore" && fs.existsSync(destination)) throw new Error("恢复目录已存在，请指定新目录");
  const working = fs.mkdtempSync(path.join(os.tmpdir(), "signal-"));
  const git = (...args) => execFileSync("git", args, {
    cwd: working, env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" }, encoding: "utf8"
  });
  const filename = "signal-progress.snapshot";
  const file = path.join(working, filename);
  try {
    git("clone", "--depth", "1", "--", remote, ".");
    const project = loadProject({ ...projectPaths(), videos: [] });
    const { fingerprint, recordings } = project.catalog();
    const snapshot = { fingerprint, recordings: recordings.filter(v => v.revision).map(v => project.get(v.id).state) };
    let previous;
    if (fs.existsSync(file)) {
      if (!fs.lstatSync(file).isFile()) throw new Error("远端快照不是普通文件");
      previous = JSON.parse(fs.readFileSync(file));
      if (previous.fingerprint !== fingerprint) throw new Error("原标注或画像配置与备份不匹配");
    }
    if (mode === "restore") {
      if (!previous?.recordings?.length) throw new Error("未找到进度快照");
      const stage = fs.mkdtempSync(path.resolve(destination) + ".tmp-");
      try {
        for (const state of previous.recordings) {
          const { id } = project.get(state.id);
          fs.writeFileSync(path.join(stage, id + ".json"), JSON.stringify(state) + "\n", { flag: "wx" });
        }
        loadProject({ ...projectPaths(), directory: stage, videos: [] });
        fs.renameSync(stage, destination);
      } finally {
        fs.rmSync(stage, { force: true, recursive: true });
      }
      console.log("已恢复到", destination);
      return;
    }
    if (!snapshot.recordings.length) throw new Error("本地没有校对进度");
    for (const old of previous?.recordings || []) {
      const local = project.get(old.id).state;
      if (old.revision > local.revision ||
          (old.revision === local.revision && JSON.stringify(old) !== JSON.stringify(local))) {
        throw new Error(old.id + " 远端进度较新或同版本内容冲突，已停止备份");
      }
    }
    fs.writeFileSync(file, JSON.stringify(snapshot, null, 2) + "\n");
    git("add", "--", filename);
    if (!git("diff", "--cached", "--name-only").trim()) {
      console.log("进度无变化");
      return;
    }
    git("-c", "user.name=Signal", "-c", "user.email=signal@localhost", "commit", "-m", "Back up review progress");
    git("push", "origin", "HEAD");
    console.log("已备份", snapshot.recordings.length, "个录制的校对进度");
  } finally {
    fs.rmSync(working, { force: true, recursive: true });
  }
}

try {
  sync(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
