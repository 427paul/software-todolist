# GitHub Actions CI/CD 및 버전 관리 가이드

이 문서는 **학과 업무 매니저(`software-todolist`)** 프로젝트의 GitHub 연동, 자동 검증 및 Firebase 자동 배포(CI/CD), 그리고 버전 관리·롤백 방법을 정리한 가이드입니다.

---

## 1. 전체 CI/CD 흐름

```mermaid
flowchart LR
    A["로컬 코드 수정"] --> B{"GitHub Push 대상"}
    B -->|"PR 생성 (feature -> main)"| C["preview.yml 실행"]
    C --> D["정적 검증 (scripts/check.mjs)"]
    D --> E["Firebase Hosting 미리보기 URL 생성 (7일 유지)"]
    B -->|"main 브랜치 Push / PR Merge"| F["deploy.yml 실행"]
    F --> G["정적 검증 (scripts/check.mjs)"]
    G --> H["Firebase 실서비스 자동 배포\n(Hosting + firestore.rules + indexes)"]
```

- **`main` 브랜치 푸시 시**: 검증 통과 후 **웹 화면(Hosting) + Firestore 보안 규칙 + 인덱스**가 한 번에 실서비스에 자동 배포됩니다.
- **PR 생성 시**: 실서비스에 영향을 주지 않는 **미리보기 URL(Preview Channel)**이 PR 댓글로 자동 생성됩니다.
- **검증 실패 시**: JS 문법 오류, 누락된 DOM ID, 잘못된 JSON 설정이 발견되면 배포가 자동 중단되어 장애를 예방합니다.

---

## 2. CI/CD 구성 파일

| 파일 | 역할 |
|---|---|
| `.github/workflows/deploy.yml` | `main` 푸시 또는 수동 실행(`workflow_dispatch`) 시 검증 후 Hosting·Firestore 규칙·인덱스 배포 |
| `.github/workflows/preview.yml` | `main` 대상 PR 생성 시 검증 후 7일간 유지되는 Hosting 미리보기 채널 배포 |
| `.github/workflows/sync-bigquery.yml` | 매일 새벽 1시(KST) 또는 수동 실행 시 Firestore 전체 컬렉션을 BigQuery(`dept_warehouse`)로 자동 동기화 |
| `scripts/check.mjs` | 배포 전 정적 검증 스크립트 (JSON 파싱, JS 문법 검사, HTML-JS DOM ID 일치 확인) |
| `scripts/sync_firestore_to_bq.mjs` | Firestore 5개 컬렉션(`guides`, `tasks`, `users`, `manager_emails`, `rag_logs`)을 BigQuery로 적재하는 동기화 스크립트 |
| `.gitignore` | `.firebase/`, `npm.txt`, `.env`, 서비스 계정 키(`*firebase-adminsdk*.json` 등), 임시 평가 캐시 커밋 차단 |

---

## 3. 최초 1회 설정 방법

