# 개인 프로젝트 개발 환경 설정 가이드라인 (Linux + VS Code + GitHub + Firebase)

> 새 개인 프로젝트를 시작할 때마다 동일한 표준 환경으로 빠르게 세팅하고, 현업 방식에 가깝게 안전하게 개발·검증·배포하기 위한 재사용 체크리스트입니다.

---

## 1. 기본 개발 환경 (OS · 에디터 · 런타임)

### 권장 스택
- **OS / 터미널**: Linux (또는 Windows WSL2 Ubuntu) + `bash`
- **에디터**: Visual Studio Code (WSL 사용 시 *Remote - WSL* 확장으로 Linux 폴더를 직접 열기)
- **필수 CLI 도구**:
  - `git`: 버전 관리
  - `node` (LTS 버전 권장, v20/v22+) & `npm`: 프론트엔드/스크립트 실행
  - `firebase-tools`: Firebase Hosting / Firestore / Functions / Emulator 관리
  - *(선택)* `gh` (GitHub CLI): 터미널에서 PR 생성 및 Actions 확인

### 설치 상태 한 번에 확인
```bash
git --version
node -v
npm -v
firebase --version
```

### 추천 VS Code 확장 (Extensions)
- **GitLens** 또는 기본 Source Control: 변경 이력·라인별 커밋 확인
- **Prettier - Code formatter**: 저장 시 코드 스타일 자동 정렬
- **ESLint**: JavaScript/TypeScript 잠재 버그·문법 오류 실시간 표시
- **Error Lens**: 오류/경고 메시지를 코드 줄 옆에 즉시 표시

---

## 2. 새 프로젝트 초기 세팅 체크리스트 (0 → 첫 커밋)

### Step 1. 표준 폴더 구조 잡기
프로젝트 규모가 작더라도 초반부터 역할별 폴더를 나눠 두면 유지보수가 쉬워집니다.

```text
my-project/
├── .github/
│   └── workflows/
│       ├── preview.yml       # PR 시 자동 검증 + 미리보기 URL 배포
│       └── deploy.yml        # main 반영 시 자동 검증 + 운영 배포
├── public/                   # 정적 웹 파일 (또는 Vite 사용 시 src/)
│   ├── index.html
│   ├── css/
│   └── js/
├── scripts/
│   └── check.mjs             # 배포 전 자동 검증 스크립트 (문법/설정 체크)
├── eval/                     # (AI/RAG 기능 포함 시) 평가 질문셋 및 벤치마크
├── .gitignore                # 비밀키·캐시·로그 커밋 차단 (필수)
├── firebase.json             # Hosting / Rules / 캐시 헤더 설정
├── firestore.rules           # DB 접근 권한 보안 규칙
├── README.md                 # 프로젝트 소개 및 실행 방법
└── CICD.md                   # 프로젝트별 배포/운영 메모
```

### Step 2. Git 초기화 및 사용자 정보 설정
```bash
mkdir my-project && cd my-project
git init -b main

# 프로젝트(또는 전역) Git 계정 설정 (GitHub 가입 이메일과 일치시키기)
git config user.name "본인 닉네임"
git config user.email "github-email@example.com"
```

### Step 3. `.gitignore` 먼저 작성 (비밀키 유출 방지 최우선!)
**첫 커밋을 하기 전에 반드시 `.gitignore`부터 만듭니다.**

```gitignore
# 환경 변수 및 비밀키 (절대 커밋 금지)
.env
.env.*
*firebase-adminsdk*.json
service-account*.json
serviceAccount*.json
credentials*.json

# Firebase 캐시 및 로그
.firebase/
firebase-debug.log*
firestore-debug.log*
ui-debug.log*

# Node 의존성 및 빌드 결과물
node_modules/
dist/
npm-debug.log*

# OS / 에디터 설정
.DS_Store
Thumbs.db
.vscode/
.idea/
```

### Step 4. GitHub 저장소 생성 및 최초 푸시
```bash
git add .
git commit -m "chore: 초기 프로젝트 구조 설정"
git remote add origin https://github.com/<아이디>/<저장소명>.git
git push -u origin main
```

---

## 3. 현업 스타일 Git 작업 흐름 (브랜치 + PR 습관화)

혼자 개발하더라도 `main`에 바로 `push`하는 대신 **브랜치 → PR → 미리보기 확인 → Merge** 흐름을 습관화하면 실수로 운영 서비스를 망가뜨리는 일을 막을 수 있습니다.

