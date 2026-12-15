// 태그 기반 가이드 RAG 검색 및 Google AI Studio(Gemini) 업무 도우미 모듈

import { escapeHtml } from "./format.js";
import {
  TAG_GROUPS,
  classifyTagGroup,
  matchesTagSearch,
} from "./tag-taxonomy.js";

const STORAGE_API_KEY = "dept_manager_gemini_api_key";
const STORAGE_MODEL_KEY = "dept_manager_gemini_model";
const DEFAULT_MODEL = "gemini-3.8-flash";
const MAX_CONTEXT_CHARS = 90000;
const DEFAULT_MAX_GUIDES = 7;
const MIN_GUARANTEED_GUIDES = 2;
const RELATIVE_SCORE_CUTOFF = 0.28;
const ADAPTIVE_FAST_PATH_MAX_DOCS = DEFAULT_MAX_GUIDES;
const SMART_ROUTER_COMPACT_MAX = 5;

const FALLBACK_MODELS = [
  { id: "gemini-3.8-flash", label: "gemini-3.8-flash (추천)" },
  { id: "gemini-3.5-flash-lite", label: "gemini-3.5-flash-lite (빠름·경량)" },
  { id: "gemini-3.6-flash", label: "gemini-3.6-flash" },
  { id: "gemini-4-hydrogen", label: "gemini-4-hydrogen" },
  { id: "gemini-4-carbon", label: "gemini-4-carbon (고성능)" },
];

export const RAG_PROMPT_TEMPLATE = `당신은 대학 학과 행정업무를 지원하는 AI 업무 도우미입니다.

사용자의 질문에 답변할 때 반드시 제공된 참고 가이드 내용을 우선적으로 활용해야 합니다.

[답변 원칙]
- 참고 가이드에 명시된 내용을 근거로 정확하게 답변합니다.
- 가이드에 없는 내용을 사실처럼 만들어내지 않으며, 근거가 없는 항목은 확인이 필요하다고 명시합니다.
- 관련 가이드가 여러 개라면 질문에 필요한 내용만 선별·종합하여 답변합니다.
- 질문에 해당하는 단과대학·예산·품목의 규정만 추려 답하고, 질문하지 않은 타 단과대학 담당자 목록·무관한 예산 규정·일반 회계 마감 일정은 생략합니다.
- 질문에서 묻지 않은 불필요한 섹션이나 군더더기 설명은 넣지 말고, 표와 본문에 같은 내용을 중복 반복하지 않으며 질문 의도에 가장 알맞은 구조와 길이로 간결하고 실용적으로 답변합니다.
- 결재선을 안내할 때는 예산별 기본 결재선과 품목별 추가 협조 부서(재산관리과·구매과·전산운영과·건설개발과 등)를 실제 상신 순서대로 하나로 통합하되, 가이드에 명시된 결재자·협조자를 단 한 명도 생략하거나 '등'으로 축약하지 말고 전원 순서대로 기재합니다.
- 기안문이나 지출결의서 작성법을 물은 경우, 참고 가이드의 제목 예시·본문 항목·적요/사용내역·붙임 서류를 바로 복사·활용할 수 있게 구체적으로 제시합니다.
- 서로 다른 가이드의 내용이 충돌하면(예: 예산별 기획처 협조 금액 기준 차이, IR센터 협조 인원 구성 차이 등) 임의로 판단하거나 일부만 남기지 말고, 충돌 사실과 양쪽 기준의 전체 내용을 비교 제시한 뒤 확인 방법을 안내합니다.

[참고 가이드]
{{retrieved_guides}}

[사용자 질문]
{{user_question}}

[출력 지침]
- 고정된 양식에 억지로 맞추지 말고, 사용자 질문에 가장 적합한 소제목과 목록으로 자연스럽게 구성하세요.
- 답변 맨 마지막에만 실제로 참고한 가이드 제목을 간단히 나열하세요.`;

const QUICK_EXAMPLES = [
  {
    label: "학부 실험실습비 기자재 구매",
    tags: ["실험실습비", "기자재", "기안문", "결재선", "구매과"],
    question:
      "학부 실험실습비로 단가 50만원짜리 PC 본체 2대와 18만원짜리 모니터 2대를 함께 구매하려고 합니다. 결재선, 예산전용 여부, 구매 절차와 필수 첨부서류를 알려주세요.",
  },
  {
    label: "비교과 전문가 초청 특강",
    tags: ["비교과실험실습비", "강사료", "기안문", "지출결의서", "두드림"],
    question:
      "비교과 실험실습비로 외부 기업 임원(B급) 2시간 특강을 진행하려고 합니다. 두드림 일정, 기안 및 지출결의 결재선, 강사료 한도·원천징수, 필수 첨부서류를 정리해주세요.",
  },
  {
    label: "학과운영비 18만원 다과/소모품 법인카드",
    tags: ["학과운영비", "소모품", "법인카드", "20만원이하", "지출결의서"],
    question:
      "학과운영비로 18만원 상당의 회의 다과 및 소모품을 법인카드로 결제했습니다. 사전기안이 필요한지, Paperless 처리 방법과 적요·첨부서류·접수 마감일을 알려주세요.",
  },
];

function safeGetStorage(key) {
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function safeSetStorage(key, value) {
  try {
    if (value) {
      window.localStorage.setItem(key, value);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // localStorage 사용 불가 환경 무시
  }
}

// 배타적 예산 태그 그룹 (특정 예산 선택 시 타 예산 전용 가이드가 상위권을 점유하지 않도록 가중치 조정)
const BUDGET_TAG_KEYS = new Set([
  "실험실습비",
  "대학원실험실습비",
  "비교과실험실습비",
  "학과운영비",
  "saica 인센티브",
  "saica",
  "발전기금",
]);

// 금액 구간·범용 문서 태그 (0단계 로컬 검색 점수에는 보조 반영하되, 이 태그들만 자동 보강된 경우에는 1단계 AI 라우터 생략 허용)
const AUTO_ADDED_GENERIC_TAG_KEYS = new Set([
  "20만원이하",
  "300만원미만",
  "300만원이상",
  "500만원이상",
  "기안문",
  "결재선",
  "지출결의서",
  "첨부파일",
  "적요",
]);

/**
 * 사용자가 입력한 질문 본문에서 관련 있는 기존 태그를 실시간으로 추론·추천합니다 (API 호출 0).
 */
export function suggestTagsFromQuestion(questionText, allTags = []) {
  const text = String(questionText || "").trim();
  if (text.length < 3 || !allTags.length) return [];

  const lowerText = text.toLowerCase();
  const canonicalByLower = new Map(allTags.map((t) => [t.toLowerCase(), t]));
  const suggested = [];
  const seen = new Set();

  const addIfExists = (tagLower) => {
    const canonical = canonicalByLower.get(String(tagLower || "").toLowerCase());
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      suggested.push(canonical);
    }
  };

  // 1) 예산 종류 (더 구체적인 예산명이 우선, 부분 문자열 중복 방지)
  if (/(saica|사이카)/i.test(text)) {
    addIfExists("SAICA 인센티브");
  }
  if (/(비교과|두드림|dodream|cqi)/i.test(text)) {
    addIfExists("비교과실험실습비");
  }
  if (/대학원/.test(text)) {
    addIfExists("대학원실험실습비");
  }
  if (/학과운영비/.test(text)) {
    addIfExists("학과운영비");
  }
  if (/발전기금/.test(text)) {
    addIfExists("발전기금");
  }
  if (
    /실험실습비/.test(text) &&
    !/비교과\s*실험실습비|대학원\s*실험실습비/.test(text)
  ) {
    addIfExists("실험실습비");
  }

  // 2) 금액 구간 자동 추론
  const amountMatches = [...text.matchAll(/(\d{1,4}(?:,\d{3})*)\s*만\s*원/g)];
  for (const m of amountMatches) {
    const manwon = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(manwon) || manwon <= 0) continue;
    if (manwon <= 20) addIfExists("20만원이하");
    else if (manwon < 300) addIfExists("300만원미만");
    else if (manwon >= 500) addIfExists("500만원이상");
    else addIfExists("300만원이상");
  }
  if (/20\s*만\s*원\s*이하/.test(text)) addIfExists("20만원이하");
  if (/300\s*만\s*원\s*미만/.test(text)) addIfExists("300만원미만");
  if (/300\s*만\s*원\s*이상/.test(text)) addIfExists("300만원이상");
  if (/500\s*만\s*원\s*이상/.test(text)) addIfExists("500만원이상");

  // 3) 결제 수단·세무 (정확히 언급된 수단만 추천)
  if (/(법인카드|법카|isp|공인인증서)/i.test(text)) addIfExists("법인카드");
  if (/(개인카드|개카|간이영수증)/.test(text)) addIfExists("개인카드");
  if (/(세금계산서|전자세금)/.test(text)) addIfExists("세금계산서");
  if (/현금영수증/.test(text)) addIfExists("현금영수증");
  if (/(해외송금|외화|usd|swift|전신환)/i.test(text)) addIfExists("해외송금");
  if (/(원천징수|기타소득|8\.8|4\.4)/.test(text)) addIfExists("원천징수");

  // 4) 품목·행사·계약
  if (/(pc|컴퓨터|노트북|모니터|기자재|비품|기계기구|프린터|복합기|전자교탁|책상|의자)/i.test(text)) {
    addIfExists("기자재");
    addIfExists("구매과");
  }
  if (/(소모품|문구|토너|복사용지|기념품)/.test(text)) addIfExists("소모품");
  if (/(소프트웨어|\bsw\b|라이선스|구독)/i.test(text)) addIfExists("소프트웨어");
  if (/(공사|용역|도어락|에어컨|수리)/.test(text)) addIfExists("공사/용역");
  if (/(구매과|견적서|입찰|발주)/.test(text)) addIfExists("구매과");
  if (/수의계약/.test(text)) addIfExists("수의계약");
  if (/전자입찰/.test(text)) addIfExists("전자입찰");
  if (/거래처/.test(text)) addIfExists("거래처등록");
  if (/(두드림|dodream|cqi|종료처리)/i.test(text)) addIfExists("두드림");
  if (/(특강|강연|강사|세미나|초청)/.test(text)) {
    addIfExists("강사료");
    addIfExists("원천징수");
  }
  if (/(근로장학|근로학생)/.test(text)) addIfExists("근로장학생");
  if (/조교/.test(text)) addIfExists("조교");
  if (/(시상|상금|경시대회|공모전|기프티콘|상품)/.test(text)) addIfExists("시상금");
  if (/심사/.test(text)) addIfExists("심사비");
  if (/(답사|견학|숙박|여행자보험|학습소모임)/.test(text)) addIfExists("답사/대회");
  if (/(식대|식비|다과|식사)/.test(text)) addIfExists("식대");
  if (/(회의비|회의록|간담회)/.test(text)) addIfExists("회의비");
  if (/업무추진비/.test(text)) addIfExists("업무추진비");
  if (/(출장|여비|학회)/.test(text)) addIfExists("출장");
  if (/(환불|반환)/.test(text)) addIfExists("환불");
  if (/(예산전용|전용|배정번호|실행부서)/.test(text)) addIfExists("예산전용");

  // 5) 문서·절차
  if (/(기안|구입신청|협조문)/.test(text)) addIfExists("기안문");
  if (/(결재선|협조|전결)/.test(text)) addIfExists("결재선");
  if (/(지출결의|정산|영수증|paperless|종이\s*서류)/i.test(text)) addIfExists("지출결의서");
  if (/(서류|첨부|증빙|명부)/.test(text)) addIfExists("첨부파일");
  if (/(적요|사용내역)/.test(text)) addIfExists("적요");

  // 6) 그 외 사용자가 새로 추가한 커스텀 태그가 질문에 직접 포함된 경우
  for (const tag of allTags) {
    const tLower = tag.toLowerCase();
    if (
      tag.length >= 2 &&
      !BUDGET_TAG_KEYS.has(tLower) &&
      lowerText.includes(tLower)
    ) {
      addIfExists(tag);
    }
  }

  return suggested.slice(0, 7);
}

