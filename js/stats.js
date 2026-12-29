import { addDays, diffDays, weekdayOf, monthKey, todayStr } from "./dates.js";
import { holidayName } from "./holidays.js";
import { applyBonus, bonusMinutes } from "./bonus.js";
import { autoApplies, autoTargetOn, autoLedger, weekCarries, weekQuota } from "./weekplan.js";
import { layoutOn } from "./layout.js";
import { applyPostpone } from "./postpone.js";
import { minutesOn } from "./minutes.js";

export function trackAt(data, dateStr) {
  // 날짜가 가장 늦은 전환(그날 이전)을 따른다 — 배열 순서가 아니라(v109: 미래 전환 기록이 있어도 나중에 누른 전환이 덮어쓰지 않게)
  let track = 2;
  let at = "";
  data.trackSwitches.forEach((s) => {
    if (s.from <= dateStr && s.from >= at) {
      track = s.track;
      at = s.from;
    }
  });
  return track;
}

// 8421모드: 시험 전 8+4+2+1=15일을 압축 복습 구간으로 강제 지정한다(사용자가 켜고 끌 수 없다 — 취향이
// 아니라 무조건 지키는 날). 시험 D-15~D-8(8일)은 전 과목을 8일에 걸쳐 한 바퀴, D-7~D-4(4일)는 같은 한
// 바퀴를 4일로, D-3~D-2(2일)는 2일로, D-1(1일)은 하루로 압축해서 도는 구간이라 그 구간 안의 날은 모두
// 같은 숫자로 표시한다(D-day 당일은 시험일이라 포함하지 않는다).
const REVIEW_BLOCKS = [
  { min: 8, max: 15, label: 8 },
  { min: 4, max: 7, label: 4 },
  { min: 2, max: 3, label: 2 },
  { min: 1, max: 1, label: 1 }
];

// 그 날이 1차·2차 시험일이면 트랙 번호를 돌려준다(빨간 D-day 칸으로 표시, 격자에서 탭 불가).
export function examTrackFor(data, dateStr) {
  if (data.tracks[1] && data.tracks[1].examDate === dateStr) return 1;
  if (data.tracks[2] && data.tracks[2].examDate === dateStr) return 2;
  return null;
}

export function forcedReviewLabel(data, dateStr) {
  const track = trackAt(data, dateStr);
  const examDate = data.tracks[track] && data.tracks[track].examDate;
  if (!examDate) return null;
  const diff = diffDays(dateStr, examDate);
  const block = REVIEW_BLOCKS.find((b) => diff >= b.min && diff <= b.max);
  return block ? block.label : null;
}

// 휴식/복습으로 지정한 날(또는 "공휴일 자동 휴식" 옵션이 켜진 공휴일)은 그날 목표가 없다.
export function effectiveKind(data, dateStr) {
  if (forcedReviewLabel(data, dateStr)) return "review";
  const kind = data.dayKinds[dateStr];
  if (kind) return kind;
  if (data.settings.holidayAutoRest && holidayName(dateStr)) return "rest";
  return null;
}

// 토·일과 공휴일은 주말로 본다(직장인은 공휴일에 쉬는 만큼 더 공부할 수 있는 날).
export function isWeekendLike(dateStr) {
  const day = weekdayOf(dateStr);
  return day === 0 || day === 6 || !!holidayName(dateStr);
}

// 운동하는 평일(설정 › 운동일)이면 그날 적용되는 운동 계획({ from, days, hours })을, 아니면 null을 돌려준다.
// 계획은 시작일과 함께 쌓아 두어 바꾸기 전 날의 계산은 그대로다. 주말·공휴일은 운동해도 원래 주말 시간을 쓴다.
export function workoutOn(data, dateStr) {
  if (isWeekendLike(dateStr) || dayHoursOn(data, dateStr) !== null || dowHoursOn(data, dateStr) !== null) return null;
  const plan = currentWorkout(data, dateStr);
  return plan.days.includes(weekdayOf(dateStr)) ? plan : null;
}

// 그날 기준 운동일 계획(없으면 운동일 없음, 운동일 시간은 평일의 절반)
export function currentWorkout(data, dateStr) {
  return (data.settings.workouts || []).filter((p) => p.from <= dateStr).pop() || { days: [], hours: data.settings.weekdayHours / 2 };
}