### 기본 작업 사이클
```bash
# 1. 최신 main 기준으로 새 작업 브랜치 생성
git checkout main
git pull origin main
git checkout -b feat/new-feature

# 2. 코드 수정 및 로컬 검증
node scripts/check.mjs

# 3. 변경 내용 확인 후 커밋
git status
git diff
git add .
git commit -m "feat: 새 기능 추가"

# 4. 원격 저장소에 브랜치 푸시
git push -u origin feat/new-feature

# 5. GitHub에서 Pull Request(PR) 생성
#    -> Actions 자동 검증 통과 확인
#    -> 자동 생성된 Preview URL에서 실제 동작 테스트
#    -> 이상 없으면 Merge -> main 자동 운영 배포!

# 6. Merge 완료 후 로컬 정리
git checkout main
git pull origin main
git branch -d feat/new-feature
```

### 커밋 메시지 규칙 (Conventional Commits)
| 접두사 | 용도 | 예시 |
|---|---|---|
| `feat:` | 새로운 기능 추가 | `feat: 마스터 계정 권한 관리 탭 추가` |
| `fix:` | 버그 수정 | `fix: 모바일 화면 탭 전환 오류 수정` |
| `refactor:` | 동작 변화 없는 코드 구조 개선 | `refactor: 검색 점수 계산 함수 분리` |
| `docs:` | 문서 수정 (`README.md` 등) | `docs: CI/CD 배포 절차 정리` |
| `chore:` | 설정, 빌드, 워크플로우 변경 | `chore: gitignore에 임시 스냅샷 추가` |

### 실수했을 때 되돌리기 치트시트
```bash
# 아직 add/commit 안 한 특정 파일의 수정 취소
git restore 파일경로

# 이미 push한 커밋을 안전하게 취소 (이력을 유지하며 반대 커밋 생성 - 권장)
git revert <커밋해시>

# 과거 커밋 로그 한 줄씩 보기
git log --oneline -n 10
```

---

## 4. Firebase + GitHub Actions CI/CD 표준 세팅

### 1) 로컬 확인 방법 (배포 전 필수)
- **정적 파일만 확인**: `npx serve public` 또는 VS Code Live Server
- **Firebase Hosting + Firestore 규칙까지 로컬 테스트**: `firebase emulators:start`
- **자동 문법/설정 검증**: `node scripts/check.mjs`

### 2) 브라우저 캐시 꼬임 방지 (`firebase.json`)
빌드 도구(Vite 등) 없이 정적 HTML/JS를 배포할 때 가장 흔한 사고는 **"HTML은 새 버전인데 JS가 브라우저 캐시 구버전으로 로딩되는 현상"**입니다. `firebase.json`에 반드시 캐시 제어 헤더를 넣습니다.

```json
{
  "hosting": {
    "public": "public",
    "headers": [
      {
        "source": "**/*.@(html|js|css)",
        "headers": [
          { "key": "Cache-Control", "value": "no-cache" }
        ]
      }
    ]
  }
}
```
*(추가로 주요 스크립트에 `?v=YYYYMMDD-1` 쿼리스트링을 붙이거나, 추후 Vite를 도입하면 해시 파일명으로 자동 해결됩니다.)*

### 3) GitHub Actions 자동 배포 시 자주 겪는 함정 체크
- **프로젝트 ID & 계정 일치 확인**: `firebase projects:list`로 현재 로그인한 Google 계정과 `.firebaserc`의 프로젝트 ID·GCP 프로젝트 번호가 정확히 일치하는지 확인합니다.
- **서비스 계정 IAM 권한 확인 (403 오류 방지)**:
  - GitHub Secrets(`FIREBASE_SERVICE_ACCOUNT`)에 등록하는 서비스 계정(`firebase-adminsdk-...`)이 **해당 실제 프로젝트 소속**인지 확인합니다.
  - Hosting + Firestore Rules를 함께 배포하려면 GCP IAM에서 최소 **`Firebase Admin`(`roles/firebase.admin`)** 과 **`Service Usage Consumer`(`roles/serviceusage.serviceUsageConsumer`)** 권한이 필요합니다.
- **시크릿 관리 원칙**: 서비스 계정 JSON 파일은 GitHub Secrets에 등록한 직후 로컬에서 삭제하거나 `.gitignore`로 영구 차단합니다.

---

## 5. AI / LLM & RAG 개발 가이드라인 (구축 · Tracing · Evaluation)

일반 소프트웨어는 *"코드가 에러 없이 돌아가면 성공"*이지만, LLM/RAG는 **에러 없이 그럴듯한 오답(환각)을 낼 수 있기 때문에** **체계적인 초기 구축(1~4단계)** 과 **운영·검증(`Tracing` + `Evaluation`)** 을 한 흐름으로 묶어 진행해야 합니다.

