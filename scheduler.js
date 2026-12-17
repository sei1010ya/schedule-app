/*
 * scheduler.js
 * 予定の「空き時間さがし」と「ぶつかりチェック」をまとめたファイル。
 * 画面（HTML）には一切さわらないので、ここを読めばアルゴリズムが分かる。
 *
 * 予定は2種類ある。
 *   固定の予定   … 授業・バイト・面接など、時間を動かせないもの
 *                  { id, title, start: "2026-12-01T09:00", end: "2026-12-01T17:00", urgent: true/false }
 *   動かせる予定 … 課題・勉強など、締切までにやればいいもの
 *                  { id, title, duration: 60(分), deadline: "2026-12-03",
 *                    start: 配置された開始時刻 or null, end: 配置された終了時刻 or null }
 *
 * 方針：すでに置いてある予定は、利用者が選ばない限り勝手に動かさない。
 *       自動で入れるのは「まだ置き場所が決まっていない予定」だけ。
 */

const SLOT_MINUTES = 30; // 予定を置く単位（30分刻み）
const MINUTE_MS = 60 * 1000; // 1分をミリ秒にしたもの

/* ---------- 日付・時刻の小さな道具 ---------- */

// "2026-12-01T09:00" → Date（日本時間などローカル時刻として扱う）
function parseDateTime(str) {
  const [datePart, timePart] = str.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  const [hh, mm] = timePart.split(":").map(Number);
  return new Date(y, m - 1, d, hh, mm);
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

// Date → "2026-12-01"
function formatDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

// Date → "2026-12-01T09:00"
function formatDateTime(date) {
  return `${formatDate(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

// その日の0:00
function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

// n日後（時刻はそのまま）
function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n, date.getHours(), date.getMinutes());
}

// ある日の "HH:MM" の時刻を作る
function atTime(day, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
}

// 締切日の終わり（締切日の24:00 = 次の日の0:00）
function deadlineEnd(task) {
  const [y, m, d] = task.deadline.split("-").map(Number);
  return new Date(y, m - 1, d + 1);
}

// 30分単位に切り上げる（17:11 → 17:30）
function roundUpToSlot(date) {
  const d = new Date(date.getTime());
  if (d.getSeconds() > 0 || d.getMilliseconds() > 0) {
    d.setSeconds(0, 0);
    d.setMinutes(d.getMinutes() + 1);
  }
  const rest = d.getMinutes() % SLOT_MINUTES;
  if (rest !== 0) {
    d.setMinutes(d.getMinutes() + (SLOT_MINUTES - rest));
  }
  return d;
}

/* ---------- 判定 ---------- */

// 2つの時間帯が重なっているか（片方の終わり＝もう片方の始まり、はセーフ）
function overlaps(a, b) {
  return a.start < b.end && b.start < a.end;
}

// 活動時間（例 8:00〜23:00）の中に収まっているか
function isInsideActiveHours(slot, settings) {
  const day = startOfDay(slot.start);
  return atTime(day, settings.dayStart) <= slot.start && slot.end <= atTime(day, settings.dayEnd);
}

// 並べる順番：締切が近い順 → 同じ締切なら時間が長い順（長い予定ほど入る場所が少ないので先に置く）
function compareTasks(a, b) {
  return a.deadline.localeCompare(b.deadline) || b.duration - a.duration;
}

// 埋まっている時間のリストを作る（excludeIds に入っている予定は除く）
function busyFrom(fixedEvents, tasks, excludeIds = new Set()) {
  const busy = fixedEvents.map((e) => ({ title: e.title, start: parseDateTime(e.start), end: parseDateTime(e.end) }));
  tasks
    .filter((t) => t.start && !excludeIds.has(t.id))
    .forEach((t) => busy.push({ title: t.title, start: parseDateTime(t.start), end: parseDateTime(t.end) }));
  return busy;
}

// 新しく入った固定の予定と、ぶつかってしまう「動かせる予定」を探す
function findConflicts(fixedEvent, tasks, now) {
  const ev = { start: parseDateTime(fixedEvent.start), end: parseDateTime(fixedEvent.end) };
  return tasks.filter((t) => {
    if (!t.start) return false;
    const slot = { start: parseDateTime(t.start), end: parseDateTime(t.end) };
    return slot.end > now && overlaps(slot, ev); // 終わった予定は対象外
  });
}

// 指定された時間に置けるかチェックする。置けないときは理由を返す（置けるときは ""）
function checkSlot(slot, task, busy, settings, now) {
  if (slot.start < now) return "過去の時間には移動できません";
  if (!isInsideActiveHours(slot, settings)) {
    return `活動時間（${settings.dayStart}〜${settings.dayEnd}）の中に収まりません`;
  }
  if (slot.end > deadlineEnd(task)) return "締切日を過ぎてしまいます";
  const hit = busy.find((b) => overlaps(slot, b));
  if (hit) return `「${hit.title}」とぶつかります`;
  return "";
}

/* ---------- 空き時間さがし ---------- */

// 「今」から締切までの間で、一番早く入る空き時間を探す。見つからなければ null。
function findFreeSlot(task, busy, settings, now) {
  const lengthMs = task.duration * MINUTE_MS;
  const limit = deadlineEnd(task);
  const earliest = roundUpToSlot(now); // 過去には入れない

  // 今日から締切日まで、1日ずつ見ていく
  for (let day = startOfDay(now); day < limit; day = addDays(day, 1)) {
    const open = atTime(day, settings.dayStart);
    const close = atTime(day, settings.dayEnd);
    let start = open > earliest ? open : earliest;

    while (true) {
      const end = new Date(start.getTime() + lengthMs);
      if (end > close || end > limit) break; // この日はもう入らない → 次の日へ

      const candidate = { start, end };
      const hit = busy.find((b) => overlaps(candidate, b));
      if (!hit) return candidate; // ぶつかる予定がない → ここに決定

      // ぶつかった予定の終わりまで飛ばして、もう一度試す
      start = roundUpToSlot(hit.end);
    }
  }
  return null;
}

/* ---------- 置き場所の決まっていない予定を入れる ---------- */

/*
 * 流れ
 *   1. すでに置いてある予定は、問題がなければそのまま（勝手に動かさない）
 *   2. 置き場所が決まっていない予定・問題のある予定を「締切が近い順 → 時間が長い順」に並べる
 *   3. 1つずつ、一番早い空き時間に入れていく
 *   4. 前と比べて、どの予定がどこに動いたかをまとめる
 *
 * options.full が true のときは、全部を置き直す（「全部組み直す」ボタン用）
 */
function reschedule(fixedEvents, tasks, settings, now, options = {}) {
  const full = options.full === true;

  // 埋まっている時間のリスト。最初は固定の予定だけ
  const busy = busyFrom(fixedEvents, []);

  const kept = []; // そのまま残す予定
  const toPlace = []; // 置き直す予定

  // 1. 今の場所のままでいいかチェック（時間が早いものから順に）
  const byStart = [...tasks].sort((a, b) => (a.start || "9999").localeCompare(b.start || "9999"));
  for (const task of byStart) {
    if (!task.start) {
      toPlace.push(task); // まだどこにも置かれていない
      continue;
    }
    const slot = { title: task.title, start: parseDateTime(task.start), end: parseDateTime(task.end) };

    // もう始まっている・終わった予定は動かさない
    if (slot.start < now) {
      kept.push(task);
      busy.push(slot);
      continue;
    }
    if (full) {
      toPlace.push(task);
      continue;
    }

    const ok =
      slot.end <= deadlineEnd(task) && // 締切に間に合う
      isInsideActiveHours(slot, settings) && // 活動時間の中
      !busy.some((b) => overlaps(slot, b)); // 何ともぶつからない

    if (ok) {
      kept.push(task);
      busy.push(slot);
    } else {
      toPlace.push(task);
    }
  }

  // 2. 置き直す予定を大事な順に並べる
  toPlace.sort(compareTasks);

  // 3. 1つずつ空き時間に入れる
  const placed = [];
  const unplaced = [];
  for (const task of toPlace) {
    const slot = findFreeSlot(task, busy, settings, now);
    if (slot) {
      busy.push({ title: task.title, ...slot });
      placed.push({ ...task, start: formatDateTime(slot.start), end: formatDateTime(slot.end) });
    } else {
      placed.push({ ...task, start: null, end: null });
      unplaced.push(task);
    }
  }

  // 元の並び順に戻す
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  const result = [...kept, ...placed].sort((a, b) => order.get(a.id) - order.get(b.id));

  // 4. 変更点をまとめる
  const before = new Map(tasks.map((t) => [t.id, t]));
  const changes = result
    .filter((t) => before.get(t.id).start !== t.start)
    .map((t) => ({ id: t.id, title: t.title, from: before.get(t.id).start, to: t.start }));

  return { tasks: result, changes, unplaced };
}

// Node.js でテストするときだけ使う（ブラウザでは無視される）
if (typeof module !== "undefined") {
  module.exports = { reschedule, findFreeSlot, findConflicts, checkSlot, busyFrom, parseDateTime, formatDateTime };
}
