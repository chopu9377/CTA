// 오늘 탭 퀘스트 모드(v104) + 페이스 한 줄.
// 퀘스트 모드: 오늘 목표를 우선순위(회계 → 세무회계 → 세법학) 순서로 하나씩만 보여 준다. 지금 퀘스트를 깨면 다음이 열리고,
// 깬 퀘스트는 위에 쌓인다. 표시만 바꾼다 — 목표 숫자·판정·이월·계획은 그대로(오늘 목표 전체를 숨겨 시작 전 압박을 줄이려는 것).
// 다른 과목을 먼저 풀었으면 [다음 퀘스트 보기]로 펼쳐서 입력한다. 끄면 예전 목록. 켜고 끄는 건 기기별 localStorage(cta-quest-off).
import { lightTarget } from "../stats.js";
import { formatDuration } from "./shared.js";
import { TRACK_LABEL } from "../presets.js";
import { trackPace } from "../pace.js";

// 퀘스트 배지(v106, 오리지널): 금색 동전 모양 원 + 흰 느낌표, 지금 퀘스트는 은은하게 빛난다. 깬 퀘스트는 초록 체크 배지.
export function questBadge(kind = "now", size = 20) {
  const body = kind === "done"
    ? `<circle cx="12" cy="12" r="10.5" fill="#1baf7a" stroke="#0d7a53" stroke-width="1.5"/><path d="M7.2 12.4l3.1 3.1 6.5-6.8" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<circle cx="12" cy="12" r="10.5" fill="#f5b60c" stroke="#a86a00" stroke-width="1.5"/><circle cx="12" cy="12" r="8" fill="none" stroke="#ffe08a" stroke-width="1.2" opacity=".9"/><path d="M12 5.6v8" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/><circle cx="12" cy="17.6" r="1.9" fill="#fff"/>`;
  return `<svg class="quest-badge ${kind}" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${body}</svg>`;
}

const ORDER = ["재무회계", "원가관리회계", "법인세", "소득세", "부가세", "세법학"];
const rank = (g) => {
  const i = ORDER.indexOf(g.subject);
  return (i < 0 ? ORDER.length : i) * 10 + (/현출/.test(g.unit) ? 1 : 0); // 세법학은 인강 먼저, 현출 나중
};

export function questOrder(goals) {
  return goals.map((g, i) => ({ g, i })).sort((a, b) => rank(a.g) - rank(b.g) || a.i - b.i).map((x) => x.g);
}

// rowFor(goal) → { target, done, prepaid }
export function questPlan(goals, rowFor, light) {
  const quests = questOrder(goals.filter((g) => rowFor(g).target > 0));
  const isFin = (g) => {
    const r = rowFor(g);
    const t = light ? lightTarget(r.target) : r.target;
    return r.done + (r.prepaid || 0) >= t;
  };
  const cleared = quests.filter(isFin);
  const current = quests.find((g) => !isFin(g)) || null;
  const locked = current ? quests.slice(quests.indexOf(current) + 1).filter((g) => !isFin(g)) : [];
  return { quests, cleared, current, locked };
}

export function questListHTML(plan, rowHTML, peek) {
  const { quests, cleared, current, locked } = plan;
  const head = `<div class="quest-head"><span>${questBadge("now", 22)}오늘 퀘스트</span><b>${cleared.length} / ${quests.length}</b></div>`;
  const done = cleared.map((g) => `<div class="quest-done">${questBadge("done", 18)}${rowHTML(g)}</div>`).join("");
  if (!current) {
    return `${head}${done}<div class="quest-clear">🏆 오늘 퀘스트 클리어! 지금부터는 전부 보너스예요</div>`;
  }
  const now = `<div class="quest-label">${questBadge("now", 16).replace("quest-badge now", "quest-badge now glow")}지금 퀘스트</div><div class="quest-now">${rowHTML(current)}</div>`;
  const rest = !locked.length
    ? `<p class="quest-note">마지막 퀘스트예요</p>`
    : peek
      ? `<button class="quest-lock open" data-action="toggle-quest-peek" type="button" aria-expanded="true">다음 퀘스트 ${locked.length}개 · 접기</button>${locked.map((g) => `<div class="quest-locked">${rowHTML(g)}</div>`).join("")}`
      : `<button class="quest-lock" data-action="toggle-quest-peek" type="button" aria-expanded="false"><span>🔒 다음 퀘스트 ${locked.length}개</span><small>지금 걸 깨면 열려요 · 눌러서 미리 보기</small></button>`;
  return `${head}${done}${now}${rest}`;
}

// 퀘스트 밖(오늘 목표 없는 과목)에서 푼 양이나 이월만 있는 과목은 "보너스"로 묶어 따로 보여 준다
export function bonusRowsHTML(goals, rowHTML) {
  if (!goals.length) return "";
  return `<div class="quest-bonus-title">보너스 <small>오늘 퀘스트 밖에서 한 것 · 이월</small></div>${goals.map(rowHTML).join("")}`;
}

export function questToggleHTML(on) {
  return `<button class="quest-mode" data-action="toggle-quest-mode" type="button">${on ? "전체 목록으로 보기" : "! 퀘스트로 보기"}</button>`;
}

const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

// 페이스 한 줄: 월요일 기준으로 계산해 한 주 동안 그대로다(trackPace).
export function paceLineHTML(data, today) {
  const p = trackPace(data, today);
  if (!p) return "";
  const label = TRACK_LABEL[p.track];
  if (p.needMin <= 0) return `<div class="pace-line ok"><b>🏁 ${label} 목표 회독 분량을 다 했어요</b></div>`;
  const need = formatDuration(p.needPerDay);
  if (!p.recentPerDay) {
    return `<div class="pace-line"><b>📈 ${label} 마감(${md(p.end)})까지 공부일 하루 평균 ${need}</b><small>공부일 ${p.availDays}일 남음 · 월요일마다 다시 계산해요</small></div>`;
  }
  const recent = formatDuration(p.recentPerDay);
  const head = p.margin >= 0
    ? `✅ 이 속도면 ${label} 마감(${md(p.end)})보다 공부일 ${p.margin}일 먼저 끝나요`
    : `📈 하루 평균 ${formatDuration(p.needPerDay - p.recentPerDay)} 더 하면 ${label} 마감(${md(p.end)})에 맞아요`;
  return `<div class="pace-line${p.margin >= 0 ? " ok" : ""}"><b>${head}</b><small>필요 하루 ${need} · ${md(p.recentFrom)}~${md(p.recentTo)} 중 공부한 ${p.recentDays}일 평균 ${recent} · 월요일마다 다시 계산해요</small></div>`;
}