### 1) RAG 처음부터 만들기: 표준 구축 5단계
1. **데이터 수집·정제 (Ingestion)**
   - 원본 문서(PDF, 표, 병합셀, 결재선, 예외 조항)의 수치·조건이 깨지지 않도록 **무손실 Markdown**으로 정제합니다.
   - 문서가 적으면(수십 건) 직접 검수해 품질을 극대화하고, 수백~수천 장 이상이면 `LlamaParse`, `Docling`, `Upstage Document Parse` 등 전용 파서를 도입합니다.
2. **문서 단위(청킹) & 메타데이터/태그 설계**
   - 단순 글자 수 자르기보다 **업무 상황·주제 단위**로 의미가 완결되게 나눕니다.
   - 검색 정확도를 좌우하는 **정규 태그(예산, 금액 구간, 품목, 절차 등)** 와 카테고리 체계를 먼저 통일합니다.
3. **규모에 맞는 검색 전략 선택 (Retrieval)**
   - **문서 30~50건 이하 (소규모)**: 전체 직접 참조 또는 **규칙 기반(태그 IDF·키워드) + 2단계 AI 목차 라우터** 조합 *(정확한 수치·예외 규정에 강함)*
   - **문서 수백 건 이상 (중·대규모)**: **하이브리드 검색(키워드 BM25 + 벡터 임베딩)** + **Reranker(Cohere/BGE)** 조합
   - *주의*: 규정·금액·결재선처럼 글자 하나에 의미가 갈리는 도메인은 순수 벡터 유사도만 믿지 말고 반드시 키워드/태그/규칙을 결합합니다.
4. **프롬프트 설계 (Generation)**
   - 핵심 4원칙: ① 제공 문서 근거 우선 ② 문서에 없는 내용은 지어내지 않고 *"확인 필요"* 명시 ③ 문서 간 내용 충돌 시 임의 생략 금지·병기 ④ 질문과 무관한 고정 서식 강제 지양(적응형 답변)
5. **Tracing · Evaluation 반복 개선 (LLMOps)**
   - 아래 3)~6) 항목에 따라 실제 호출 기록을 추적하고 정답셋으로 성능을 수치화하며 개선합니다.

### 2) 기본 보안 및 API 안정성
- **API 키 보안**: 소스코드·문서·Git 커밋·외부 채팅에 절대 남기지 않습니다. 로컬에서는 환경 변수(`export GEMINI_API_KEY=...`) 또는 `.env` 파일(`.gitignore` 등록 필수)로만 주입하고, 다수 사용자에게 공용 키를 제공할 때는 **Cloud Functions / Cloud Run 백엔드 프록시 + Secret Manager**로 전환합니다.
- **모델 변경·오류 방어**: 모델 ID 하드코딩 대신 **API로 사용 가능한 모델 목록을 동적 조회**하고, `400/401/403`(키/권한), `402`(크레딧 소진), `404`(종료된 모델), `429`(호출 한도 초과 → 대기 후 재시도)를 명확히 분기 처리합니다.

### 3) RAG 문제 해결 3단계 원인 분류 (Error Analysis)
답변이 불만족스러울 때는 감으로 프롬프트만 고치지 말고, 먼저 **어느 층의 문제인지**부터 분리합니다.
1. **데이터 문제 (Data/Ingestion)**: 원본 문서(PDF 등)의 표·수치·예외 규정이 지식 베이스에 누락되거나 깨져서 들어간 경우
2. **검색 문제 (Retrieval)**: 문서는 있는데 질문에 필요한 문서가 Top-K 안에 못 뽑힌 경우 *(Retrieval Recall 점검)*
3. **생성 문제 (Generation)**: 필요한 문서가 다 들어갔는데도 LLM이 빠뜨리거나, 모순을 임의 생략하거나, 너무 장황하게 답한 경우 *(프롬프트·모델 점검)*

### 4) LLM Tracing (추적·관측) — "내부에서 무슨 일이 일어났는지 기록하기"
- **무엇을 기록할 것인가**: `[사용자 질문 + 태그]` → `[1단계 라우터/검색 결과 ID·점수]` → `[최종 프롬프트 크기·토큰]` → `[LLM 응답·지연시간(ms)·오류]` → `[사용자 피드백(👍/👎)]`
- **규모별 선택**:
  - **초경량(백엔드 없는 Firebase 앱)**: 별도 서버를 띄우기보다 답변 하단 `👍/👎` 피드백과 참조 문서 ID·모드·지연시간을 Firestore(`rag_logs` / `rag_feedback`)에 가볍게 저장
  - **백엔드 포함 프로젝트(추천)**: **LangFuse** *(오픈소스, 순수 API 호출에도 SDK 몇 줄로 연동, 무료 클라우드/셀프호스팅 + 프롬프트 버전 관리 지원)*
  - **LangChain / LangGraph 중심 프로젝트**: **LangSmith** *(환경변수 설정만으로 체인 전 단계 자동 추적)*

