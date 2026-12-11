// 세종대(@sejong.ac.kr) 도메인 제한, 이메일 인증(email_verified), 로그인/회원가입 및 세션 관리

import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { auth, isFirebaseConfigured } from "./firebase-config.js";

const MASTER_EMAIL = "0427paul@gmail.com";
const ALLOWED_DOMAIN = "@sejong.ac.kr";

let authMode = "login"; // "login" | "signup"

const elements = {
  loadingOverlay: document.getElementById("loading-overlay"),
  configWarning: document.getElementById("config-warning"),
  authView: document.getElementById("auth-view"),
  appView: document.getElementById("app-view"),
  tabLogin: document.getElementById("tab-login"),
  tabSignup: document.getElementById("tab-signup"),
  authForm: document.getElementById("auth-form"),
  emailInput: document.getElementById("auth-email"),
  emailHint: document.getElementById("auth-email-hint"),
  passwordInput: document.getElementById("auth-password"),
  confirmGroup: document.getElementById("auth-password-confirm-group"),
  confirmInput: document.getElementById("auth-password-confirm"),
  errorBox: document.getElementById("auth-error"),
  verifyBox: document.getElementById("auth-verify-box"),
  verifyEmailText: document.getElementById("auth-verify-email"),
  btnVerifyCheck: document.getElementById("btn-auth-verify-check"),
  btnVerifyResend: document.getElementById("btn-auth-verify-resend"),
  btnVerifySignout: document.getElementById("btn-auth-verify-signout"),
  submitBtn: document.getElementById("auth-submit-btn"),
  userEmail: document.getElementById("user-email"),
  logoutBtn: document.getElementById("btn-logout"),
};

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function isMasterAccountEmail(email) {
  return normalizeEmail(email) === MASTER_EMAIL;
}

function isAllowedEmailDomain(email) {
  const lower = normalizeEmail(email);
  return isMasterAccountEmail(lower) || lower.endsWith(ALLOWED_DOMAIN);
}

function mapAuthError(code) {
  switch (code) {
    case "auth/invalid-email":
      return "올바른 이메일 형식을 입력해주세요.";
    case "auth/user-disabled":
      return "비활성화된 계정입니다. 관리자에게 문의하세요.";
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return "이메일 또는 비밀번호가 올바르지 않습니다.";
    case "auth/email-already-in-use":
      return "이미 가입된 이메일 주소입니다. 로그인 후 이메일 인증을 완료해주세요.";
    case "auth/weak-password":
      return "비밀번호는 6자 이상으로 설정해주세요.";
    case "auth/too-many-requests":
      return "요청이 너무 많습니다. 잠시 후 다시 시도해주세요.";
    case "auth/network-request-failed":
      return "네트워크 연결을 확인해주세요.";
    case "auth/operation-not-allowed":
      return "Firebase 콘솔에서 이메일/비밀번호 로그인을 활성화해주세요.";
    case "auth/invalid-api-key":
    case "auth/configuration-not-found":
      return "Firebase 설정(firebase-config.js)이 올바르지 않습니다.";
    default:
      return "인증 처리 중 오류가 발생했습니다. 설정과 입력값을 확인해주세요.";
  }
}

function showAuthError(message) {
  if (!message) {
    elements.errorBox.textContent = "";
    elements.errorBox.classList.add("hidden");
    return;
  }
  elements.errorBox.textContent = message;
  elements.errorBox.classList.remove("hidden");
}

function showVerifyBox(email) {
  if (!elements.verifyBox) return;
  if (!email) {
    elements.verifyBox.classList.add("hidden");
    if (elements.verifyEmailText) elements.verifyEmailText.textContent = "";
    return;
  }
  if (elements.verifyEmailText) elements.verifyEmailText.textContent = email;
  elements.verifyBox.classList.remove("hidden");
}

function setAuthMode(mode) {
  authMode = mode;
  const isSignup = mode === "signup";

  elements.tabLogin.classList.toggle("active", !isSignup);
  elements.tabLogin.setAttribute("aria-selected", String(!isSignup));
  elements.tabSignup.classList.toggle("active", isSignup);
  elements.tabSignup.setAttribute("aria-selected", String(isSignup));

  elements.confirmGroup.classList.toggle("hidden", !isSignup);
  elements.confirmInput.required = isSignup;
  elements.passwordInput.autocomplete = isSignup ? "new-password" : "current-password";
  elements.submitBtn.textContent = isSignup ? "회원가입 (인증 메일 발송)" : "로그인";
  if (elements.emailHint) {
    elements.emailHint.textContent = isSignup
      ? "세종대학교 교직원 이메일(@sejong.ac.kr)만 가입 가능하며, 메일 인증 후 이용할 수 있습니다."
      : "세종대학교 교직원 이메일(@sejong.ac.kr)로 로그인하세요.";
  }
  showAuthError("");
}