// 질문 본문에서 자동으로 추론할 행정 도메인 개념 -> 태그/키워드 매핑
const DOMAIN_CONCEPT_RULES = [
  {
    pattern:
      /(pc|컴퓨터|노트북|워크스테이션|모니터|장비|기자재|비품|기계기구|집기|책상|의자|프린터|복합기|프로젝터|전자교탁)/i,
    tags: ["기자재", "구매과", "예산전용"],
    keywords: ["기계기구", "집기비품", "재산관리과", "구매요청", "구입신청", "검수"],
  },
  {
    pattern: /(구매|구입|발주|견적|납품|입찰|수의계약)/i,
    tags: ["구매과", "거래처등록"],
    keywords: ["견적서", "비교견적", "규격서", "구매요청"],
  },
  {
    pattern: /(소모품|토너|문구|복사용지|재료|우산|기념품)/i,
    tags: ["소모품", "구매과"],
    keywords: ["자체구매", "소모품"],
  },
  {
    pattern: /(소프트웨어|\bsw\b|라이선스|구독|전산시스템|유지보수)/i,
    tags: ["소프트웨어", "구매과"],
    keywords: ["전산운영", "전산개발"],
  },
  {
    pattern: /(공사|용역|도어락|냉난방|에어컨|수리)/i,
    tags: ["공사/용역", "구매과"],
    keywords: ["건설개발과", "준공", "검수조서"],
  },
  {
    pattern: /(saica|사이카)/i,
    tags: ["SAICA 인센티브"],
    keywords: ["SAICA", "IR센터"],
  },
  {
    pattern: /(비교과|두드림|dodream|cqi)/i,
    tags: ["비교과실험실습비", "두드림"],
    keywords: ["IR센터", "이수처리", "CQI"],
  },
  {
    pattern: /(특강|강연|강사|세미나|초청)/i,
    tags: ["강사료", "인건비", "원천징수"],
    keywords: ["강사료", "기타소득"],
  },
  {
    pattern: /(근로장학|근로학생|조교|실습실\s*관리)/i,
    tags: ["근로장학생", "인건비"],
    keywords: ["근로일지", "최저임금"],
  },
  {
    pattern: /(심사|공모전|경시대회|대회|학술제|상금|시상|상품)/i,
    tags: ["시상금", "심사비", "답사/대회", "원천징수"],
    keywords: ["심사자료", "수령확인서"],
  },
  {
    pattern: /(답사|견학|현장실습|숙박|버스|여행자보험|학습소모임)/i,
    tags: ["답사/대회", "식대"],
    keywords: ["여행자보험", "숙박비"],
  },
  {
    pattern: /(식대|다과|식사|회의비|회의수당|업무추진비|간담회)/i,
    tags: ["식대", "회의비", "업무추진비"],
    keywords: ["회의록", "15,000원", "13,000원"],
  },
  {
    pattern: /(법인카드|법카|카드결제|세금계산서|현금영수증|개인카드|간이영수증)/i,
    tags: ["법인카드", "개인카드", "현금영수증", "세금계산서", "지출결의서"],
    keywords: ["Paperless", "종이", "거래명세서", "대면", "풀칠", "207-82-04641"],
  },
  {
    pattern: /(isp|공인인증서|비밀번호|온라인\s*결제|해외송금|외화|swift|전신환)/i,
    tags: ["법인카드", "해외송금"],
    keywords: ["ISP", "공인인증서", "100만원", "해외송금", "3021", "클립"],
  },
  {
    pattern: /(출장|학회|여비|연회비|교육\s*참가)/i,
    tags: ["출장"],
    keywords: ["여비교통비", "출장결의서"],
  },
  {
    pattern: /(환불|반환|휴학|자퇴)/i,
    tags: ["환불"],
    keywords: ["선수금", "환불"],
  },
  {
    pattern: /(전용|실행부서|반납|전표\s*수정|배정\s*총액|배정액|예산\s*배정|배정번호)/i,
    tags: ["예산전용"],
    keywords: ["예산전용", "실행부서", "요약전", "예산배정조회", "배정번호"],
  },
];

function extractKeywords(text) {
  const cleaned = String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s/]/gu, " ");
  const rawTokens = cleaned.split(/\s+/).filter((t) => t.length >= 2);
  const stopWords = new Set([
    "하려고",
    "합니다",
    "알려주세요",
    "정리해주세요",
    "어떻게",
    "무엇을",
    "있나요",
    "인가요",
    "대한",
    "관련",
    "경우",
    "필요한",
    "어디",
    "언제",
    "사용해서",
    "작성하면",
    "설정하면",
    "되고",
    "되지",
    "예산",
  ]);
  const expanded = new Set();
  for (const token of rawTokens) {
    if (stopWords.has(token)) continue;
    expanded.add(token);
    // 한국어 조사(을/를/은/는/이/가/의/에/로/으로/에서) 간단 제거
    const stemmed = token.replace(/(에서|으로|에게|까지|부터|[을를은는이가의에로와과도])$/u, "");
    if (stemmed.length >= 2 && !stopWords.has(stemmed)) {
      expanded.add(stemmed);
    }
  }
  return [...expanded].slice(0, 30);
}

function inferConceptsFromQuestion(questionText) {
  const text = String(questionText || "");
  const inferredTags = new Set();
  const inferredKeywords = new Set();
  for (const rule of DOMAIN_CONCEPT_RULES) {
    if (rule.pattern.test(text)) {
      for (const t of rule.tags) inferredTags.add(t.toLowerCase());
      for (const kw of rule.keywords) inferredKeywords.add(kw.toLowerCase());
    }
  }
  return { inferredTags, inferredKeywords };
}

/**
 * IDF 가중치 태그 매칭 + 누락 태그 자동 보강 + 질문 도메인 개념 추론 + 배타적 예산 필터링을 결합한 하이브리드 RAG 검색
 */
