// 사용자 권한(마스터/매니저/일반 회원) 동기화, 활동정지 차단 및 계정/권한 관리 모듈

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db } from "./firebase-config.js";
import { escapeHtml } from "./format.js";

export const MASTER_EMAIL = "0427paul@gmail.com";

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function isMasterEmail(email) {
  return normalizeEmail(email) === MASTER_EMAIL;
}

export function canManageGuides(role) {
  return role === "master" || role === "manager";
}

export function canAccessAdminPanel(role) {
  return role === "master" || role === "manager";
}

export function getRoleLabel(role) {
  switch (role) {
    case "master":
      return "마스터";
    case "manager":
      return "매니저";
    default:
      return "일반 회원";
  }
}

export function formatSuspendedMessage(reason = "") {
  const clean = String(reason || "").trim();
  return clean
    ? `활동이 정지된 계정입니다. (사유: ${clean}) 관리자에게 문의하세요.`
    : "활동이 정지된 계정입니다. 관리자에게 문의하세요.";
}

function isValidEmail(email) {
  return /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email);
}

function formatDateTime(ts) {
  if (!ts) return "-";
  const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  if (Number.isNaN(date.getTime())) return "-";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${y}.${m}.${d} ${hh}:${mm}`;
}

/**
 * 로그인 직후 해당 계정이 활동정지 상태인지 확인합니다. (마스터 계정은 항상 허용)
 */
export async function checkUserSuspension(user) {
  if (!user || !user.uid) return { suspended: false, reason: "" };
  const emailLower = normalizeEmail(user.email);
  if (isMasterEmail(emailLower)) return { suspended: false, reason: "" };

  try {
    const checks = [getDoc(doc(db, "users", user.uid))];
    if (emailLower) {
      checks.push(getDoc(doc(db, "suspended_emails", emailLower)));
    }
    const [userSnap, emailSnap] = await Promise.all(checks);

    if (userSnap.exists() && userSnap.data()?.suspended === true) {
      return {
        suspended: true,
        reason: String(userSnap.data()?.suspendedReason || ""),
      };
    }
    if (emailSnap && emailSnap.exists()) {
      return {
        suspended: true,
        reason: String(emailSnap.data()?.reason || ""),
      };
    }
  } catch (error) {
    console.error("[Check User Suspension Error]", error);
  }
  return { suspended: false, reason: "" };
}

/**
 * 회원가입 또는 로그인 시 Firestore users/{uid} 문서를 생성/동기화합니다.
 */
export async function syncUserProfile(user) {
  if (!user || !user.uid || !user.email) return;

  const email = user.email.trim();
  const emailLower = normalizeEmail(email);
  const master = isMasterEmail(emailLower);
  const userRef = doc(db, "users", user.uid);

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        email,
        emailLower,
        role: master ? "master" : "member",
        suspended: false,
        suspendedReason: "",
        createdAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data() || {};
      if (!master && existing.suspended === true) {
        return;
      }
      const payload = {
        email,
        emailLower,
        lastLoginAt: serverTimestamp(),
      };
      if (master && existing.role !== "master") {
        payload.role = "master";
      }
      await updateDoc(userRef, payload);
    }
  } catch (error) {
    console.error("[Sync User Profile Error]", error);
  }
}

/**
 * 현재 로그인한 사용자의 권한(master / manager / member) 및 활동정지 상태를 실시간 구독합니다.
 * 접속 중 활동정지 처리되면 즉시 onSuspended 콜백을 호출해 강제 로그아웃시킵니다.
 */
export function subscribeUserRole(user, onRoleChange, onSuspended = null) {
  if (!user || !user.uid) {
    onRoleChange("member");
    return () => {};
  }

  const emailLower = normalizeEmail(user.email);
  if (isMasterEmail(emailLower)) {
    onRoleChange("master");
    return () => {};
  }

  let roleFromUserDoc = "member";
  let isPreassignedManager = false;
  let lastEmitted = null;
  let suspendedNotified = false;

  function emitRole() {
    const effectiveRole =
      roleFromUserDoc === "manager" || isPreassignedManager ? "manager" : "member";
    if (effectiveRole !== lastEmitted) {
      lastEmitted = effectiveRole;
      onRoleChange(effectiveRole);
    }
  }

  function triggerSuspended(reason = "") {
    if (suspendedNotified) return;
    suspendedNotified = true;
    if (typeof onSuspended === "function") {
      onSuspended(reason);
    }
  }

  emitRole();

  const unsubUser = onSnapshot(
    doc(db, "users", user.uid),
    (snap) => {
      if (snap.exists()) {
        const data = snap.data() || {};
        if (data.suspended === true) {
          triggerSuspended(data.suspendedReason || "");
          return;
        }
        roleFromUserDoc = data.role || "member";
      } else {
        roleFromUserDoc = "member";
      }
      emitRole();
    },
    (error) => {
      console.error("[User Role Snapshot Error]", error);
    }
  );

  let unsubPreassign = () => {};
  let unsubSuspendedEmail = () => {};
  if (emailLower) {
    unsubPreassign = onSnapshot(
      doc(db, "manager_emails", emailLower),
      (snap) => {
        isPreassignedManager = snap.exists();
        emitRole();
      },
      (error) => {
        console.error("[Manager Email Snapshot Error]", error);
      }
    );

    unsubSuspendedEmail = onSnapshot(
      doc(db, "suspended_emails", emailLower),
      (snap) => {
        if (snap.exists()) {
          triggerSuspended(snap.data()?.reason || "");
        }
      },
      (error) => {
        console.error("[Suspended Email Snapshot Error]", error);
      }
    );
  }

  return () => {
    unsubUser();
    unsubPreassign();
    unsubSuspendedEmail();
  };
}

/**
 * 마스터 / 매니저 계정 조회, 검색, 권한 관리(마스터 전용) 및 활동정지·해제 컨트롤러
 */
export function createAdminController({ showToast }) {
  let currentActorUser = null;
  let currentActorRole = "member"; // "master" | "manager"
  let unsubscribeUsers = null;
  let unsubscribeManagerEmails = null;
  let unsubscribeSuspendedEmails = null;
  let users = [];
  let managerEmails = [];
  let suspendedEmails = [];
  let busyKey = null;

  const filters = {
    search: "",
    role: "all",
  };

  const els = {
    introDesc: document.getElementById("admin-intro-desc"),
    statTotal: document.getElementById("admin-stat-total"),
    statMaster: document.getElementById("admin-stat-master"),
    statManager: document.getElementById("admin-stat-manager"),
    statMember: document.getElementById("admin-stat-member"),
    statSuspended: document.getElementById("admin-stat-suspended"),
    preassignPanel: document.getElementById("admin-preassign-panel"),
    searchInput: document.getElementById("admin-user-search"),
    roleFilter: document.getElementById("admin-role-filter"),
    preassignForm: document.getElementById("admin-preassign-form"),
    preassignEmail: document.getElementById("admin-preassign-email"),
    preassignBtn: document.getElementById("admin-preassign-btn"),
    listContainer: document.getElementById("admin-user-list"),
    emptyState: document.getElementById("admin-user-empty"),
    listCount: document.getElementById("admin-user-count"),
  };

  function isActorMaster() {
    return currentActorRole === "master";
  }

  function isSelfRow(row) {
    if (!currentActorUser || !row) return false;
    if (row.uid && currentActorUser.uid && row.uid === currentActorUser.uid) {
      return true;
    }
    const actorEmail = normalizeEmail(currentActorUser.email);
    return Boolean(actorEmail && row.emailLower && actorEmail === row.emailLower);
  }

  function canSuspendTarget(row) {
    if (!currentActorUser || !canAccessAdminPanel(currentActorRole)) return false;
    if (!row || row.role === "master" || isMasterEmail(row.emailLower)) return false;
    if (isSelfRow(row)) return false;
    if (isActorMaster()) return true;
    // 매니저는 일반 회원만 활동정지/해제 가능 (마스터 및 다른 매니저 보호)
    return row.role === "member";
  }

  function buildAccountRows() {
    const preassignedMap = new Map();
    for (const item of managerEmails) {
      const key = normalizeEmail(item.emailLower || item.id || item.email);
      if (key) preassignedMap.set(key, item);
    }

    const suspendedMap = new Map();
    for (const item of suspendedEmails) {
      const key = normalizeEmail(item.emailLower || item.id || item.email);
      if (key) suspendedMap.set(key, item);
    }

    const seenEmails = new Set();
    const rows = [];

    for (const u of users) {
      const emailLower = normalizeEmail(u.emailLower || u.email);
      if (emailLower) seenEmails.add(emailLower);

      const master = isMasterEmail(emailLower);
      const effectiveRole = master
        ? "master"
        : u.role === "manager" || preassignedMap.has(emailLower)
        ? "manager"
        : "member";

      const suspDoc = suspendedMap.get(emailLower);
      const isSuspended = !master && (u.suspended === true || Boolean(suspDoc));
      const suspendedReason = u.suspendedReason || suspDoc?.reason || "";
      const suspendedAt = u.suspendedAt || suspDoc?.suspendedAt || null;
      const suspendedBy = u.suspendedBy || suspDoc?.suspendedBy || "";

      rows.push({
        key: `uid:${u.uid || u.id}`,
        uid: u.uid || u.id,
        email: u.email || emailLower || "(이메일 없음)",
        emailLower,
        role: effectiveRole,
        isPending: false,
        suspended: isSuspended,
        suspendedReason,
        suspendedAt,
        suspendedBy,
        createdAt: u.createdAt || null,
        lastLoginAt: u.lastLoginAt || null,
        roleUpdatedAt: u.roleUpdatedAt || null,
      });
    }

    // 아직 재로그인하지 않은 사전 지정 매니저 이메일 표시
    for (const [emailLower, item] of preassignedMap.entries()) {
      if (seenEmails.has(emailLower) || isMasterEmail(emailLower)) continue;
      seenEmails.add(emailLower);
      const suspDoc = suspendedMap.get(emailLower);
      rows.push({
        key: `email:${emailLower}`,
        uid: "",
        email: item.email || emailLower,
        emailLower,
        role: "manager",
        isPending: true,
        suspended: Boolean(suspDoc),
        suspendedReason: suspDoc?.reason || "",
        suspendedAt: suspDoc?.suspendedAt || null,
        suspendedBy: suspDoc?.suspendedBy || "",
        createdAt: item.grantedAt || null,
        lastLoginAt: null,
        roleUpdatedAt: item.grantedAt || null,
      });
    }

    // users 문서 없이 이메일 기준으로만 정지된 계정 표시
    for (const [emailLower, suspDoc] of suspendedMap.entries()) {
      if (seenEmails.has(emailLower) || isMasterEmail(emailLower)) continue;
      rows.push({
        key: `susp:${emailLower}`,
        uid: "",
        email: suspDoc.email || emailLower,
        emailLower,
        role: "member",
        isPending: true,
        suspended: true,
        suspendedReason: suspDoc.reason || "",
        suspendedAt: suspDoc.suspendedAt || null,
        suspendedBy: suspDoc.suspendedBy || "",
        createdAt: suspDoc.suspendedAt || null,
        lastLoginAt: null,
        roleUpdatedAt: null,
      });
    }

    const roleOrder = { master: 0, manager: 1, member: 2 };
    rows.sort((a, b) => {
      const diff = (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9);
      if (diff !== 0) return diff;
      if (a.suspended !== b.suspended) return a.suspended ? 1 : -1;
      return a.email.localeCompare(b.email, "ko", { sensitivity: "base" });
    });

    return rows;
  }

  function getFilteredRows(allRows) {
    const keyword = filters.search.trim().toLowerCase();
    return allRows.filter((row) => {
      if (filters.role === "suspended") {
        if (!row.suspended) return false;
      } else if (filters.role !== "all" && row.role !== filters.role) {
        return false;
      }
      if (keyword) {
        const haystack = [
          row.email,
          row.uid,
          getRoleLabel(row.role),
          row.suspended ? "활동정지 정지" : "활성",
          row.suspendedReason || "",
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    });
  }

  async function grantManagerToUser(row) {
    if (!currentActorUser || !isActorMaster() || !row.uid) return;
    if (isMasterEmail(row.emailLower)) return;

    const confirmed = window.confirm(
      `"${row.email}" 계정에 매니저 권한을 부여하시겠습니까?\n매니저는 다른 구성원의 업무 가이드를 수정·삭제하고, 일반 회원의 활동을 정지할 수 있습니다.`
    );
    if (!confirmed) return;

    busyKey = row.key;
    render();
    try {
      await updateDoc(doc(db, "users", row.uid), {
        role: "manager",
        roleUpdatedAt: serverTimestamp(),
        roleUpdatedBy: currentActorUser.email || MASTER_EMAIL,
      });
      showToast(`${row.email} 계정에 매니저 권한을 부여했습니다.`, "success");
    } catch (error) {
      console.error("[Grant Manager Error]", error);
      showToast("매니저 권한 부여 중 오류가 발생했습니다.", "error");
    } finally {
      busyKey = null;
      render();
    }
  }

  async function revokeManagerFromUser(row) {
    if (!currentActorUser || !isActorMaster()) return;
    if (isMasterEmail(row.emailLower)) return;

    const confirmed = window.confirm(
      `"${row.email}" 계정의 매니저 권한을 회수하시겠습니까?`
    );
    if (!confirmed) return;

    busyKey = row.key;
    render();
    try {
      if (row.isPending) {
        await deleteDoc(doc(db, "manager_emails", row.emailLower));
      } else {
        const batch = writeBatch(db);
        batch.update(doc(db, "users", row.uid), {
          role: "member",
          roleUpdatedAt: serverTimestamp(),
          roleUpdatedBy: currentActorUser.email || MASTER_EMAIL,
        });
        if (row.emailLower) {
          batch.delete(doc(db, "manager_emails", row.emailLower));
        }
        await batch.commit();
      }
      showToast(`${row.email} 계정의 매니저 권한을 회수했습니다.`);
    } catch (error) {
      console.error("[Revoke Manager Error]", error);
      showToast("매니저 권한 회수 중 오류가 발생했습니다.", "error");
    } finally {
      busyKey = null;
      render();
    }
  }

  async function suspendAccount(row) {
    if (!canSuspendTarget(row)) {
      showToast("해당 계정을 활동정지할 권한이 없습니다.", "error");
      return;
    }

    const inputReason = window.prompt(
      `"${row.email}" 계정의 활동을 정지하시겠습니까?\n정지 즉시 로그인 및 모든 데이터 접근이 차단됩니다.\n\n정지 사유를 입력하세요 (선택 사항, 취소 시 중단):`,
      ""
    );
    if (inputReason === null) return;

    const reason = inputReason.trim();
    const actorEmail = currentActorUser.email || "";

    busyKey = row.key;
    render();
    try {
      const batch = writeBatch(db);
      if (row.uid) {
        batch.update(doc(db, "users", row.uid), {
          suspended: true,
          suspendedReason: reason,
          suspendedAt: serverTimestamp(),
          suspendedBy: actorEmail,
        });
      }
      if (row.emailLower) {
        batch.set(doc(db, "suspended_emails", row.emailLower), {
          email: row.email || row.emailLower,
          emailLower: row.emailLower,
          reason,
          suspendedAt: serverTimestamp(),
          suspendedBy: actorEmail,
        });
      }
      await batch.commit();
      showToast(`${row.email} 계정을 활동정지 처리했습니다.`, "success");
    } catch (error) {
      console.error("[Suspend Account Error]", error);
      showToast("활동정지 처리 중 오류가 발생했습니다. 권한 및 Firestore 규칙을 확인하세요.", "error");
    } finally {
      busyKey = null;
      render();
    }
  }

  async function unsuspendAccount(row) {
    if (!canSuspendTarget(row)) {
      showToast("해당 계정의 활동정지를 해제할 권한이 없습니다.", "error");
      return;
    }

    const confirmed = window.confirm(
      `"${row.email}" 계정의 활동정지를 해제하시겠습니까?\n해제 후 다시 로그인할 수 있습니다.`
    );
    if (!confirmed) return;

    busyKey = row.key;
    render();
    try {
      const batch = writeBatch(db);
      if (row.uid) {
        batch.update(doc(db, "users", row.uid), {
          suspended: false,
          suspendedReason: "",
          suspendedAt: null,
          suspendedBy: "",
        });
      }
      if (row.emailLower) {
        batch.delete(doc(db, "suspended_emails", row.emailLower));
      }
      await batch.commit();
      showToast(`${row.email} 계정의 활동정지를 해제했습니다.`, "success");
    } catch (error) {
      console.error("[Unsuspend Account Error]", error);
      showToast("활동정지 해제 중 오류가 발생했습니다.", "error");
    } finally {
      busyKey = null;
      render();
    }
  }

  async function handlePreassignSubmit(event) {
    event.preventDefault();
    if (!currentActorUser || !isActorMaster()) return;

    const rawEmail = els.preassignEmail.value.trim();
    const emailLower = normalizeEmail(rawEmail);

    if (!emailLower || !isValidEmail(emailLower)) {
      showToast("올바른 이메일 주소를 입력해주세요.", "error");
      return;
    }

    if (isMasterEmail(emailLower)) {
      showToast("마스터 계정은 이미 최고 권한을 보유하고 있습니다.", "error");
      return;
    }

    const existingUser = users.find(
      (u) => normalizeEmail(u.emailLower || u.email) === emailLower
    );
    const existingPreassign = managerEmails.find(
      (item) => normalizeEmail(item.emailLower || item.id || item.email) === emailLower
    );

    if (existingUser && (existingUser.role === "manager" || existingPreassign)) {
      showToast("이미 매니저 권한을 가진 계정입니다.");
      return;
    }

    if (!existingUser && existingPreassign) {
      showToast("이미 매니저로 사전 지정된 이메일입니다.");
      return;
    }

    els.preassignBtn.disabled = true;
    try {
      if (existingUser) {
        await updateDoc(doc(db, "users", existingUser.uid || existingUser.id), {
          role: "manager",
          roleUpdatedAt: serverTimestamp(),
          roleUpdatedBy: currentActorUser.email || MASTER_EMAIL,
        });
        showToast(`${existingUser.email || rawEmail} 계정에 매니저 권한을 부여했습니다.`, "success");
      } else {
        await setDoc(doc(db, "manager_emails", emailLower), {
          email: rawEmail,
          emailLower,
          role: "manager",
          grantedBy: currentActorUser.email || MASTER_EMAIL,
          grantedAt: serverTimestamp(),
        });
        showToast(
          `${rawEmail} 이메일을 매니저로 사전 지정했습니다. 로그인 시 즉시 적용됩니다.`,
          "success"
        );
      }
      els.preassignForm.reset();
    } catch (error) {
      console.error("[Preassign Manager Error]", error);
      showToast("매니저 지정 중 오류가 발생했습니다.", "error");
    } finally {
      els.preassignBtn.disabled = false;
    }
  }

  function render() {
    if (!els.listContainer) return;

    const actorIsMaster = isActorMaster();
    if (els.preassignPanel) {
      els.preassignPanel.classList.toggle("hidden", !actorIsMaster);
    }
    if (els.introDesc) {
      els.introDesc.innerHTML = actorIsMaster
        ? "가입된 계정을 검색·조회하고, <strong>매니저 권한 부여·회수</strong> 및 특정 계정의 <strong>활동 정지·해제</strong>를 관리합니다."
        : "가입된 계정을 검색·조회하고, <strong>일반 회원 계정의 활동 정지·해제</strong>를 관리합니다. (마스터·매니저 계정은 보호됩니다.)";
    }

    const allRows = buildAccountRows();
    const filtered = getFilteredRows(allRows);

    const masterCount = allRows.filter((r) => r.role === "master").length;
    const managerCount = allRows.filter((r) => r.role === "manager").length;
    const memberCount = allRows.filter((r) => r.role === "member").length;
    const suspendedCount = allRows.filter((r) => r.suspended).length;

    els.statTotal.textContent = String(allRows.length);
    els.statMaster.textContent = String(masterCount);
    els.statManager.textContent = String(managerCount);
    els.statMember.textContent = String(memberCount);
    if (els.statSuspended) els.statSuspended.textContent = String(suspendedCount);
    els.listCount.textContent = String(filtered.length);

    els.listContainer.innerHTML = "";

    if (!filtered.length) {
      els.emptyState.classList.remove("hidden");
      return;
    }
    els.emptyState.classList.add("hidden");

    for (const row of filtered) {
      const isBusy = busyKey === row.key;
      const roleClass = `badge-role-${row.role}`;
      const roleLabel = getRoleLabel(row.role);
      const allowSuspend = canSuspendTarget(row);
      const self = isSelfRow(row);

      const item = document.createElement("div");
      item.className = `user-row${row.suspended ? " is-suspended" : ""}`;

      const metaParts = [];
      if (row.isPending) {
        metaParts.push(`지정일 ${formatDateTime(row.createdAt)}`);
      } else {
        if (row.uid) metaParts.push(`UID: ${row.uid}`);
        metaParts.push(`최근 접속 ${formatDateTime(row.lastLoginAt || row.createdAt)}`);
      }
      if (row.suspended) {
        const reasonPart = row.suspendedReason ? `사유: ${row.suspendedReason}` : "사유 미입력";
        const byPart = row.suspendedBy ? `처리자: ${row.suspendedBy}` : "";
        metaParts.push(
          `활동정지 (${formatDateTime(row.suspendedAt)}, ${reasonPart}${byPart ? `, ${byPart}` : ""})`
        );
      }

      const actionButtons = [];
      if (row.role === "master") {
        actionButtons.push('<span class="meta-subtle">최고 관리자 (보호됨)</span>');
      } else {
        // 1) 매니저 권한 부여/회수 (마스터 전용)
        if (actorIsMaster) {
          if (row.role === "manager") {
            actionButtons.push(
              `<button type="button" class="btn btn-outline btn-sm" data-action="revoke" ${
                isBusy ? "disabled" : ""
              }>${row.isPending ? "사전 지정 취소" : "매니저 회수"}</button>`
            );
          } else if (row.uid) {
            actionButtons.push(
              `<button type="button" class="btn btn-primary btn-sm" data-action="grant" ${
                isBusy || row.suspended ? "disabled" : ""
              }>매니저 부여</button>`
            );
          }
        }

        // 2) 활동정지 / 정지 해제 (마스터: 매니저·회원 가능, 매니저: 일반 회원만 가능)
        if (allowSuspend) {
          if (row.suspended) {
            actionButtons.push(
              `<button type="button" class="btn btn-outline btn-sm" data-action="unsuspend" ${
                isBusy ? "disabled" : ""
              }>정지 해제</button>`
            );
          } else {
            actionButtons.push(
              `<button type="button" class="btn btn-danger-outline btn-sm" data-action="suspend" ${
                isBusy ? "disabled" : ""
              }>활동 정지</button>`
            );
          }
        } else if (!actorIsMaster) {
          actionButtons.push(
            `<span class="meta-subtle">${self ? "내 계정" : "매니저 (보호됨)"}</span>`
          );
        }
      }

      item.innerHTML = `
        <div class="user-row-main">
          <div class="user-row-header">
            <strong class="user-row-email">${escapeHtml(row.email)}</strong>
            <span class="badge ${escapeHtml(roleClass)}">${escapeHtml(roleLabel)}</span>
            ${
              row.suspended
                ? '<span class="badge badge-suspended">활동 정지</span>'
                : ""
            }
            ${
              row.isPending
                ? '<span class="badge badge-pending">재로그인 대기</span>'
                : ""
            }
          </div>
          <div class="user-row-meta">${escapeHtml(metaParts.join(" · "))}</div>
        </div>
        <div class="user-row-actions">
          ${actionButtons.join("")}
        </div>
      `;

      const grantBtn = item.querySelector('[data-action="grant"]');
      if (grantBtn) {
        grantBtn.addEventListener("click", () => grantManagerToUser(row));
      }

      const revokeBtn = item.querySelector('[data-action="revoke"]');
      if (revokeBtn) {
        revokeBtn.addEventListener("click", () => revokeManagerFromUser(row));
      }

      const suspendBtn = item.querySelector('[data-action="suspend"]');
      if (suspendBtn) {
        suspendBtn.addEventListener("click", () => suspendAccount(row));
      }

      const unsuspendBtn = item.querySelector('[data-action="unsuspend"]');
      if (unsuspendBtn) {
        unsuspendBtn.addEventListener("click", () => unsuspendAccount(row));
      }

      els.listContainer.appendChild(item);
    }
  }

  if (els.searchInput) {
    els.searchInput.addEventListener("input", (e) => {
      filters.search = e.target.value;
      render();
    });
  }

  if (els.roleFilter) {
    els.roleFilter.addEventListener("change", (e) => {
      filters.role = e.target.value;
      render();
    });
  }

  if (els.preassignForm) {
    els.preassignForm.addEventListener("submit", handlePreassignSubmit);
  }

  function subscribe(user, role = "member") {
    if (!user || !canAccessAdminPanel(role)) {
      unsubscribe();
      return;
    }

    const alreadySubscribed =
      Boolean(unsubscribeUsers) && currentActorUser?.uid === user.uid;
    currentActorUser = user;
    currentActorRole = role;

    if (alreadySubscribed) {
      render();
      return;
    }

    unsubscribe();
    currentActorUser = user;
    currentActorRole = role;

    unsubscribeUsers = onSnapshot(
      collection(db, "users"),
      (snapshot) => {
        users = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        }));
        render();
      },
      (error) => {
        console.error("[Admin Users Snapshot Error]", error);
        showToast("사용자 목록을 불러오지 못했습니다. Firestore 규칙을 확인하세요.", "error");
      }
    );

    unsubscribeManagerEmails = onSnapshot(
      collection(db, "manager_emails"),
      (snapshot) => {
        managerEmails = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        }));
        render();
      },
      (error) => {
        console.error("[Admin Manager Emails Snapshot Error]", error);
      }
    );

    unsubscribeSuspendedEmails = onSnapshot(
      collection(db, "suspended_emails"),
      (snapshot) => {
        suspendedEmails = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        }));
        render();
      },
      (error) => {
        console.error("[Admin Suspended Emails Snapshot Error]", error);
      }
    );
  }

  function unsubscribe() {
    if (unsubscribeUsers) {
      unsubscribeUsers();
      unsubscribeUsers = null;
    }
    if (unsubscribeManagerEmails) {
      unsubscribeManagerEmails();
      unsubscribeManagerEmails = null;
    }
    if (unsubscribeSuspendedEmails) {
      unsubscribeSuspendedEmails();
      unsubscribeSuspendedEmails = null;
    }
    currentActorUser = null;
    currentActorRole = "member";
    users = [];
    managerEmails = [];
    suspendedEmails = [];
    busyKey = null;
    filters.search = "";
    filters.role = "all";
    if (els.searchInput) els.searchInput.value = "";
    if (els.roleFilter) els.roleFilter.value = "all";
    render();
  }

  return {
    subscribe,
    unsubscribe,
    refreshUI: render,
  };
}
