# 학과 업무 매니저

별도의 빌드 도구 없이 순수 웹 기술(**HTML5 + CSS3 + Vanilla JS ES Modules**)과 **FullCalendar**, **Firebase v10+ Modular SDK(CDN)**로 구축한 학과 업무 관리 웹 애플리케이션입니다.

## 주요 기능

- **이메일/비밀번호 인증**: Firebase Authentication 기반 회원가입, 로그인, 로그아웃 및 세션 유지
- **권한 기반 데이터 관리**:
  - `tasks` 컬렉션: 사용자별(`uid`) 격리 (본인 업무만 조회/수정/삭제)
  - `guides` 컬렉션: 가입한 모든 사용자에게 공유 열람 허용, 수정 및 삭제는 작성자(`uid`) 또는 관리자(**마스터**·**매니저**)만 가능
  - `users` / `manager_emails` 컬렉션: 회원가입·로그인 시 사용자 계정 자동 동기화, **마스터(`0427paul@gmail.com`)** 전용 계정 조회/검색 및 매니저 권한 부여·회수 지원
- **업무 캘린더 & 리스트**:
  - **FullCalendar (월간 기본 / 주간 / 목록)** 연동, 일정 클릭 시 상세 보기, 날짜 클릭 시 빠른 업무 등록
  - 분할 / 캘린더 단독 / 리스트 단독 보기 전환
  - 상태(예정 · 진행 중 · 완료), 우선순위, 태그, 검색어 필터 및 마감일/우선순위 정렬 (미완료 업무 우선 상단 정렬, 완료 업무 하단 이동)
  - D-Day 계산 및 요약 통계 대시보드
- **공유 태그 기반 업무 가이드 연동**:
  - 업무별 처리 절차·주의사항·참고 링크를 태그와 함께 매뉴얼로 공유 관리 (전체 구성원 열람, 작성자 또는 마스터/매니저가 수정·삭제)
  - 업무 상세 화면에서 **동일한 태그를 가진 업무 가이드**를 자동 매칭해 바로 열람 가능
  - 가이드 상세 화면에서도 연결된 업무 목록을 역방향으로 확인하고 바로 이동 가능
- **태그 기반 AI 업무 도우미 (RAG)**:
  - Google AI Studio API 키를 브라우저에 등록(Firebase 미저장)한 뒤 업무 내용과 관련 태그를 선택하면 일치하는 업무 가이드를 자동 검색해 Gemini API로 구조화된 답변(업무 요약·진행 절차·필요한 서류·주의사항·참고 가이드) 생성
  - 업무 상세 화면의 `AI 업무 답변 받기` 버튼으로 해당 업무의 제목·내용·태그를 바로 질문에 연동 가능
- **샘플 데이터 원클릭 추가**: 상단 `샘플 추가` 버튼으로 학과 업무·가이드 예시 데이터를 바로 체험 가능

---

## 폴더 구조

```text
.
├── .github/
│   └── workflows/
│       ├── deploy.yml                # main 푸시 시 검증 + Hosting & Firestore 규칙 자동 배포
│       └── preview.yml               # PR 생성 시 Hosting 미리보기 채널 자동 배포
├── scripts/
│   └── check.mjs                     # 배포 전 정적 검증 (JSON, JS 문법, DOM ID 일치)
├── .gitignore
├── firebase.json                     # Firebase Hosting & Firestore 배포 설정
├── firestore.rules                   # uid 및 권한(마스터/매니저) 기반 Firestore 보안 규칙
├── firestore.indexes.json            # Firestore 인덱스 설정
├── README.md
└── public/
    ├── index.html                    # 메인 앱 HTML (FullCalendar CDN + ES Module 진입점)
    ├── css/
    │   └── style.css                 # 반응형 스타일시트
    └── js/
        ├── firebase-config.example.js # Firebase 설정 템플릿
        ├── firebase-config.js        # 실제 Firebase 초기화 및 설정 모듈
        ├── auth.js                   # 회원가입 / 로그인 / 세션 관리
        ├── admin.js                  # 권한 동기화 및 마스터 전용 계정/권한 관리
        ├── format.js                 # 텍스트 서식 렌더링 및 태그 파싱
        ├── tasks.js                  # 업무 CRUD, FullCalendar & 리스트 관리
        ├── guides.js                 # 업무 가이드 CRUD & 태그 연동
        ├── rag.js                    # 태그 기반 RAG 가이드 검색 & Google AI Studio(Gemini) 연동
        └── app.js                    # 앱 진입점, 탭/모달/모듈 연동
```

---

## 1. Firebase 콘솔 설정