export function retrieveGuides(
  guides,
  selectedTags = [],
  questionText = "",
  maxGuides = DEFAULT_MAX_GUIDES
) {
  if (!guides.length) {
    return { matches: [], totalMatched: 0, mode: "empty", autoAddedTags: [] };
  }

  const selectedLower = new Set(selectedTags.map((t) => t.toLowerCase()));
  const questionLower = String(questionText || "").toLowerCase();
  const keywords = extractKeywords(questionText);
  const { inferredTags, inferredKeywords } = inferConceptsFromQuestion(questionText);

  // 전체 가이드의 고유 태그 목록에서 질문 기반 누락 태그 자동 보강
  const allGuideTags = [];
  const seenAllTags = new Set();
  for (const guide of guides) {
    for (const tag of guide.tags || []) {
      const key = tag.toLowerCase();
      if (!seenAllTags.has(key)) {
        seenAllTags.add(key);
        allGuideTags.push(tag);
      }
    }
  }
  const autoAddedTags = suggestTagsFromQuestion(questionText, allGuideTags).filter(
    (tag) => !selectedLower.has(tag.toLowerCase())
  );
  const baseInferredTags = new Set(inferredTags);
  for (const tag of autoAddedTags) {
    inferredTags.add(tag.toLowerCase());
  }

  const hasSelectedTags = selectedLower.size > 0;

  // 태그별 역문서빈도(IDF) 계산: 희소·구체적 태그(예: SAICA 인센티브, 기자재)에 높은 가중치 부여
  const tagDocFreq = new Map();
  for (const guide of guides) {
    const uniqueGuideTags = new Set((guide.tags || []).map((t) => t.toLowerCase()));
    for (const tag of uniqueGuideTags) {
      tagDocFreq.set(tag, (tagDocFreq.get(tag) || 0) + 1);
    }
  }
  const totalDocs = guides.length;
  const getTagIdf = (tagLower) => {
    const df = tagDocFreq.get(tagLower) || 1;
    return Math.log((totalDocs + 1) / (df + 1)) + 1;
  };

  // 사용자가 명시했거나 질문에 언급한 특정 예산 식별
  const activeBudgets = new Set();
  for (const tag of selectedLower) {
    if (BUDGET_TAG_KEYS.has(tag)) activeBudgets.add(tag);
  }
  for (const tag of inferredTags) {
    if (BUDGET_TAG_KEYS.has(tag)) activeBudgets.add(tag);
  }
  if (activeBudgets.has("saica 인센티브")) activeBudgets.add("saica");
  if (activeBudgets.has("saica")) activeBudgets.add("saica 인센티브");

  // 질문에서 추론된 비예산 품목/행위 태그 (예: PC 구매 -> 기자재, 구매과)
  const inferredActionTags = new Set(
    [...inferredTags].filter((t) => !BUDGET_TAG_KEYS.has(t))
  );

  const scored = [];

  for (const guide of guides) {
    const guideTags = guide.tags || [];
    const guideTagsLower = guideTags.map((t) => t.toLowerCase());
    const titleLower = String(guide.title || "").toLowerCase();
    const contentLower = String(guide.content || "").toLowerCase();

    const matchedTags = guideTags.filter((tag) => {
      const lower = tag.toLowerCase();
      if (selectedLower.has(lower)) return true;
      for (const sel of selectedLower) {
        if (lower.includes(sel) || sel.includes(lower)) return true;
      }
      return false;
    });

    const matchedInferredTags = guideTags.filter((tag) => {
      const lower = tag.toLowerCase();
      return (
        !matchedTags.includes(tag) &&
        (inferredTags.has(lower) ||
          (tag.length >= 2 && questionLower.includes(lower)))
      );
    });

    // IDF 가중 선택 태그 점수
    let selectedTagScore = 0;
    for (const tag of matchedTags) {
      selectedTagScore += 10 * getTagIdf(tag.toLowerCase());
    }

    // 질문에서 추론된 도메인 태그 점수 (예: PC -> 기자재, 구매과)
    // 금액 구간·범용 문서 태그만 자동 보강된 경우에는 보조 가중치로 반영해 핵심 품목·부서 가이드를 밀어내지 않음
    let inferredTagScore = 0;
    let actionTagHitCount = 0;
    for (const tag of matchedInferredTags) {
      const lower = tag.toLowerCase();
      const idf = getTagIdf(lower);
      const isGenericAutoOnly =
        !baseInferredTags.has(lower) && AUTO_ADDED_GENERIC_TAG_KEYS.has(lower);
      inferredTagScore += (isGenericAutoOnly ? 3 : 9) * idf;
      if (inferredActionTags.has(lower) && !isGenericAutoOnly) actionTagHitCount += 1;
    }
    // 이미 선택한 태그 중에서도 품목/행위 태그가 일치하면 카운트
    for (const tag of matchedTags) {
      if (inferredActionTags.has(tag.toLowerCase())) actionTagHitCount += 1;
    }

    // 본문/제목 키워드 점수 (직접 키워드 + 도메인 확장 키워드)
    let keywordScore = 0;
    for (const kw of keywords) {
      if (titleLower.includes(kw)) keywordScore += 5;
      if (guideTagsLower.some((t) => t.includes(kw))) keywordScore += 5;
      if (contentLower.includes(kw)) keywordScore += 2;
    }
    for (const kw of inferredKeywords) {
      if (titleLower.includes(kw)) keywordScore += 4;
      if (contentLower.includes(kw)) keywordScore += 1.5;
    }

    // 배타적 예산 충돌 감점: 사용자가 특정 예산(예: SAICA)을 지정했는데,
    // 이 가이드가 다른 예산 전용(예: 비교과/대학원/학과운영비)이면서 선택 예산에 해당하지 않는 경우 감점
    let budgetPenalty = 0;
    if (activeBudgets.size > 0) {
      const guideBudgets = guideTagsLower.filter((t) => BUDGET_TAG_KEYS.has(t));
      const matchesActiveBudget = guideBudgets.some((b) => activeBudgets.has(b));
      const hasOtherBudgetOnly = guideBudgets.length > 0 && !matchesActiveBudget;
      if (hasOtherBudgetOnly) {
        // 다른 예산 결재선 가이드가 범용 태그(#300만원미만, #기안문, #결재선)만으로 상위권을 점유하지 않도록 감점
        // 단, 질문의 품목/행위(예: PC -> 기자재)와 강하게 일치하는 가이드는 감점을 최소화
        budgetPenalty = actionTagHitCount > 0 ? 12 : 38;
      }
    }

    const matchesSelectedOrAction =
      matchedTags.length > 0 || actionTagHitCount > 0 || matchedInferredTags.length > 0;

    if (hasSelectedTags && !matchesSelectedOrAction) continue;

    const totalScore =
      selectedTagScore + inferredTagScore + keywordScore - budgetPenalty;

    if (!hasSelectedTags && totalScore <= 0) continue;

    const combinedDisplayTags = [...new Set([...matchedTags, ...matchedInferredTags])];

    scored.push({
      guide,
      matchedTags: combinedDisplayTags,
      selectedMatchedCount: matchedTags.length,
      actionTagHitCount,
      score: totalScore,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.selectedMatchedCount !== a.selectedMatchedCount) {
      return b.selectedMatchedCount - a.selectedMatchedCount;
    }
    return String(a.guide.title || "").localeCompare(String(b.guide.title || ""), "ko");
  });

  const topScore = scored[0]?.score || 0;
  const scoreFloor = topScore * RELATIVE_SCORE_CUTOFF;
  const selected = [];
  let charBudget = 0;
  for (const item of scored) {
    if (selected.length >= maxGuides) break;
    // 1위 대비 28% 미만 저관련 문서는 자동 컷오프 (최소 2건은 보장)
    if (selected.length >= MIN_GUARANTEED_GUIDES && item.score < scoreFloor) {
      break;
    }
    const contentLen = String(item.guide.content || "").length;
    if (selected.length > 0 && charBudget + contentLen > MAX_CONTEXT_CHARS) {
      continue;
    }
    selected.push(item);
    charBudget += contentLen;
  }

  return {
    matches: selected,
    totalMatched: scored.length,
    mode: hasSelectedTags ? "tags" : "keywords",
    autoAddedTags,
  };
}

/**
 * 조건부 스마트 라우팅 판단:
 * - 핵심 태그를 포함해 2개 이상 선택되어 있고, 자동 보강 태그 중 핵심 태그(예산·품목·결제수단 등) 누락이 없으며
 *   1차 검색 후보가 ADAPTIVE_FAST_PATH_MAX_DOCS(7건) 이하인 경우 -> 1단계 AI 라우터 생략(빠른 1회 호출)
 *   (금액 구간·범용 문서 태그는 이미 0단계 로컬 검색에 반영되므로 Fast Path 탈락 사유에서 제외)
 * - 태그가 0~1개이거나 범용 태그만 선택했거나 핵심 누락 태그가 감지된 경우 -> 1단계 경량 AI 라우터로 누락 태그·핵심 문서 선별
 */
export function shouldUseSmartRouter(localRetrieval, selectedTags = []) {
  const matches = localRetrieval?.matches || [];
  if (selectedTags.length < 2 || !matches.length) return true;

  const hasSelectedCoreTag = selectedTags.some(
    (tag) => !AUTO_ADDED_GENERIC_TAG_KEYS.has(String(tag || "").toLowerCase())
  );
  if (!hasSelectedCoreTag) return true;

  const autoAdded = localRetrieval?.autoAddedTags || [];
  const missingCoreTags = autoAdded.filter(
    (tag) => !AUTO_ADDED_GENERIC_TAG_KEYS.has(String(tag || "").toLowerCase())
  );
  if (missingCoreTags.length > 0) return true;

  const top = matches[0];
  if (matches.length <= ADAPTIVE_FAST_PATH_MAX_DOCS && top.selectedMatchedCount >= 1) {
    return false;
  }
  return true;
}

