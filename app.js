/*
 * app.js
 * 画面の表示とボタン操作を担当するファイル。
 * 組み直しの計算は scheduler.js の reschedule() に任せている。
 */

// デモ版（エントリーシートなどで見てもらう用）かどうか。公開用にビルドするときに true にする
const DEMO = true;
const STORAGE_KEY = DEMO ? "reschedule-app-demo-v1" : "reschedule-app-v1";
const HOUR_START = 6; // カレンダーに表示する最初の時刻
const HOUR_END = 24; // カレンダーに表示する最後の時刻
const HOUR_PX = 40; // 1時間あたりの高さ（px）
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/* ---------- データ（ブラウザの localStorage に保存） ---------- */

function defaultState() {
  return { fixed: [], tasks: [], settings: { dayStart: "08:00", dayEnd: "23:00" } };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...defaultState(), ...JSON.parse(raw) };
  } catch (e) {
    // 保存データが読めないときは空から始める
  }
  return defaultState();
}

function saveState() {
  saveLocal();
  queueCloudSave();
}

function saveLocal() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    // 保存できない環境でも、画面上では動くようにする
  }
}

/* ---------- クラウド保存（Claude の中で開いたときだけ使える） ----------
 * Claude のページでは claude.use("db") で、自分専用の保存場所が使える。
 * そこに予定をまとめて保存しておけば、スマホとPCで同じ予定が見られる。
 * 普通のブラウザで開いたときは window.claude がないので、ブラウザ保存だけになる。
 */
let cloudDoc = null; // 保存先のドキュメント
let lastCloudJson = ""; // 最後にクラウドと一致していた内容
let cloudWriting = false;
let cloudPending = false;
let cloudTimer = null;

function setSyncStatus(text) {
  const box = document.getElementById("sync-status");
  if (box) box.textContent = text;
}

async function setupCloud() {
  if (!window.claude || typeof window.claude.use !== "function") {
    setSyncStatus("この端末に保存しています");
    return;
  }
  setSyncStatus("クラウドに接続しています…");
  try {
    const [db, user] = await Promise.all([window.claude.use("db"), window.claude.use("user")]);
    const uid = user ? await user.id() : null;
    if (!db || !uid) {
      setSyncStatus("この端末に保存しています");
      return;
    }
    cloudDoc = db.doc(`data/users/${uid}/schedule`); // 自分だけが読み書きできる場所
    const timer = setTimeout(() => setSyncStatus("クラウドに接続できません（この端末には保存済み）"), 10000);
    let checkedEmpty = false;

    cloudDoc.onSnapshot(
      (snap) => {
        if (snap.metadata.fromCache) return;
        clearTimeout(timer);
        if (snap.exists) {
          const json = snap.data().json;
          // 自分が書いた内容ならそのまま。別の端末で変わっていたら読み込む
          if (typeof json === "string" && json !== lastCloudJson && json !== JSON.stringify(state)) {
            if (document.getElementById("resolve-dialog").open) return; // 選択中は上書きしない
            try {
              state = { ...defaultState(), ...JSON.parse(json) };
              lastCloudJson = json;
              saveLocal();
              syncSettingsForm();
              render();
            } catch (e) {
              // 壊れたデータは読み込まない
            }
          } else {
            lastCloudJson = json;
          }
        } else if (!checkedEmpty && (state.fixed.length > 0 || state.tasks.length > 0)) {
          queueCloudSave(); // クラウドが空なら、このブラウザの予定を上げる
        }
        checkedEmpty = true;
        setSyncStatus("クラウドに保存中・スマホとPCで共有");
      },
      () => {
        clearTimeout(timer);
        cloudDoc = null;
        setSyncStatus("クラウドに接続できません（この端末には保存済み）");
      }
    );
  } catch (e) {
    setSyncStatus("この端末に保存しています");
  }
}

// 連続した操作は0.5秒待ってから1回だけ保存する
function queueCloudSave() {
  if (!cloudDoc) return;
  clearTimeout(cloudTimer);
  cloudTimer = setTimeout(flushCloudSave, 500);
}

async function flushCloudSave() {
  if (!cloudDoc) return;
  if (cloudWriting) {
    cloudPending = true; // 書き込み中なら、終わってからもう一度
    return;
  }
  const json = JSON.stringify(state);
  if (json === lastCloudJson) return; // 変わっていなければ書かない
  cloudWriting = true;
  const before = lastCloudJson;
  lastCloudJson = json;
  setSyncStatus("保存しています…");
  try {
    await cloudDoc.set({ json, updatedAt: new Date().toISOString() });
    setSyncStatus("クラウドに保存済み・スマホとPCで共有");
  } catch (e) {
    lastCloudJson = before;
    setSyncStatus(e && e.code === "quota_exceeded"
      ? "保存容量がいっぱいです。古い予定を削除してください"
      : "クラウドに保存できません（この端末には保存済み）");
  }
  cloudWriting = false;
  if (cloudPending) {
    cloudPending = false;
    flushCloudSave();
  }
}

function syncSettingsForm() {
  const f = document.getElementById("settings-form");
  f.dayStart.value = state.settings.dayStart;
  f.dayEnd.value = state.settings.dayEnd;
}

// ページの中に出す確認画面（ポップアップが使えない環境でも動くように）
function askConfirm(text, okLabel = "OK") {
  return new Promise((resolve) => {
    const dlg = document.getElementById("confirm-dialog");
    document.getElementById("confirm-text").textContent = text;
    const ok = document.getElementById("confirm-ok");
    ok.textContent = okLabel;
    const cancel = document.getElementById("confirm-cancel");
    const done = (answer) => {
      ok.onclick = null;
      cancel.onclick = null;
      dlg.close();
      resolve(answer);
    };
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
    dlg.oncancel = (ev) => {
      ev.preventDefault();
      done(false);
    };
    dlg.showModal();
  });
}

let state = loadState();
let weekStart = mondayOf(new Date()); // 表示中の週の月曜日
let lastChanges = []; // 直前の組み直しで動いた予定
let movedIds = new Set(); // カレンダーで目立たせる予定のid
let selectedDay = startOfDay(new Date()); // スマホ表示で選んでいる日
let monthCursor = new Date(selectedDay.getFullYear(), selectedDay.getMonth(), 1); // スマホ表示の月

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* ---------- 組み直しを実行して画面を更新 ---------- */

function runReschedule(message, full = false) {
  const result = reschedule(state.fixed, state.tasks, state.settings, new Date(), { full });
  state.tasks = result.tasks;
  lastChanges = result.changes;
  movedIds = new Set(result.changes.filter((c) => c.to).map((c) => c.id));
  saveState();

  let text = message || "";
  if (message) {
    text += lastChanges.length > 0 ? `（${lastChanges.length}件の予定を動かしました）` : "（動かす必要のある予定はありませんでした）";
  }
  showMessage(text);
  render();
}

