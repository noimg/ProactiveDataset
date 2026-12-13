const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const decisions = ["N", "W", "R", "U"];
const statuses = ["keep", "discard", "flag", "pending"];
const grounds = ["supported", "unsupported", "uncertain"];
const fields = ["text", "grounding", "goal_id", "frames", "profile_judgments", "reminder_range"];

function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

function string(value, max) {
  return typeof value === "string" && value.length <= max;
}

// Use a whitelist so review input can never replace source IDs, timestamps or provenance.
function validateEdit(edit, row, duration = Infinity) {
  check(edit && Object.keys(edit).every(k => fields.includes(k)), "未知标注字段");
  check(string(edit.text, 4000) && edit.text.trim(), "候选文本不能为空");
  check(grounds.includes(edit.grounding), "无效的画面依据");
  check(edit.goal_id === null || (string(edit.goal_id, 100) && edit.goal_id.trim()), "目标 ID 无效");
  check(Array.isArray(edit.frames) && edit.frames.length > 0 && edit.frames.length <= 8 &&
    edit.frames.every(i => Number.isInteger(i) && i >= 0 && i <= 7), "请填写 1–8 个帧索引，取值为 0–7");
  if (edit.reminder_range !== undefined) {
    const interval = edit.reminder_range;
    check(interval && Object.keys(interval).length === 2 &&
      Number.isFinite(interval.start_sec) && Number.isFinite(interval.end_sec) &&
      interval.start_sec >= row.start_sec && interval.end_sec <= Math.min(duration, row.start_sec + 20) &&
      interval.end_sec > interval.start_sec, "提醒区间必须在当前窗口内，结束时间须晚于开始时间");
  }
  const profiles = Object.keys(row.profile_judgments);
  check(Object.keys(edit.profile_judgments || {}).length === profiles.length, "画像数量不匹配");
  for (const key of profiles) {
    const j = edit.profile_judgments[key];
    check(j && decisions.includes(j.decision) && string(j.reason, 2000) &&
      Object.keys(j).every(k => ["decision", "reason"].includes(k)), "画像判断无效");
  }
}

function editable(row) {
  return Object.fromEntries(fields.map(k => [k, row[k]]));
}

function validateReview(review, row) {
  check(statuses.includes(review.status) && string(review.note, 2000) &&
    string(review.by, 60) && review.by.trim() && Number.isFinite(Date.parse(review.at)), "校对记录无效");
  validateEdit({ ...editable(row), ...review.changes }, row);
}

