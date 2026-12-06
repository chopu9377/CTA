import * as storage from "./storage.js";
import { buildContext, pendingSettlements } from "./stats.js";
import { loadHolidays, holidaysLoaded } from "./holidays.js";
import { renderWeek, renderToday, renderProgress, renderExam, renderHistory, renderSettings } from "./ui.js";
import { renderWeeklyInput, weeklyModel } from "./ui/today.js";
import * as sw from "./stopwatch.js";
import { subjectColor } from "./ui/shared.js";
import { escapeHtml } from "./ui/shared.js";
import { renderSettleSheet } from "./ui/settle.js";
import { conflictSheetHTML } from "./ui/syncui.js";
import { sleepPopupHTML } from "./ui/sleep.js";
import { mascotHTML, mascotPhase, pickCheer, bubbleHTML, weeklyMascotPhase, pickWeeklyCheer } from "./ui/mascot.js";
import { createActions } from "./actions.js";
import { bindInputHandlers } from "./inputs.js";
import { initSync, getSyncInfo } from "./sync.js";

const root = document.getElementById("view-root");
const overlay = document.getElementById("overlay-root");
const toastEl = document.getElementById("toast");
const mascotEl = document.getElementById("mascot-root");
mascotEl.innerHTML = mascotHTML();
const tabButtons = document.querySelectorAll(".tab-btn");
const PICKER_ITEM_HEIGHT = 44;
// v93: 주간 화면은 11/22(일)까지, 11/23(월)부터 다시 일간 화면. 주간 코드는 백업으로 남긴다.
const WEEKLY_UNTIL = "2026-11-22";

const ui = {
  view: "week",
  weeklyUntil: WEEKLY_UNTIL,
  examTrack: 2,
  progressTrack: 2,
  showRef: true,
  hiddenSeries: { 1: new Set(), 2: new Set() },
  selectedGoalId: null,
  editing: false,
  pick: 5,
  pickerOpen: false,
  pickerAnim: false,
  revealSelected: false,
  quietOpen: false,
  questPeek: false,
  tomorrowOpen: false,
  revealed: new Set(), // 내일 미리보기에서 뒤집어 본 카드("날짜|목표id")
  bonusPick: false,
  bonusDate: null,
  bonusAmounts: null,
  weekMonth: null,
  mascotPhase: null,
  mascotText: null,
  light: false,
  sec: {}
};

let toastTimer = null;
function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("on"), 2200);
}

function render() {
  const today = storage.appToday();
  const dawn = storage.dawnInfo();
  if (holidaysLoaded()) storage.freezeDayTargets(today);
  const data = storage.getData();
  const ctx = buildContext(data, today);
  ui.light = storage.isLightDay(today);
  ui.questOn = storage.isQuestOn();

  const weekly = ui.weeklyUntil >= today;
  if (weekly && (ui.view === "week" || ui.view === "today")) root.innerHTML = renderWeeklyInput(data, ctx, today, ui);
  else if (ui.view === "week") root.innerHTML = renderWeek(data, ctx, today, ui);
  else if (ui.view === "today") root.innerHTML = renderToday(data, ctx, today, ui, dawn);
  else if (ui.view === "progress") root.innerHTML = renderProgress(data, ui, today);
  else if (ui.view === "exam") root.innerHTML = renderExam(data, ui, today);
  else if (ui.view === "history") root.innerHTML = renderHistory(data, ctx, today, ui);
  else root.innerHTML = renderSettings(data, today, storage.legacyDataJson() !== null, getSyncInfo(), ui);

  tabButtons.forEach((btn) => btn.classList.toggle("active", btn.dataset.view === ui.view));
  const picker = document.getElementById("picker");
  if (picker) picker.scrollTop = ui.pick * PICKER_ITEM_HEIGHT;
  if (ui.revealSelected) revealSelectedRow();
  showAppVersion();
  updateMascot(data, ctx, today);
  renderStopwatchBar(data);
}