/* ---------- 表示用の小さな道具 ---------- */

function mondayOf(date) {
  const d = startOfDay(date);
  const diff = (d.getDay() + 6) % 7; // 月曜日を0とした日数
  return addDays(d, -diff);
}

function dayLabel(date) {
  return `${date.getMonth() + 1}/${date.getDate()}(${WEEKDAYS[date.getDay()]})`;
}

function hhmm(date) {
  return `${date.getHours()}:${pad2(date.getMinutes())}`;
}

function describeTime(str) {
  if (!str) return "未配置";
  const d = parseDateTime(str);
  return `${dayLabel(d)} ${hhmm(d)}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // textContent なので入力がHTMLとして実行されない
  return node;
}

/* ---------- 下に出る通知と「元に戻す」 ---------- */

let pendingUndo = null; // 変更する直前の状態（remember() で覚える）
let toastUndo = null; // 通知の「元に戻す」で戻す状態
let toastTimer = null;

// 予定を変える操作の直前に呼ぶ。次の通知に「元に戻す」ボタンが付く
function remember() {
  pendingUndo = JSON.stringify(state);
}

function showMessage(text) {
  const toast = document.getElementById("toast");
  const undo = document.getElementById("toast-undo");
  clearTimeout(toastTimer);
  if (!text) {
    toast.hidden = true;
    pendingUndo = null;
    return;
  }
  toastUndo = pendingUndo;
  pendingUndo = null;
  document.getElementById("toast-text").textContent = text;
  undo.hidden = !toastUndo;
  toast.hidden = false;
  toast.classList.remove("show");
  void toast.offsetWidth; // アニメーションをやり直すため
  toast.classList.add("show");
  toastTimer = setTimeout(() => (toast.hidden = true), toastUndo ? 8000 : 4000);
}

function undoLast() {
  if (!toastUndo) return;
  try {
    state = { ...defaultState(), ...JSON.parse(toastUndo) };
  } catch (e) {
    return;
  }
  toastUndo = null;
  lastChanges = [];
  movedIds = new Set();
  saveState();
  syncSettingsForm();
  render();
  showMessage("元に戻しました");
}

/* ---------- 描画 ---------- */

function render() {
  renderWeekLabel();
  renderCalendar();
  renderMonth();
  renderDayDetail();
  renderChanges();
  renderUnplaced();
  renderTaskList();
  renderFixedList();
}

function renderWeekLabel() {
  const end = addDays(weekStart, 6);
  document.getElementById("week-label").textContent =
    `${weekStart.getFullYear()}年 ${dayLabel(weekStart)} 〜 ${dayLabel(end)}`;
}

function renderCalendar() {
  const calendar = document.getElementById("calendar");
  calendar.innerHTML = "";
  const grid = el("div", "cal-grid");
  const todayKey = formatDate(new Date());
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(weekStart, i));
  const heightPx = (HOUR_END - HOUR_START) * HOUR_PX;

  // 1行目：曜日
  grid.appendChild(el("div", "cal-day-head"));
  days.forEach((d) => {
    grid.appendChild(el("div", "cal-day-head" + (formatDate(d) === todayKey ? " today" : ""), dayLabel(d)));
  });

  // 左端：時刻の目盛り
  const times = el("div", "cal-times");
  times.style.height = heightPx + "px";
  for (let h = HOUR_START + 1; h < HOUR_END; h++) {
    const label = el("div", "cal-time", `${h}:00`);
    label.style.top = (h - HOUR_START) * HOUR_PX + "px";
    times.appendChild(label);
  }
  grid.appendChild(times);

  // 各曜日の列
  days.forEach((d) => grid.appendChild(renderDayColumn(d, formatDate(d) === todayKey, heightPx)));
  calendar.appendChild(grid);
}

// カレンダー上の位置（表示開始時刻から何分後か）
function minutesFromTop(date) {
  return (date.getHours() - HOUR_START) * 60 + date.getMinutes();
}

function renderDayColumn(day, isToday, heightPx) {
  const col = el("div", "cal-col" + (isToday ? " today" : ""));
  col.style.height = heightPx + "px";
  const totalMin = (HOUR_END - HOUR_START) * 60;

  // 活動時間の外をうすいグレーにする
  addShade(col, 0, minutesFromTop(atTime(day, state.settings.dayStart)));
  addShade(col, minutesFromTop(atTime(day, state.settings.dayEnd)), totalMin);

  const key = formatDate(day);
  state.fixed
    .filter((e) => e.start.startsWith(key))
    .forEach((e) => appendBlock(col, e, e.urgent ? "event fixed urgent" : "event fixed"));
  state.tasks
    .filter((t) => t.start && t.start.startsWith(key))
    .forEach((t) => appendBlock(col, t, "event task" + (movedIds.has(t.id) ? " moved" : "")));

  // 今の時刻に赤い線
  if (isToday) {
    const m = minutesFromTop(new Date());
    if (m >= 0 && m <= totalMin) {
      const line = el("div", "now-line");
      line.style.top = (m / 60) * HOUR_PX + "px";
      col.appendChild(line);
    }
  }
  return col;
}

function addShade(col, fromMin, toMin) {
  const from = Math.max(0, fromMin);
  const to = Math.min((HOUR_END - HOUR_START) * 60, toMin);
  if (to <= from) return;
  const shade = el("div", "off-hours");
  shade.style.top = (from / 60) * HOUR_PX + "px";
  shade.style.height = ((to - from) / 60) * HOUR_PX + "px";
  col.appendChild(shade);
}

function appendBlock(col, item, className) {
  const s = parseDateTime(item.start);
  const e = parseDateTime(item.end);
  const top = Math.max(0, minutesFromTop(s));
  const bottom = Math.min((HOUR_END - HOUR_START) * 60, minutesFromTop(e));
  if (bottom <= top) return; // 表示範囲の外

  const block = el("div", className);
  block.style.top = (top / 60) * HOUR_PX + "px";
  block.style.height = Math.max(18, ((bottom - top) / 60) * HOUR_PX - 2) + "px";
  block.title = `${item.title}  ${hhmm(s)}〜${hhmm(e)}`;
  block.appendChild(el("div", "ev-title", item.title));
  block.appendChild(el("div", "", `${hhmm(s)}〜${hhmm(e)}`));
  col.appendChild(block);
}

function renderChanges() {
  const list = document.getElementById("changes");
  list.innerHTML = "";
  if (lastChanges.length === 0) {
    list.appendChild(el("li", "empty", "変更はありません"));
    return;
  }
  lastChanges.forEach((c) => {
    const li = el("li");
    const box = el("div");
    box.appendChild(el("div", "item-title", c.title));
    const sub = el("div", "item-sub");
    const after = c.note || (c.to ? describeTime(c.to) : "入りませんでした");
    sub.append(describeTime(c.from), " ", el("span", "arrow", "→"), " ", after);
    box.appendChild(sub);
    li.appendChild(box);
    list.appendChild(li);
  });
}

function renderUnplaced() {
  const list = document.getElementById("unplaced");
  list.innerHTML = "";
  const items = state.tasks.filter((t) => !t.start);
  if (items.length === 0) {
    list.appendChild(el("li", "empty", "すべて配置できています"));
    return;
  }
  items.forEach((t) => {
    const li = el("li");
    const box = el("div");
    box.appendChild(el("div", "item-title", t.title));
    box.appendChild(el("div", "item-sub", `締切 ${dayLabel(parseDateTime(t.deadline + "T00:00"))} までに ${formatMinutes(t.duration)} の空きがありません。「変更」から短くする・まとめる・削除を選べます`));
    li.appendChild(box);
    li.appendChild(taskActions(t));
    list.appendChild(li);
  });
}

// 動かせる予定の「変更」「削除」ボタン
function taskActions(t) {
  const actions = el("div", "actions");
  const edit = el("button", "", "変更");
  edit.addEventListener("click", () => openResolveDialog("edit", [t.id]));
  const del = el("button", "", "削除");
  del.addEventListener("click", () => {
    remember();
    state.tasks = state.tasks.filter((x) => x.id !== t.id);
    lastChanges = [{ id: t.id, title: t.title, from: t.start, to: null, note: "削除しました" }];
    movedIds = new Set();
    saveState();
    showMessage(`「${t.title}」を削除しました`);
    render();
  });
  actions.append(edit, del);
  return actions;
}

function renderTaskList() {
  const list = document.getElementById("task-list");
  list.innerHTML = "";
  if (state.tasks.length === 0) {
    list.appendChild(el("li", "empty", "まだありません"));
    return;
  }
  [...state.tasks].sort(compareTasks).forEach((t) => {
    const li = el("li");
    const box = el("div");
    box.appendChild(el("div", "item-title", t.title));
    box.appendChild(el("div", "item-sub",
      `${formatMinutes(t.duration)}・締切 ${dayLabel(parseDateTime(t.deadline + "T00:00"))}`));
    box.appendChild(el("div", "item-sub", `予定：${describeTime(t.start)}`));
    li.appendChild(box);
    li.appendChild(taskActions(t));
    list.appendChild(li);
  });
}

function renderFixedList() {
  const list = document.getElementById("fixed-list");
  list.innerHTML = "";
  const from = formatDate(weekStart);
  const to = formatDate(addDays(weekStart, 7));
  const items = state.fixed
    .filter((e) => e.start >= from && e.start < to)
    .sort((a, b) => a.start.localeCompare(b.start));
  if (items.length === 0) {
    list.appendChild(el("li", "empty", "この週にはありません"));
    return;
  }
  items.forEach((e) => {
    const li = el("li");
    const box = el("div");
    box.appendChild(el("div", "item-title", (e.urgent ? "【急】" : "") + e.title));
    box.appendChild(el("div", "item-sub", `${describeTime(e.start)}〜${hhmm(parseDateTime(e.end))}`));
    li.appendChild(box);
    li.appendChild(fixedDeleteButton(e));
    list.appendChild(li);
  });
}

// 固定の予定の「削除」ボタン
function fixedDeleteButton(e) {
  const del = el("button", "", "削除");
  del.addEventListener("click", () => {
    remember();
    state.fixed = state.fixed.filter((x) => x.id !== e.id);
    runReschedule(`「${e.title}」を削除しました`);
  });
  return del;
}

/* ---------- スマホ用：月のカレンダーと、選んだ日の詳細 ---------- */

function selectDay(date) {
  selectedDay = startOfDay(date);
  monthCursor = new Date(selectedDay.getFullYear(), selectedDay.getMonth(), 1);
}

// その日に入っている予定（固定＋動かせる）を時間順に
function itemsOfDay(day) {
  const key = formatDate(day);
  const fixed = state.fixed
    .filter((e) => e.start.startsWith(key))
    .map((e) => ({ kind: e.urgent ? "urgent" : "fixed", item: e }));
  const tasks = state.tasks
    .filter((t) => t.start && t.start.startsWith(key))
    .map((t) => ({ kind: "task", item: t }));
  return [...fixed, ...tasks].sort((a, b) => a.item.start.localeCompare(b.item.start));
}

function renderMonth() {
  const y = monthCursor.getFullYear();
  const m = monthCursor.getMonth();
  document.getElementById("month-label").textContent = `${y}年${m + 1}月`;

  const grid = document.getElementById("month-grid");
  grid.innerHTML = "";
  ["月", "火", "水", "木", "金", "土", "日"].forEach((w, i) => {
    grid.appendChild(el("div", "month-weekday" + (i === 5 ? " sat" : i === 6 ? " sun" : ""), w));
  });

  // 月曜始まりで、月の初日を含む週から最終日を含む週まで
  const first = mondayOf(monthCursor);
  const lastDay = new Date(y, m + 1, 0);
  const todayKey = formatDate(new Date());
  const selectedKey = formatDate(selectedDay);
  for (let d = first; d <= lastDay || d.getDay() !== 1; d = addDays(d, 1)) {
    const key = formatDate(d);
    let cls = "month-day";
    if (d.getMonth() !== m) cls += " other";
    if (key === todayKey) cls += " today";
    if (key === selectedKey) cls += " selected";
    const cell = el("button", cls);
    cell.type = "button";
    cell.setAttribute("aria-label", dayLabel(d));
    cell.appendChild(el("span", "num", String(d.getDate())));

    // 予定の種類ごとに点を付ける
    const kinds = new Set(itemsOfDay(d).map((x) => x.kind));
    const dots = el("span", "dots");
    ["fixed", "urgent", "task"].filter((k) => kinds.has(k)).forEach((k) => dots.appendChild(el("span", "dot " + k)));
    cell.appendChild(dots);

    const day = d;
    cell.addEventListener("click", () => {
      selectDay(day);
      render();
    });
    grid.appendChild(cell);
  }
}

function renderDayDetail() {
  document.getElementById("day-title").textContent = `${dayLabel(selectedDay)}の予定`;
  const list = document.getElementById("day-list");
  list.innerHTML = "";
  const items = itemsOfDay(selectedDay);
  if (items.length === 0) {
    list.appendChild(el("li", "empty", "予定はありません。右下の「＋」から追加できます"));
    return;
  }
  const TAG = { fixed: "固定", urgent: "急", task: "動かせる" };
  items.forEach(({ kind, item }) => {
    const li = el("li", kind === "task" && movedIds.has(item.id) ? "moved" : "");
    const s = parseDateTime(item.start);
    const e = parseDateTime(item.end);
    li.appendChild(el("div", "day-time", `${hhmm(s)}〜${hhmm(e)}`));
    const body = el("div", "day-body");
    const title = el("div", "item-title", item.title);
    title.appendChild(el("span", "tag " + kind, TAG[kind]));
    body.appendChild(title);
    if (kind === "task") {
      body.appendChild(el("div", "item-sub", `${formatMinutes(item.duration)}・締切 ${dayLabel(parseDateTime(item.deadline + "T00:00"))}`));
    }
    li.appendChild(body);
    li.appendChild(kind === "task" ? taskActions(item) : fixedDeleteButton(item));
    list.appendChild(li);
  });
}

// 下から出てくる入力欄（スマホ）
function openSheet() {
  const form = document.getElementById("add-form");
  form.date.value = formatDate(selectedDay); // 選んでいる日を最初から入れておく
  document.body.classList.add("sheet-open");
}

function closeSheet() {
  document.body.classList.remove("sheet-open");
}

function setupMobile() {
  document.getElementById("prev-month").addEventListener("click", () => {
    monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() - 1, 1);
    render();
  });
  document.getElementById("next-month").addEventListener("click", () => {
    monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 1);
    render();
  });
  document.getElementById("today-btn").addEventListener("click", () => {
    selectDay(new Date());
    render();
  });
  document.getElementById("fab").addEventListener("click", openSheet);
  document.getElementById("sheet-close").addEventListener("click", closeSheet);
  document.getElementById("sheet-backdrop").addEventListener("click", closeSheet);
}

/* ---------- フォーム・ボタン ---------- */

// タブごとの説明・入力例・ボタンの文字
const KIND_INFO = {
  fixed: { hint: "授業・バイト・面接など、時間を動かせない予定", placeholder: "例：面接", button: "追加する" },
  task: { hint: "課題や勉強など、締切までにやればいい予定", placeholder: "例：SPIの勉強", button: "追加して自動で配置" },
};
let addKind = "fixed"; // 今選んでいるタブ

// タブを切り替える（使わない側の項目は disabled にして、入力チェックの対象から外す）
function switchKind(kind) {
  addKind = kind;
  document.querySelectorAll(".tab").forEach((tab) => {
    const active = tab.dataset.kind === kind;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  const fixedFields = document.getElementById("fixed-fields");
  const taskFields = document.getElementById("task-fields");
  fixedFields.disabled = fixedFields.hidden = kind !== "fixed";
  taskFields.disabled = taskFields.hidden = kind !== "task";

  const info = KIND_INFO[kind];
  document.getElementById("kind-hint").textContent = info.hint;
  document.getElementById("add-form").title.placeholder = info.placeholder;
  document.getElementById("add-submit").textContent = info.button;
}

function setupForms() {
  const today = formatDate(new Date());
  const form = document.getElementById("add-form");
  const settingsForm = document.getElementById("settings-form");

  form.date.value = today;
  form.start.value = "18:00";
  form.end.value = "20:00";
  form.deadline.value = formatDate(addDays(new Date(), 3));
  settingsForm.dayStart.value = state.settings.dayStart;
  settingsForm.dayEnd.value = state.settings.dayEnd;

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => switchKind(tab.dataset.kind));
  });

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const title = form.title.value.trim();
    if (!title) {
      showMessage("タイトルを入力してください");
      return;
    }

    if (addKind === "fixed") {
      // 固定の予定（急な予定）を追加 → ぶつかる予定があれば選択画面へ
      if (form.end.value <= form.start.value) {
        showMessage("終了時刻は開始時刻より後にしてください（日付をまたぐ予定には未対応です）");
        return;
      }
      const item = {
        id: newId(),
        title,
        start: `${form.date.value}T${form.start.value}`,
        end: `${form.date.value}T${form.end.value}`,
        urgent: form.urgent.checked,
      };
      form.title.value = "";
      form.urgent.checked = false;
      closeSheet();
      addFixedEvent(item);
    } else {
      // 動かせる予定を追加 → 空き時間に自動で配置
      if (form.deadline.value < today) {
        showMessage("締切日は今日以降にしてください");
        return;
      }
      const item = {
        id: newId(),
        title,
        duration: Number(form.duration.value),
        deadline: form.deadline.value,
        start: null,
        end: null,
      };
      remember();
      state.tasks.push(item);
      form.title.value = "";
      closeSheet();
      runReschedule(`「${item.title}」を追加しました`);
      const placed = state.tasks.find((t) => t.id === item.id);
      if (placed && placed.start) {
        selectDay(parseDateTime(placed.start)); // 入った日を表示する
        render();
      }
    }
  });

  // 活動時間の設定（保存したら、時間外になった予定だけ入れ直す）
  document.getElementById("settings-save").addEventListener("click", () => {
    const s = settingsForm.dayStart.value;
    const e = settingsForm.dayEnd.value;
    const error = document.getElementById("settings-error");
    if (!s || !e || e <= s) {
      error.textContent = "活動終了は活動開始より後にしてください";
      error.hidden = false;
      return;
    }
    error.hidden = true;
    document.getElementById("settings-dialog").close();
    if (s === state.settings.dayStart && e === state.settings.dayEnd) return;
    remember();
    state.settings = { dayStart: s, dayEnd: e };
    runReschedule("活動時間を変更しました");
  });
  document.getElementById("settings-cancel").addEventListener("click", () => {
    syncSettingsForm();
    document.getElementById("settings-dialog").close();
  });
}

function setupButtons() {
  document.getElementById("prev-week").addEventListener("click", () => {
    weekStart = addDays(weekStart, -7);
    render();
  });
  document.getElementById("next-week").addEventListener("click", () => {
    weekStart = addDays(weekStart, 7);
    render();
  });
  document.getElementById("this-week").addEventListener("click", () => {
    weekStart = mondayOf(new Date());
    render();
  });

  document.getElementById("demo-btn").addEventListener("click", insertDemoEvent);
  document.getElementById("demo-help").addEventListener("click", () => openPanel("help-dialog"));
  document.getElementById("help-btn").addEventListener("click", () => openPanel("help-dialog"));
  document.getElementById("about-btn").addEventListener("click", () => openPanel("about-dialog"));
  document.getElementById("toast-undo").addEventListener("click", undoLast);

  // 「閉じる」「わかった」ボタン
  document.querySelectorAll("[data-close]").forEach((b) =>
    b.addEventListener("click", () => b.closest("dialog").close()));

  // 右上の「…」メニュー
  const menu = document.getElementById("menu");
  const menuBtn = document.getElementById("menu-btn");
  const closeMenu = () => {
    menu.hidden = true;
    menuBtn.setAttribute("aria-expanded", "false");
  };
  menuBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    menu.hidden = !menu.hidden;
    menuBtn.setAttribute("aria-expanded", String(!menu.hidden));
  });
  document.addEventListener("click", (ev) => {
    if (!menu.hidden && !menu.contains(ev.target)) closeMenu();
  });
  menu.addEventListener("click", async (ev) => {
    const action = ev.target.closest("[data-action]")?.dataset.action;
    if (!action) return;
    closeMenu();
    if (action === "help") openPanel("help-dialog");
    if (action === "about") openPanel("about-dialog");
    if (action === "settings") {
      syncSettingsForm();
      document.getElementById("settings-error").hidden = true;
      openPanel("settings-dialog");
    }
    if (action === "sample") loadSample();
    if (action === "clear") {
      if (!(await askConfirm("すべての予定を削除します。よろしいですか？", "削除する"))) return;
      remember();
      state = { ...defaultState(), settings: state.settings };
      runReschedule("すべての予定を削除しました");
    }
  });

  // Escキーで入力シートとメニューを閉じる
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    closeMenu();
    closeSheet();
  });
}

function openPanel(id) {
  const dlg = document.getElementById(id);
  if (!dlg.open) dlg.showModal();
}

// デモ：一番近くに置かれている「動かせる予定」と同じ時間に、急な予定を入れる
function insertDemoEvent() {
  const now = new Date();
  const target = state.tasks
    .filter((t) => t.start && parseDateTime(t.start) > now)
    .sort((a, b) => a.start.localeCompare(b.start))[0];
  if (!target) {
    showMessage("先に「動かせる予定」を追加するか、サンプルデータを入れてください");
    return;
  }
  addFixedEvent({
    id: newId(),
    title: "急な予定（デモ）",
    start: target.start,
    end: target.end,
    urgent: true,
  });
}

// 固定の予定を追加する。ぶつかる予定があれば、どうするか選ぶダイアログを出す
function addFixedEvent(item) {
  remember(); // ぶつかったときは、選び終わった後の通知で「元に戻す」が出る
  state.fixed.push(item);
  weekStart = mondayOf(parseDateTime(item.start));
  selectDay(parseDateTime(item.start));
  saveState();

  const conflicts = findConflicts(item, state.tasks, new Date());
  if (conflicts.length === 0) {
    lastChanges = [];
    movedIds = new Set();
    showMessage(`「${item.title}」を追加しました（ぶつかる予定はありませんでした）`);
    render();
    return;
  }
  lastChanges = [];
  movedIds = new Set();
  render();
  openResolveDialog("conflict", conflicts.map((t) => t.id), item.id);
}

/* ---------- ぶつかった予定をどうするか選ぶダイアログ ---------- */

let dialogCtx = null; // { mode: "conflict"（急な予定）| "edit"（一覧の変更ボタン）, taskIds, fixedId }
let dialogInputs = {}; // 予定ごとの入力欄

function openResolveDialog(mode, taskIds, fixedId) {
  dialogCtx = { mode, taskIds, fixedId };
  const isConflict = mode === "conflict";
  document.getElementById("dialog-title").textContent = isConflict ? "急な予定とぶつかった予定があります" : "予定の変更";
  document.getElementById("dialog-desc").textContent = isConflict
    ? "それぞれの予定をどうするか選んでください。ほかの予定は勝手に動きません。"
    : "この予定をどうするか選んでください。";
  document.getElementById("dialog-cancel").textContent = isConflict ? "急な予定の追加をやめる" : "キャンセル";
  showDialogError("");
  renderDialogEvent();
  renderDialogItems();
  document.getElementById("resolve-dialog").showModal();
}

function showDialogError(text) {
  const box = document.getElementById("dialog-error");
  box.textContent = text;
  box.hidden = !text;
}

// 急な予定の内容と時間（ダイアログの一番上）
function renderDialogEvent() {
  const box = document.getElementById("dialog-event");
  box.innerHTML = "";
  const ev = dialogCtx.mode === "conflict" ? state.fixed.find((e) => e.id === dialogCtx.fixedId) : null;
  box.hidden = !ev;
  if (!ev) return;
  const s = parseDateTime(ev.start);
  const e = parseDateTime(ev.end);
  box.appendChild(el("div", "ev-label", ev.urgent ? "入った急な予定" : "入った予定"));
  box.appendChild(el("div", "ev-title", ev.title));
  box.appendChild(el("div", "ev-time", `${dayLabel(s)} ${hhmm(s)}〜${hhmm(e)}（${formatMinutes((e - s) / MINUTE_MS)}）`));
}

// 急な予定と、ぶつかった予定の時間を並べて見比べる帯グラフ
function compareBar(ev, task) {
  const es = parseDateTime(ev.start);
  const ee = parseDateTime(ev.end);
  const ts = parseDateTime(task.start);
  const te = parseDateTime(task.end);
  const from = es < ts ? es : ts;
  const to = ee > te ? ee : te;
  const total = to - from;
  const pct = (d) => ((d - from) / total) * 100 + "%";
  const width = (a, b) => ((b - a) / total) * 100 + "%";

  const wrap = el("div", "compare");
  const row = (label, s, e, cls, overlap) => {
    wrap.appendChild(el("div", "compare-label", `${label}　${hhmm(s)}〜${hhmm(e)}`));
    const track = el("div", "compare-track");
    const bar = el("div", "compare-bar " + cls);
    bar.style.left = pct(s);
    bar.style.width = width(s, e);
    track.appendChild(bar);
    if (overlap) {
      const ov = el("div", "compare-overlap");
      ov.style.left = pct(overlap.start);
      ov.style.width = width(overlap.start, overlap.end);
      track.appendChild(ov);
    }
    wrap.appendChild(track);
  };

  const os = es > ts ? es : ts;
  const oe = ee < te ? ee : te;
  row(ev.title, es, ee, "urgent");
  row(task.title, ts, te, "task", { start: os, end: oe });
  wrap.appendChild(el("div", "compare-note", `重なっている時間：${hhmm(os)}〜${hhmm(oe)}（${formatMinutes((oe - os) / MINUTE_MS)}）`));
  return wrap;
}

// 「おすすめの時間」を計算する（対象の予定をカレンダーから外して、大事な順に空き時間を探す）
function previewSuggestions(taskIds) {
  const now = new Date();
  const ids = new Set(taskIds);
  const busy = busyFrom(state.fixed, state.tasks, ids);
  const result = new Map();
  state.tasks
    .filter((t) => ids.has(t.id))
    .sort(compareTasks)
    .forEach((t) => {
      const slot = findFreeSlot(t, busy, state.settings, now);
      if (slot) busy.push({ title: t.title, ...slot });
      result.set(t.id, slot);
    });
  return result;
}

// 30分刻みの所要時間の選択肢を作る
function durationOptions(select, from, to, selected) {
  select.innerHTML = "";
  for (let m = from; m <= to; m += 30) {
    const opt = el("option", "", formatMinutes(m));
    opt.value = String(m);
    if (m === selected) opt.selected = true;
    select.appendChild(opt);
  }
}

function formatMinutes(m) {
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest}分`;
  return rest === 0 ? `${h}時間` : `${h}時間${rest}分`;
}