1. [Firebase 콘솔](https://console.firebase.google.com/)에서 새 프로젝트를 생성합니다.
2. **Authentication** 메뉴로 이동해 시작하기를 누른 뒤 **Sign-in method**에서 **이메일/비밀번호(Email/Password)** 제공업체를 활성화합니다.
3. **Firestore Database** 메뉴에서 데이터베이스를 생성합니다(리전: `asia-northeast3 (Seoul)` 권장).
4. **프로젝트 설정(톱니바퀴) > 일반 > 내 앱**에서 **웹 앱(`</>`)**을 등록하고 표시되는 `firebaseConfig` 객체를 복사합니다.

---

## 2. `firebase-config.js` 작성

`public/js/firebase-config.example.js`를 참고하여 `public/js/firebase-config.js`의 `firebaseConfig` 값을 본인의 프로젝트 설정으로 교체합니다.

```js
export const firebaseConfig = {
  apiKey: "실제_API_KEY",
  authDomain: "your-project-id.firebaseapp.com",
  projectId: "your-project-id",
  storageBucket: "your-project-id.appspot.com",
  messagingSenderId: "실제_SENDER_ID",
  appId: "실제_APP_ID",
};
```

> 참고: `public/js/firebase-config.js`에 실제 설정값을 넣지 않은 상태로 앱을 열면 상단에 설정 안내 배너가 표시됩니다.

---

## 3. Firestore 보안 규칙 적용

프로젝트 루트의 `firestore.rules` 파일에 사용자별(`uid`) 격리 규칙이 작성되어 있습니다.

- Firebase CLI로 배포 시 `firebase deploy --only firestore:rules` 명령으로 바로 적용됩니다.
- 또는 Firebase 콘솔의 **Firestore Database > 규칙** 탭에 `firestore.rules` 내용을 그대로 붙여넣고 **게시**할 수 있습니다.

---

## 4. 로컬 테스트 방법

ES Modules(`type="module"`)는 보안 정책(CORS)상 HTML 파일을 직접 더블클릭(`file://`)하면 동작하지 않습니다. 아래 방법 중 하나로 로컬 HTTP 서버를 실행하세요.

### 방법 A: `npx serve` 사용
```bash
npx serve public
```
터미널에 출력되는 주소(예: `http://localhost:3000`)로 브라우저에서 접속합니다.

### 방법 B: VS Code Live Server 확장 사용
1. VS Code에서 `Live Server` 확장을 설치합니다.
2. `public/index.html`을 열고 우클릭 > **Open with Live Server**를 선택합니다.

### 방법 C: Python 내장 서버 사용
```bash
python3 -m http.server 8000 --directory public
```
브라우저에서 `http://localhost:8000`으로 접속합니다.

---

## 5. Firebase Hosting 배포 방법

1. Firebase CLI 설치 및 로그인:
   ```bash
   npm install -g firebase-tools
   firebase login
   ```
2. 프로젝트 연결 (프로젝트 루트 디렉토리에서 실행):
   ```bash
   firebase use --add
   ```
   생성한 Firebase 프로젝트를 선택하고 별칭(예: `default`)을 지정합니다.
3. Hosting 및 Firestore 보안 규칙 배포:
   ```bash
   firebase deploy
   ```
   (Hosting만 배포하려면 `firebase deploy --only hosting`, Firestore 규칙만 배포하려면 `firebase deploy --only firestore:rules`를 실행합니다.)

---

## 6. GitHub Actions CI/CD 설정 (자동 배포 및 버전 관리)

`main` 브랜치에 코드를 푸시하면 `.github/workflows/deploy.yml`이 자동으로 정적 검증(`node scripts/check.mjs`) 후 **Firebase Hosting + Firestore 규칙·인덱스**를 함께 배포합니다. PR을 열면 `.github/workflows/preview.yml`이 7일간 유지되는 **미리보기 URL**을 PR 댓글로 자동 생성합니다.

### 최초 1회 설정 방법

1. **Firebase 서비스 계정 비공개 키 발급**
   - Firebase 콘솔 → **프로젝트 설정(톱니바퀴) > 서비스 계정 > 새 비공개 키 생성**을 클릭해 JSON 파일을 다운로드합니다.
2. **GitHub Repository Secret 등록**
   - GitHub 저장소 → **Settings > Secrets and variables > Actions > New repository secret**
   - Name: `FIREBASE_SERVICE_ACCOUNT`
   - Secret: 다운로드한 JSON 파일의 전체 내용을 붙여넣고 저장합니다.
   - *(보안을 위해 등록이 끝나면 로컬 PC에 다운로드한 JSON 키 파일은 즉시 삭제하세요.)*
3. **Git 초기화 및 GitHub 푸시**
   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/<본인ID>/<레포지토리명>.git
   git push -u origin main
   ```
   푸시 직후 GitHub 저장소의 **Actions** 탭에서 자동 배포 진행 상황을 확인할 수 있습니다.

### 버전 관리 및 이전 버전 복구(롤백)
- **버전 태그 기록**: 안정적인 배포 시점마다 `git tag v1.0.0 && git push origin v1.0.0`으로 기록해 두면 추적이 쉽습니다.
- **즉시 롤백 (Hosting)**: Firebase 콘솔 → **Hosting > 릴리스 기록**에서 이전 버전을 선택해 **롤백(Rollback)**을 클릭합니다.
- **코드 기준 롤백 (Hosting + Firestore 규칙 포함)**:
  ```bash
  git revert <문제가_된_커밋_해시>
  git push origin main
  ```
  `main`에 푸시되면 이전 버전의 웹 앱과 Firestore 규칙이 자동으로 재배포됩니다.
  *(또는 GitHub **Actions > Deploy to Firebase > Run workflow**에서 특정 태그/브랜치를 선택해 수동 재배포할 수도 있습니다.)*
