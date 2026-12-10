// 배포 전 정적 검증 스크립트 (JSON 설정, JS 문법, HTML-JS DOM ID 일치 확인)

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
let hasError = false;

function fail(message) {
  console.error(`[FAIL] ${message}`);
  hasError = true;
}

function ok(message) {
  console.log(`[OK] ${message}`);
}

// 1. Firebase JSON 설정 파일 검증
for (const relPath of ["firebase.json", ".firebaserc", "firestore.indexes.json"]) {
  const fullPath = path.join(rootDir, relPath);
  try {
    JSON.parse(fs.readFileSync(fullPath, "utf8"));
    ok(`${relPath} JSON 형식 확인`);
  } catch (error) {
    fail(`${relPath} 파싱 실패: ${error.message}`);
  }
}

// 2. firestore.rules 존재 확인
const rulesPath = path.join(rootDir, "firestore.rules");
if (!fs.existsSync(rulesPath) || !fs.readFileSync(rulesPath, "utf8").trim()) {
  fail("firestore.rules 파일이 없거나 비어 있습니다.");
} else {
  ok("firestore.rules 파일 확인");
}

// 3. public/index.html 및 public/js/*.js 검증
const htmlPath = path.join(rootDir, "public", "index.html");
const html = fs.readFileSync(htmlPath, "utf8");
const jsDir = path.join(rootDir, "public", "js");
const jsFiles = fs
  .readdirSync(jsDir)
  .filter((name) => name.endsWith(".js") && name !== "firebase-config.example.js")
  .sort();

for (const fileName of jsFiles) {
  const fullPath = path.join(jsDir, fileName);

  // Node 문법 검사
  try {
    execFileSync(process.execPath, ["--check", fullPath], { stdio: "pipe" });
  } catch (error) {
    fail(`public/js/${fileName} 문법 오류:\n${error.stderr?.toString() || error.message}`);
    continue;
  }

  // getElementById 참조 ID가 index.html에 존재하는지 확인
  const code = fs.readFileSync(fullPath, "utf8");
  const ids = [...code.matchAll(/getElementById\(\s*["']([^"']+)["']\s*\)/g)].map(
    (match) => match[1]
  );
  const missingIds = [...new Set(ids)].filter((id) => !html.includes(`id="${id}"`));
  if (missingIds.length) {
    fail(`public/js/${fileName}에 존재하지 않는 DOM ID 참조: ${missingIds.join(", ")}`);
  } else {
    ok(`public/js/${fileName} 문법 및 DOM ID(${ids.length}건) 확인`);
  }
}

// 4. firebase-config.js 플레이스홀더 체크
const configPath = path.join(rootDir, "public", "js", "firebase-config.js");
if (!fs.existsSync(configPath)) {
  fail("public/js/firebase-config.js 파일이 없습니다.");
} else {
  const configText = fs.readFileSync(configPath, "utf8");
  if (configText.includes("YOUR_API_KEY") || configText.includes("YOUR_PROJECT_ID")) {
    fail("public/js/firebase-config.js에 아직 예시 플레이스홀더가 남아 있습니다.");
  } else {
    ok("public/js/firebase-config.js 설정 확인");
  }
}

if (hasError) {
  process.exit(1);
}

console.log("\n모든 배포 전 검증을 통과했습니다.");