### 3-1. Firebase 서비스 계정 키 발급 및 배포 권한(IAM) 추가
1. [Firebase 콘솔](https://console.firebase.google.com/)에서 `software-todolist` 프로젝트를 엽니다.
2. **프로젝트 설정(톱니바퀴) > 서비스 계정** 탭으로 이동합니다.
3. **새 비공개 키 생성** 버튼을 클릭해 JSON 키 파일을 다운로드합니다.
4. **배포용 IAM 권한 추가 (중요)**: 최신 Firebase 프로젝트의 기본 서비스 계정(`firebase-adminsdk-fbsvc@...`)에는 Hosting·Firestore 규칙 배포 권한이 빠져 있습니다. [Google Cloud IAM 콘솔](https://console.cloud.google.com/iam-admin/iam?project=software-todolist)에서 해당 서비스 계정의 **수정(연필 아이콘)**을 눌러 아래 역할을 추가 후 저장합니다.
   - 간편 설정: **`Firebase 관리자`** (`roles/firebase.admin`) + **`Service Usage Consumer`** (`roles/serviceusage.serviceUsageConsumer`)
   - BigQuery 자동 동기화(`sync-bigquery.yml`) 사용 시 추가: **`BigQuery 데이터 편집자`** (`roles/bigquery.dataEditor`) + **`BigQuery 작업 사용자`** (`roles/bigquery.jobUser`)
   - *(또는 최소 권한: `Firebase Hosting 관리자` + `Firebase 규칙 관리자` + `Cloud Datastore 색인 관리자`)*

> **주의**: 다운로드한 서비스 계정 JSON 파일은 프로젝트 전체 관리 권한을 가지므로 **절대 Git 저장소에 커밋하지 마세요.** GitHub Secret 등록 직후 로컬 PC에서 삭제하는 것을 권장합니다.

### 3-2. GitHub Repository Secret 등록
1. GitHub 저장소에서 **Settings > Secrets and variables > Actions**로 이동합니다.
2. **New repository secret** 버튼을 클릭합니다.
3. 아래와 같이 입력 후 저장합니다.
   - **Name**: `FIREBASE_SERVICE_ACCOUNT`
   - **Secret**: 3-1에서 다운로드한 JSON 파일의 **전체 내용** 붙여넣기

### 3-3. 로컬 Git 설정 및 첫 푸시
Git 커밋 작성자 이메일은 **GitHub 가입 이메일**로 설정해야 커밋 이력과 프로필(잔디)이 정상 연결됩니다.  
*(앱 내부의 Firebase 마스터 계정 `0427paul@gmail.com`과는 별개입니다.)*

```bash
# 로컬 Git 사용자 정보 설정 (최초 1회)
git config --global user.name "427paul"
git config --global user.email "427paul@naver.com"

# 저장소 초기화, 첫 커밋 및 푸시
git init
git add .
git commit -m "Initial commit: 학과 업무 매니저 + 마스터/매니저 권한 + CI/CD"
git branch -M main
git remote add origin https://github.com/427paul/software-todolist.git
git push -u origin main
```

---

## 4. 배포 전 사전 테스트 방법 (실서비스 반영 전 확인)

`main` 브랜치에 푸시하면 즉시 실서비스에 배포되므로, **배포 전에 반드시 아래 방법으로 동작을 먼저 확인**하는 것을 권장합니다.

### 4-1. 로컬 정적 검증 + 로컬 서버에서 즉시 테스트 (가장 빠름 · 추천)
실서비스(Hosting)에 전혀 영향을 주지 않고 내 PC 브라우저에서 화면과 기능(Firebase 로그인·Firestore 조회·AI 업무 도우미 등)을 바로 테스트할 수 있습니다.

```bash
# 1. 정적 검증 실행 (JS 문법, DOM ID, JSON 설정 확인)
node scripts/check.mjs

# 2. 로컬 HTTP 서버 실행 (둘 중 편한 방법 사용)
python3 -m http.server 8000 --directory public
# 또는
npx serve public
```

1. 브라우저에서 `http://localhost:8000` (또는 `serve` 출력 주소)로 접속해 변경된 기능을 직접 테스트합니다.
2. 테스트가 끝나면 터미널에서 `Ctrl + C`로 서버를 종료합니다.

> **참고**: 로컬 서버 테스트는 실제 Firebase 프로젝트(`software-todolist`)에 연결되어 동작합니다. 만약 `firestore.rules`를 수정한 경우에는 아직 Firebase에 반영되기 전 규칙이 적용되므로, 규칙 변경까지 테스트하려면 규칙을 먼저 배포(`firebase deploy --only firestore:rules`)하거나 배포 후 확인하세요.

### 4-2. GitHub PR 미리보기 URL로 테스트 (`preview.yml` 활용)
실제 Firebase Hosting 환경의 임시 인터넷 주소에서 먼저 검증하거나 다른 사람에게 공유해 확인받고 싶을 때 사용합니다.

```bash
# main이 아닌 새 작업 브랜치 생성 후 커밋·푸시
git checkout -b feat/new-feature
git add .
git commit -m "feat: 새 기능 추가"
git push -u origin feat/new-feature
```

1. GitHub 저장소에서 `feat/new-feature` → `main`으로 **Pull Request(PR)**를 생성합니다.
2. `.github/workflows/preview.yml`이 자동 실행되어 `node scripts/check.mjs` 검증 후 **실서비스에 영향 없는 임시 미리보기 URL(7일간 유지)**을 PR 댓글로 남겨줍니다.
3. 미리보기 URL에서 충분히 테스트합니다.
   - 수정할 부분이 있으면 같은 브랜치에서 코드를 수정하고 `git push`하면 미리보기 URL이 자동으로 업데이트됩니다.
   - 이상이 없으면 PR에서 **Merge pull request**를 클릭해 실서비스로 배포합니다.

---

## 5. 평소 개발 및 실서비스 자동 배포 방법

### 권장 흐름: `로컬 테스트 → PR 미리보기 → Merge 배포`
4-1(로컬 테스트)과 4-2(PR 미리보기)로 동작을 확인한 뒤 PR을 `main`에 **Merge**하면 `.github/workflows/deploy.yml`이 실행되어 실서비스에 자동 배포됩니다.

### 빠른 반영: `main`에 직접 푸시 (소규모 수정 시)
로컬 서버 테스트를 마친 간단한 수정이라면 `main`에 바로 푸시할 수도 있습니다.

```bash
node scripts/check.mjs
git add .
git commit -m "변경 내용 요약"
git push origin main
```

- 푸시(또는 PR Merge) 후 GitHub 저장소 상단 **Actions** 탭에서 `Deploy to Firebase` 워크플로우가 **초록색 체크(성공)**로 끝나면 실제 서비스(Hosting + `firestore.rules` + 인덱스)에 반영 완료입니다.

---

## 6. 버전 관리 및 이전 버전 복구(롤백)

### 6-1. 주요 배포 시점 태그로 기록하기
안정적인 배포가 완료될 때마다 Git 태그를 남겨두면 버전 추적이 쉬워집니다.

```bash
git tag v1.0.0
git push origin v1.0.0
```

### 6-2. 이전 버전으로 되돌리기 (3가지 방법)

1. **가장 빠른 즉시 롤백 (웹 화면 Hosting만)**
   - Firebase 콘솔 → **Hosting > 릴리스 기록**에서 이전 버전을 선택해 **롤백(Rollback)** 클릭
2. **코드와 Firestore 규칙까지 함께 롤백 (권장)**
   ```bash
   # 커밋 이력 확인
   git log --oneline -n 10

   # 문제가 된 커밋을 안전하게 되돌리는 새 커밋 생성 후 푸시
   git revert <문제가_된_커밋_해시>
   git push origin main
   ```
   `main`에 푸시되면 이전 상태의 웹 화면과 `firestore.rules`가 자동으로 재배포됩니다.
3. **GitHub Actions에서 특정 태그/브랜치 수동 재배포**
   - GitHub 저장소 → **Actions > Deploy to Firebase > Run workflow**
   - **Use workflow from**에서 원하는 브랜치나 태그(예: `v1.0.0`)를 선택해 실행

---

## 7. 자주 발생하는 오류 및 해결

### `error: src refspec main does not match any`
- **원인**: 파일이 `git add`만 되어 있고 아직 커밋(`git commit`)이 생성되지 않았거나, `git config user.name` / `user.email`이 비어 커밋이 실패한 경우입니다.
- **해결**:
  ```bash
  git config --global user.name "427paul"
  git config --global user.email "427paul@naver.com"
  git commit -m "Initial commit"
  git push -u origin main
  ```

### `Deploy Hosting, Firestore rules, and indexes` 단계에서 실패한 경우 (exit code 1)
- **원인**: 서비스 계정(`firebase-adminsdk-fbsvc@...`)에 Hosting·Firestore 규칙·인덱스 배포 IAM 권한이 부족합니다.
- **해결**: 3-1의 4번 항목대로 [Google Cloud IAM 콘솔](https://console.cloud.google.com/iam-admin/iam?project=software-todolist)에서 해당 서비스 계정에 **`Firebase 관리자`** 역할(또는 Hosting·규칙·색인 관리자)을 추가한 뒤 GitHub Actions에서 **Re-run all jobs**를 실행하세요.

### `FIREBASE_SERVICE_ACCOUNT secret이 설정되지 않았습니다`
- **원인**: GitHub 저장소에 `FIREBASE_SERVICE_ACCOUNT` Secret이 등록되지 않았거나 이름이 다릅니다.
- **해결**: 3-2 단계를 참고해 Secret 이름을 정확히 `FIREBASE_SERVICE_ACCOUNT`로 등록한 뒤 Actions를 다시 실행하세요.

### `Run pre-deploy validation` 단계에서 실패한 경우
- **원인**: JS 문법 오류, `public/index.html`에 없는 DOM ID 참조, 또는 JSON 설정 파일 문법 오류가 있습니다.
- **해결**: 로컬에서 `node scripts/check.mjs`를 실행하면 어느 파일의 어떤 항목이 문제인지 바로 확인할 수 있습니다.

---

## 8. 보안 체크리스트
- `public/js/firebase-config.js`의 웹 설정값은 브라우저에 공개되는 값이므로 저장소에 포함해도 되며, 데이터 보호는 `firestore.rules`가 담당합니다. (저장소는 **Private** 권장)
- **서비스 계정 비공개 키(JSON)**는 절대 커밋하지 않고 GitHub Secrets에만 보관합니다.
- 내부 참고용 문서(예: `guide/` 폴더의 PDF 등)를 저장소에 포함하지 않으려면 `.gitignore`에 해당 폴더를 추가한 뒤 커밋하세요.