// 選択肢1つ分（ラジオボタン＋説明＋追加の入力欄）
function optionRow(name, value, labelText, checked, disabled) {
  const row = el("label", "option" + (disabled ? " disabled" : ""));
  const radio = el("input");
  radio.type = "radio";
  radio.name = name;
  radio.value = value;
  radio.checked = checked;
  radio.disabled = disabled;
  row.appendChild(radio);
  row.appendChild(el("span", "", labelText));
  const extra = el("div", "extra");
  row.appendChild(extra);
  return { row, radio, extra };
}

function renderDialogItems() {
  const box = document.getElementById("dialog-items");
  box.innerHTML = "";
  dialogInputs = {};
  const suggestions = previewSuggestions(dialogCtx.taskIds);
  const isEdit = dialogCtx.mode === "edit";

  dialogCtx.taskIds.forEach((id) => {
    const task = state.tasks.find((t) => t.id === id);
    const name = "choice-" + id;
    const item = el("div", "resolve-item");
    item.appendChild(el("div", "item-title", task.title));
    item.appendChild(el("div", "item-sub",
      `今の予定：${describeTime(task.start)}・${formatMinutes(task.duration)}・締切 ${dayLabel(parseDateTime(task.deadline + "T00:00"))}`));
    const ev = dialogCtx.mode === "conflict" ? state.fixed.find((e) => e.id === dialogCtx.fixedId) : null;
    if (ev && task.start) item.appendChild(compareBar(ev, task));
    const inputs = {};

    // そのまま（一覧の「変更」から開いたときだけ）
    if (isEdit) {
      item.appendChild(optionRow(name, "keep", "変更しない", false, false).row);
    }

    // ① おすすめの時間に移動
    const slot = suggestions.get(id);
    const auto = optionRow(name, "auto", "おすすめの時間に移動", !isEdit, !slot);
    auto.extra.appendChild(el("span", slot ? "suggest" : "", slot
      ? `${dayLabel(slot.start)} ${hhmm(slot.start)}〜${hhmm(slot.end)}`
      : "締切までに空き時間がありません"));
    item.appendChild(auto.row);

    // ② 日時を指定して移動
    const manual = optionRow(name, "manual", "日時を指定して移動", isEdit, false);
    inputs.date = el("input");
    inputs.date.type = "date";
    inputs.time = el("input");
    inputs.time.type = "time";
    inputs.time.step = 1800;
    const base = slot ? slot.start : roundUpToSlot(new Date());
    inputs.date.value = formatDate(base);
    inputs.time.value = `${pad2(base.getHours())}:${pad2(base.getMinutes())}`;
    manual.extra.append(inputs.date, inputs.time, el("span", "item-sub", `から ${formatMinutes(task.duration)}`));
    [inputs.date, inputs.time].forEach((x) => x.addEventListener("focus", () => (manual.radio.checked = true)));
    item.appendChild(manual.row);

    // ③ 時間を短くして移動
    const canShorten = task.duration > 30;
    const shorten = optionRow(name, "shorten", "時間を短くして、おすすめの時間に移動", false, !canShorten);
    inputs.shortDuration = el("select");
    if (canShorten) {
      durationOptions(inputs.shortDuration, 30, task.duration - 30, task.duration - 30);
      inputs.shortDuration.addEventListener("focus", () => (shorten.radio.checked = true));
      shorten.extra.append(el("span", "item-sub", "短くした時間："), inputs.shortDuration);
    }
    item.appendChild(shorten.row);

    // ④ 他の予定とまとめて時短（例：SPIと基本情報の勉強を一緒にやる）
    const targets = state.tasks.filter((t) => !dialogCtx.taskIds.includes(t.id));
    const merge = optionRow(name, "merge", "他の予定とまとめて時短", false, targets.length === 0);
    inputs.mergeTarget = el("select");
    inputs.mergeDuration = el("select");
    if (targets.length > 0) {
      targets.forEach((t) => {
        const opt = el("option", "", `${t.title}（${formatMinutes(t.duration)}）`);
        opt.value = t.id;
        inputs.mergeTarget.appendChild(opt);
      });
      // まとめた後の時間：長いほうの時間〜合計時間。最初は「合計−30分」にしておく
      const updateMergeDuration = () => {
        const target = state.tasks.find((t) => t.id === inputs.mergeTarget.value);
        const longer = Math.max(task.duration, target.duration);
        const sum = task.duration + target.duration;
        durationOptions(inputs.mergeDuration, longer, sum, Math.max(longer, sum - 30));
      };
      updateMergeDuration();
      inputs.mergeTarget.addEventListener("change", updateMergeDuration);
      [inputs.mergeTarget, inputs.mergeDuration].forEach((x) => x.addEventListener("focus", () => (merge.radio.checked = true)));
      merge.extra.append(inputs.mergeTarget, el("span", "item-sub", "とまとめて"), inputs.mergeDuration);
    } else {
      merge.extra.appendChild(el("span", "item-sub", "まとめられる予定がありません"));
    }
    item.appendChild(merge.row);

    // ⑤ 削除
    item.appendChild(optionRow(name, "delete", "削除する", false, false).row);

    // 選んでいる候補にしたら、その日の予定がどうなるかを表示する
    const preview = el("div", "preview");
    item.appendChild(preview);
    const update = () => updatePreview(task, inputs, preview, suggestions);
    item.addEventListener("change", update);
    item.addEventListener("input", update);

    box.appendChild(item);
    dialogInputs[id] = inputs;
    update(); // 画面に入れてから最初の表示をする（選択中の候補を読むため）
  });
}