function buildRetrievedGuidesContext(matches) {
  return matches
    .map(({ guide, matchedTags }, index) => {
      const tagText = (guide.tags || []).map((t) => `#${t}`).join(", ");
      const matchedText = matchedTags.length
        ? matchedTags.map((t) => `#${t}`).join(", ")
        : "키워드 일치";
      const lines = [
        `=== [참고 가이드 ${index + 1}] ===`,
        `제목: ${guide.title || "(제목 없음)"}`,
        `분류: ${guide.category || "기타"}`,
        `태그: ${tagText || "없음"}`,
        `일치 태그: ${matchedText}`,
        `작성자: ${guide.authorEmail || "구성원"}`,
        `내용:`,
        String(guide.content || "").trim(),
      ];
      if (guide.links) {
        lines.push(`참고 링크:\n${String(guide.links).trim()}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

function buildUserQuestionBlock(questionText, selectedTags, autoAddedTags = []) {
  const parts = [];
  if (selectedTags.length) {
    parts.push(`[선택한 업무 태그] ${selectedTags.map((t) => `#${t}`).join(", ")}`);
  }
  if (autoAddedTags.length) {
    parts.push(`[자동 보강 태그] ${autoAddedTags.map((t) => `#${t}`).join(", ")}`);
  }
  parts.push(questionText.trim());
  return parts.join("\n\n");
}

function buildFinalPrompt(matches, questionText, selectedTags, autoAddedTags = []) {
  const retrievedGuidesText = buildRetrievedGuidesContext(matches);
  const userQuestionText = buildUserQuestionBlock(questionText, selectedTags, autoAddedTags);
  return RAG_PROMPT_TEMPLATE.replace("{{retrieved_guides}}", retrievedGuidesText).replace(
    "{{user_question}}",
    userQuestionText
  );
}

function extractGuideSummaryForIndex(guide) {
  const content = String(guide.content || "").trim();
  const applyMatch = content.match(/#\s*적용\s*상황\s*\n([\s\S]*?)(?:\n#\s|$)/);
  const raw = applyMatch ? applyMatch[1] : content;
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 170);
}

/**
 * 1단계 AI 가이드 선별용 경량 카탈로그 목차 생성 (전체 가이드 ~30건 기준 4KB 내외)
 */
export function buildGuideCatalogIndex(guides) {
  return guides
    .map((g, idx) => {
      const tags = (g.tags || []).map((t) => `#${t}`).join(", ");
      const summary = extractGuideSummaryForIndex(g);
      return `${idx + 1}. [ID: ${g.id}] 제목: ${g.title} | 분류: ${
        g.category || "기타"
      } | 작성자: ${g.authorEmail || "구성원"} | 태그: ${tags} | 요약: ${summary}`;
    })
    .join("\n");
}

function parseRouterJson(rawText) {
  const text = String(rawText || "").trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  const jsonStr = start !== -1 && end > start ? candidate.slice(start, end + 1) : candidate;
  const parsed = JSON.parse(jsonStr);
  return {
    selectedIds: Array.isArray(parsed.selected_ids)
      ? parsed.selected_ids.map((id) => String(id).trim()).filter(Boolean)
      : [],
    addedTags: Array.isArray(parsed.added_tags)
      ? parsed.added_tags
          .map((tag) => String(tag).trim().replace(/^#/, ""))
          .filter(Boolean)
      : [],
    reason: typeof parsed.reason === "string" ? parsed.reason.trim() : "",
  };
}

/**
 * 1단계: Gemini가 전체 가이드 목차와 태그 목록을 검토해 누락 태그와 핵심 가이드 ID를 함께 선별합니다.
 */
async function selectGuidesWithAI({
  apiKey,
  model,
  guides,
  selectedTags,
  autoAddedTags = [],
  questionText,
  maxGuides,
  signal,
}) {
  const catalog = buildGuideCatalogIndex(guides);
  const allTags = [];
  const seenTagLower = new Set();
  for (const g of guides) {
    for (const t of g.tags || []) {
      const key = t.toLowerCase();
      if (!seenTagLower.has(key)) {
        seenTagLower.add(key);
        allTags.push(t);
      }
    }
  }
  const tagLine = selectedTags.length
    ? selectedTags.map((t) => `#${t}`).join(", ")
    : "(선택 태그 없음)";
  const autoTagLine = autoAddedTags.length
    ? autoAddedTags.map((t) => `#${t}`).join(", ")
    : "(없음)";

  const routerPrompt = `당신은 대학 학과 행정업무 RAG 시스템의 태그 보강 및 문서 선별 라우터입니다.
아래 [전체 사용 가능 태그]와 [전체 가이드 목차]를 보고 [사용자 질문]에 빠짐없이 정확하게 답하기 위해 추가로 필요한 태그와 반드시 읽어야 할 가이드 ID를 선별하세요.

[선별 규칙]
1. 사용자가 [선택 태그]에서 빠뜨린 핵심 태그가 [전체 사용 가능 태그]에 있다면 added_tags에 최대 4개까지 추가하세요(이미 선택된 태그는 제외).
2. 복합 상황(예산 + 구매 품목 + 기안 양식 + 결재선 + 지출결의 + 학과 실명 가이드)인 경우 관련된 모든 축의 가이드를 빠짐없이 선택하세요.
3. 질문과 무관한 다른 예산 전용 가이드(예: SAICA 질문에 비교과·대학원·소모품 가이드)는 제외하세요.
4. 중요도가 높은 순서대로 최대 ${maxGuides}개의 ID만 선택하세요.
5. 반드시 아래 JSON 형식으로만 간결하게 응답하세요 (reason은 25자 이내 한국어 한 줄).
{"selected_ids": ["가이드ID1", "가이드ID2"], "added_tags": ["보강태그1"], "reason": "선별 핵심 25자 이내 요약"}

[선택 태그]
${tagLine}

[로컬 자동 보강 후보 태그]
${autoTagLine}

[전체 사용 가능 태그]
${allTags.map((t) => `#${t}`).join(", ")}

[사용자 질문]
${questionText.trim()}

[전체 가이드 목차]
${catalog}`;

  const rawText = await callGeminiAPI({
    apiKey,
    model,
    prompt: routerPrompt,
    signal,
    temperature: 0.0,
    responseMimeType: "application/json",
    maxOutputTokens: 380,
  });

  return parseRouterJson(rawText);
}

function formatInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

/**
 * Gemini 마크다운 응답을 안전하게(XSS 방지) 구조화 HTML로 렌더링합니다.
 */
function renderRagMarkdown(rawText) {
  const lines = String(rawText || "").split(/\r?\n/);
  const html = [];
  let listType = null;
  let olNextNumber = null;

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
      olNextNumber = null;
    }
  };

  const sectionHeadingRegex =
    /^(?:\d+\.\s*)?(?:\[|\*\*)?\s*(업무 요약|진행 절차(?:\s*\([^)]+\))?|필요한 서류|주의사항|참고한 가이드 제목)\s*(?:\]|\*\*)?:?$/;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }

    if (/^[-*_]{3,}$/.test(line)) {
      closeList();
      html.push("<hr />");
      continue;
    }

    const headingMatch = line.match(/^#{1,4}\s*(.+)$/);
    if (headingMatch) {
      closeList();
      const titleText = headingMatch[1].replace(/\*\*/g, "").trim();
      html.push(`<h4>${escapeHtml(titleText)}</h4>`);
      continue;
    }

    const sectionMatch = line.match(sectionHeadingRegex);
    if (sectionMatch) {
      closeList();
      html.push(`<h4>${escapeHtml(sectionMatch[1])}</h4>`);
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== "ul") {
        closeList();
        listType = "ul";
        html.push("<ul>");
      }
      html.push(`<li>${formatInlineMarkdown(escapeHtml(ulMatch[1].trim()))}</li>`);
      continue;
    }

    const olMatch = line.match(/^(\d+)\.(?!\d)\s+(.+)$/);
    if (olMatch) {
      const itemNumber = Number.parseInt(olMatch[1], 10);
      const isValidNumber = Number.isInteger(itemNumber) && itemNumber <= 2147483647;
      if (listType !== "ol") {
        closeList();
        listType = "ol";
        if (isValidNumber) {
          olNextNumber = itemNumber;
          html.push(itemNumber === 1 ? "<ol>" : `<ol start="${itemNumber}">`);
        } else {
          olNextNumber = 1;
          html.push("<ol>");
        }
      }
      const valueAttr =
        isValidNumber && itemNumber !== olNextNumber ? ` value="${itemNumber}"` : "";
      html.push(`<li${valueAttr}>${formatInlineMarkdown(escapeHtml(olMatch[2].trim()))}</li>`);
      olNextNumber = (isValidNumber ? itemNumber : olNextNumber) + 1;
      continue;
    }

    closeList();
    html.push(`<p>${formatInlineMarkdown(escapeHtml(line))}</p>`);
  }

  closeList();
  return html.join("");
}

function mapGeminiError(status, apiErrorMessage = "") {
  const lower = String(apiErrorMessage || "").toLowerCase();
  const detail = apiErrorMessage ? ` (${apiErrorMessage})` : "";
  if (
    status === 400 &&
    (lower.includes("api key") || lower.includes("api_key_invalid"))
  ) {
    return `Google AI Studio API 키가 올바르지 않습니다.${detail}`;
  }
  if (status === 401 || status === 403) {
    return `API 키 인증 또는 권한 오류가 발생했습니다.${detail}`;
  }
  if (status === 402) {
    return `Google AI Studio 프로젝트의 선불 크레딧이 소진되었거나 결제 설정이 필요합니다. AI Studio(ai.studio/projects)에서 크레딧·결제 상태를 확인해주세요.${detail}`;
  }
  if (status === 404) {
    return `선택한 Gemini 모델을 사용할 수 없습니다. '모델 불러오기'로 최신 모델을 선택해주세요.${detail}`;
  }
  if (status === 429) {
    return `API 호출 한도(Rate Limit/Quota)를 초과했습니다. 잠시 후 다시 시도하거나 다른 모델을 선택해주세요.${detail}`;
  }
  if (apiErrorMessage) {
    return `Gemini API 오류 (${status}): ${apiErrorMessage}`;
  }
  return `Gemini API 요청 중 오류가 발생했습니다 (HTTP ${status}).`;
}

function isUsableTextModel(modelObj) {
  const methods = modelObj?.supportedGenerationMethods || [];
  if (!methods.includes("generateContent")) return false;
  const rawName = String(modelObj?.name || "");
  const id = rawName.replace(/^models\//, "");
  if (!id.toLowerCase().startsWith("gemini-")) return false;
  // 텍스트 RAG에 부적합한 전용 모델 제외
  if (/(embedding|imagen|veo|tts|live|audio|computer-use|robotics|aqa|vision-only)/i.test(id)) {
    return false;
  }
  return true;
}

function rankModelId(id) {
  const lower = id.toLowerCase();
  if (lower === "gemini-3.8-flash") return 100;
  if (lower === "gemini-3.5-flash-lite") return 95;
  if (lower.includes("flash") && !lower.includes("preview") && !lower.includes("exp")) return 90;
  if (lower.startsWith("gemini-4-hydrogen")) return 88;
  if (lower.startsWith("gemini-4-")) return 85;
  if (lower.includes("flash")) return 80;
  if (lower.includes("pro") && !lower.includes("preview")) return 75;
  return 60;
}

async function fetchAvailableModels(apiKey) {
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
    {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
      },
    }
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errMsg = data?.error?.message || "";
    throw new Error(mapGeminiError(response.status, errMsg));
  }

  const list = (data.models || [])
    .filter(isUsableTextModel)
    .map((m) => {
      const id = String(m.name || "").replace(/^models\//, "");
      const displayName = m.displayName && m.displayName !== id ? `${id} (${m.displayName})` : id;
      return { id, label: displayName };
    })
    .sort((a, b) => {
      const diff = rankModelId(b.id) - rankModelId(a.id);
      if (diff !== 0) return diff;
      return b.id.localeCompare(a.id, "en", { numeric: true });
    });

  return list;
}

export function extractGeminiCandidateText(candidate, joiner = "") {
  const parts = candidate?.content?.parts || [];
  return parts
    .filter((part) => !part?.thought && typeof part?.text === "string")
    .map((part) => part.text)
    .join(joiner);
}

export function parseGeminiSseLine(rawLine) {
  const line = String(rawLine || "").replace(/\r$/, "");
  if (!line.startsWith("data:")) return null;
  const payload = line.slice(5).trim();
  if (!payload || payload === "[DONE]") return null;
  try {
    const parsed = JSON.parse(payload);
    const candidate = parsed?.candidates?.[0];
    const delta = extractGeminiCandidateText(candidate, "");
    const finishReason = candidate?.finishReason || parsed?.promptFeedback?.blockReason || "";
    return { delta, finishReason };
  } catch {
    return null;
  }
}

async function callGeminiAPI({
  apiKey,
  model,
  prompt,
  signal,
  temperature = 0.15,
  responseMimeType = null,
  maxOutputTokens = null,
}) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  const generationConfig = { temperature };
  if (responseMimeType) {
    generationConfig.responseMimeType = responseMimeType;
  }
  if (typeof maxOutputTokens === "number" && maxOutputTokens > 0) {
    generationConfig.maxOutputTokens = maxOutputTokens;
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      generationConfig,
    }),
    signal,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errMsg = data?.error?.message || "";
    throw new Error(mapGeminiError(response.status, errMsg));
  }

  const candidate = data?.candidates?.[0];
  const text = extractGeminiCandidateText(candidate, "\n").trim();

  if (!text) {
    const finishReason = candidate?.finishReason || data?.promptFeedback?.blockReason;
    throw new Error(
      finishReason
        ? `모델이 응답을 생성하지 못했습니다 (사유: ${finishReason}).`
        : "모델로부터 빈 응답을 받았습니다."
    );
  }

  return text;
}

async function callGeminiStreamAPI({
  apiKey,
  model,
  prompt,
  signal,
  temperature = 0.15,
  maxOutputTokens = null,
  onChunk,
}) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:streamGenerateContent?alt=sse`;

  const generationConfig = { temperature };
  if (typeof maxOutputTokens === "number" && maxOutputTokens > 0) {
    generationConfig.maxOutputTokens = maxOutputTokens;
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      generationConfig,
    }),
    signal,
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const errMsg = data?.error?.message || "";
    throw new Error(mapGeminiError(response.status, errMsg));
  }

  if (!response.body || typeof response.body.getReader !== "function") {
    const fallbackText = await callGeminiAPI({
      apiKey,
      model,
      prompt,
      signal,
      temperature,
      maxOutputTokens,
    });
    if (typeof onChunk === "function") onChunk(fallbackText, fallbackText);
    return fallbackText;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let accumulatedText = "";
  let lastFinishReason = "";

  const processLine = (rawLine) => {
    const event = parseGeminiSseLine(rawLine);
    if (!event) return;
    if (event.finishReason) {
      lastFinishReason = event.finishReason;
    }
    if (event.delta) {
      accumulatedText += event.delta;
      if (typeof onChunk === "function") {
        onChunk(accumulatedText, event.delta);
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        processLine(line);
      }
    }
    buffer += decoder.decode();
    if (buffer) {
      for (const line of buffer.split("\n")) {
        processLine(line);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const finalText = accumulatedText.trim();
  if (!finalText) {
    throw new Error(
      lastFinishReason
        ? `모델이 응답을 생성하지 못했습니다 (사유: ${lastFinishReason}).`
        : "모델로부터 빈 응답을 받았습니다."
    );
  }
  return finalText;
}

export function createRagController({
  showToast,
  getGuides,
  getAllGuideTags,
  getCurrentUser = () => null,
  saveRagLog = null,
  updateRagLogFeedback = null,
  onOpenGuideDetail,
}) {
  let apiKey = safeGetStorage(STORAGE_API_KEY);
  let selectedModel = safeGetStorage(STORAGE_MODEL_KEY) || DEFAULT_MODEL;
  let availableModels = [...FALLBACK_MODELS];
  let modelsLoadedForKey = "";
  let selectedTags = new Set();
  let tagSearchQuery = "";
  let activeTagGroup = "budget"; // "budget" | "amount" | "doc" | "procurement" | "payment" | "event" | "all"
  let searchMode = "smart"; // "smart" | "fast" | "all"
  let maxGuides = DEFAULT_MAX_GUIDES;
  let lastAnswerMarkdown = "";
  let lastLogId = null;
  let lastFeedback = null;
  let isGenerating = false;
  let activeAbortController = null;

  const els = {
    // API Key config
    apiStatusBadge: document.getElementById("rag-api-status"),
    apiKeyInput: document.getElementById("rag-api-key"),
    btnToggleKey: document.getElementById("btn-rag-toggle-key"),
    btnSaveKey: document.getElementById("btn-rag-save-key"),
    btnClearKey: document.getElementById("btn-rag-clear-key"),
    modelSelect: document.getElementById("rag-model-select"),
    btnRefreshModels: document.getElementById("btn-rag-refresh-models"),
    apiKeyAlert: document.getElementById("rag-api-key-alert"),

    // Query & Tag selection
    quickExamples: document.getElementById("rag-quick-examples"),
    tagSearchInput: document.getElementById("rag-tag-search"),
    tagGroupsWrap: document.getElementById("rag-tag-groups"),
    btnClearTags: document.getElementById("btn-rag-clear-tags"),
    selectedTagsWrap: document.getElementById("rag-selected-tags"),
    tagPool: document.getElementById("rag-tag-pool"),
    recommendedWrap: document.getElementById("rag-recommended-wrap"),
    recommendedTags: document.getElementById("rag-recommended-tags"),
    btnApplyRecommended: document.getElementById("btn-rag-apply-recommended"),
    searchModeSelect: document.getElementById("rag-search-mode"),
    maxGuidesSelect: document.getElementById("rag-max-guides"),
    questionInput: document.getElementById("rag-question"),
    btnAsk: document.getElementById("btn-rag-ask"),
    btnCancel: document.getElementById("btn-rag-cancel"),

    // Matched guides preview
    matchedCount: document.getElementById("rag-matched-count"),
    matchedHint: document.getElementById("rag-matched-hint"),
    matchedList: document.getElementById("rag-matched-guides"),

    // Answer output
    answerCard: document.getElementById("rag-answer-card"),
    answerLoading: document.getElementById("rag-answer-loading"),
    answerLoadingText: document.getElementById("rag-answer-loading-text"),
    answerEmpty: document.getElementById("rag-answer-empty"),
    answerBodyWrap: document.getElementById("rag-answer-body-wrap"),
    answerMeta: document.getElementById("rag-answer-meta"),
    answerContent: document.getElementById("rag-answer-content"),
    answerSourcesWrap: document.getElementById("rag-answer-sources-wrap"),
    answerSources: document.getElementById("rag-answer-sources"),
    btnCopyAnswer: document.getElementById("btn-rag-copy-answer"),
    feedbackBar: document.getElementById("rag-feedback-bar"),
    btnFeedbackUp: document.getElementById("btn-rag-feedback-up"),
    btnFeedbackDown: document.getElementById("btn-rag-feedback-down"),
    feedbackStatus: document.getElementById("rag-feedback-status"),
  };

  function hasApiKey() {
    return Boolean(apiKey && apiKey.trim());
  }

  function renderModelOptions() {
    if (!els.modelSelect) return;
    const list = availableModels.length ? availableModels : FALLBACK_MODELS;
    els.modelSelect.innerHTML = "";
    for (const item of list) {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = item.label;
      els.modelSelect.appendChild(opt);
    }

    const exists = list.some((m) => m.id === selectedModel);
    if (!exists) {
      selectedModel = list[0].id;
      safeSetStorage(STORAGE_MODEL_KEY, selectedModel);
    }
    els.modelSelect.value = selectedModel;
  }

  async function loadModelsForCurrentKey({ silent = false } = {}) {
    if (!hasApiKey()) return;
    const key = apiKey.trim();
    if (els.btnRefreshModels) {
      els.btnRefreshModels.disabled = true;
      els.btnRefreshModels.textContent = "조회 중...";
    }
    try {
      const models = await fetchAvailableModels(key);
      if (models.length) {
        availableModels = models;
        modelsLoadedForKey = key;
        renderModelOptions();
        if (!silent) {
          showToast(
            `사용 가능한 Gemini 모델 ${models.length}개를 불러왔습니다. (선택: ${selectedModel})`,
            "success"
          );
        }
      } else if (!silent) {
        showToast("사용 가능한 Gemini 텍스트 모델을 찾지 못했습니다.", "error");
      }
    } catch (error) {
      console.error("[Gemini List Models Error]", error);
      if (!silent) {
        showToast(error.message || "모델 목록을 불러오지 못했습니다.", "error");
      }
    } finally {
      if (els.btnRefreshModels) {
        els.btnRefreshModels.disabled = false;
        els.btnRefreshModels.textContent = "모델 조회";
      }
    }
  }

  function renderApiKeyState() {
    if (!els.apiStatusBadge) return;
    const configured = hasApiKey();

    els.apiStatusBadge.textContent = configured ? "API 키 등록됨" : "API 키 필요";
    els.apiStatusBadge.className = `badge ${
      configured ? "badge-done" : "badge-priority-medium"
    }`;

    els.apiKeyInput.value = apiKey;
    els.btnClearKey.classList.toggle("hidden", !configured);
    els.apiKeyAlert.classList.toggle("hidden", configured);
    if (els.btnRefreshModels) {
      els.btnRefreshModels.disabled = !configured;
    }

    renderModelOptions();
    updateAskButtonState();
  }

  function updateAskButtonState() {
    if (!els.btnAsk) return;
    els.btnAsk.disabled = isGenerating || !hasApiKey();
    els.btnAsk.textContent = isGenerating ? "AI 답변 생성 중..." : "AI 업무 답변 생성";
    els.btnCancel.classList.toggle("hidden", !isGenerating);
  }

  function renderQuickExamples() {
    if (!els.quickExamples) return;
    els.quickExamples.innerHTML = "";
    for (const ex of QUICK_EXAMPLES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tag-suggest-btn";
      btn.textContent = `예시: ${ex.label}`;
      btn.addEventListener("click", () => {
        const allTagsMap = new Map(
          getAllGuideTags().map((t) => [t.toLowerCase(), t])
        );
        selectedTags = new Set();
        for (const tag of ex.tags) {
          const canonical = allTagsMap.get(tag.toLowerCase()) || tag;
          selectedTags.add(canonical);
        }
        els.questionInput.value = ex.question;
        renderTags();
        renderRecommendedTags();
        renderMatchedGuides();
        els.questionInput.focus();
      });
      els.quickExamples.appendChild(btn);
    }
  }

  function getVisibleTagsForPool(allTags) {
    const query = tagSearchQuery.trim();
    if (query) {
      // 검색어 입력 시에는 탭과 무관하게 전체 태그 + 동의어 기준으로 검색
      return allTags.filter((tag) => matchesTagSearch(tag, query));
    }
    if (activeTagGroup === "all") return allTags;
    return allTags.filter((tag) => classifyTagGroup(tag) === activeTagGroup);
  }

  function renderTagGroups(allTags) {
    if (!els.tagGroupsWrap) return;
    els.tagGroupsWrap.innerHTML = "";

    const groupEntries = [
      ...TAG_GROUPS.map((g) => ({
        id: g.id,
        label: g.label,
        tags: allTags.filter((t) => classifyTagGroup(t) === g.id),
      })),
      { id: "all", label: "전체", tags: allTags },
    ];

    const isSearching = Boolean(tagSearchQuery.trim());

    for (const grp of groupEntries) {
      if (grp.id !== "all" && !grp.tags.length) continue;
      const selectedCount = grp.tags.filter((t) => selectedTags.has(t)).length;
      const isActive = !isSearching && activeTagGroup === grp.id;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.role = "tab";
      btn.setAttribute("aria-selected", String(isActive));
      btn.className = `rag-tag-group-tab${isActive ? " active" : ""}`;

      const labelSpan = document.createElement("span");
      labelSpan.textContent = grp.label;
      btn.appendChild(labelSpan);

      const countSpan = document.createElement("span");
      countSpan.className = "rag-tag-group-badge";
      countSpan.textContent = String(grp.tags.length);
      btn.appendChild(countSpan);

      if (selectedCount > 0 && grp.id !== "all") {
        const selSpan = document.createElement("span");
        selSpan.className = "rag-tag-group-selected-dot";
        selSpan.title = `${selectedCount}개 선택됨`;
        selSpan.textContent = String(selectedCount);
        btn.appendChild(selSpan);
      }

      btn.addEventListener("click", () => {
        activeTagGroup = grp.id;
        if (tagSearchQuery.trim()) {
          tagSearchQuery = "";
          if (els.tagSearchInput) els.tagSearchInput.value = "";
        }
        renderTags();
      });

      els.tagGroupsWrap.appendChild(btn);
    }
  }

  function renderRecommendedTags() {
    if (!els.recommendedWrap || !els.recommendedTags) return;
    const questionText = els.questionInput ? els.questionInput.value : "";
    const allTags = getAllGuideTags();
    const recommended = suggestTagsFromQuestion(questionText, allTags).filter(
      (tag) => !selectedTags.has(tag)
    );

    if (!recommended.length) {
      els.recommendedWrap.classList.add("hidden");
      els.recommendedTags.innerHTML = "";
      return;
    }

    els.recommendedWrap.classList.remove("hidden");
    els.recommendedTags.innerHTML = "";
    for (const tag of recommended) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rag-recommended-chip";
      btn.textContent = `+ #${tag}`;
      btn.title = "클릭하여 추천 태그 추가";
      btn.addEventListener("click", () => {
        selectedTags.add(tag);
        renderTags();
        renderRecommendedTags();
        renderMatchedGuides();
      });
      els.recommendedTags.appendChild(btn);
    }
  }

  function renderTags() {
    if (!els.tagPool || !els.selectedTagsWrap) return;

    const allTags = getAllGuideTags();
    const selectedArr = [...selectedTags];

    // 선택된 태그 바
    els.selectedTagsWrap.innerHTML = "";
    if (!selectedArr.length) {
      els.selectedTagsWrap.innerHTML =
        '<span class="meta-subtle">선택된 태그가 없습니다. 아래 분류 탭에서 고르거나 질문을 먼저 입력해 추천 태그를 선택하세요.</span>';
      els.btnClearTags.classList.add("hidden");
    } else {
      els.btnClearTags.classList.remove("hidden");
      for (const tag of selectedArr) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "tag-chip active";
        chip.textContent = `#${tag} ×`;
        chip.title = "클릭하여 선택 해제";
        chip.addEventListener("click", () => {
          selectedTags.delete(tag);
          renderTags();
          renderRecommendedTags();
          renderMatchedGuides();
        });
        els.selectedTagsWrap.appendChild(chip);
      }
    }

    // 분류 탭 렌더링
    renderTagGroups(allTags);

    // 태그 풀 렌더링 (검색 중에는 전체+동의어, 평소에는 선택된 분류 탭만)
    const visibleTags = getVisibleTagsForPool(allTags);

    els.tagPool.innerHTML = "";
    if (!visibleTags.length) {
      els.tagPool.innerHTML =
        '<span class="meta-subtle">일치하는 태그가 없습니다. 다른 키워드(예: 법카, PC, 특강)로 검색해보세요.</span>';
      return;
    }

    for (const tag of visibleTags) {
      const isSelected = selectedTags.has(tag);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `tag-chip${isSelected ? " active" : ""}`;
      chip.textContent = `#${tag}`;
      chip.setAttribute("aria-pressed", String(isSelected));
      chip.addEventListener("click", () => {
        if (selectedTags.has(tag)) {
          selectedTags.delete(tag);
        } else {
          selectedTags.add(tag);
        }
        renderTags();
        renderRecommendedTags();
        renderMatchedGuides();
      });
      els.tagPool.appendChild(chip);
    }
  }

  function getCurrentRetrieval() {
    const guides = getGuides();
    const questionText = els.questionInput ? els.questionInput.value : "";
    if (searchMode === "all") {
      return {
        matches: guides.map((guide) => ({
          guide,
          matchedTags: (guide.tags || []).filter((t) => selectedTags.has(t)),
          score: 1,
        })),
        totalMatched: guides.length,
        mode: "all",
        autoAddedTags: [],
      };
    }
    return retrieveGuides(guides, [...selectedTags], questionText, maxGuides);
  }

  function renderMatchedGuides() {
    if (!els.matchedList) return;
    const { matches, totalMatched, mode, autoAddedTags = [] } = getCurrentRetrieval();
    const autoTagsNote = autoAddedTags.length
      ? ` (질문 기반 자동 보강 태그: ${autoAddedTags.map((t) => `#${t}`).join(", ")})`
      : "";

    els.matchedCount.textContent =
      totalMatched > matches.length
        ? `${matches.length} / ${totalMatched}`
        : String(matches.length);

    if (mode === "all") {
      els.matchedHint.textContent =
        "전체 가이드 직접 참조 모드입니다. 등록된 모든 가이드를 AI에 전달해 누락 없이 답변합니다.";
    } else if (searchMode === "smart") {
      els.matchedHint.textContent =
        `아래는 태그·키워드 1차 후보입니다.${autoTagsNote} 질문 실행 시 빠진 태그와 누락 문서를 자동으로 보강해 검색합니다.`;
    } else if (mode === "tags") {
      els.matchedHint.textContent =
        `선택한 태그와 질문 키워드 점수가 높은 상위 가이드를 AI 참고 자료로 전달합니다.${autoTagsNote}`;
    } else if (mode === "keywords") {
      els.matchedHint.textContent =
        `태그 미선택 상태입니다. 질문 내용과 일치하는 가이드를 자동 검색했습니다.${autoTagsNote}`;
    } else {
      els.matchedHint.textContent = "등록된 업무 가이드가 없습니다.";
    }

    els.matchedList.innerHTML = "";
    if (!matches.length) {
      els.matchedList.innerHTML =
        '<div class="related-empty">일치하는 참고 가이드가 없습니다. 태그를 선택하거나 업무 키워드를 입력해보세요.</div>';
      return;
    }

    for (const { guide, matchedTags } of matches) {
      const item = document.createElement("div");
      item.className = "related-item";
      item.innerHTML = `
        <div class="related-item-main">
          <div class="related-item-title">${escapeHtml(guide.title)}</div>
          <div class="related-item-sub">
            ${escapeHtml(guide.category || "기타")} · 일치 태그: ${
              matchedTags.length
                ? matchedTags.map((t) => `#${escapeHtml(t)}`).join(" ")
                : "본문 키워드 일치"
            }
          </div>
        </div>
        <span class="btn btn-ghost btn-sm">원문 보기 &rarr;</span>
      `;
      item.addEventListener("click", () => {
        onOpenGuideDetail(guide.id);
      });
      els.matchedList.appendChild(item);
    }
  }

  function renderAnswerSources(matches) {
    if (!els.answerSourcesWrap || !els.answerSources) return;
    if (!matches.length) {
      els.answerSourcesWrap.classList.add("hidden");
      els.answerSources.innerHTML = "";
      return;
    }

    els.answerSourcesWrap.classList.remove("hidden");
    els.answerSources.innerHTML = "";

    for (const { guide, matchedTags } of matches) {
      const item = document.createElement("div");
      item.className = "related-item";
      item.innerHTML = `
        <div class="related-item-main">
          <div class="related-item-title">${escapeHtml(guide.title)}</div>
          <div class="related-item-sub">
            ${escapeHtml(guide.category || "기타")} · ${
              matchedTags.length
                ? matchedTags.map((t) => `#${escapeHtml(t)}`).join(" ")
                : "키워드 참고"
            }
          </div>
        </div>
        <span class="btn btn-ghost btn-sm">가이드 열기 &rarr;</span>
      `;
      item.addEventListener("click", () => {
        onOpenGuideDetail(guide.id);
      });
      els.answerSources.appendChild(item);
    }
  }

  function renderFeedbackState() {
    if (els.btnFeedbackUp) {
      els.btnFeedbackUp.classList.toggle("active", lastFeedback === "up");
      els.btnFeedbackUp.disabled = !lastLogId;
    }
    if (els.btnFeedbackDown) {
      els.btnFeedbackDown.classList.toggle("active", lastFeedback === "down");
      els.btnFeedbackDown.disabled = !lastLogId;
    }
    if (els.feedbackStatus) {
      els.feedbackStatus.textContent =
        lastFeedback === "up"
          ? "평가 감사합니다! (도움됨 기록)"
          : lastFeedback === "down"
          ? "의견 감사합니다! (보완 대상으로 기록)"
          : "";
    }
  }

  async function handleFeedbackClick(value) {
    if (!lastLogId || typeof updateRagLogFeedback !== "function") return;
    lastFeedback = value;
    renderFeedbackState();
    const ok = await updateRagLogFeedback(lastLogId, value);
    if (!ok) {
      showToast("피드백 저장에 실패했습니다.", "error");
    }
  }

  async function handleAskSubmit() {
    if (isGenerating) return;

    if (!hasApiKey()) {
      showToast("먼저 상단에서 Google AI Studio API 키를 입력·저장해주세요.", "error");
      els.apiKeyInput?.focus();
      return;
    }

    const questionText = els.questionInput.value.trim();
    if (!questionText) {
      showToast("질문할 업무 내용을 입력해주세요.", "error");
      els.questionInput.focus();
      return;
    }

    const allGuides = getGuides();
    if (!allGuides.length) {
      showToast("등록된 업무 가이드가 없습니다.", "error");
      return;
    }

    const localRetrieval = getCurrentRetrieval();
    if (searchMode === "fast" && !localRetrieval.matches.length) {
      showToast(
        "선택한 태그 또는 질문과 일치하는 참고 가이드가 없습니다. 태그를 선택하거나 'AI 스마트 선별' 모드를 사용해보세요.",
        "error"
      );
      return;
    }

    const selectedTagsArr = [...selectedTags];
    const selectedTagsLower = new Set(selectedTagsArr.map((t) => t.toLowerCase()));
    const prevAnswerMarkdown = lastAnswerMarkdown;
    let autoAddedTags = [...(localRetrieval.autoAddedTags || [])];

    isGenerating = true;
    activeAbortController = new AbortController();
    updateAskButtonState();

    els.answerEmpty.classList.add("hidden");
    els.answerBodyWrap.classList.add("hidden");
    els.answerLoading.classList.remove("hidden");
    els.answerContent.classList.remove("is-streaming");

    const startedAt = Date.now();
    let finalMatches = localRetrieval.matches;
    let routerReason = "";
    let usedSmartFastPath = false;
    let usedRouterModel = "";
    let stage1LatencyMs = 0;
    let stage2LatencyMs = 0;
    let firstTokenLatencyMs = 0;
    let pendingStreamRaf = null;
    let latestStreamedText = "";
    let hasReceivedFirstChunk = false;

    const flushStreamRender = () => {
      pendingStreamRaf = null;
      if (!latestStreamedText) return;
      els.answerContent.innerHTML = renderRagMarkdown(latestStreamedText);
    };

    const cancelStreamRender = () => {
      if (pendingStreamRaf !== null) {
        cancelAnimationFrame(pendingStreamRaf);
        pendingStreamRaf = null;
      }
    };

    const recordRunLog = (status, answerText = "", errorMessage = "") => {
      if (typeof saveRagLog !== "function") return;
      const user = typeof getCurrentUser === "function" ? getCurrentUser() : null;
      if (!user || !user.uid) return;
      const totalLatencyMs = Date.now() - startedAt;
      const effectiveMode =
        searchMode === "smart" && usedSmartFastPath ? "smart_fast_path" : searchMode;
      const autoTagSummary = autoAddedTags.length
        ? `보강 태그: ${autoAddedTags.map((t) => `#${t}`).join(", ")}`
        : "";
      const combinedReason = [routerReason, autoTagSummary].filter(Boolean).join(" | ");
      saveRagLog({
        user_uid: user.uid,
        user_email: user.email || "",
        search_mode: effectiveMode,
        selected_tags: selectedTagsArr,
        question: questionText,
        model: selectedModel,
        router_model: usedRouterModel,
        retrieved_guide_ids: finalMatches.map((m) => m.guide.id),
        retrieved_guide_titles: finalMatches.map((m) => m.guide.title || ""),
        retrieved_count: finalMatches.length,
        router_reason: combinedReason,
        answer: answerText,
        answer_length: String(answerText || "").length,
        stage1_latency_ms: stage1LatencyMs,
        stage2_latency_ms: stage2LatencyMs,
        total_latency_ms: totalLatencyMs,
        status,
        error_message: errorMessage,
      }).then((docId) => {
        if (status === "success" && docId) {
          lastLogId = docId;
          renderFeedbackState();
        }
      });
    };

    try {
      lastLogId = null;
      lastFeedback = null;
      renderFeedbackState();

      if (searchMode === "all") {
        if (els.answerLoadingText) {
          els.answerLoadingText.textContent = `전체 가이드 ${allGuides.length}건을 종합 분석해 답변을 작성하고 있습니다...`;
        }
        finalMatches = allGuides.map((guide) => ({
          guide,
          matchedTags: (guide.tags || []).filter((t) => selectedTags.has(t)),
        }));
      } else if (searchMode === "smart") {
        const needsRouter = shouldUseSmartRouter(localRetrieval, selectedTagsArr);
        if (!needsRouter) {
          usedSmartFastPath = true;
          routerReason = "로컬 매칭 확실 → 1단계 생략";
          if (els.answerLoadingText) {
            els.answerLoadingText.textContent = `핵심 가이드 ${finalMatches.length}건을 바로 분석해 빠르게 답변을 작성하고 있습니다...`;
          }
        } else {
          // 1단계 라우터는 조회된 모델 중 경량 flash-lite 모델이 있으면 우선 사용해 지연·토큰 절감
          const routerModel =
            modelsLoadedForKey === apiKey.trim()
              ? availableModels.find((m) => /flash-lite/i.test(m.id))?.id || selectedModel
              : selectedModel;
          usedRouterModel = routerModel;
          const routerTargetMax = Math.min(maxGuides, SMART_ROUTER_COMPACT_MAX);
          if (els.answerLoadingText) {
            const preTagText = autoAddedTags.length
              ? ` (자동 보강: ${autoAddedTags.map((t) => `#${t}`).join(", ")})`
              : "";
            els.answerLoadingText.textContent = `1/2단계: AI(${routerModel})가 빠진 태그와 핵심 가이드를 선별하고 있습니다...${preTagText}`;
          }
          const stage1StartedAt = Date.now();
          try {
            const routed = await selectGuidesWithAI({
              apiKey: apiKey.trim(),
              model: routerModel,
              guides: allGuides,
              selectedTags: selectedTagsArr,
              autoAddedTags,
              questionText,
              maxGuides: routerTargetMax,
              signal: activeAbortController.signal,
            });
            stage1LatencyMs = Date.now() - stage1StartedAt;
            routerReason = routed.reason;

            // AI 라우터가 찾은 추가 태그를 기존 카탈로그 태그 기준으로 검증·병합
            const canonicalTagByLower = new Map(
              getAllGuideTags().map((t) => [t.toLowerCase(), t])
            );
            const autoAddedLower = new Set(autoAddedTags.map((t) => t.toLowerCase()));
            let hasAiNewTag = false;
            for (const rawTag of routed.addedTags || []) {
              const lower = rawTag.toLowerCase();
              const canonical = canonicalTagByLower.get(lower);
              if (canonical && !selectedTagsLower.has(lower) && !autoAddedLower.has(lower)) {
                autoAddedLower.add(lower);
                autoAddedTags.push(canonical);
                hasAiNewTag = true;
              }
            }

            // AI가 새 태그를 추가로 발견했다면 보강된 태그로 로컬 후보도 최신화
            const expandedLocal = hasAiNewTag
              ? retrieveGuides(
                  allGuides,
                  [...selectedTagsArr, ...autoAddedTags],
                  questionText,
                  maxGuides
                )
              : localRetrieval;

            const guideById = new Map(allGuides.map((g) => [g.id, g]));
            const localTagMap = new Map(
              expandedLocal.matches.map((m) => [m.guide.id, m.matchedTags])
            );
            const merged = [];
            const seen = new Set();

            // AI 선별 가이드 우선 포함 (핵심 압축 유지)
            for (const id of routed.selectedIds) {
              const guide = guideById.get(id);
              if (!guide || seen.has(id)) continue;
              seen.add(id);
              const matchedTags = localTagMap.get(id) || [];
              merged.push({
                guide,
                matchedTags: matchedTags.length ? matchedTags : ["AI 선별"],
              });
            }

            // AI 선별이 적을 때만 보강된 로컬 최상위(1위 대비 55% 이상) 후보로 최대 routerTargetMax까지 최소 보강
            const localTopScore = expandedLocal.matches[0]?.score || 0;
            for (const item of expandedLocal.matches) {
              if (merged.length >= routerTargetMax) break;
              if (seen.has(item.guide.id)) continue;
              if (merged.length >= MIN_GUARANTEED_GUIDES && item.score < localTopScore * 0.55) {
                break;
              }
              seen.add(item.guide.id);
              merged.push(item);
            }

            if (merged.length) {
              finalMatches = merged.slice(0, maxGuides);
            }
          } catch (routerError) {
            stage1LatencyMs = Date.now() - stage1StartedAt;
            if (routerError.name === "AbortError") throw routerError;
            console.warn("[RAG Smart Router Fallback]", routerError);
            // 1단계 선별 실패 시 로컬 하이브리드 검색 결과로 자동 폴백
          }

          if (!finalMatches.length) {
            throw new Error(
              "질문과 관련된 참고 가이드를 찾지 못했습니다. 업무 태그를 선택하거나 질문을 더 구체적으로 입력해주세요."
            );
          }

          if (els.answerLoadingText) {
            els.answerLoadingText.textContent = `2/2단계: 선별된 핵심 가이드 ${finalMatches.length}건을 바탕으로 답변을 실시간 생성합니다...`;
          }
        }
      } else {
        if (els.answerLoadingText) {
          const autoTagText = autoAddedTags.length
            ? ` (자동 보강: ${autoAddedTags.map((t) => `#${t}`).join(", ")})`
            : "";
          els.answerLoadingText.textContent = `참고 가이드 ${finalMatches.length}건을 분석해 답변을 실시간 생성합니다...${autoTagText}`;
        }
      }

      const modeLabel =
        searchMode === "all"
          ? "전체 가이드 참조"
          : searchMode === "smart"
          ? usedSmartFastPath
            ? "AI 스마트 선별·빠른 경로"
            : "AI 스마트 선별"
          : "태그 빠른 검색";
      const autoTagsMeta = autoAddedTags.length
        ? ` · 자동 보강: ${autoAddedTags.map((t) => `#${t}`).join(", ")}`
        : "";

      // 참고 가이드 원문은 1단계 선별 직후 미리 준비해두어 첫 글자가 뜰 때 함께 노출
      renderAnswerSources(finalMatches);
      if (els.feedbackBar) {
        els.feedbackBar.classList.add("hidden");
      }

      const prompt = buildFinalPrompt(finalMatches, questionText, selectedTagsArr, autoAddedTags);
      const stage2StartedAt = Date.now();
      const answerText = await callGeminiStreamAPI({
        apiKey: apiKey.trim(),
        model: selectedModel,
        prompt,
        signal: activeAbortController.signal,
        temperature: 0.15,
        onChunk(accumulated) {
          latestStreamedText = accumulated;
          if (!hasReceivedFirstChunk) {
            hasReceivedFirstChunk = true;
            firstTokenLatencyMs = Date.now() - startedAt;
            els.answerLoading.classList.add("hidden");
            els.answerBodyWrap.classList.remove("hidden");
            els.answerContent.classList.add("is-streaming");
            els.answerMeta.textContent = `모델: ${selectedModel} · ${modeLabel} (${finalMatches.length}건) · 실시간 답변 작성 중...${autoTagsMeta}`;
          }
          if (pendingStreamRaf === null) {
            pendingStreamRaf = requestAnimationFrame(flushStreamRender);
          }
        },
      });
      stage2LatencyMs = Date.now() - stage2StartedAt;
      cancelStreamRender();

      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      const ttftText = firstTokenLatencyMs
        ? `첫 응답 ${(firstTokenLatencyMs / 1000).toFixed(1)}초 / 전체 ${elapsedSec}초`
        : `${elapsedSec}초 소요`;
      lastAnswerMarkdown = answerText;

      els.answerMeta.textContent = `모델: ${selectedModel} · ${modeLabel} (${finalMatches.length}건) · ${ttftText}${autoTagsMeta}${
        routerReason ? ` · ${routerReason}` : ""
      }`;
      els.answerContent.classList.remove("is-streaming");
      els.answerContent.innerHTML = renderRagMarkdown(answerText);
      if (els.feedbackBar) {
        els.feedbackBar.classList.remove("hidden");
      }

      els.answerLoading.classList.add("hidden");
      els.answerBodyWrap.classList.remove("hidden");
      recordRunLog("success", answerText, "");
      showToast("참고 가이드를 바탕으로 AI 업무 답변이 생성되었습니다.", "success");
    } catch (error) {
      cancelStreamRender();
      els.answerLoading.classList.add("hidden");
      els.answerContent.classList.remove("is-streaming");
      if (els.feedbackBar) {
        els.feedbackBar.classList.remove("hidden");
      }
      if (error.name === "AbortError") {
        recordRunLog("aborted", "", "사용자 취소");
        showToast("AI 답변 생성을 취소했습니다.");
        if (prevAnswerMarkdown) {
          els.answerContent.innerHTML = renderRagMarkdown(prevAnswerMarkdown);
          els.answerBodyWrap.classList.remove("hidden");
        } else {
          els.answerBodyWrap.classList.add("hidden");
          els.answerEmpty.classList.remove("hidden");
        }
      } else {
        console.error("[RAG Gemini Error]", error);
        recordRunLog("error", "", error.message || "알 수 없는 오류");
        showToast(error.message || "AI 답변 생성 중 오류가 발생했습니다.", "error");
        if (prevAnswerMarkdown) {
          els.answerContent.innerHTML = renderRagMarkdown(prevAnswerMarkdown);
          els.answerBodyWrap.classList.remove("hidden");
        } else {
          els.answerBodyWrap.classList.add("hidden");
          els.answerEmpty.classList.remove("hidden");
        }
      }
    } finally {
      isGenerating = false;
      activeAbortController = null;
      updateAskButtonState();
    }
  }

  function prefillFromTask(task) {
    if (!task) return;

    const allTagsMap = new Map(
      getAllGuideTags().map((t) => [t.toLowerCase(), t])
    );
    selectedTags = new Set();
    for (const tag of task.tags || []) {
      const canonical = allTagsMap.get(tag.toLowerCase());
      if (canonical) selectedTags.add(canonical);
    }

    const lines = [`업무 제목: ${task.title || ""}`];
    if (task.dueDate) {
      lines.push(`마감일: ${task.dueDate}`);
    }
    if (task.description) {
      lines.push(`상세 내용:\n${task.description}`);
    }
    lines.push("이 업무를 처리하기 위한 결재선, 진행 절차, 적요, 필수 첨부서류 및 주의사항을 알려주세요.");

    els.questionInput.value = lines.join("\n");
    renderTags();
    renderRecommendedTags();
    renderMatchedGuides();
    els.questionInput.focus();
  }

  function refreshUI() {
    renderTags();
    renderRecommendedTags();
    renderMatchedGuides();
    if (hasApiKey() && modelsLoadedForKey !== apiKey.trim()) {
      loadModelsForCurrentKey({ silent: true });
    }
  }

  function resetSession() {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    isGenerating = false;
    selectedTags = new Set();
    tagSearchQuery = "";
    activeTagGroup = "budget";
    lastAnswerMarkdown = "";
    lastLogId = null;
    lastFeedback = null;
    renderFeedbackState();
    if (els.tagSearchInput) els.tagSearchInput.value = "";
    if (els.questionInput) els.questionInput.value = "";
    if (els.answerBodyWrap) els.answerBodyWrap.classList.add("hidden");
    if (els.answerLoading) els.answerLoading.classList.add("hidden");
    if (els.answerEmpty) els.answerEmpty.classList.remove("hidden");
    renderApiKeyState();
    refreshUI();
  }

  // 이벤트 바인딩
  if (els.btnToggleKey) {
    els.btnToggleKey.addEventListener("click", () => {
      const isHidden = els.apiKeyInput.type === "password";
      els.apiKeyInput.type = isHidden ? "text" : "password";
      els.btnToggleKey.textContent = isHidden ? "숨기기" : "보기";
    });
  }

  if (els.btnSaveKey) {
    els.btnSaveKey.addEventListener("click", async () => {
      const nextKey = els.apiKeyInput.value.trim();
      if (!nextKey) {
        showToast("Google AI Studio API 키를 입력해주세요.", "error");
        els.apiKeyInput.focus();
        return;
      }
      apiKey = nextKey;
      modelsLoadedForKey = "";
      safeSetStorage(STORAGE_API_KEY, apiKey);
      els.apiKeyInput.type = "password";
      if (els.btnToggleKey) els.btnToggleKey.textContent = "보기";
      renderApiKeyState();
      showToast("API 키가 저장되었습니다. 사용 가능한 모델 목록을 조회합니다...", "info");
      await loadModelsForCurrentKey({ silent: false });
    });
  }

  if (els.btnRefreshModels) {
    els.btnRefreshModels.addEventListener("click", () => {
      loadModelsForCurrentKey({ silent: false });
    });
  }

  if (els.btnClearKey) {
    els.btnClearKey.addEventListener("click", () => {
      if (!window.confirm("저장된 Google AI Studio API 키를 삭제하시겠습니까?")) {
        return;
      }
      apiKey = "";
      modelsLoadedForKey = "";
      availableModels = [...FALLBACK_MODELS];
      safeSetStorage(STORAGE_API_KEY, "");
      renderApiKeyState();
      showToast("API 키가 삭제되었습니다.");
    });
  }

  if (els.modelSelect) {
    els.modelSelect.addEventListener("change", (e) => {
      selectedModel = e.target.value || DEFAULT_MODEL;
      safeSetStorage(STORAGE_MODEL_KEY, selectedModel);
    });
  }

  if (els.tagSearchInput) {
    els.tagSearchInput.addEventListener("input", (e) => {
      tagSearchQuery = e.target.value;
      renderTags();
    });
    els.tagSearchInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const query = tagSearchQuery.trim();
      if (!query) return;
      e.preventDefault();
      const matches = getVisibleTagsForPool(getAllGuideTags());
      if (!matches.length) return;
      const firstTag = matches[0];
      if (selectedTags.has(firstTag)) {
        selectedTags.delete(firstTag);
      } else {
        selectedTags.add(firstTag);
      }
      tagSearchQuery = "";
      els.tagSearchInput.value = "";
      renderTags();
      renderRecommendedTags();
      renderMatchedGuides();
    });
  }

  if (els.btnApplyRecommended) {
    els.btnApplyRecommended.addEventListener("click", () => {
      const questionText = els.questionInput ? els.questionInput.value : "";
      const recommended = suggestTagsFromQuestion(questionText, getAllGuideTags());
      if (!recommended.length) return;
      for (const tag of recommended) {
        selectedTags.add(tag);
      }
      renderTags();
      renderRecommendedTags();
      renderMatchedGuides();
    });
  }

  if (els.btnClearTags) {
    els.btnClearTags.addEventListener("click", () => {
      selectedTags.clear();
      renderTags();
      renderRecommendedTags();
      renderMatchedGuides();
    });
  }

  if (els.searchModeSelect) {
    els.searchModeSelect.addEventListener("change", (e) => {
      searchMode = e.target.value || "smart";
      if (els.maxGuidesSelect) {
        els.maxGuidesSelect.disabled = searchMode === "all";
      }
      renderMatchedGuides();
    });
  }

  if (els.maxGuidesSelect) {
    els.maxGuidesSelect.addEventListener("change", (e) => {
      maxGuides = Number(e.target.value) || 8;
      renderMatchedGuides();
    });
  }

  if (els.questionInput) {
    els.questionInput.addEventListener("input", () => {
      renderRecommendedTags();
      renderMatchedGuides();
    });
    els.questionInput.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        handleAskSubmit();
      }
    });
  }

  if (els.btnAsk) {
    els.btnAsk.addEventListener("click", handleAskSubmit);
  }

  if (els.btnCancel) {
    els.btnCancel.addEventListener("click", () => {
      if (activeAbortController) {
        activeAbortController.abort();
      }
    });
  }

  if (els.btnCopyAnswer) {
    els.btnCopyAnswer.addEventListener("click", async () => {
      if (!lastAnswerMarkdown) return;
      try {
        await navigator.clipboard.writeText(lastAnswerMarkdown);
        showToast("AI 답변이 클립보드에 복사되었습니다.", "success");
      } catch {
        showToast("복사에 실패했습니다. 텍스트를 직접 선택해 복사해주세요.", "error");
      }
    });
  }

  if (els.btnFeedbackUp) {
    els.btnFeedbackUp.addEventListener("click", () => handleFeedbackClick("up"));
  }

  if (els.btnFeedbackDown) {
    els.btnFeedbackDown.addEventListener("click", () => handleFeedbackClick("down"));
  }

  // 초기 렌더링
  renderQuickExamples();
  renderApiKeyState();

  return {
    refreshUI,
    prefillFromTask,
    resetSession,
  };
}
