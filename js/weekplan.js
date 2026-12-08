import { addDays, diffDays, weekdayOf, todayStr } from "./dates.js";
import { effectiveKind, isWeekendLike, targetsFor, trackAt, dayWeight } from "./stats.js";
import { dataVersion } from "./version.js";
import { paceFor, paceMissing, studiesTrackOn, workLeft, cumulativeOf, limitMinutes, maintenanceTargets, weekShare } from "./plan.js";
import { layoutOn, goalDatesIn, weekLayout } from "./layout.js";

// 주간 자동 역산(미리보기). 하루 목표를 먼저 올림하지 않고 "이번 주 필요량"을 소수점까지 구한 뒤 정수로 나눈다.
// 저장하는 값은 없다: 주 시작 시점 진도 = 현재 누적 - 그 주에 입력한 기록 으로 매번 같은 계획을 다시 만든다
// (같은 데이터면 폰과 웹의 결과가 같고 동기화 충돌이 생기지 않는다).
// 요일은 과목별로 고정하지 않는다: 이번 주 필요량은 공부일 전체 가중치로 구하고, 어느 날에 얼마를 둘지는 layout.js의 주간 랜덤 배치가 정한다.

export const STATUS_RULES = {
  onTrackDays: 7, // 예상 완료가 마감일 +7일 이내면 정상
  lateDays: 21, // +21일 이내면 약간 밀림, 그보다 늦으면 위험
  aheadDays: 28, // 마감보다 4주 넘게 빠르면 "목표를 줄여도 됨"
  windowDays: 28, // 실제 페이스는 최근 4주 기록으로 본다
  minObservedDays: 14, // 앱을 쓴 지 2주가 안 됐으면 실제 페이스를 추정하지 않는다
  horizonDays: 800 // 실제 페이스로 완료일을 찾는 최대 기간
};

// 이날부터 새로 짜는 계획에만 적용하는 규칙(주 필요량 올림, 주 중간 재배치 때 이미 한 날 빼기, 어제 과목 피하기).
// 그 전에 정해진 배치(오늘 포함)는 앱 업데이트로 바뀌지 않게 옛 규칙 그대로 계산한다.
export const PLAN_RULES_V2_FROM = "2026-09-29";
// 미리 푼 양이 같은 주 뒷날 목표를 채우는 규칙(v66)을 적용하는 첫 주. 그 전 주의 판정·저축은 그대로 둔다.
export const PREPAY_FROM = "2026-10-18";
// v103: 이 주부터는 초과분이 지난 주들의 부족분보다 이번 주 뒷날 목표를 먼저 채운다.
// 지난 주 부족분은 이미 다음 주 역산에 들어가 있어서, 먼저 갚게 하면 같은 양을 두 번 하게 된다(주간 13/14인데 남은 목표 6개로 보이던 문제).
// 주 끝까지 채우고 남은 초과만 지난 부족분을 갚는다(칸 색만 바뀜). 그 전 주들의 계산은 그대로다.
export const LATER_FIRST_FROM = "2026-11-30";

function entriesOf(data, goalId, from, to) {
  return data.entries
    .filter((e) => e.goalId === goalId && e.date >= from && (to === undefined || e.date < to))
    .reduce((sum, e) => sum + e.amount, 0);
}

export function weekStartOf(data, dateStr) {
  const index = Math.max(0, Math.floor(diffDays(data.startDate, dateStr) / 7));
  return addDays(data.startDate, index * 7);
}

// 이번 주(1차가 아직 시작 전이면 집중이 시작되는 주)의 시작일
function planBasis(data, goal, today) {
  const info = data.tracks[goal.track];
  const upcoming = goal.track === 1 && !!info.activeFrom && info.activeFrom > today;
  const weekStart = weekStartOf(data, upcoming ? info.activeFrom : today);
  return { upcoming, weekStart, weekEnd: addDays(weekStart, 7) };
}