// 날짜별로 따로 정한 공부 가능 시간(v74, settings.dayHours{ 날짜: 시간 }) — 병가·연차처럼 그날만 다른 날. 없으면 null.
// 정해 둔 날은 운동일·주말 구분보다 우선한다(그날은 운동도 안 간다고 본다).
export function dayHoursOn(data, dateStr) {
  const h = data.settings.dayHours?.[dateStr];
  return typeof h === "number" && h >= 0 ? h : null;
}

// 요일별 공부 가능 시간(v77, settings.dowHours[{ from, hours: { 요일(1~5): 시간 } }]) — 평일마다 시간이 다를 때(새벽 루틴 등).
// 시작일과 함께 쌓아 바꾸기 전 날 계산은 그대로. 정해 둔 평일은 운동일 설정보다 우선한다(그날 공부는 운동 전 짧은 시간이 아니라고 본다).
export function dowHoursOn(data, dateStr) {
  if (isWeekendLike(dateStr)) return null;
  const plan = (data.settings.dowHours || []).filter((p) => p.from <= dateStr).pop();
  const h = plan?.hours?.[weekdayOf(dateStr)];
  return typeof h === "number" && h >= 0 ? h : null;
}

// 공부일 가중치(평일 = 1). 주말은 공부 가능 시간 비율만큼, 운동일은 (운동일 시간 / 평일 시간)만큼.
export function dayWeight(data, dateStr) {
  const { weekdayHours, weekendHours } = data.settings;
  if (!(weekdayHours > 0 && weekendHours > 0)) return 1;
  const special = dayHoursOn(data, dateStr);
  if (special !== null) return special / weekdayHours;
  if (isWeekendLike(dateStr)) return weekendHours / weekdayHours;
  const dow = dowHoursOn(data, dateStr);
  if (dow !== null) return dow / weekdayHours;
  const workout = workoutOn(data, dateStr);
  return workout ? workout.hours / weekdayHours : 1;
}

export function targetOn(goal, dateStr) {
  return isWeekendLike(dateStr) ? goal.weekendTarget : goal.weekdayTarget;
}

// 그날 목표 = 주간 랜덤 배치(layout.js)에서 그날 놓인 양. 보상 휴식만큼 빼고, 내일로 넘긴 양을 빼고 넘겨받은 양을 더한다.
export function computeTargets(data, dateStr, preview = false) {
  if (effectiveKind(data, dateStr)) return {};
  const track = trackAt(data, dateStr);
  const planned = layoutOn(data, track, dateStr);
  const targets = {};
  data.goals.forEach((g) => {
    if (g.archived || g.track !== track) return;
    const amount = autoApplies(data, g, dateStr) ? autoTargetOn(data, g, dateStr, preview) : planned[g.id] || 0;
    if (amount > 0) targets[g.id] = amount;
  });
  return applyPostpone(data, dateStr, applyBonus(data, dateStr, targets));
}

export function targetsFor(data, dateStr) {
  return data.dayTargets[dateStr] || computeTargets(data, dateStr);
}

// byDate는 그날 활성 트랙의 기록만 센다(유지 모드로 푼 다른 트랙 기록은 달성/미달 판정에 넣지 않기 위해).
// autoDebts: 자동 목표의 주간 소급(부족분별 남은 양). 고정 목표의 이월은 remaining.
export function buildContext(data, today = todayStr()) {
  const sums = new Map();
  const byDate = new Map();
  const goalTrack = new Map(data.goals.map((g) => [g.id, g.track]));
  data.entries.forEach((e) => {
    const key = `${e.goalId}|${e.date}`;
    sums.set(key, (sums.get(key) || 0) + e.amount);
    if (goalTrack.get(e.goalId) === trackAt(data, e.date)) byDate.set(e.date, (byDate.get(e.date) || 0) + e.amount);
  });
  const ledger = autoLedger(data, sums, today);
  return { sums, byDate, remaining: carryRemaining(data, sums), autoDebts: ledger.debts, prepaid: ledger.prepaid };
}