/* ---------- 候補を選んだときの「その日の予定」プレビュー ---------- */

// 選んでいる候補から、予定が入る時間を計算する（入らないときは slot が null）
function candidateOf(task, inputs, suggestions) {
  const now = new Date();
  const ids = new Set(dialogCtx.taskIds);
  const busy = busyFrom(state.fixed, state.tasks, ids);
  const choice = readChoice(task.id);

  if (choice === "keep") {
    return task.start
      ? { slot: { start: parseDateTime(task.start), end: parseDateTime(task.end) }, title: task.title }
      : { slot: null, title: task.title };
  }
  if (choice === "auto") {
    return { slot: suggestions.get(task.id), title: task.title };
  }
  if (choice === "manual") {
    if (!inputs.date.value || !inputs.time.value) return { slot: null, title: task.title, error: "日時を入力してください" };
    const s = parseDateTime(`${inputs.date.value}T${inputs.time.value}`);
    const slot = { start: s, end: new Date(s.getTime() + task.duration * MINUTE_MS) };
    return { slot, title: task.title, error: checkSlot(slot, task, busy, state.settings, now) };
  }
  if (choice === "shorten") {
    const shorter = { ...task, duration: Number(inputs.shortDuration.value) };
    return { slot: findFreeSlot(shorter, busy, state.settings, now), title: `${task.title}（${formatMinutes(shorter.duration)}に短縮）` };
  }
  if (choice === "merge") {
    const dst = state.tasks.find((t) => t.id === inputs.mergeTarget.value);
    const merged = {
      ...dst,
      title: `${dst.title}＋${task.title}`,
      duration: Number(inputs.mergeDuration.value),
      deadline: task.deadline < dst.deadline ? task.deadline : dst.deadline,
    };
    const others = busyFrom(state.fixed, state.tasks, new Set([...ids, dst.id]));
    // まとめ先の開始時刻のまま伸ばせるならそこ、無理なら一番早い空き時間（決定したときと同じ考え方）
    if (dst.start) {
      const s = parseDateTime(dst.start);
      const slot = { start: s, end: new Date(s.getTime() + merged.duration * MINUTE_MS) };
      if (s >= now && checkSlot(slot, merged, others, state.settings, now) === "") {
        return { slot, title: merged.title, hide: dst.id };
      }
    }
    return { slot: findFreeSlot(merged, others, state.settings, now), title: merged.title, hide: dst.id };
  }
  return { deleted: true };
}

