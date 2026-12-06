// 트랙 페이스(v104): "이 속도면 마감까지 끝나나"를 공부일 수로 보여 준다(오늘 탭 맨 위 한 줄). 순수 계산, 저장 없음.
// 주간 단위로만 바뀐다 — 이번 주 기록은 빼고 주 시작일 기준으로 계산해서 하루 빠졌다고 숫자가 출렁이지 않게 한다.
// 필요량: 목표 회독까지 남은 분량(유지 모드 인정분은 뺀 paceFor.left) × 1개당 시간, 주 시작 시점으로 되돌리려고 이번 주에 한 양을 더한다.
// 남은 공부일: 주 시작일 ~ 마감(시험일 − bufferDays) 중 휴식·복습일과 다른 트랙 집중 기간을 뺀 날.
// 최근 속도: 지난 2주 중 공부일(휴식·복습일 제외)에 한 양 × 1개당 시간 ÷ 그 날 수(스톱워치 실측이 아니라 필요량과 같은 기준). 쉬기로 한 주는 속도를 깎지 않는다.
// 완료 예정일을 달력 날짜로 쓰지 않는다(1차 집중 기간을 건너뛰어 과장되기 때문, v96) — 공부일 수로만 비교한다.
import { addDays } from "./dates.js";
import { trackAt, effectiveKind } from "./stats.js";
import { paceFor, studiesTrackOn } from "./plan.js";
import { weekStartOf } from "./weekplan.js";
import { minutesOn } from "./minutes.js";

const RECENT_DAYS = 14;

export function trackPace(data, today) {
  const track = trackAt(data, today);
  const info = data.tracks[track];
  if (!info || !info.examDate) return null;
  const goals = data.goals.filter((g) => !g.archived && g.track === track);
  const ws = weekStartOf(data, today);
  const end = addDays(info.examDate, -data.settings.bufferDays);
  if (ws >= end) return null;

  const byId = new Map(goals.map((g) => [g.id, g]));
  let needMin = 0;
  const counted = new Set();
  goals.forEach((g) => {
    const pace = paceFor(data, g, today);
    if (!pace) return;
    counted.add(g.id);
    needMin += pace.left * g.minutesPerUnit;
  });
  if (!counted.size) return null;
  // 이번 주에 이미 한 양을 되돌려 주 시작 시점 필요량으로 맞춘다
  data.entries.forEach((e) => {
    if (e.date >= ws && e.date <= today && counted.has(e.goalId)) needMin += e.amount * byId.get(e.goalId).minutesPerUnit;
  });

  let availDays = 0;
  for (let d = ws; d < end; d = addDays(d, 1)) {
    if (!effectiveKind(data, d) && studiesTrackOn(data, track, d, today)) availDays++;
  }

  const from = addDays(ws, -RECENT_DAYS);
  let recentMin = 0;
  let recentDays = 0;
  for (let d = from; d < ws; d = addDays(d, 1)) {
    if (d < data.startDate || effectiveKind(data, d)) continue;
    recentDays++;
  }
  data.entries.forEach((e) => {
    const g = byId.get(e.goalId);
    if (g && e.date >= from && e.date < ws && !effectiveKind(data, e.date)) recentMin += e.amount * minutesOn(g, e.date); // 필요량과 같은 기준(1개당 시간)
  });

  const needPerDay = availDays > 0 ? needMin / availDays : null;
  const recentPerDay = recentDays > 0 ? recentMin / recentDays : null;
  let margin = null; // 공부일 기준 여유(+) / 모자람(−)
  if (needMin <= 0) margin = availDays;
  else if (recentPerDay > 0) margin = Math.round(availDays - needMin / recentPerDay);
  return { track, weekStart: ws, recentFrom: from, recentTo: addDays(ws, -1), end, needMin, availDays, needPerDay, recentMin, recentDays, recentPerDay, margin };
}
