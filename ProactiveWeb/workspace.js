"use strict";
const $ = id => document.getElementById(id);
const video = document.querySelector("video");
const states = { all: "全部", pending: "待审阅", keep: "已保存", discard: "已删除" };
const codes = { N: "现在提醒", W: "稍后提醒", R: "拒绝", U: "不确定" };
let catalog, recording, row, dirty = false, busy = false, compat = false;
let noticeTimer;
const reviewer = () => $("reviewer").value.trim();
const current = () => catalog.recordings.find(v => v.id === recording?.id);
const reviewOf = item => recording.reviews[item.candidate_id];
const statusOf = item => {
  const status = reviewOf(item)?.status;
  return status === "keep" || status === "discard" ? status : "pending";
};
const format = t => new Date(t * 1000).toISOString().slice(11, 19);
const route = id => "/api/review/recording?id=" + encodeURIComponent(id);


function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notify(message, timeout = 5500, undo) {
  $("alert").textContent = message;
  if (undo) {
    const button = element("button", "撤销删除");
    button.onclick = undo;
    $("alert").append(button);
  }
  $("alert").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => $("alert").hidden = true, timeout);
}

async function api(url, payload) {
  const response = await fetch(url, payload && {
    method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "请求失败");
  return data;
}

function renderLibrary() {
  if (!catalog) return;
  const list = catalog.recordings;
  const ready = list.filter(v => v.src);
  const count = (videos, fn) => videos.reduce((total, v) => total + fn(v), 0);
  const done = count(ready, v => v.keep + v.discard);
  const total = count(ready, v => v.total);
  $("bar").max = total || 1;
  $("bar").value = done;
  $("progress").textContent = done.toLocaleString() + " / " + total.toLocaleString();
  $("total").textContent = list.length;
  const missing = list.filter(v => !v.src);
  $("missing").textContent = missing.length + " 个异常录制 · " + count(missing, v => v.total) + " 条候选";
  const q = $("search").value.trim().toLowerCase();
  const scope = $("scope").value;
  const results = list.filter(v => (v.id + " " + v.owner).toLowerCase().includes(q) && ({
    all: true, ready: v.src, free: v.src && !v.owner, mine: v.owner && v.owner === reviewer(), missing: !v.src
  })[scope]);
  $("recordings").replaceChildren(...results.map(v => {
    const item = element("button", "", v.id === recording?.id ? "selected" : "");
    const info = element("div", "", "line");
    info.append(element("span", v.issue || v.owner || "未认领"), element("span", (v.keep + v.discard) + " / " + v.total));
    const progress = element("progress", "");
    progress.max = v.total;
    progress.value = v.keep + v.discard;
    item.append(element("strong", v.id), info, progress);
    item.onclick = () => openRecording(v.id);
    return item;
  }));
  if (!results.length) $("recordings").append(element("p", "没有匹配的录制", "empty"));
}

function renderAccess() {
  $("reviewer").disabled = busy || dirty;
  if (!recording) return;
  const v = current();
  const mine = v.owner && v.owner === reviewer();
  const stale = v.revision !== recording.revision;
  const disabled = busy || !mine || !v.src || stale;
  $("claim").textContent = v.issue || (mine ? "释放视频" : v.owner ? v.owner + " 已认领" : "认领视频");
  $("claim").disabled = busy || !v.src || stale || Boolean(v.owner && !mine);
  $("hint").textContent = v.issue || (stale ? "进度有更新，请先复制未保存内容，再点刷新。" :
    mine ? "" : v.owner ? v.owner + " 正在校对，当前为只读。" : "填写右上角的校对人并认领视频后即可修改。");
  $("form").disabled = disabled;
  $("timeline").classList.toggle("readonly", disabled);
  $("judgments").disabled = disabled;
  const complete = v.keep + v.discard === v.total;
  $("reset").title = "还原当前条目的原始字段和时间区间，取消删除并立即保存，保留备注";
  $("finish").hidden = !mine || (complete && !v.exportError);
  for (const id of ["keep", "discard", "finish", "reset", "resetAll"]) $(id).disabled = disabled;
  $("saved").textContent = busy ? "处理中…" : dirty ? "切换时自动保存" :
    v.exportError ? "清洗版更新失败，可重试" : complete ? "审阅完成 · 清洗版已生成" :
    recording.justReset ? "全部待审阅" : reviewOf(row) ? reviewOf(row).by + " · " + new Date(reviewOf(row).at).toLocaleString() : mine ? "切换时自动保存" : "待审阅";
}

function candidates() {
  const filter = $("filter").value;
  return recording.rows.filter(item => filter === "all" || statusOf(item) === filter);
}

function renderQueue() {
  if (!recording) return;
  const scope = $("filter").value || "all";
  $("filter").replaceChildren(...Object.entries(states).map(([key, label]) =>
    new Option(label + " · " + (key === "all" ? recording.rows.length : current()[key] + (key === "pending" ? current().flag : 0)), key)));
  $("filter").value = scope;
  $("position").textContent = (recording.rows.indexOf(row) + 1) + " / " + recording.rows.length;
  $("candidates").replaceChildren(...candidates().map(item => {
    const status = statusOf(item);
    const button = element("button", "", item === row ? "selected" : "");
    const text = reviewOf(item)?.changes.text ?? item.text;
    button.title = text;
    button.append(element("time", rangeText(item).replace(" – ", "\n")), element("span", text, "excerpt"),
      element("span", states[status], "tag " + status));
    button.onclick = () => switchCandidate(item);
    return button;
  }));
  if (!$("candidates").childElementCount) $("candidates").append(element("p", "没有此状态的候选", "empty"));
  document.querySelector("#candidates .selected")?.scrollIntoView({ block: "nearest" });
}

function fillForm(value) {
  manualRange = value.reminder_range || null;
  $("text").value = value.text;
  $("grounding").value = value.grounding;
  $("goal").value = value.goal_id || "";
  $("frames").value = value.frames.join(", ");
  $("profiles").replaceChildren(...catalog.profiles.map(p => {
    const j = value.profile_judgments[p.id];
    const box = element("div", "", "profile");
    const line = element("div", "", "line");
    const choices = element("div", "", "choices");
    for (const [code, label] of Object.entries(codes)) {
      const button = element("button", code);
      button.title = label;
      button.dataset.code = code;
      button.setAttribute("aria-pressed", code === j.decision);
      button.onclick = () => {
        for (const node of choices.children) node.setAttribute("aria-pressed", node === button);
        markDirty();
      };
      choices.append(button);
    }
    const name = element("strong", p.name);
    name.title = p.description;
    line.append(name, choices);
    const reason = document.createElement("input");
    reason.value = j.reason;
    reason.maxLength = 2000;
    reason.setAttribute("aria-label", p.name + " 的判断理由");
    box.append(line, reason);
    return box;
  }));
}

function readEdit() {
  const frames = $("frames").value.trim();
  if (!/^[0-7](?:[\s,，]+[0-7]){0,7}$/.test(frames)) throw new Error("帧索引应为 1–8 个 0 到 7 的整数");
  const judgments = {};
  catalog.profiles.forEach(({ id }, i) => {
    const box = $("profiles").children[i];
    judgments[id] = { decision: box.querySelector('[aria-pressed=true]').dataset.code, reason: box.querySelector("input").value };
  });
  const typed = enteredRange();
  const shown = interval(row);
  const explicit = manualRange || typed.start_sec !== shown.start_sec || typed.end_sec !== shown.end_sec;
  return { reminder_range: explicit ? typed : null, text: $("text").value, goal_id: $("goal").value.trim() || null,
    frames: frames.split(/[\s,，]+/).map(Number), grounding: $("grounding").value, profile_judgments: judgments };
}

function markDirty() {
  dirty = true;
  renderAccess();
}

// Model frame indices are evidence, not exact timestamps. Only explicit edits
// or confirmation produce a reminder_range in the exported recording.
let manualRange = null;
const roundSec = seconds => Math.round(seconds * 1000) / 1000;
function windowEnd(item) {
  const end = Math.floor((recording.duration ?? Infinity) * 1000) / 1000;
  return Math.min(item.start_sec + 20, end);
}
function interval(item) {
  const saved = reviewOf(item)?.changes || {};
  const manual = item === row ? manualRange : saved.reminder_range || item.reminder_range;
  if (manual) return manual;
  let frames = saved.frames || item.frames;
  if (item === row && /^[0-7](?:[\s,，]+[0-7]){0,7}$/.test($("frames").value.trim())) {
    frames = $("frames").value.trim().split(/[\s,，]+/).map(Number);
  }
  const step = (windowEnd(item) - item.start_sec) / 8;
  return { start_sec: roundSec(item.start_sec + Math.min(...frames) * step),
    end_sec: roundSec(item.start_sec + (Math.max(...frames) + 1) * step) };
}

const clockText = sec => format(sec) + (sec % 1 ? String(roundSec(sec % 1)).slice(1) : "");
function rangeText(item) {
  const range = interval(item);
  return clockText(range.start_sec) + " – " + clockText(range.end_sec);
}
const offset = () => compat ? row.start_sec : 0;
const percentage = sec => (sec - row.start_sec) / (windowEnd(row) - row.start_sec) * 100 + "%";
function showTime(sec) {
  $("time").textContent = format(sec);
  $("playhead").hidden = sec < row.start_sec || sec > windowEnd(row);
  $("playhead").style.left = percentage(sec);
}
function seek(sec) {
  if (!current().src) return;
  if (video.readyState) video.currentTime = sec - offset();
  showTime(sec);
}

function positionSegment(segment, item) {
  const range = interval(item);
  segment.style.left = percentage(range.start_sec);
  segment.style.right = 100 - parseFloat(percentage(range.end_sec)) + "%";
  const text = item === row ? $("text").value : reviewOf(item)?.changes.text ?? item.text;
  segment.title = rangeText(item) + " · " + text;
}

function updateRangeInputs() {
  const range = interval(row);
  $("rangeStart").value = range.start_sec;
  $("rangeEnd").value = range.end_sec;
  $("rangeSource").textContent = manualRange ? "手动" : "按帧估算";
  $("acceptRange").textContent = manualRange ? "恢复估算" : "确认区间";
  const selected = document.querySelector("#candidates .selected time");
  if (selected) selected.textContent = rangeText(row).replace(" – ", "\n");
  positionSegment(document.querySelector(".segment.active"), row);
}

function renderTimeline() {
  const span = windowEnd(row) - row.start_sec;
  $("ruler").replaceChildren(...[0, 1, 2, 3, 4].map(i => {
    const sec = row.start_sec + span * i / 4;
    return element("span", span === 20 ? format(sec) : "+" + (sec - row.start_sec).toFixed(2));
  }));
  const group = recording.rows.filter(item => item.window_id === row.window_id);
  $("tracks").replaceChildren(...group.map(item => {
    const track = element("div", "", "track");
    const segment = element("div", "", "segment" + (item === row ? " active" : ""));
    const text = reviewOf(item)?.changes.text ?? item.text;
    const button = element("button", (recording.rows.indexOf(item) + 1) + " · " + text);
    button.onclick = () => switchCandidate(item);
    segment.append(button);
    if (item === row) {
      for (const side of ["start", "end"]) {
        const handle = element("span", "", "edge " + side);
        handle.dataset.side = side;
        segment.append(handle);
      }
    }
    positionSegment(segment, item);
    track.append(segment);
    return track;
  }));
  for (const field of [$("rangeStart"), $("rangeEnd")]) {
    field.min = row.start_sec;
    field.max = windowEnd(row);
  }
  updateRangeInputs();
}

function setRange(range) {
  manualRange = range;
  updateRangeInputs();
  markDirty();
}

$("timeline").onpointerdown = event => {
  if (!row || !current().src || event.button !== 0 || event.target.closest("button")) return;
  const side = event.target.dataset.side;
  if (side && $("form").disabled) return;
  event.preventDefault();
  video.pause();
  const axis = $("timeline");
  const rect = axis.getBoundingClientRect();
  const original = interval(row);
  const finish = windowEnd(row);
  const target = row;
  const move = pointer => {
    if (target !== row || (side && $("form").disabled)) return;
    const raw = row.start_sec + (pointer.clientX - rect.left) / rect.width * (finish - row.start_sec);
    let sec = Math.max(row.start_sec, Math.min(finish, Math.round(raw * 10) / 10));
    if (side === "start") {
      sec = Math.max(row.start_sec, Math.min(sec, roundSec(original.end_sec - 0.1)));
      setRange({ ...original, start_sec: sec });
    } else if (side === "end") {
      sec = Math.min(finish, Math.max(sec, roundSec(original.start_sec + 0.1)));
      setRange({ ...original, end_sec: sec });
    }
    seek(sec);
  };
  axis.setPointerCapture(event.pointerId);
  axis.onpointermove = move;
  axis.onlostpointercapture = () => { axis.onpointermove = null; };
  if (!side) move(event);
};

$("acceptRange").onclick = () => setRange(manualRange ? null : interval(row));
$("frames").oninput = () => { if (!manualRange) updateRangeInputs(); };
function enteredRange() {
  const start_sec = $("rangeStart").valueAsNumber;
  const end_sec = $("rangeEnd").valueAsNumber;
  if (!(start_sec >= row.start_sec && start_sec < end_sec && end_sec <= windowEnd(row))) {
    throw new Error("请在 " + row.start_sec + " 到 " + windowEnd(row) + " 秒之间填写有效区间");
  }
  return { start_sec, end_sec };
}
for (const field of [$("rangeStart"), $("rangeEnd")]) {
  field.onchange = () => {
    try {
      const range = enteredRange();
      setRange(range);
      video.pause();
      seek(field.valueAsNumber);
    } catch (error) { notify(error.message); }
  };
}

let clipRequest, clipUrl;
async function loadClip(url) {
  const controller = new AbortController();
  clipRequest = controller;
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error("兼容播放失败");
    const blob = await response.blob();
    if (controller.signal.aborted) return;
    clipUrl = URL.createObjectURL(blob);
    video.src = clipUrl;
  } catch (error) {
    if (!controller.signal.aborted) $("mediaState").textContent = "片段生成失败，请稍后重试或检查 FFmpeg";
  }
}