// 떠 있는 스톱워치 막대(v97): 시계가 있으면 모든 탭 아래쪽에. 이름을 누르면 그 과목 입력 시트로.
const swRoot = document.getElementById("sw-root");
function renderStopwatchBar(data) {
  const cur = sw.state();
  const goal = cur && data.goals.find((g) => g.id === cur.goalId);
  if (!cur || !goal) ui.focusOpen = false;
  focusWake(!!ui.focusOpen);
  if (ui.focusOpen) {
    // 집중 화면(v98): 큰 시계 + 화면 꺼짐 방지. 책상에 세워 두는 탁상시계용.
    swRoot.innerHTML = `<div class="sw-focus${cur.running ? " running" : ""}" role="dialog" aria-label="집중 화면">
      <button class="sw-focus-close" data-action="sw-focus" type="button" aria-label="집중 화면 닫기">✕</button>
      <div class="sw-focus-subject"><i class="swatch" style="background:${subjectColor(data, goal.subject)}"></i>${escapeHtml(goal.subject)}</div>
      <div class="sw-focus-time" data-sw-time>${sw.clock(cur.ms)}</div>
      <div class="sw-focus-state">${cur.running ? "재는 중" : "일시정지"}${wakeNote}</div>
      <div class="sw-focus-btns">
        ${cur.running
          ? '<button class="sw-btn big" data-action="sw-pause" type="button" aria-label="일시정지">⏸</button>'
          : '<button class="sw-btn big play" data-action="sw-resume" type="button" aria-label="재생">▶</button>'}
        <button class="sw-btn big" data-action="sw-stop" type="button" aria-label="중단">⏹</button>
      </div>
      <button class="btn btn-primary sw-focus-log" data-action="sw-open" type="button">문제 수 기록하기</button>
    </div>`;
    return;
  }
  if (!cur || !goal || (ui.view === "today" && ui.pickerOpen)) { swRoot.innerHTML = ""; return; }
  swRoot.innerHTML = `<div class="sw-bar${cur.running ? " running" : ""}">
    <button class="sw-name" data-action="sw-open" type="button">⏱ ${escapeHtml(goal.subject)} <span data-sw-time>${sw.clock(cur.ms)}</span></button>
    ${cur.running
      ? '<button class="sw-btn" data-action="sw-pause" type="button" aria-label="일시정지">⏸</button>'
      : '<button class="sw-btn play" data-action="sw-resume" type="button" aria-label="재생">▶</button>'}
    <button class="sw-btn" data-action="sw-focus" type="button" aria-label="집중 화면">⛶</button>
    <button class="sw-btn" data-action="sw-stop" type="button" aria-label="중단">⏹</button></div>`;
}

// 화면 꺼짐 방지(Wake Lock). 앱을 나갔다 오면 풀리므로 다시 건다. 안 되는 기기면 안내만.
let wakeLock = null;
let wakeNote = "";
async function focusWake(on) {
  if (!on) {
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    return;
  }
  if (wakeLock || document.visibilityState !== "visible") return;
  try {
    if (!navigator.wakeLock) throw new Error("unsupported");
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => { wakeLock = null; });
    if (wakeNote) { wakeNote = ""; render(); }
  } catch (e) {
    if (!wakeNote) { wakeNote = " · 이 기기는 화면 꺼짐 방지가 안 돼요(설정 > 자동 잠금을 잠시 '안 함'으로)"; render(); }
  }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && ui.focusOpen) focusWake(true); });
setInterval(() => {
  const cur = sw.state();
  if (!cur || !cur.running) return;
  document.querySelectorAll("[data-sw-time]").forEach((el) => { el.textContent = sw.clock(cur.ms); });
}, 1000);

// 탭을 열 때(switchView가 mascotPhase를 비운다)와 오늘 상태가 바뀔 때(절반 넘김 등) 새로 한마디 한다.
function updateMascot(data, ctx, today, force = false) {
  // v92: 주간 화면이면 이번 주 달성률로 상태·문구를 고른다(하루 목표 압박 없이)
  const weekly = ui.weeklyUntil >= today;
  const phase = weekly ? weeklyMascotPhase(data, ctx, today, weeklyModel(data, ctx, today)) : mascotPhase(data, ctx, today);
  if (!force && phase === ui.mascotPhase) return;
  // 기록을 넣다가 절반·완료를 찍은 순간에만 폴짝 뛴다(탭을 열 때·눌렀을 때는 말만 한다)
  if (!force && ui.mascotPhase && (phase === "half" || phase === "done")) jumpMascot();
  ui.mascotPhase = phase;
  ui.mascotText = weekly ? pickWeeklyCheer(phase, ui.mascotText) : pickCheer(data, ctx, today, phase, ui.mascotText);
  mascotEl.querySelector("[data-mascot-bubble]").innerHTML = bubbleHTML(ui.mascotText);
}