// paceFor와 같은 규칙: 휴식·복습일은 뺀다. 다른 트랙 집중 기간은 공부일이 아니고,
// 유지 모드가 켜져 있으면 그날 유지량을 진도로 인정(credit)한다(유지는 주 N일이라 하루 몫 × N/7).
function collectDays(data, goal, from, end, today) {
  const info = data.tracks[goal.track];
  const share = weekShare(goal);
  const days = [];
  let credit = 0;
  for (let d = from; d < end; d = addDays(d, 1)) {
    if (effectiveKind(data, d)) continue;
    if (!studiesTrackOn(data, goal.track, d, today)) {
      if (info.maintain) credit += (isWeekendLike(d) ? goal.maintWeekendTarget : goal.maintWeekdayTarget) * share;
    } else {
      days.push({ date: d, dow: weekdayOf(d), w: dayWeight(data, d) });
    }
  }
  return { days, credit };
}

// 최대잔여법: 가중치대로 소수 몫을 구하고 내림한 뒤 남은 개수를 소수 부분이 큰 날부터 1개씩 준다(같으면 이른 날).
export function distribute(total, days) {
  const sumW = days.reduce((s, d) => s + d.w, 0);
  if (!days.length || total <= 0 || sumW <= 0) return days.map(() => 0);
  const quotas = days.map((d) => (total * d.w) / sumW);
  const amounts = quotas.map(Math.floor);
  const rest = total - amounts.reduce((a, b) => a + b, 0);
  quotas
    .map((q, i) => ({ i, frac: q - amounts[i] }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
    .slice(0, rest)
    .forEach(({ i }) => amounts[i]++);
  return amounts;
}

// 매주 시작 시점에 남은 분량과 남은 공부일 가중치로 그 주 필요량을 다시 구하는 과정을 끝까지 돌려 본다.
function runPlan(days, left0, weekStart, roundUp) {
  const groups = new Map();
  days.forEach((d) => {
    const key = Math.floor(diffDays(weekStart, d.date) / 7);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  });
  let weightLeft = days.reduce((s, d) => s + d.w, 0);
  let left = left0;
  const weeks = [];
  let finish = null;
  for (const key of [...groups.keys()].sort((a, b) => a - b)) {
    const weekDays = groups.get(key);
    const weight = weekDays.reduce((s, d) => s + d.w, 0);
    const need = weightLeft > 0 ? (left * weight) / weightLeft : 0;
    const total = Math.min(left, roundUp ? Math.ceil(need - 1e-9) : Math.round(need));
    const amounts = distribute(total, weekDays);
    weeks.push({ key, days: weekDays, need, total, amounts });
    left -= total;
    weightLeft -= weight;
    if (left <= 0) {
      const last = amounts.map((a, i) => (a > 0 ? i : -1)).filter((i) => i >= 0).pop();
      finish = weekDays[last === undefined ? weekDays.length - 1 : last].date;
      break;
    }
  }
  return { weeks, finish };
}

// 한 주의 계획. 주 시작 시점(자동 모드를 켠 주는 켠 날)의 진도로 계산하므로 그 주 안에서는 기록이 쌓여도 바뀌지 않는다.
function buildWeek(data, goal, weekStart, today) {
  const info = data.tracks[goal.track];
  const endDate = addDays(info.examDate, -data.settings.bufferDays);
  const auto = goal.planMode === "auto" && !!goal.autoFrom;
  const planStart = auto ? [goal.autoFrom, goal.replanFrom].filter(Boolean).sort().pop() : null;
  const ruleStart = planStart && planStart > weekStart ? planStart : weekStart;
  // 양은 주 시작(그 주에 자동을 켰으면 켠 날) 진도로 구한다. 주 중간에 계획을 바꿔도(replanFrom) 출발일은 옮기지 않는다 —
  // 새 조건으로 다시 구한 이번 주 필요량에서 지난 날 목표(보상 휴식으로 줄인 양 포함)를 뺀 나머지만 남은 날에 둔다(layout.js).
  // 그날 진도로 처음부터 다시 구하면 미리 풀어 저축으로 끝낸 과목이 남은 날에 또 생긴다.
  const effStart = auto && goal.autoFrom > weekStart ? goal.autoFrom : weekStart;
  const upcoming = goal.track === 1 && !!info.activeFrom && info.activeFrom > today;
  const calcFrom = upcoming && info.activeFrom > effStart ? info.activeFrom : effStart;
  const cumulativeAtStart = cumulativeOf(goal) - entriesOf(data, goal.id, effStart);
  const rawLeftAtStart = Math.max(0, goal.targetRounds * goal.total - cumulativeAtStart);
  const { days, credit } = collectDays(data, goal, calcFrom, endDate, today);
  const left0 = Math.max(0, rawLeftAtStart - credit);
  const plan = runPlan(days, left0, weekStart, ruleStart >= PLAN_RULES_V2_FROM);
  const thisWeek = plan.weeks.find((w) => w.key === 0) || { days: [], need: 0, total: 0, amounts: [] };
  return { weekStart, effStart, endDate, rawLeftAtStart, credit, left0, plan, thisWeek };
}

// 저장 데이터가 바뀔 때마다(version.js) 비운다. 화면을 그릴 때 같은 주 계획을 여러 번 묻기 때문에 필요하다.
const weekCache = new Map();
let cachedVersion = -1;

function getWeek(data, goal, weekStart, today) {
  const version = dataVersion();
  if (version !== cachedVersion) {
    weekCache.clear();
    cachedVersion = version;
  }
  const key = `${goal.id}|${weekStart}|${today}`;
  if (!weekCache.has(key)) weekCache.set(key, buildWeek(data, goal, weekStart, today));
  return weekCache.get(key);
}

// ---- 자동 계획 목표(planMode "auto") ----

// 자동 모드이면서 계획에 필요한 입력(시험일·총 분량·목표 회독)이 다 있을 때만 자동으로 동작한다. 아니면 고정 목표를 쓴다.
export function isAutoGoal(data, goal) {
  return goal.planMode === "auto" && !!goal.autoFrom && !paceMissing(data, goal).length;
}

// 이번 주 계획 필요량(랜덤 배치가 요일에 나눈다)과 계획의 출발일
export function autoWeekTotal(data, goal, weekStart, today) {
  const week = getWeek(data, goal, weekStart, today);
  return { total: week.thisWeek.total, effStart: week.effStart };
}

// 자동 목표의 그날 목표 = 그 주 랜덤 배치 몫(이월분은 얹지 않는다 — 아래 autoDebts로 따로 갚는다).
// 아직 시작 안 한 주는 계획이 없다(그 주가 시작될 때 정해진다).
// preview: 아직 시작 안 한 주도 "지금 진도 기준 예상"으로 계산한다(내일 미리보기용, 그 주가 시작되면 달라질 수 있다).
export function autoTargetOn(data, goal, dateStr, preview = false) {
  const today = todayStr();
  if (!preview && weekStartOf(data, dateStr) > weekStartOf(data, today)) return 0;
  return layoutOn(data, goal.track, dateStr, today)[goal.id] || 0;
}

export function autoApplies(data, goal, dateStr) {
  return isAutoGoal(data, goal) && dateStr >= goal.autoFrom;
}

// 그 주 안에서 자동 목표를 켠 날(그 전 날은 자동 목표가 아니었다). 주 중간에 다시 나눈 날(replanFrom)은 보지 않는다 —
// 다시 나눠도 그 주에 이미 생긴 부족분은 주가 끝날 때까지 이월 대기로 남는다.
function weekAutoStart(goal, weekStart) {
  const weekEnd = addDays(weekStart, 7);
  return goal.autoFrom && goal.autoFrom > weekStart && goal.autoFrom < weekEnd ? goal.autoFrom : weekStart;
}

// 자동 목표의 소급. 그 주 출발일부터 지난 날의 못 채운 양을 부족분으로 쌓고, 그날 목표를 넘겨 푼 양(휴식·복습일 포함)으로
// 이번 주 부족분을 먼저(오래된 순), 남으면 지난 주들에 못 갚은 부족분을 오래된 순으로 갚는다(기한 없음, v50).
// 지난 주 부족분은 양이 이미 다음 주 역산에 들어가 있어 갚아도 계획은 안 바뀌고 칸 색(연한 초록)만 바뀐다 —
// 실수를 만회할 기회. 그 주가 끝난 부족분은 이월 대기(주황)가 아니라 부분/미달로 보이다가 다 갚으면 연한 초록이 된다.
// 주 중간에 다시 나눠도(휴식 지정 등) 그 전 날의 부족분은 그대로 남는다. 채우기 목표도 같은 규칙(이월/버림은 묻지 않는다).
// 결과: "목표id|날짜" → { amount, left, open(그 주가 아직 안 끝남) }
export function weekCarries(data, goal) {
  return isAutoGoal(data, goal) || goal.planMode === "fill";
}

// 미리 풀기(v66): 그날 목표를 넘겨 푼 양은 먼저 부족분을 갚고, 남으면 같은 주 뒷날(오늘·미래 포함) 목표를 날짜순으로 미리 채운다.
// 채운 양은 prepaid("목표id|날짜" → 양)로 돌려주고, 그날은 그만큼 한 것으로 본다(목표 숫자는 그대로 — 배치·스냅샷을 건드리지 않는다).
// 그 주 뒷날을 다 채우고도 남는 양만 휴식 저축에 쌓인다(bonus.js). 주를 넘겨서는 안 채운다(다음 주 계획이 진도로 이미 낮춘다).
export function autoLedger(data, sums, today) {
  const out = new Map();
  const prepaid = new Map();
  data.goals.forEach((goal) => {
    // 삭제(보관)한 목표도 센다 — 지운 과목의 지난 부족분이 칸을 영영 회색으로 묶어 두지 않게
    if (!weekCarries(data, goal)) return;
    const auto = isAutoGoal(data, goal);
    const from = auto ? goal.autoFrom : data.startDate;
    const closed = []; // 지난 주들에 못 갚고 남은 부족분(out에 든 객체를 그대로 들고 있어 나중에 갚으면 결과에 반영된다)
    // v108: debtResetFrom(교재를 바꾼 날 등)이 든 주가 시작될 때, 그 전 주들에 못 갚고 남은 부족분을 지운다 — 새 교재 진도로 계획을
    // 다시 세웠으니 옛 부족분은 갚을 대상이 아니다. 남은 부족분은 cleared 표시만 달아(칸 색·휴식 저축 계산은 그대로)
    // 진도율 🐢에 안 잡히게 하고, 이후 초과분도 그걸 갚느라 쓰이지 않는다. 그 주 안에서 바꾼 날 전에 생긴 부족분은 평소처럼 남는다.
    const reset = goal.debtResetFrom || null;
    let resetDone = !reset;
    for (let ws = weekStartOf(data, from); ws <= today; ws = addDays(ws, 7)) {
      const weekEnd = addDays(ws, 7);
      if (!resetDone && weekEnd > reset) {
        closed.forEach((x) => { x.cleared = true; });
        closed.length = 0;
        resetDone = true;
      }
      const open = weekEnd > today;
      const prepay = ws >= PREPAY_FROM;
      const laterFirst = ws >= LATER_FIRST_FROM;
      const debts = [];
      let credit = 0;
      // 이번 주는 미리 채운 양을 보여 주려고 주 끝까지 본다(미래 날은 아직 한 양이 0)
      const last = prepay && open ? addDays(weekEnd, -1) : today;
      for (let d = auto ? weekAutoStart(goal, ws) : ws; d < weekEnd && d <= last; d = addDays(d, 1)) {
        if (d < from || trackAt(data, d) !== goal.track) continue;
        const diff = (d <= today ? sums.get(`${goal.id}|${d}`) || 0 : 0) - (targetsFor(data, d)[goal.id] || 0);
        if (diff > 0) {
          let pool = diff;
          (laterFirst ? debts : [...debts, ...closed]).forEach((x) => {
            const pay = Math.min(pool, x.left);
            x.left -= pay;
            pool -= pay;
          });
          if (prepay) credit += pool;
        } else if (diff < 0) {
          const use = Math.min(credit, -diff);
          if (use > 0) {
            prepaid.set(`${goal.id}|${d}`, use);
            credit -= use;
          }
          if (d < today && use < -diff) debts.push({ date: d, amount: -diff - use, left: -diff - use, open });
        }
      }
      // v103: 이번 주 뒷날을 다 채우고 남은 초과로 지난 주들의 부족분을 오래된 순으로 갚는다
      if (laterFirst && credit > 0) {
        closed.forEach((x) => {
          const pay = Math.min(credit, x.left);
          x.left -= pay;
          credit -= pay;
        });
      }
      debts.forEach((x) => out.set(`${goal.id}|${x.date}`, x));
      closed.push(...debts.filter((x) => x.left > 0));
      for (let i = closed.length - 1; i >= 0; i--) if (closed[i].left <= 0) closed.splice(i, 1);
    }
  });
  return { debts: out, prepaid };
}

export function autoDebts(data, sums, today) {
  return autoLedger(data, sums, today).debts;
}

// 오늘이 이번 주 그 과목의 마지막 공부일인가(못 채우면 다음 주 계획에 자동 반영된다)
export function isLastStudyDay(data, goal, today) {
  const dates = goalDatesIn(data, goal, weekStartOf(data, today), today);
  return dates.includes(today) && dates[dates.length - 1] === today;
}

// 그 주 목표량. 자동 목표를 주 중간에 켰다면 그 이전 날은 실제 한 양으로 확정하고, 이후는 그날 목표(지난 날은 스냅샷)를 쓴다.
// 주 중간에 다시 나눈 경우도 그 전 날 목표는 그대로 센다(그 부족분은 주 안에서 이월 대기로 갚는다).
export function weekQuota(data, sums, goal, dates) {
  let from = dates[0];
  if (isAutoGoal(data, goal)) from = weekAutoStart(goal, weekStartOf(data, from));
  const sumOf = (d) => sums.get(`${goal.id}|${d}`) || 0;
  const before = dates.filter((d) => d < from).reduce((s, d) => s + sumOf(d), 0);
  const rest = dates.filter((d) => d >= from);
  return before + rest.reduce((s, d) => s + (targetsFor(data, d)[goal.id] || 0), 0);
}

// 이번 주 현재/주간 목표
export function weekProgress(data, ctx, goal, today) {
  const start = weekStartOf(data, today);
  const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const done = dates.reduce((sum, d) => sum + (ctx.sums.get(`${goal.id}|${d}`) || 0), 0);
  return { quota: weekQuota(data, ctx.sums, goal, dates), done };
}

// 지난주(자동 계획으로 통째로 돌던 주)에 못 채운 양. 새 주 계획에 이미 들어 있다는 안내에 쓴다. 주 초반에만 돌려준다.
export function absorbedShortfalls(data, ctx, today) {
  const start = weekStartOf(data, today);
  if (diffDays(start, today) >= 3) return [];
  const prev = addDays(start, -7);
  const list = [];
  data.goals.forEach((goal) => {
    if (goal.archived || !isAutoGoal(data, goal) || goal.autoFrom > prev) return;
    const dates = Array.from({ length: 7 }, (_, i) => addDays(prev, i));
    const planned = weekQuota(data, ctx.sums, goal, dates);
    const done = dates.reduce((sum, d) => sum + (ctx.sums.get(`${goal.id}|${d}`) || 0), 0);
    if (planned > done) list.push({ goal, amount: planned - done });
  });
  return list;
}

// 최근 실제 기록으로 본 페이스와 그 속도가 계속될 때의 완료 예정일
function actualPace(data, goal, today, upcoming, leftOverride = null) {
  if (upcoming) return { state: "upcoming" };
  const { windowDays, minObservedDays, horizonDays } = STATUS_RULES;
  const earliest = addDays(today, -windowDays);
  const windowStart = data.startDate > earliest ? data.startDate : earliest;
  const observed = diffDays(windowStart, today);
  if (observed < minObservedDays) return { state: "insufficient", observed };

  const info = data.tracks[goal.track];
  const share = weekShare(goal);
  let weight = 0;
  for (let d = windowStart; d < today; d = addDays(d, 1)) {
    if (effectiveKind(data, d) || !studiesTrackOn(data, goal.track, d, today)) continue;
    weight += dayWeight(data, d);
  }
  if (weight <= 0) return { state: "insufficient", observed };

  const rate = entriesOf(data, goal.id, windowStart, today) / weight;
  let left = leftOverride ?? workLeft(goal);
  let projected = null;
  for (let i = 1; i <= horizonDays && left > 0; i++) {
    const d = addDays(today, i);
    if (effectiveKind(data, d)) continue;
    if (!studiesTrackOn(data, goal.track, d, today)) {
      if (info.maintain) left -= (isWeekendLike(d) ? goal.maintWeekendTarget : goal.maintWeekdayTarget) * share;
    } else {
      left -= rate * dayWeight(data, d);
    }
    if (left <= 0) projected = d;
  }
  return { state: "ok", rate, projected, observed, windowStart };
}

// 입력 직후 한 줄(v95, v96 수정). 자동·채우기 과목은 앱이 매주 시험일 기준으로 다시 나누므로 "지금 속도면 언제 끝나나" 날짜는
// 과장된다(1차 기간 99일을 건너뛰며 작은 차이가 몇 주로 튄다 — progressstatus.js도 같은 이유로 날짜 대신 밀린 양을 쓴다).
// → 자동 과목은 이번 주 목표 진행, 고정 과목만 최근 4주 페이스(오늘 제외, 고정)로 오늘 당긴 날짜를 보여 준다.
export function todayPull(data, ctx, goal, today) {
  const left = workLeft(goal);
  if (weekCarries(data, goal)) {
    const { quota, done } = weekProgress(data, ctx, goal, today);
    return { kind: "week", quota, done, left };
  }
  if (left === null) return null;
  const done = entriesOf(data, goal.id, today, addDays(today, 1));
  const now = actualPace(data, goal, today, false);
  if (now.state !== "ok") return { kind: "left", left };
  const before = actualPace(data, goal, today, false, left + done);
  const days = now.projected && before.projected ? diffDays(now.projected, before.projected) : 0;
  return { kind: "date", left, projected: now.projected, days };
}

function judge({ finished, covered, noDays, impossible, actual, plannedFinish, endDate }) {
  if (finished) return { level: "done", basis: "none" };
  if (covered) return { level: "ok", basis: "plan" };
  if (noDays || impossible) return { level: "danger", basis: "none" };
  const rules = STATUS_RULES;
  if (actual.state === "ok") {
    if (!actual.projected) return { level: "danger", basis: "actual" };
    const diff = diffDays(endDate, actual.projected);
    const level = diff > rules.lateDays ? "danger" : diff > rules.onTrackDays ? "late" : diff < -rules.aheadDays ? "ahead" : "ok";
    return { level, basis: "actual" };
  }
  const diff = plannedFinish ? diffDays(endDate, plannedFinish) : rules.lateDays + 1;
  return { level: diff > rules.lateDays ? "danger" : diff > rules.onTrackDays ? "late" : "ok", basis: "plan" };
}

// 설정의 "권장량 도출" 미리보기용. 입력이 빠진 목표는 null.
export function planPreview(data, goal, today) {
  if (paceMissing(data, goal).length) return null;
  const info = data.tracks[goal.track];
  const basis = planBasis(data, goal, today);
  const week = getWeek(data, goal, basis.weekStart, today);
  const { endDate, rawLeftAtStart, credit, left0, plan, thisWeek } = week;
  const covered = left0 <= 0 && rawLeftAtStart > 0;
  const plannedFinish = left0 > 0 ? plan.finish : null;

  // 지금부터 남은 공부 시간으로 물리적으로 끝낼 수 있는가(이 목표만 따로 본 필요조건)
  const anchor = basis.upcoming ? info.activeFrom : today;
  const now = collectDays(data, goal, anchor, endDate, today);
  const rawLeftNow = workLeft(goal);
  const leftNow = Math.max(0, rawLeftNow - now.credit);
  const capacityMin = now.days.reduce((sum, d) => sum + limitMinutes(data, d.date), 0) * weekShare(goal);
  const impossible = leftNow * goal.minutesPerUnit > capacityMin;

  const actual = actualPace(data, goal, today, basis.upcoming);
  const status = judge({ finished: rawLeftNow <= 0, covered, noDays: leftNow > 0 && !now.days.length, impossible, actual, plannedFinish, endDate });

  return {
    weekStart: basis.weekStart,
    upcoming: basis.upcoming,
    endDate,
    rawLeftNow,
    leftNow,
    credit,
    left0,
    weekNeed: thisWeek.need,
    weekTotal: thisWeek.total,
    weekDays: isAutoGoal(data, goal)
      ? goalDatesIn(data, goal, basis.weekStart, today).map((date) => ({
          date,
          dow: weekdayOf(date),
          amount: weekLayout(data, goal.track, basis.weekStart, today).byDate.get(date)[goal.id]
        }))
      : [],
    doneThisWeek: entriesOf(data, goal.id, basis.weekStart, basis.weekEnd),
    plannedFinish,
    covered,
    actual,
    status,
    impossible,
    needMin: leftNow * goal.minutesPerUnit,
    capacityMin
  };
}

// 트랙 전체: 남은 분량 × 1개당 소요 시간 vs 마감일까지 남은 실제 공부 가능 시간(휴식·복습일, 다른 트랙 집중 기간,
// 이 트랙이 공부하는 날의 다른 트랙 유지 시간은 뺀다).
export function trackFeasibility(data, track, today) {
  const info = data.tracks[track];
  if (!info.examDate) return null;
  const goals = data.goals.filter((g) => !g.archived && g.track === track);
  const from = track === 1 && info.activeFrom && info.activeFrom > today ? info.activeFrom : today;
  const end = addDays(info.examDate, -data.settings.bufferDays);
  let needMin = 0;
  let counted = 0;
  goals.forEach((g) => {
    const pace = paceFor(data, g, today);
    if (!pace) return;
    needMin += pace.left * g.minutesPerUnit;
    counted++;
  });
  let availMin = 0;
  for (let d = from; d < end; d = addDays(d, 1)) {
    if (effectiveKind(data, d) || !studiesTrackOn(data, track, d, today)) continue;
    const maint = maintenanceTargets(data, d, today);
    const used = Object.keys(maint).reduce((sum, id) => {
      const g = data.goals.find((x) => x.id === id);
      return sum + (g ? maint[id] * g.minutesPerUnit : 0);
    }, 0);
    availMin += Math.max(0, limitMinutes(data, d) - used);
  }
  return { needMin, availMin, ratio: availMin > 0 ? needMin / availMin : null, counted, total: goals.length, from, end };
}

// 이번 주(1차가 아직 시작 전이면 집중이 시작되는 주) 랜덤 배치의 날짜별 과목·예상 공부 시간과 공부 가능 시간(다른 트랙 유지 목표 포함).
export function weekLoadRows(data, track, today) {
  const info = data.tracks[track];
  const upcoming = track === 1 && !!info.activeFrom && info.activeFrom > today;
  const start = weekStartOf(data, upcoming ? info.activeFrom : today);
  const layout = weekLayout(data, track, start, today);
  const goalById = new Map(data.goals.map((g) => [g.id, g]));
  const rows = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(start, i);
    const planned = layout.byDate.get(date) || {};
    const maint = maintenanceTargets(data, date, today);
    const items = [
      ...Object.entries(planned).map(([id, amount]) => ({ goal: goalById.get(id), amount, maint: false })),
      ...Object.entries(maint).map(([id, amount]) => ({ goal: goalById.get(id), amount, maint: true }))
    ].filter((it) => it.goal && it.amount > 0);
    const minutes = items.reduce((sum, it) => sum + it.amount * it.goal.minutesPerUnit, 0);
    return { date, dow: weekdayOf(date), kind: effectiveKind(data, date), items, minutes, limit: limitMinutes(data, date) };
  });
  return { rows, start, upcoming, mode: layout.mode };
}