export function initAuth({ onUserChange, checkAccess = null, showToast }) {
  let pendingSuccessToast = "";
  let authCheckSeq = 0;
  let lastResendAt = 0;

  if (auth) {
    auth.languageCode = "ko";
  }

  if (!isFirebaseConfigured) {
    elements.configWarning.classList.remove("hidden");
  }

  elements.tabLogin.addEventListener("click", () => setAuthMode("login"));
  elements.tabSignup.addEventListener("click", () => setAuthMode("signup"));

  async function evaluateAuthenticatedUser(user, seq) {
    // 1) 허용 도메인 검사 (@sejong.ac.kr 또는 마스터 계정)
    if (!isAllowedEmailDomain(user.email)) {
      elements.loadingOverlay.classList.add("hidden");
      await forceSignOutWithError(
        `세종대학교 교직원 이메일(${ALLOWED_DOMAIN})만 이용할 수 있습니다.`
      );
      onUserChange(null);
      return;
    }

    // 2) 이메일 소유 인증 검사 (마스터 제외)
    if (!isMasterAccountEmail(user.email) && !user.emailVerified) {
      elements.loadingOverlay.classList.add("hidden");
      elements.userEmail.textContent = "";
      elements.appView.classList.add("hidden");
      elements.authView.classList.remove("hidden");
      showVerifyBox(user.email || "");
      pendingSuccessToast = "";
      onUserChange(null);
      return;
    }

    showVerifyBox("");

    // 3) 활동정지 여부 검사
    if (typeof checkAccess === "function") {
      const result = await checkAccess(user);
      if (seq !== authCheckSeq) return;
      if (result && result.allowed === false) {
        elements.loadingOverlay.classList.add("hidden");
        await forceSignOutWithError(
          result.message || "활동이 정지된 계정입니다. 관리자에게 문의하세요."
        );
        onUserChange(null);
        return;
      }
    }

    // 4) 최종 통과 -> 앱 진입
    elements.loadingOverlay.classList.add("hidden");
    elements.userEmail.textContent = user.email || "";
    elements.authView.classList.add("hidden");
    elements.appView.classList.remove("hidden");
    if (pendingSuccessToast) {
      showToast(pendingSuccessToast, "success");
      pendingSuccessToast = "";
    }
    onUserChange(user);
  }

  elements.authForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    showAuthError("");

    if (!isFirebaseConfigured) {
      showAuthError(
        "public/js/firebase-config.js 파일에 실제 Firebase 프로젝트 설정을 입력한 뒤 다시 시도하세요."
      );
      return;
    }

    const email = elements.emailInput.value.trim();
    const password = elements.passwordInput.value;
    const confirmPassword = elements.confirmInput.value;

    if (!email || !password) {
      showAuthError("이메일과 비밀번호를 모두 입력해주세요.");
      return;
    }

    if (!isAllowedEmailDomain(email)) {
      showAuthError(
        `세종대학교 교직원 이메일(${ALLOWED_DOMAIN})만 ${
          authMode === "signup" ? "회원가입" : "로그인"
        }할 수 있습니다.`
      );
      return;
    }

    if (password.length < 6) {
      showAuthError("비밀번호는 6자 이상 입력해주세요.");
      return;
    }

    if (authMode === "signup" && password !== confirmPassword) {
      showAuthError("비밀번호 확인이 일치하지 않습니다.");
      return;
    }

    elements.submitBtn.disabled = true;
    const originalLabel = elements.submitBtn.textContent;
    elements.submitBtn.textContent = authMode === "signup" ? "가입 및 인증메일 발송 중..." : "로그인 중...";

    try {
      if (authMode === "signup") {
        const cred = await createUserWithEmailAndPassword(auth, email, password);
        if (!isMasterAccountEmail(email)) {
          try {
            await sendEmailVerification(cred.user);
            lastResendAt = Date.now();
            showToast(
              `${email} 주소로 인증 메일을 발송했습니다. 메일함에서 인증을 완료해주세요.`,
              "success"
            );
          } catch (mailError) {
            console.error("[Send Verification Error]", mailError);
            showAuthError(
              "계정은 생성되었으나 인증 메일 발송에 실패했습니다. 아래 '인증 메일 다시 보내기'를 눌러주세요."
            );
          }
        } else {
          pendingSuccessToast = "회원가입이 완료되었습니다.";
        }
      } else {
        pendingSuccessToast = "로그인되었습니다.";
        const cred = await signInWithEmailAndPassword(auth, email, password);
        if (!isMasterAccountEmail(email) && !cred.user.emailVerified) {
          pendingSuccessToast = "";
          showToast(
            "이메일 인증이 필요합니다. 메일함에서 인증 링크를 클릭한 뒤 '인증 완료 확인'을 눌러주세요."
          );
        }
      }
      elements.authForm.reset();
      setAuthMode("login");
    } catch (error) {
      pendingSuccessToast = "";
      console.error("[Auth Error]", error);
      showAuthError(mapAuthError(error.code));
    } finally {
      elements.submitBtn.disabled = false;
      elements.submitBtn.textContent = originalLabel;
    }
  });

  if (elements.btnVerifyCheck) {
    elements.btnVerifyCheck.addEventListener("click", async () => {
      const user = auth.currentUser;
      if (!user) {
        showVerifyBox("");
        showAuthError("다시 로그인한 뒤 인증 상태를 확인해주세요.");
        return;
      }
      elements.btnVerifyCheck.disabled = true;
      try {
        await reload(user);
        await user.getIdToken(true);
        if (user.emailVerified) {
          pendingSuccessToast = "이메일 인증이 확인되어 로그인되었습니다.";
          const seq = ++authCheckSeq;
          await evaluateAuthenticatedUser(user, seq);
        } else {
          showToast(
            "아직 이메일 인증이 완료되지 않았습니다. 세종대 메일함(스팸함 포함)의 인증 링크를 먼저 클릭해주세요.",
            "error"
          );
        }
      } catch (error) {
        console.error("[Verify Reload Error]", error);
        showToast("인증 상태 확인 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.", "error");
      } finally {
        elements.btnVerifyCheck.disabled = false;
      }
    });
  }

  if (elements.btnVerifyResend) {
    elements.btnVerifyResend.addEventListener("click", async () => {
      const user = auth.currentUser;
      if (!user) {
        showVerifyBox("");
        return;
      }
      const elapsed = Date.now() - lastResendAt;
      if (elapsed < 60_000) {
        const remainSec = Math.ceil((60_000 - elapsed) / 1000);
        showToast(`잠시 후(${remainSec}초 뒤) 다시 발송할 수 있습니다.`);
        return;
      }
      elements.btnVerifyResend.disabled = true;
      try {
        await sendEmailVerification(user);
        lastResendAt = Date.now();
        showToast(`${user.email}로 인증 메일을 다시 발송했습니다.`, "success");
      } catch (error) {
        console.error("[Resend Verification Error]", error);
        showToast(mapAuthError(error.code), "error");
      } finally {
        elements.btnVerifyResend.disabled = false;
      }
    });
  }

  if (elements.btnVerifySignout) {
    elements.btnVerifySignout.addEventListener("click", async () => {
      showVerifyBox("");
      showAuthError("");
      try {
        await signOut(auth);
      } catch (error) {
        console.error("[Verify SignOut Error]", error);
      }
    });
  }

  elements.logoutBtn.addEventListener("click", async () => {
    try {
      showVerifyBox("");
      await signOut(auth);
      showToast("로그아웃되었습니다.");
    } catch (error) {
      console.error("[SignOut Error]", error);
      showToast("로그아웃 중 오류가 발생했습니다.", "error");
    }
  });

  async function forceSignOutWithError(message) {
    pendingSuccessToast = "";
    showVerifyBox("");
    try {
      await signOut(auth);
    } catch (error) {
      console.error("[Force SignOut Error]", error);
    }
    elements.userEmail.textContent = "";
    elements.appView.classList.add("hidden");
    elements.authView.classList.remove("hidden");
    showAuthError(message);
    if (message) {
      showToast(message, "error");
    }
  }

  if (!isFirebaseConfigured) {
    elements.loadingOverlay.classList.add("hidden");
    elements.authView.classList.remove("hidden");
    elements.appView.classList.add("hidden");
    onUserChange(null);
    return { forceSignOutWithError };
  }

  onAuthStateChanged(auth, async (user) => {
    const seq = ++authCheckSeq;

    if (user) {
      await evaluateAuthenticatedUser(user, seq);
    } else {
      elements.loadingOverlay.classList.add("hidden");
      elements.userEmail.textContent = "";
      elements.appView.classList.add("hidden");
      elements.authView.classList.remove("hidden");
      showVerifyBox("");
      onUserChange(null);
    }
  });

  return { forceSignOutWithError };
}