function media() {
  clipRequest?.abort();
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  clipUrl = null;
  video.pause();
  const src = current().src;
  $("compat").disabled = $("replay").disabled = !src;
  $("compat").textContent = compat ? "切回原片" : "兼容播放";
  showTime(interval(row).start_sec);
  if (!src) {
    video.removeAttribute("src");
    video.load();
    $("mediaState").textContent = current().issue;
    return;
  }
  const url = compat ? "/api/review/clip?" + new URLSearchParams({ id: recording.id, key: row.candidate_id }) : src;
  if (video.getAttribute("src") !== url || video.error) {
    $("mediaState").textContent = compat ? "正在生成兼容片段…" : "加载视频…";
    if (compat) {
      video.removeAttribute("src");
      video.load();
      $("replay").disabled = true;
      loadClip(url);
    } else video.src = url;
  } else if (video.readyState) {
    seek(interval(row).start_sec);
  }
}

video.onloadedmetadata = () => {
  if (!video.videoWidth && !compat) {
    compat = true;
    media();
    return;
  }
  if (!compat && !recording.duration && Number.isFinite(video.duration)) {
    recording.duration = video.duration;
    renderTimeline();
    renderQueue();
  }
  seek(interval(row).start_sec);
  $("mediaState").textContent = "";
  $("replay").disabled = false;
};
video.onerror = () => {
  if (!video.hasAttribute("src")) return;
  if (!compat) {
    compat = true;
    media();
  } else $("mediaState").textContent = "片段加载失败，请稍后重试或检查 FFmpeg";
};
video.ontimeupdate = () => {
  if (!row) return;
  const sec = video.currentTime + offset();
  showTime(sec);
  if (!$("loop").checked || video.paused || video.seeking) return;
  const range = interval(row);
  if (sec >= range.end_sec || sec < range.start_sec - 0.01) seek(range.start_sec);
};
$("replay").onclick = () => {
  seek(interval(row).start_sec);
  video.play().catch(error => notify(error.message));
};
video.onended = () => { if ($("loop").checked) $("replay").click(); };
$("compat").onclick = () => { compat = !compat; media(); };

