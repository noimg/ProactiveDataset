const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { loadProject, projectPaths } = require("./review");

test("use bundled labels and config by default and respect custom paths", () => {
  const root = path.resolve(__dirname, "..");
  const paths = projectPaths({});
  assert.deepEqual(paths, {
    source: path.join(root, "labeled_occurrences_full.json"),
    config: path.join(root, "run_config.json"),
    directory: path.join(root, "Reviews")
  });
  assert.ok(fs.existsSync(paths.source) && fs.existsSync(paths.config));

  const source = path.join(os.tmpdir(), "labels.json");
  const config = path.join(os.tmpdir(), "profiles.json");
  assert.equal(projectPaths({ LABELS_FILE: source }).config, path.join(os.tmpdir(), "run_config.json"));
  assert.deepEqual(projectPaths({ LABELS_FILE: source, CONFIG_FILE: config, REVIEW_DIR: "custom" }),
    { source, config, directory: "custom" });
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "signal-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const opts = {
    directory: path.join(root, "progress"),
    source: path.join(root, "labels.json"),
    config: path.join(root, "run_config.json"),
    videos: [{ name: "a.MP4", src: "/Videos/a.MP4" }]
  };
  const edit = { text: "原始", frames: [7, 7], grounding: "supported", goal_id: null,
    profile_judgments: { alex: { decision: "W", reason: "later" } } };
  const rows = ["a", "b"].map(id => ({ ...edit, recording_id: id, candidate_id: id + "__c0",
    window_id: id + "__w0", start_sec: 20, event_id: "shared", human_verified: false }));
  fs.writeFileSync(opts.source, JSON.stringify(rows));
  fs.writeFileSync(opts.config, JSON.stringify({ profiles: [{ id: "alex" }] }));
  const project = loadProject(opts);
  const claim = { reviewer: "一", revision: 0, action: "claim" };
  const save = { ...claim, revision: 1, action: "save", key: "a__c0", status: "keep", note: "备注",
    edit: { ...edit, text: "修改", profile_judgments: { alex: { decision: "U", reason: "不确定" } } } };
  return { root, project, opts, rows, claim, save };
}

test("match recordings, protect ownership and reject stale saves", t => {
  const { project, claim, save } = fixture(t);
  assert.equal(project.catalog().recordings[1].issue, "缺少视频");
  assert.throws(() => project.update("b", claim));
  project.update("a", claim);
  assert.throws(() => project.update("a", { ...claim, reviewer: "二" }), { status: 409 });
  assert.throws(() => project.update("a", { ...save, reviewer: "二" }), { status: 409 });
  assert.throws(() => project.update("a", { ...save, key: "b__c0" }));
  assert.throws(() => project.update("a", { ...save, edit: { ...save.edit, event_id: "x" } }));
  assert.throws(() => project.update("a", { ...save, edit: { ...save.edit, frames: [8] } }));
  project.update("a", save);
  assert.throws(() => project.update("a", save), { status: 409 });
  project.update("a", { ...claim, action: "release", revision: 2 });
  project.update("a", { ...claim, reviewer: "二", revision: 3 });
  assert.equal(project.catalog().recordings[0].owner, "二");
});

test("resume, export and undo preserve the original labels", t => {
  const { project, opts, rows, claim, save } = fixture(t);
  assert.deepEqual(project.exportRows("full"), rows);
  project.update("a", claim);
  project.update("a", save);
  const resumed = loadProject(opts);
  assert.deepEqual(resumed.exportRows("clean"), [{ ...rows[0], ...save.edit, human_verified: true }]);
  const full = resumed.exportRows("full");
  assert.equal(full[0].review.note, "备注");
  assert.equal(full[0].review.by, claim.reviewer);
  assert.deepEqual(full[1], rows[1]);
  for (const [i, status] of ["flag", "discard", "pending"].entries()) {
    const result = resumed.update("a", { ...save, status, revision: i + 2 });
    assert.equal(result.summary[status], 1);
    assert.deepEqual(resumed.exportRows("clean"), []);
    assert.equal(resumed.exportRows("full")[0].human_verified, false);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(opts.source)), rows);
  fs.appendFileSync(opts.config, "\n");
  assert.throws(() => loadProject(opts), /不匹配/);
});

test("back up only review progress, restore and reject a stale backup", t => {
  const { root, project, opts, claim, save } = fixture(t);
  const remote = path.join(root, "remote.git");
  const destination = path.join(root, "restored");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  const sync = (...args) => execFileSync(process.execPath, [path.join(__dirname, "progress.js"), ...args], {
    env: { ...process.env, MODELSCOPE_GIT_URL: remote, REVIEW_DIR: opts.directory,
      LABELS_FILE: opts.source, CONFIG_FILE: opts.config }, stdio: "pipe"
  });
  project.update("a", claim);
  const earlier = fs.readFileSync(project.get("a").file);
  project.update("a", save);
  sync("push");
  sync("push");
  sync("restore", destination);
  assert.deepEqual(loadProject({ ...opts, directory: destination }).exportRows("full"), project.exportRows("full"));
  assert.throws(() => sync("restore", destination));
  fs.writeFileSync(project.get("a").file, earlier);
  assert.throws(() => sync("push"), /远端进度较新/);
  assert.equal(execFileSync("git", ["--git-dir", remote, "ls-tree", "--name-only", "HEAD"], { encoding: "utf8" }).trim(),
    "signal-progress.snapshot");
});

