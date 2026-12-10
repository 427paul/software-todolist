// 사용자 권한(마스터/매니저/일반 회원) 동기화 및 마스터 전용 계정/권한 관리 모듈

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
        createdAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data() || {};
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
 * 현재 로그인한 사용자의 권한(master / manager / member)을 실시간 구독합니다.
 */
export function subscribeUserRole(user, onRoleChange) {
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

  function emitRole() {
    const effectiveRole =
      roleFromUserDoc === "manager" || isPreassignedManager ? "manager" : "member";
    if (effectiveRole !== lastEmitted) {
      lastEmitted = effectiveRole;
      onRoleChange(effectiveRole);
    }
  }

  // 초기 기본값 반영
  emitRole();

  const unsubUser = onSnapshot(
    doc(db, "users", user.uid),
    (snap) => {
      roleFromUserDoc = snap.exists() ? snap.data()?.role || "member" : "member";
      emitRole();
    },
    (error) => {
      console.error("[User Role Snapshot Error]", error);
    }
  );

  let unsubPreassign = () => {};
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
  }

  return () => {
    unsubUser();
    unsubPreassign();
  };
}

/**
 * 마스터 전용 계정 조회 / 검색 / 매니저 권한 부여·회수 컨트롤러
 */
export function createAdminController({ showToast }) {
  let currentMasterUser = null;
  let unsubscribeUsers = null;
  let unsubscribeManagerEmails = null;
  let users = [];
  let managerEmails = [];
  let busyKey = null;

  const filters = {
    search: "",
    role: "all",
  };

  const els = {
    statTotal: document.getElementById("admin-stat-total"),
    statMaster: document.getElementById("admin-stat-master"),
    statManager: document.getElementById("admin-stat-manager"),
    statMember: document.getElementById("admin-stat-member"),
    searchInput: document.getElementById("admin-user-search"),
    roleFilter: document.getElementById("admin-role-filter"),
    preassignForm: document.getElementById("admin-preassign-form"),
    preassignEmail: document.getElementById("admin-preassign-email"),
    preassignBtn: document.getElementById("admin-preassign-btn"),
    listContainer: document.getElementById("admin-user-list"),
    emptyState: document.getElementById("admin-user-empty"),
    listCount: document.getElementById("admin-user-count"),
  };

  function buildAccountRows() {
    const preassignedMap = new Map();
    for (const item of managerEmails) {
      const key = normalizeEmail(item.emailLower || item.id || item.email);
      if (key) preassignedMap.set(key, item);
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

      rows.push({
        key: `uid:${u.uid || u.id}`,
        uid: u.uid || u.id,
        email: u.email || emailLower || "(이메일 없음)",
        emailLower,
        role: effectiveRole,
        isPending: false,
        createdAt: u.createdAt || null,
        lastLoginAt: u.lastLoginAt || null,
        roleUpdatedAt: u.roleUpdatedAt || null,
      });
    }

    // 아직 재로그인하지 않은 사전 지정 매니저 이메일 표시
    for (const [emailLower, item] of preassignedMap.entries()) {
      if (seenEmails.has(emailLower) || isMasterEmail(emailLower)) continue;
      rows.push({
        key: `email:${emailLower}`,
        uid: "",
        email: item.email || emailLower,
        emailLower,
        role: "manager",
        isPending: true,
        createdAt: item.grantedAt || null,
        lastLoginAt: null,
        roleUpdatedAt: item.grantedAt || null,
      });
    }

    const roleOrder = { master: 0, manager: 1, member: 2 };
    rows.sort((a, b) => {
      const diff = (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9);
      if (diff !== 0) return diff;
      return a.email.localeCompare(b.email, "ko", { sensitivity: "base" });
    });

    return rows;
  }

  function getFilteredRows(allRows) {
    const keyword = filters.search.trim().toLowerCase();
    return allRows.filter((row) => {
      if (filters.role !== "all" && row.role !== filters.role) {
        return false;
      }
      if (keyword) {
        const haystack = [row.email, row.uid, getRoleLabel(row.role)]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    });
  }

  async function grantManagerToUser(row) {
    if (!currentMasterUser || !row.uid) return;
    if (isMasterEmail(row.emailLower)) return;

    const confirmed = window.confirm(
      `"${row.email}" 계정에 매니저 권한을 부여하시겠습니까?\n매니저는 다른 구성원의 업무 가이드를 수정하거나 삭제할 수 있습니다.`
    );
    if (!confirmed) return;

    busyKey = row.key;
    render();
    try {
      await updateDoc(doc(db, "users", row.uid), {
        role: "manager",
        roleUpdatedAt: serverTimestamp(),
        roleUpdatedBy: currentMasterUser.email || MASTER_EMAIL,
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
    if (!currentMasterUser) return;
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
          roleUpdatedBy: currentMasterUser.email || MASTER_EMAIL,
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

  async function handlePreassignSubmit(event) {
    event.preventDefault();
    if (!currentMasterUser) return;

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
          roleUpdatedBy: currentMasterUser.email || MASTER_EMAIL,
        });
        showToast(`${existingUser.email || rawEmail} 계정에 매니저 권한을 부여했습니다.`, "success");
      } else {
        await setDoc(doc(db, "manager_emails", emailLower), {
          email: rawEmail,
          emailLower,
          role: "manager",
          grantedBy: currentMasterUser.email || MASTER_EMAIL,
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

    const allRows = buildAccountRows();
    const filtered = getFilteredRows(allRows);

    const masterCount = allRows.filter((r) => r.role === "master").length;
    const managerCount = allRows.filter((r) => r.role === "manager").length;
    const memberCount = allRows.filter((r) => r.role === "member").length;

    els.statTotal.textContent = String(allRows.length);
    els.statMaster.textContent = String(masterCount);
    els.statManager.textContent = String(managerCount);
    els.statMember.textContent = String(memberCount);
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

      const item = document.createElement("div");
      item.className = "user-row";

      const metaParts = [];
      if (row.isPending) {
        metaParts.push(`지정일 ${formatDateTime(row.createdAt)}`);
        metaParts.push("해당 이메일로 로그인하면 즉시 매니저 권한이 적용됩니다.");
      } else {
        if (row.uid) metaParts.push(`UID: ${row.uid}`);
        metaParts.push(`최근 접속 ${formatDateTime(row.lastLoginAt || row.createdAt)}`);
      }

      let actionHtml = "";
      if (row.role === "master") {
        actionHtml = '<span class="meta-subtle">최고 관리자 (고정)</span>';
      } else if (row.role === "manager") {
        actionHtml = `<button type="button" class="btn btn-danger-outline btn-sm" data-action="revoke" ${
          isBusy ? "disabled" : ""
        }>${row.isPending ? "사전 지정 취소" : "매니저 회수"}</button>`;
      } else {
        actionHtml = `<button type="button" class="btn btn-primary btn-sm" data-action="grant" ${
          isBusy ? "disabled" : ""
        }>매니저 부여</button>`;
      }

      item.innerHTML = `
        <div class="user-row-main">
          <div class="user-row-header">
            <strong class="user-row-email">${escapeHtml(row.email)}</strong>
            <span class="badge ${escapeHtml(roleClass)}">${escapeHtml(roleLabel)}</span>
            ${
              row.isPending
                ? '<span class="badge badge-pending">재로그인 대기</span>'
                : ""
            }
          </div>
          <div class="user-row-meta">${escapeHtml(metaParts.join(" · "))}</div>
        </div>
        <div class="user-row-actions">
          ${actionHtml}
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

  function subscribe(user) {
    unsubscribe();
    if (!user || !isMasterEmail(user.email)) return;

    currentMasterUser = user;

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
    currentMasterUser = null;
    users = [];
    managerEmails = [];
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