function jumpMascot() {
  const body = mascotEl.querySelector(".mascot-sprite svg");
  body.classList.remove("jump");
  void body.getBoundingClientRect();
  body.classList.add("jump");
}

function cheer() {
  const data = storage.getData();
  const today = storage.appToday();
  updateMascot(data, buildContext(data, today), today, true);
}

// 고른 과목 행이 입력 시트에 가려지면 시트 위로 스크롤해서 보이게 한다
function revealSelectedRow() {
  ui.revealSelected = false;
  const row = root.querySelector(".goal-row.selected");
  const sheet = root.querySelector(".picker-sheet");
  if (!row || !sheet) return;
  const limit = sheet.getBoundingClientRect().top - 8;
  const rect = row.getBoundingClientRect();
  if (rect.bottom > limit) window.scrollBy({ top: rect.bottom - limit, behavior: "smooth" });
  else if (rect.top < 60) window.scrollBy({ top: rect.top - 60, behavior: "smooth" });
}

// 서비스워커 캐시 이름(cta-static-vN)에서 지금 받아 둔 앱 버전을 읽어 설정 화면에 보여준다
function showAppVersion() {
  const el = document.querySelector("[data-app-version]");
  if (!el || !window.caches) return;
  caches.keys().then((keys) => {
    const num = (k) => Number(k.replace("cta-static-v", "")) || 0;
    const name = keys.filter((k) => k.startsWith("cta-static-")).sort((a, b) => num(a) - num(b)).pop(); // v100부터 숫자 순
    if (name) el.textContent = ` · ${name.replace("cta-static-", "")}`;
  });
}

function switchView(view) {
  ui.view = view;
  ui.editing = false;
  ui.pickerOpen = false;
  ui.bonusPick = false;
  ui.weekMonth = null;
  ui.mascotPhase = null;
  render();
  window.scrollTo(0, 0);
}

function showSettleSheet({ silent } = {}) {
  const data = storage.getData();
  if (silent && ui.weeklyUntil >= storage.appToday()) return;
  const days = pendingSettlements(data, buildContext(data), storage.appToday());
  if (!days.length) {
    if (!silent) toast("정할 미달분이 없어요");
    return;
  }
  overlay.innerHTML = renderSettleSheet(days, data);
}

function closeSheet() {
  overlay.innerHTML = "";
  render();
}

let conflictResolver = null;

function askConflict(info) {
  return new Promise((resolve) => {
    conflictResolver = resolve;
    overlay.innerHTML = conflictSheetHTML(info);
  });
}

function resolveConflict(choice) {
  overlay.innerHTML = "";
  if (conflictResolver) conflictResolver(choice === "later" ? null : choice);
  conflictResolver = null;
}

const { actions, announceRounds } = createActions({ ui, render, toast, overlay, showSettleSheet, closeSheet, resolveConflict });
actions["mascot-cheer"] = cheer;

// 수면 계획 팝업(v81, v82부터 매번): 그날 계획이 있으면 앱을 열 때·돌아올 때마다 띄운다(다른 창이 떠 있으면 건너뜀). 닫아도 다음에 열면 또 뜬다.
function showSleepPopup() {
  if (overlay.innerHTML.trim()) return;
  const day = storage.appToday();
  const plan = storage.getData().sleepPlan?.[day];
  if (!plan) return;
  overlay.innerHTML = sleepPopupHTML(day, plan);
}
actions["close-sleep"] = () => {
  overlay.innerHTML = "";
};
setTimeout(showSleepPopup, 1500);