function select(item) {
  const sameWindow = row && row.window_id === item.window_id && row.start_sec === item.start_sec;
  row = item;
  dirty = false;
  const review = reviewOf(row);
  $("badge").textContent = states[statusOf(row)];
  $("badge").className = "tag " + statusOf(row);
  $("note").value = review?.note || "";
  $("original").textContent = JSON.stringify(row, null, 2);
  fillForm({ ...row, ...review?.changes });
  document.querySelector(".inner").scrollTop = 0;
  renderQueue();
  renderAccess();
  renderTimeline();
  if (!sameWindow) media();
  else { video.pause(); seek(interval(row).start_sec); }
  localStorage.setItem("signal.recording", recording.id);
}

async function openRecording(id, reload = false) {
  if (busy) return;
  if (reload && dirty && current().revision !== recording.revision) {
    if (!confirm("进度有更新，重新加载会放弃本页未保存的内容。继续吗？")) return;
  } else if (!reload || dirty) {
    if (!await flushCurrent()) return;
  }
  busy = true;
  renderAccess();
  try {
    const data = await api(route(id));
    if (data.fingerprint !== catalog.fingerprint) throw new Error("数据集已更换，请刷新网页");
    recording = data;
    row = null;
    compat = false;
    $("title").textContent = id;
    $("filter").value = "all";
    Object.assign(current(), { owner: data.owner, revision: data.revision });
    current().flag = 0;
    for (const key of Object.keys(states).slice(1)) current()[key] = recording.rows.filter(item => statusOf(item) === key).length;
    renderLibrary();
    select(recording.rows.find(item => statusOf(item) === "pending") || recording.rows[0]);
  } catch (error) { notify(error.message); }
  finally { busy = false; renderAccess(); }
}