// 그날 목표를 넘겨 푼 양(초과분)이 고정 목표의 이월분을 오래된 순서로 갚는다.
function carryRemaining(data, sums) {
  const remaining = new Map();
  const carriesByGoal = new Map();
  // 옛 버전의 자동 목표 같은 주 이월(redistribute)은 더 이상 쓰지 않는다(자동 목표는 autoDebts로 소급)
  data.carries.forEach((c) => {
    if (c.redistribute) return;
    remaining.set(c.id, c.amount);
    if (!carriesByGoal.has(c.goalId)) carriesByGoal.set(c.goalId, []);
    carriesByGoal.get(c.goalId).push(c);
  });

  const excessByGoal = new Map();
  sums.forEach((done, key) => {
    const [goalId, date] = key.split("|");
    if (!carriesByGoal.has(goalId)) return;
    const excess = done - (targetsFor(data, date)[goalId] || 0);
    if (excess <= 0) return;
    if (!excessByGoal.has(goalId)) excessByGoal.set(goalId, []);
    excessByGoal.get(goalId).push({ date, excess });
  });

  carriesByGoal.forEach((carries, goalId) => {
    carries.sort((a, b) => a.fromDate.localeCompare(b.fromDate));
    (excessByGoal.get(goalId) || [])
      .sort((a, b) => a.date.localeCompare(b.date))
      .forEach((ex) => {
        let pool = ex.excess;
        carries.forEach((c) => {
          if (pool <= 0 || c.fromDate >= ex.date) return;
          const pay = Math.min(pool, remaining.get(c.id));
          remaining.set(c.id, remaining.get(c.id) - pay);
          pool -= pay;
        });
      });
  });
  return remaining;
}

// "오늘은 가볍게"에서 보여 주는 과목별 목표(절반, 올림). 표시용이라 판정·이월에는 쓰지 않는다.
export function lightTarget(target) {
  return Math.ceil(target / 2);
}

export function dayReport(data, ctx, dateStr, today) {
  const kind = effectiveKind(data, dateStr);
  const targets = targetsFor(data, dateStr);
  const rows = Object.keys(targets).map((goalId) => ({
    goal: data.goals.find((g) => g.id === goalId),
    target: targets[goalId],
    done: ctx.sums.get(`${goalId}|${dateStr}`) || 0,
    prepaid: ctx.prepaid?.get(`${goalId}|${dateStr}`) || 0 // 앞날에 미리 풀어 둔 양으로 채운 몫
  })).filter((r) => r.goal);
  const shortfalls = rows.filter((r) => r.done + r.prepaid < r.target).map((r) => {
    const auto = weekCarries(data, r.goal);
    // 이월/버림을 묻는 건 고정 목표만. 자동·채우기 목표는 묻지 않고 그 주 안에서 자동 소급(autoDebts)된다.
    return { goalId: r.goal.id, amount: r.target - r.done - r.prepaid, auto, canCarry: !auto };
  });
  const totalDone = ctx.byDate.get(dateStr) || 0;
  // 주간 목표 실험 기간(11/18~22, v87~v92)에는 하루 미달을 묻지 않았다 → 따로 정하지 않은 날은 이월 안 함으로 본다
  const decision = data.settlements[dateStr] ?? (dateStr >= "2026-11-18" && dateStr <= "2026-11-22" ? "dropped" : undefined);
  const bonus = bonusMinutes(data, dateStr);
  const fullBonus = bonus > 0 && !rows.length;

  // 부족분마다: paid(다 갚음) / pending(갚는 중) / unpaid(버렸거나 주가 끝나 흡수됨)
  const shortfallState = (s) => {
    if (s.auto) {
      const debt = ctx.autoDebts.get(`${s.goalId}|${dateStr}`);
      if (!debt) return "unpaid";
      return debt.left <= 0 ? "paid" : debt.open ? "pending" : "unpaid";
    }
    if (!s.canCarry || decision !== "carried") return "unpaid";
    const carry = data.carries.find((c) => c.fromDate === dateStr && c.goalId === s.goalId && !c.redistribute);
    if (!carry) return "unpaid";
    return ctx.remaining.get(carry.id) <= 0 ? "paid" : "pending";
  };

  let status;
  if (dateStr > today) status = kind || (fullBonus ? "bonus" : "future");
  else if (kind) status = kind;
  else if (!rows.length) status = totalDone > 0 ? "full" : fullBonus ? "bonus" : dateStr === today ? "today" : "none";
  else if (!shortfalls.length) status = "full";
  else if (dateStr === today) status = "today";
  else {
    const states = shortfalls.map(shortfallState);
    if (states.every((s) => s === "paid")) status = "carried";
    else if (states.includes("pending")) status = "pending";
    else status = totalDone > 0 ? "partial" : "miss";
  }

  // 절반 표시: 다 채우진 못했어도 그날 목표(시간 환산)의 절반 이상을 한 날. 판정·이월·저축과는 무관한 표시용이다.
  const planMin = rows.reduce((sum, r) => sum + r.target * minutesOn(r.goal, dateStr), 0);
  const doneMin = rows.reduce((sum, r) => sum + Math.min(r.done + r.prepaid, r.target) * minutesOn(r.goal, dateStr), 0);
  const half = !kind && dateStr <= today && shortfalls.length > 0 && planMin > 0 && doneMin * 2 >= planMin;

  const undecided = dateStr < today && !kind && shortfalls.some((s) => s.canCarry) && decision === undefined;
  const forcedReview = forcedReviewLabel(data, dateStr);
  const examTrack = examTrackFor(data, dateStr);
  const restReason = kind === "rest" ? data.restReasons?.[dateStr] || null : null;
  return { date: dateStr, kind, status, half, restReason, rows, shortfalls, undecided, totalDone, bonus, holiday: holidayName(dateStr), forcedReview, examTrack, workout: !!workoutOn(data, dateStr) };
}