function updatePreview(task, inputs, box, suggestions) {
  box.innerHTML = "";
  const c = candidateOf(task, inputs, suggestions);
  if (c.deleted) {
    box.appendChild(el("div", "preview-empty", "この予定は削除されます"));
    return;
  }
  if (!c.slot) {
    box.appendChild(el("div", "preview-empty", c.error || "締切までに入る空き時間がありません"));
    return;
  }

  const day = startOfDay(c.slot.start);
  const key = formatDate(day);
  const ids = new Set(dialogCtx.taskIds);
  box.appendChild(el("div", "preview-title", `${dayLabel(day)}はこうなります`));
  if (c.error) box.appendChild(el("div", "preview-error", c.error));

  // その日の予定：固定の予定＋（今回選んでいない）動かせる予定＋候補
  const rows = [];
  state.fixed
    .filter((e) => e.start.startsWith(key))
    .forEach((e) => rows.push({ kind: e.urgent ? "urgent" : "fixed", title: e.title, start: parseDateTime(e.start), end: parseDateTime(e.end) }));
  state.tasks
    .filter((t) => t.start && t.start.startsWith(key) && !ids.has(t.id) && t.id !== c.hide)
    .forEach((t) => rows.push({ kind: "task", title: t.title, start: parseDateTime(t.start), end: parseDateTime(t.end) }));
  rows.push({ kind: "candidate", title: c.title, start: c.slot.start, end: c.slot.end });
  rows.sort((a, b) => a.start - b.start || (a.kind === "candidate" ? 1 : -1));

  const TAG = { fixed: "固定", urgent: "急", task: "動かせる", candidate: "ここに入る" };
  const list = el("ul", "preview-list");
  rows.forEach((r) => {
    const clash = r.kind !== "candidate" && overlaps(r, c.slot);
    const li = el("li", (r.kind === "candidate" ? "candidate" : "") + (clash ? " clash" : ""));
    li.appendChild(el("span", "preview-time", `${hhmm(r.start)}〜${hhmm(r.end)}`));
    const name = el("span", "preview-name", r.title);
    name.appendChild(el("span", "tag " + r.kind, TAG[r.kind]));
    li.appendChild(name);
    list.appendChild(li);
  });
  box.appendChild(list);
  if (dialogCtx.taskIds.length > 1) {
    box.appendChild(el("div", "preview-note", "※ 今回ぶつかったほかの予定は、選んだ結果によって変わるので表示していません"));
  }
}