// A newly reset video initially shows the first item as a preview. Opening or
// leaving that video alone should not count as reviewing its first item.
function needsSave(movingToCandidate = false) {
  return recording && recording.owner && recording.owner === reviewer() &&
    (dirty || (statusOf(row) === "pending" && (!recording.justReset || movingToCandidate)));
}

function payloadFor(action, status, automatic = false) {
  const payload = { action, revision: recording.revision, reviewer: reviewer() };
  if (action === "save") Object.assign(payload, {
    status, automatic, key: row.candidate_id, edit: readEdit(), note: $("note").value
  });
  return payload;
}

async function flushCurrent(movingToCandidate = false) {
  if (busy) return false;
  if (!needsSave(movingToCandidate)) return true;
  const status = statusOf(row) === "discard" ? "discard" : "keep";
  return submit("save", status, true);
}

async function switchCandidate(item) {
  if (item === row) {
    video.pause();
    seek(interval(row).start_sec);
    return;
  }
  if (await flushCurrent(true)) select(item);
}

// A restore uses the same version-checked save as other edits. Build the payload
// directly so a failed request never replaces the user's draft.
function restorePayload(item, original) {
  const source = original ? item : { ...item, ...reviewOf(item).changes };
  const { text, grounding, goal_id, frames, profile_judgments, reminder_range = null } = source;
  return {
    action: "save", status: "keep", key: item.candidate_id,
    revision: recording.revision, reviewer: reviewer(),
    note: item === row ? $("note").value : reviewOf(item).note,
    edit: { text, grounding, goal_id, frames, profile_judgments, reminder_range }
  };
}