test("manual reminder timing survives reload and export without changing frame IDs or window start", t => {
  const { project, opts, claim, save } = fixture(t);
  project.update("a", claim);
  const timed = (start_sec, end_sec) => ({ ...save, edit: { ...save.edit, reminder_range: { start_sec, end_sec } } });
  project.get("a").duration = 38;
  for (const [start, end] of [[19, 25], [32, 32], [33, 32], [24, 39], [25, 45]]) {
    assert.throws(() => project.update("a", timed(start, end)), /提醒区间/);
  }
  const payload = timed(22.2, 27.5);
  project.update("a", payload);
  const resumed = loadProject(opts);
  const [clean] = resumed.exportRows("clean");
  assert.deepEqual(clean.reminder_range, payload.edit.reminder_range);
  assert.equal(clean.start_sec, 20);
  assert.deepEqual(clean.frames, [7, 7]);
  resumed.update("a", { ...save, revision: 2, edit: { ...save.edit, reminder_range: null } });
  assert.equal(resumed.exportRows("full")[0].reminder_range, undefined);
});

test("finish defaults skipped items to saved and exports only this video's remaining rows", t => {
  const { opts, rows, claim, save } = fixture(t);
  const extra = ["a__c1", "a__c2"].map(candidate_id => ({ ...rows[0], candidate_id }));
  fs.writeFileSync(opts.source, JSON.stringify([...rows, ...extra]));
  const project = loadProject(opts);
  const file = path.join(opts.directory, "clean", "a.json");
  const read = () => JSON.parse(fs.readFileSync(file));
  project.update("a", claim);
  const first = project.update("a", { ...save, automatic: true });
  assert.equal(first.exported, false);
  assert.equal(fs.existsSync(file), false);
  project.update("a", { ...save, revision: 2, key: "a__c1", status: "discard" });
  const finish = { ...claim, action: "finish", revision: 3 };
  assert.throws(() => project.update("a", { ...finish, reviewer: "二" }), { status: 409 });
  const result = project.update("a", finish);
  assert.equal(result.exported, true);
  assert.equal(result.reviews.a__c2.automatic, true);
  assert.equal(result.summary.keep, 2);
  assert.equal(result.summary.discard, 1);
  assert.deepEqual(read().map(row => row.candidate_id), ["a__c0", "a__c2"]);
  assert.equal(read()[0].text, save.edit.text);
  assert.equal(read()[1].text, rows[0].text);
  assert.throws(() => project.update("a", finish), { status: 409 });
  project.update("a", { ...save, revision: 4, key: "a__c1" });
  assert.equal(read().length, 3);
  fs.unlinkSync(file);
  loadProject(opts).rebuildExports();
  assert.equal(read().length, 3);
});

test("deleting the final outstanding item writes even an empty clean file", t => {
  const { project, opts, claim, save } = fixture(t);
  project.update("a", claim);
  const result = project.update("a", { ...save, status: "discard" });
  assert.equal(result.exported, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(opts.directory, "clean/a.json"))), []);
});

test("resetAll clears only the claimed recording and rejects stale writes", t => {
  const { opts, rows, claim, save } = fixture(t);
  const extra = { ...rows[0], candidate_id: "a__c1" };
  fs.writeFileSync(opts.source, JSON.stringify([...rows, extra]));
  opts.videos.push({ name: "b.mp4", src: "/Videos/b.mp4" });
  const project = loadProject(opts);
  const reset = { ...claim, action: "resetAll", revision: 3 };
  assert.throws(() => project.update("a", { ...reset, revision: 0 }), { status: 409 });
  project.update("a", claim);
  project.update("b", claim);
  project.update("b", { ...save, key: "b__c0" });
  const other = project.get("b").state;
  project.update("a", { ...save, edit: { ...save.edit, reminder_range: { start_sec: 22, end_sec: 28 } } });
  project.update("a", { ...save, key: "a__c1", status: "discard", revision: 2 });
  const file = path.join(opts.directory, "clean", "a.json");
  assert.equal(fs.existsSync(file), true);
  assert.throws(() => project.update("a", { ...reset, reviewer: "二" }), { status: 409 });
  assert.throws(() => project.update("a", { ...reset, revision: 2 }), { status: 409 });
  const result = project.update("a", reset);
  assert.equal(result.summary.pending, 2);
  assert.equal(result.summary.keep + result.summary.discard, 0);
  assert.equal(result.summary.owner, claim.reviewer);
  assert.deepEqual(result.reviews, {});
  assert.equal(fs.existsSync(file), false);
  assert.throws(() => project.update("a", { ...save, revision: 3 }), { status: 409 });
  const resumed = loadProject(opts);
  assert.deepEqual(resumed.get("b").state, other);
  assert.equal(fs.existsSync(path.join(opts.directory, "clean", "b.json")), true);
  assert.deepEqual(resumed.exportRows("full").filter(x => x.recording_id === "a"), [rows[0], extra]);
  assert.equal(resumed.get("a").state.justReset, true);
  resumed.update("a", { ...save, revision: 4 });
  assert.equal(resumed.get("a").state.justReset, undefined);
});