function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(data) + "\n", { flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function loadProject({ source, config, directory, videos }) {
  const data = fs.readFileSync(source);
  const configData = fs.readFileSync(config);
  const fingerprint = createHash("sha256").update(data).update(configData).digest("hex");
  const { profiles, decisions: labels } = JSON.parse(configData);
  const rows = JSON.parse(data);
  const groups = new Map();
  const index = new Map();
  const media = new Map();
  for (const video of videos) {
    const name = path.parse(video.name).name;
    media.set(name, media.has(name) ? null : video);
  }
  check(Array.isArray(rows) && rows.length, "标注应为非空数组");
  for (const row of rows) {
    const { recording_id: id, candidate_id: key, start_sec: start } = row;
    check(typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id) &&
      string(key, 300) && key.startsWith(id + "__") && !index.has(key) &&
      Number.isFinite(start) && start >= 0 && row.window_id, "无效或重复的标注 ID / 时间 " + key);
    check(profiles.every(p => row.profile_judgments?.[p.id]) &&
      Object.keys(row.profile_judgments).length === profiles.length, "画像不匹配 " + key);
    validateEdit(editable(row), row);
    if (!groups.has(id)) {
      const video = media.get(id);
      groups.set(id, { id, video, issue: video ? "" : media.has(id) ? "重名视频" : "缺少视频",
        rows: [], file: path.join(directory, id + ".json"),
        state: { fingerprint, id, revision: 0, owner: "", reviews: {} } });
    }
    groups.get(id).rows.push(row);
    index.set(key, row);
  }

  for (const group of groups.values()) {
    group.rows.sort((a, b) => a.start_sec - b.start_sec);
    if (!fs.existsSync(group.file)) continue;
    const state = JSON.parse(fs.readFileSync(group.file));
    check(state.fingerprint === fingerprint && state.id === group.id &&
      Number.isSafeInteger(state.revision) && state.revision >= 0 && string(state.owner, 60),
      "校对进度与数据集不匹配 " + group.file);
    for (const [key, review] of Object.entries(state.reviews)) {
      const row = index.get(key);
      check(row?.recording_id === group.id, "未知校对记录 " + key);
      validateReview(review, row);
    }
    group.state = state;
  }

  function get(id) {
    const group = groups.get(id);
    check(group, "找不到录制", 404);
    return group;
  }

  function summary({ id, video, issue, state, rows }) {
    const counts = { keep: 0, discard: 0, flag: 0, pending: rows.length };
    for (const review of Object.values(state.reviews)) {
      counts[review.status]++;
      counts.pending--;
    }
    return { id, src: video?.src, issue, total: rows.length, ...counts,
      owner: state.owner, revision: state.revision };
  }

  function exportRecording(group) {
    const counts = summary(group);
    const file = path.join(directory, "clean", group.id + ".json");
    if (counts.pending || counts.flag) {
      // A legacy client may reopen a previously completed recording.
      fs.rmSync(file, { force: true });
      return false;
    }
    writeJSON(file, exportRows("clean", group.rows));
    return true;
  }

  // Synchronous compare-and-replace is serialized by this single Node process.
  function update(id, payload) {
    const group = get(id);
    const { state } = group;
    const { action, revision, reviewer, key, status, note } = payload;
    check(group.video, group.issue);
    check(string(reviewer, 60) && reviewer.trim() === reviewer && reviewer, "请填写校对人");
    check(revision === state.revision, "进度已更新，请重新加载这条录制", 409);
    check(!state.owner || state.owner === reviewer, "该视频已由其他人认领", 409);
    const next = { ...state, revision: revision + 1 };
    if (action === "claim") {
      next.owner = reviewer;
    } else {
      check(state.owner === reviewer, "请先认领视频", 409);
      if (action === "release") {
        next.owner = "";
      } else if (action === "resetAll") {
        next.reviews = {};
        next.justReset = true;
      } else if (action === "finish") {
        next.reviews = { ...state.reviews };
        const at = new Date().toISOString();
        for (const row of group.rows) {
          const old = state.reviews[row.candidate_id];
          if (old?.status === "discard" || old?.status === "keep") continue;
          next.reviews[row.candidate_id] = {
            note: old?.note ?? "", changes: old?.changes ?? {},
            by: reviewer, at, status: "keep", automatic: true
          };
        }
      } else {
        const row = index.get(key);
        check(action === "save" && row?.recording_id === id, "候选与视频不匹配");
        const edit = { ...payload.edit };
        // Clients opened before the timeline update do not send this field.
        if (!Object.hasOwn(edit, "reminder_range")) {
          edit.reminder_range = state.reviews[key]?.changes.reminder_range ?? row.reminder_range;
        } else if (edit.reminder_range === null) {
          edit.reminder_range = row.reminder_range;
        }
        validateEdit(edit, row, group.duration);
        const changes = Object.fromEntries(fields.filter(k =>
          JSON.stringify(edit[k]) !== JSON.stringify(row[k])).map(k => [k, edit[k]]));
        const review = { status, note, changes, by: reviewer, at: new Date().toISOString() };
        if (payload.automatic === true) review.automatic = true;
        validateReview(review, row);
        next.reviews = { ...state.reviews, [key]: review };
      }
    }
    if (action === "save" || action === "finish") delete next.justReset;
    writeJSON(group.file, next);
    group.state = next;
    const result = { summary: summary(group), review: next.reviews[key] };
    if (action === "finish" || action === "resetAll") result.reviews = next.reviews;
    if (["save", "finish", "resetAll"].includes(action)) {
      try {
        result.exported = exportRecording(group);
      } catch (err) {
        // Progress is already durable. Return its new revision so the user can retry.
        console.error(err);
        result.exportError = action === "resetAll"
          ? "标注已恢复，但旧清洗版移除失败，请检查目录权限后重试全部恢复"
          : "进度已保存，清洗版写入失败，请检查目录权限后重试完成审阅";
      }
    }
    return result;
  }

  function exportRows(mode, selected = rows) {
    check(["clean", "full"].includes(mode), "未知导出类型");
    const result = [];
    for (const row of selected) {
      const review = groups.get(row.recording_id).state.reviews[row.candidate_id];
      if (mode === "clean" && review?.status !== "keep") continue;
      if (!review) {
        result.push(row);
        continue;
      }
      const { changes, ...metadata } = review;
      const merged = { ...row, ...changes, human_verified: review.status === "keep" };
      if (mode === "full") merged.review = metadata;
      result.push(merged);
    }
    return result;
  }

  return {
    get, update, exportRows,
    rebuildExports() {
      for (const group of groups.values()) {
        if (group.state.revision) exportRecording(group);
      }
    },
    catalog: () => ({ fingerprint, profiles, decisions: labels,
      recordings: Array.from(groups.values(), summary),
      unmatched: videos.filter(v => !groups.has(path.parse(v.name).name)).map(v => v.relativePath) })
  };
}

function projectPaths() {
  const source = process.env.LABELS_FILE || path.resolve(__dirname, "../../labeled_occurrences_full.json");
  const config = process.env.CONFIG_FILE || path.join(path.dirname(source), "run_config.json");
  const directory = process.env.REVIEW_DIR || path.resolve(__dirname, "../Reviews");
  return { source, config, directory };
}

module.exports = { loadProject, projectPaths };