function deletionNotice(item, exported) {
  const deleted = reviewOf(item);
  const number = recording.rows.indexOf(item) + 1;
  notify("第 " + number + " 条已删除" + (exported ? " · 清洗版已更新" : ""), 8000, () => {
    if (busy) return;
    if (reviewOf(item) !== deleted || recording.owner !== reviewer()) {
      notify("当前录制或进度已变化，请在已删除列表中恢复。");
      return;
    }
    if (item === row && dirty) submit("save", "keep");
    else submit("undo", "keep", false, item);
  });
}

async function submit(action, status, automatic = false, item = row) {
  if (busy || !recording) return false;
  if (!reviewer()) {
    $("reviewer").focus();
    notify("请先填写校对人");
    return false;
  }
  if ((action === "release" || action === "finish") && !await flushCurrent()) return false;
  if (action === "finish" && !current().pending && !current().flag && !current().exportError) {
    select(row);
    return true;
  }
  busy = true;
  renderAccess();
  try {
    const restoring = action === "reset" || action === "undo";
    const payload = restoring ? restorePayload(item, action === "reset") : payloadFor(action, status, automatic);
    const result = await api(route(recording.id), payload);
    const { summary, review, reviews, exported, exportError } = result;
    Object.assign(current(), summary, { exportError });
    recording.revision = summary.revision;
    recording.owner = summary.owner;
    if (review) recording.reviews[item.candidate_id] = review;
    if (reviews) recording.reviews = reviews;
    if (action === "resetAll") recording.justReset = true;
    else if (review || action === "finish") recording.justReset = false;
    if (item === row) dirty = false;
    renderLibrary();
    if (action === "resetAll") {
      $("filter").value = "all";
      select(recording.rows[0]);
    } else if (item !== row) {
      // Undoing the previous deletion must not save or reset the next reminder.
      renderQueue();
    } else if (!automatic) {
      if (restoring && !["all", "keep"].includes($("filter").value)) $("filter").value = "all";
      let next;
      if (action === "save") {
        const scope = $("filter").value;
        const index = recording.rows.indexOf(row);
        const eligible = item => item !== row && statusOf(item) === (scope === "all" ? "pending" : scope);
        next = recording.rows.slice(index + 1).find(eligible) || recording.rows.find(eligible);
      }
      select(next || row);
    }
    if (exportError) notify(exportError);
    else if (action === "resetAll") notify("已恢复原标注，" + summary.total + " 条全部待审阅", 3000);
    else if (restoring) notify((action === "reset" ? "已恢复原标注并保存" : "已撤销删除") +
      (exported ? " · 清洗版已更新" : ""), 2500);
    else if (status === "discard" && !automatic) deletionNotice(item, exported);
    else if (exported) notify(summary.id + " 清洗版已生成 · " + summary.keep + " 条", 3500);
    else if (action === "save" && !automatic) notify(states[status], 1100);
    return !exportError;
  } catch (error) {
    notify(error.message);
    return false;
  } finally {
    busy = false;
    renderAccess();
  }
}