### 5) LLM Evaluation (정량 평가) — "바꿨을 때 진짜 좋아졌는지 숫자로 검증하기"
- **평가셋 구축 (`eval/dataset.json`)**: 실제 자주 틀리거나 까다로운 질문 10~30개로 시작해, **복합 질문 · 경계 수치 · 부정어(금지 항목) · 태그 누락 · 환각 유도(문서에 없는 정보 질문)** 유형을 골고루 넣습니다.
- **필수 측정 지표 5가지**:
  1. **검색 재현율 (Retrieval Recall)**: 정답에 필요한 핵심 문서가 빠짐없이 검색되었는가?
  2. **팩트 체크율 (Deterministic Fact Check)**: 필수 수치·담당자·서류·예외 규정이 답변에 포함되었는가?
  3. **LLM-as-a-Judge 정확도·간결성**: 원문 정답 대비 정확도와 불필요한 군더더기 여부
  4. **환각 발생 건수 (Hallucination)**: 문서에 없는 수치·규정을 지어냈는가? *(0건 목표)*
  5. **응답 속도(Latency) & 토큰 사용량**: 실사용 체감 속도와 API 비용 효율
- **규모별 평가 도구**:
  - **소규모/직접 제어**: 프로젝트 내 `eval/run_eval.mjs` (중간 저장 + `--resume` 이어받기 필수)
  - **프롬프트·모델 A/B 비교 자동화**: **Promptfoo** (설정 파일 기반으로 여러 모델·프롬프트 일괄 비교)
  - **대규모 RAG 품질 지표 자동화**: **RAGAS** / **DeepEval** (Faithfulness, Context Recall, Answer Relevancy)

### 6) RAG 개선 선순환 (Feedback Flywheel)
```text
[1. 실제 사용 & Tracing] → [2. 👎 실패 질문 수집] → [3. 원인 분류(데이터/검색/프롬프트)]
          ↑                                                          ↓
[5. 배포 & 모니터링]   ←   [4. eval 평가셋에 추가 후 수정·재검증(회귀 방지)]
```

---

## 6. 프로젝트 성장 단계별 업그레이드 로드맵

처음부터 모든 현업 도구를 도입할 필요는 없습니다. 프로젝트가 커지는 시점에 맞춰 아래 순서로 확장하세요.

| 단계 | 프로젝트 성격 | 개발·배포 구성 | AI / LLMOps 구성 |
|---|---|---|---|
| **Stage 1 (현재)** | 1인 MVP · 소규모 내부 도구 | Linux/WSL + VS Code + Vanilla JS + Firebase + GitHub Actions(Preview/Deploy) + `scripts/check.mjs` | 자체 `eval/` 정답셋 벤치마크 + *(선택)* Firestore `👍/👎` 피드백 수집 |
| **Stage 2 (확장기)** | 기능 증가 · 팀 협업 시작 | **Vite + TypeScript** + **ESLint/Prettier** + **`dev`/`prod` 프로젝트 분리** + GitHub **Branch Protection** | **Promptfoo**(프롬프트/모델 A/B 평가) + 문서 증가 시 **하이브리드 검색(BM25+벡터) & Reranker** |
| **Stage 3 (서비스화)** | 다수 실사용자 · 외부 공개 | **Cloud Functions / Cloud Run 백엔드 프록시** + **Vitest / Playwright** + **Sentry / Cloud Logging** | **LangFuse**(실시간 Tracing · 프롬프트 버전 관리 · 사용자 피드백 루프) + **RAGAS** 자동 회귀 테스트 |

---

## 7. 새 프로젝트 시작 전 1분 최종 점검표

- [ ] `.gitignore`에 `.env*`, 서비스 계정 JSON, 캐시/임시 파일이 등록되어 있는가?
- [ ] `git config user.email`이 GitHub 계정 이메일과 일치하는가?
- [ ] 로컬 미리보기 실행 방법과 `check` 검증 스크립트가 준비되어 있는가?
- [ ] GitHub Actions에 **PR 미리보기(`preview.yml`)** 와 **운영 배포(`deploy.yml`)** 가 분리되어 있는가?
- [ ] `main`에 직접 푸시하지 않고 `feat/...` 브랜치 + PR 흐름으로 작업할 준비가 되었는가?
- [ ] *(AI/RAG 프로젝트인 경우)* 핵심 질문 10개 이상의 **Evaluation 평가셋**과 실패 사례를 추적할 **Tracing/피드백 수집 경로**를 설계했는가?