const NEUTRAL = ["rest", "review", "none", "bonus"];

// 절반 이상 한 날이 며칠 이어졌는지(오늘부터 거꾸로). 휴식·복습·목표 없는 날은 건너뛰고, 오늘은 아직 못 채웠어도 끊지 않는다.
export function halfStreak(data, ctx, today) {
  let count = 0;
  for (let d = today; d >= data.startDate; d = addDays(d, -1)) {
    const r = dayReport(data, ctx, d, today);
    if (r.status === "full" || r.status === "carried" || r.half) count++;
    else if (!NEUTRAL.includes(r.status) && d !== today) break;
  }
  return count;
}

export function weekReport(data, ctx, weekIndex, today) {
  const start = addDays(data.startDate, weekIndex * 7);
  const days = Array.from({ length: 7 }, (_, i) => dayReport(data, ctx, addDays(start, i), today));
  const active = days.filter((d) => !NEUTRAL.includes(d.status) && d.status !== "future");
  const ok = days.filter((d) => d.status === "full" || d.status === "carried").length;
  const pending = days.filter((d) => d.status === "pending").length;
  const blocked = days.some((d) => ["today", "future", "pending", "partial", "miss"].includes(d.status));
  return { index: weekIndex, start, end: addDays(start, 6), days, ok, activeCount: active.length, pending, complete: ok > 0 && !blocked };
}

export function currentWeekIndex(data, today) {
  return Math.max(0, Math.floor(diffDays(data.startDate, today) / 7));
}

export function weekQuotas(data, ctx, weekIndex, track) {
  const start = addDays(data.startDate, weekIndex * 7);
  const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const rings = data.goals
    .filter((g) => !g.archived && g.track === track)
    .map((goal) => {
      const quota = weekQuota(data, ctx.sums, goal, dates);
      const done = dates.reduce((sum, d) => sum + (ctx.sums.get(`${goal.id}|${d}`) || 0), 0);
      return { goal, quota, done, pct: quota > 0 ? Math.min(100, (done / quota) * 100) : 0 };
    });
  const counted = rings.filter((r) => r.quota > 0);
  const overall = counted.length ? Math.round(counted.reduce((s, r) => s + r.pct, 0) / counted.length) : 0;
  const workdays = dates.filter((d) => !effectiveKind(data, d)).length;
  const rest = dates.filter((d) => effectiveKind(data, d) === "rest").length;
  const review = dates.filter((d) => effectiveKind(data, d) === "review").length;
  return { rings, overall, workdays, rest, review };
}

export function pendingSettlements(data, ctx, today) {
  const days = [];
  for (let d = data.startDate; d < today; d = addDays(d, 1)) {
    const report = dayReport(data, ctx, d, today);
    if (report.undecided) days.push(report);
  }
  return days;
}

export function historyEnd(data, today) {
  const dates = [1, 2].map((t) => data.tracks[t].examDate).filter(Boolean);
  const last = dates.length ? dates.sort().pop() : addDays(today, 84);
  return last > today ? last : today;
}

export function monthGroups(data, ctx, today) {
  const end = historyEnd(data, today);
  const weekCount = Math.ceil((diffDays(data.startDate, end) + 1) / 7);
  const groups = [];
  for (let w = 0; w < weekCount; w++) {
    const week = weekReport(data, ctx, w, today);
    const key = monthKey(week.start);
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      group = { key, weeks: [], ok: 0, active: 0 };
      groups.push(group);
    }
    group.weeks.push(week);
    group.ok += week.ok;
    group.active += week.activeCount;
  }
  return groups;
}

export function daysUntil(dateStr, today) {
  return dateStr ? diffDays(today, dateStr) : null;
}

export function exportedLastBackupDays(lastBackupAt) {
  if (!lastBackupAt) return null;
  return Math.floor((Date.now() - new Date(lastBackupAt).getTime()) / 86400000);
}