async function refresh(manual = false) {
  if (busy) return;
  if (manual && recording && current().revision === recording.revision && !await flushCurrent()) return;
  try {
    const data = await api("/api/review");
    if (busy) return;
    if (catalog && data.fingerprint !== catalog.fingerprint) throw new Error("数据集已更换，请重新加载页面");
    if (catalog && catalog.recordings.some((v, i) => v.revision > data.recordings[i]?.revision)) return;
    if (recording && current()?.exportError) {
      const match = data.recordings.find(v => v.id === recording.id);
      if (match?.revision === recording.revision) match.exportError = current().exportError;
    }
    catalog = data;
    renderLibrary();
    if (!recording) {
      $("descriptions").replaceChildren(...catalog.profiles.flatMap(p => [element("h3", p.name), element("p", p.description)]));
      const initial = catalog.recordings.find(v => v.src && v.id === localStorage.getItem("signal.recording")) ||
        catalog.recordings.find(v => v.src) || catalog.recordings[0];
      await openRecording(initial.id);
      document.querySelector("#recordings .selected")?.scrollIntoView({ block: "nearest" });
    } else if (manual || (!dirty && current().revision !== recording.revision)) {
      await openRecording(recording.id, true);
    } else renderAccess();
  } catch (error) { notify("更新失败，" + error.message); }
}

$("reviewer").value = localStorage.getItem("signal.reviewer") || "";
$("reviewer").oninput = () => {
  localStorage.setItem("signal.reviewer", reviewer());
  if (catalog) { renderLibrary(); renderAccess(); }
};
$("claim").onclick = () => submit(current().owner ? "release" : "claim");
$("reload").onclick = () => refresh(true);
$("search").oninput = $("scope").onchange = renderLibrary;
$("missing").onclick = () => { $("scope").value = "missing"; $("search").value = ""; renderLibrary(); };
$("judgments").oninput = $("form").oninput = markDirty;
$("resetAll").onclick = () => {
  const message = "全部恢复「" + recording.id + "」的 " + recording.rows.length + " 条标注？\n\n" +
    "所有修改、备注、删除记录和未保存的内容将被清除。全部标注回到待审阅，旧清洗版将移除。此操作无法撤销。";
  if (confirm(message)) submit("resetAll");
};
$("reset").onclick = () => {
  if (!dirty && statusOf(row) !== "discard" && !Object.keys(reviewOf(row)?.changes || {}).length) {
    notify("当前条目已是原标注。要撤销之前的删除，请在已删除列表中选中该条。");
    return;
  }
  submit("reset", "keep");
};
$("filter").onchange = renderQueue;
$("profileHelp").onclick = () => document.querySelector("dialog").showModal();
$("finish").onclick = () => {
  const count = current().pending + current().flag;
  if (!count || confirm("完成本视频审阅？剩余 " + count + " 条将默认保存，已删除的标注会继续排除。")) submit("finish");
};
for (const status of ["keep", "discard"]) $(status).onclick = () => submit("save", status);
window.onbeforeunload = event => {
  if (dirty && !busy) {
    try { readEdit(); }
    catch { event.preventDefault(); event.returnValue = ""; }
  }
};
window.addEventListener("pagehide", () => {
  if (!busy && needsSave()) {
    try { readEdit(); } catch { return; }
    const status = statusOf(row) === "discard" ? "discard" : "keep";
    api(route(recording.id), payloadFor("save", status, true)).catch(console.error);
  }
});
document.onkeydown = event => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    $("keep").click();
  }
};
for (const id of ["keep", "discard", "finish", "reset", "resetAll", "replay", "compat"]) $(id).disabled = true;
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 15000);