// 자리 비움 감지(v100): 스톱워치가 도는 중 앱을 떠난 시각을 기기에 적어 두고, 1시간 넘게 지나 돌아오면 그 시간도 공부였는지 묻는다.
// 앱이 완전히 꺼졌다 다시 열려도 기록이 남아 있어 물어본다. [쉰 시간 빼기] = 떠난 순간까지만 남기고 일시정지.
const AWAY_KEY = "cta-sw-away";
const AWAY_MIN = 60;
function markAway() {
  const cur = sw.state();
  if (!cur || !cur.running) return;
  try { if (!localStorage.getItem(AWAY_KEY)) localStorage.setItem(AWAY_KEY, String(Date.now())); } catch (e) { /* 저장 불가 */ }
}
function checkAway(tries = 0) {
  let at = 0;
  try { at = Number(localStorage.getItem(AWAY_KEY)) || 0; } catch (e) { at = 0; }
  const cur = sw.state();
  if (!at || !cur || !cur.running || Date.now() - at < AWAY_MIN * 60000) {
    try { localStorage.removeItem(AWAY_KEY); } catch (e) { /* 무시 */ }
    return;
  }
  if (overlay.innerHTML.trim()) { if (tries < 10) setTimeout(() => checkAway(tries + 1), 3000); return; }
  try { localStorage.removeItem(AWAY_KEY); } catch (e) { /* 무시 */ }
  const goal = storage.getData().goals.find((g) => g.id === cur.goalId);
  const gone = sw.clock(Date.now() - at).split(":");
  const goneText = gone.length === 3 ? `${gone[0]}시간 ${Number(gone[1])}분` : `${Number(gone[0])}분`;
  ui.awayAt = at;
  overlay.innerHTML = `<div class="sheet-backdrop"><div class="sheet">
    <h3 class="sheet-title">⏱ 자리 비움 확인</h3>
    <p>${escapeHtml(goal ? goal.subject : "")} 스톱워치가 도는 중에 <b>${goneText}</b> 동안 앱을 안 보셨어요.<br>그동안도 공부였나요?</p>
    <div class="form-inline">
      <button class="btn btn-secondary" data-action="away-keep" type="button">공부였음</button>
      <button class="btn btn-primary" data-action="away-cut" type="button">쉰 시간 빼기</button>
    </div>
    <p class="hint">빼면 앱을 떠난 순간까지만 남기고 일시정지해요. 다시 풀 때 ▶를 누르세요.</p>
  </div></div>`;
}
actions["away-keep"] = () => { overlay.innerHTML = ""; };
actions["away-cut"] = () => {
  if (ui.awayAt) sw.cutAt(ui.awayAt);
  ui.awayAt = null;
  overlay.innerHTML = "";
  toast("쉰 시간을 뺐어요. 시계는 일시정지 상태예요");
  render();
};
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") markAway();
  else checkAway();
});
window.addEventListener("pagehide", markAway);
setTimeout(checkAway, 800);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") setTimeout(showSleepPopup, 1500);
});
bindInputHandlers({ ui, render, toast, closeSheet, announceRounds });

document.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-action]");
  if (btn && actions[btn.dataset.action]) actions[btn.dataset.action](btn);
});

tabButtons.forEach((btn) => btn.addEventListener("click", () => switchView(btn.dataset.view)));

document.addEventListener(
  "scroll",
  (event) => {
    if (event.target.id === "picker") {
      ui.pick = Math.min(10, Math.max(0, Math.round(event.target.scrollTop / PICKER_ITEM_HEIGHT)));
      const add = document.querySelector('[data-action="add-entry"]');
      if (add) add.textContent = `+ ${ui.pick}${add.dataset.unit} 추가`;
    }
  },
  true
);

render();
loadHolidays().then(render);

// 열 때 GitHub와 먼저 맞추고(다른 기기 데이터가 들어올 수 있음) 그 다음에 이월 확인을 묻는다
initSync({
  toast,
  askConflict,
  onApplied() {
    toast("GitHub에서 최신 데이터를 불러왔어요");
    render();
    setTimeout(showSleepPopup, 800); // 수면 계획이 GitHub 데이터로 막 들어온 경우(처음 확인할 땐 기기의 옛 데이터였다)
  },
  onStatus(text) {
    const el = document.querySelector("[data-sync-status]");
    if (el) el.textContent = text;
  }
}).then(() => showSettleSheet({ silent: true }));

if ("serviceWorker" in navigator) {
  // 새 서비스워커가 활성화되면 한 번 새로고침해서 새 버전 화면으로 바꾼다(첫 설치는 제외)
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./service-worker.js").catch((err) => console.error("SW registration failed", err));
  });
}