function readChoice(id) {
  const checked = document.querySelector(`input[name="choice-${id}"]:checked`);
  return checked ? checked.value : "";
}

// 「決定」ボタン：選ばれた内容をまとめて反映する
function applyDialog() {
  const now = new Date();
  const undoBefore = pendingUndo || JSON.stringify(state); // 急な予定を入れる前（変更ボタンなら今）の状態
  const ids = dialogCtx.taskIds;
  const choices = ids.map((id) => ({ id, type: readChoice(id), inputs: dialogInputs[id] }));
  if (choices.some((c) => !c.type)) {
    showDialogError("すべての予定について、どうするかを選んでください");
    return;
  }

  // 失敗したときに元に戻せるよう、コピーの上で作業する
  let tasks = state.tasks.map((t) => ({ ...t }));
  const find = (id) => tasks.find((t) => t.id === id);
  const original = new Map(state.tasks.map((t) => [t.id, t]));
  const notes = new Map(); // 削除・まとめた予定のメモ
  const toAuto = new Set(); // おすすめの時間に入れる予定

  // 1. 対象の予定をいったんカレンダーから外す（「変更しない」以外）
  choices.filter((c) => c.type !== "keep").forEach((c) => {
    const t = find(c.id);
    t.start = null;
    t.end = null;
  });

  // 2. 削除
  choices.filter((c) => c.type === "delete").forEach((c) => {
    notes.set(c.id, "削除しました");
    tasks = tasks.filter((t) => t.id !== c.id);
  });

  // 3. まとめる：まとめ先の予定に合体させ、元の予定は消す
  for (const c of choices.filter((x) => x.type === "merge")) {
    const src = find(c.id);
    const dst = find(c.inputs.mergeTarget.value);
    dst.title = `${dst.title}＋${src.title}`;
    dst.duration = Number(c.inputs.mergeDuration.value);
    dst.deadline = src.deadline < dst.deadline ? src.deadline : dst.deadline; // 早いほうの締切
    notes.set(c.id, `「${dst.title}」にまとめました`);
    tasks = tasks.filter((t) => t.id !== src.id);

    // まとめ先は、今の開始時刻のまま伸ばせるなら伸ばす。無理ならおすすめの時間へ
    if (dst.start) {
      const s = parseDateTime(dst.start);
      const slot = { start: s, end: new Date(s.getTime() + dst.duration * MINUTE_MS) };
      const busy = busyFrom(state.fixed, tasks, new Set([dst.id]));
      if (s >= now && checkSlot(slot, dst, busy, state.settings, now) === "") {
        dst.end = formatDateTime(slot.end);
        continue;
      }
    }
    dst.start = null;
    dst.end = null;
    toAuto.add(dst.id);
  }

  // 4. 日時を指定して移動（置けない場合は理由を表示して止める）
  for (const c of choices.filter((x) => x.type === "manual")) {
    const t = find(c.id);
    if (!c.inputs.date.value || !c.inputs.time.value) {
      showDialogError(`「${t.title}」の日時を入力してください`);
      return;
    }
    const s = parseDateTime(`${c.inputs.date.value}T${c.inputs.time.value}`);
    const slot = { start: s, end: new Date(s.getTime() + t.duration * MINUTE_MS) };
    const busy = busyFrom(state.fixed, tasks, new Set([t.id]));
    const error = checkSlot(slot, t, busy, state.settings, now);
    if (error) {
      showDialogError(`「${t.title}」：${error}`);
      return; // state はまだ書き換えていないので、何も変わらない
    }
    t.start = formatDateTime(slot.start);
    t.end = formatDateTime(slot.end);
  }

  // 5. 短くする → その後おすすめの時間へ
  choices.filter((c) => c.type === "shorten").forEach((c) => {
    find(c.id).duration = Number(c.inputs.shortDuration.value);
    toAuto.add(c.id);
  });
  choices.filter((c) => c.type === "auto").forEach((c) => toAuto.add(c.id));

  // 6. おすすめの時間に入れる（大事な順に）
  const busy = busyFrom(state.fixed, tasks);
  tasks
    .filter((t) => toAuto.has(t.id))
    .sort(compareTasks)
    .forEach((t) => {
      const slot = findFreeSlot(t, busy, state.settings, now);
      if (slot) {
        busy.push({ title: t.title, ...slot });
        t.start = formatDateTime(slot.start);
        t.end = formatDateTime(slot.end);
      }
    });

  // 7. 変更点をまとめて、保存する
  const changes = [];
  original.forEach((before, id) => {
    const after = tasks.find((t) => t.id === id);
    if (!after) {
      changes.push({ id, title: before.title, from: before.start, to: null, note: notes.get(id) });
    } else if (after.start !== before.start || after.duration !== before.duration || after.title !== before.title) {
      changes.push({ id, title: after.title, from: before.start, to: after.start });
    }
  });

  state.tasks = tasks;
  lastChanges = changes;
  movedIds = new Set(changes.filter((c) => c.to).map((c) => c.id));
  saveState();
  document.getElementById("resolve-dialog").close();
  pendingUndo = undoBefore;
  showMessage(changes.length > 0 ? `${changes.length}件の予定を変更しました` : "予定を追加しました");
  render();
}

function cancelDialog() {
  if (dialogCtx.mode === "conflict") {
    // 急な予定の追加そのものを取り消す
    const ev = state.fixed.find((e) => e.id === dialogCtx.fixedId);
    state.fixed = state.fixed.filter((e) => e.id !== dialogCtx.fixedId);
    saveState();
    pendingUndo = null;
    showMessage(ev ? `「${ev.title}」の追加をやめました` : "");
  }
  document.getElementById("resolve-dialog").close();
  render();
}

function setupDialog() {
  const dlg = document.getElementById("resolve-dialog");
  dlg.addEventListener("cancel", (ev) => ev.preventDefault()); // Escキーで閉じて、ぶつかったまま残るのを防ぐ
  document.getElementById("dialog-apply").addEventListener("click", applyDialog);
  document.getElementById("dialog-cancel").addEventListener("click", cancelDialog);
}

// サンプル：平日は授業、土日はバイト、いくつかの課題や勉強
async function loadSample(silent = false) {
  if (!silent && (state.fixed.length > 0 || state.tasks.length > 0)) {
    const ok = await askConfirm("今入っている予定をすべて消して、サンプルの予定に置き換えます。よろしいですか？", "置き換える");
    if (!ok) return;
  }
  if (!silent) remember();
  const monday = mondayOf(new Date());
  const fixed = [];
  for (let week = 0; week < 2; week++) {
    for (let i = 0; i < 7; i++) {
      const day = formatDate(addDays(monday, week * 7 + i));
      if (i < 5) {
        fixed.push({ id: newId(), title: "授業", start: `${day}T09:00`, end: `${day}T17:00` });
      } else {
        fixed.push({ id: newId(), title: "バイト", start: `${day}T10:00`, end: `${day}T18:00` });
      }
    }
  }
  const d = (n) => formatDate(addDays(new Date(), n));
  const task = (title, duration, deadline) =>
    ({ id: newId(), title, duration, deadline, start: null, end: null });

  state = {
    fixed,
    tasks: [
      task("SPIの勉強", 60, d(2)),
      task("レポート課題", 120, d(3)),
      task("ESを書く", 90, d(4)),
      task("基本情報の過去問", 60, d(5)),
      task("成果物づくり", 120, d(6)),
    ],
    settings: state.settings,
  };
  weekStart = mondayOf(new Date());
  selectDay(new Date());
  runReschedule(silent ? "" : "サンプルの予定に戻しました", true);
  lastChanges = [];
  movedIds = new Set();
  render();
}

/* ---------- 起動 ---------- */

setupForms();
setupButtons();
setupDialog();
setupMobile();
setupStartup();

function setupStartup() {
  // デモ版：案内を出し、初めて開いたときはサンプルの予定を入れておく
  document.querySelectorAll(".demo-only").forEach((x) => (x.hidden = !DEMO));
  document.getElementById("demo-banner").hidden = !DEMO;
  document.getElementById("about-storage").textContent = DEMO
    ? "このデモ版で入力した予定は、開いているブラウザの中だけに保存されます。ほかの人には見えません。"
    : "予定はクラウドに保存され、同じアカウントならスマホとPCで共有できます。";
  if (DEMO) {
    setSyncStatus("デモ版");
    if (state.fixed.length === 0 && state.tasks.length === 0) {
      loadSample(true);
      return;
    }
  }
  render(); // 起動時は保存されている予定をそのまま表示する（勝手に動かさない）
  if (!DEMO) setupCloud();
}
