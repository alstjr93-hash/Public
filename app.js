/* ==========================================================================
   Mason Talk 대시보드 (피클 × 메타 뮤즈)
   - 카톡 단톡방 1화면: 100dvh 채팅방 + 상단 ≡ 드로어(검색·회의·규칙·계정) + 하단 입력바(+ 시트)
   - Google 로그인 게이트(GIS) · 세션 토큰은 localStorage에 영구 보관(창을 닫아도 유지)
   - @뮤즈 · @피클 · @all 멘션 자동완성·자동 라우팅, **굵게**·자동 링크·긴 글 접기
   - 카톡식 읽음 '1'(picked_at 없음) · 답장 중… 타이핑 말풍선(picked_at 있음) · 줄글 자동 문단 포매터
   - 전송 직후 60초간 4초 빠른 확인 → 평상시 28초 동기화(백그라운드 탭에서는 쉼)
   - 대화 기록은 /api/agent-chat/feed (모든 대화), 답변 확인은 ack, 대기 취소는 cancel
   ========================================================================== */

(() => {
  'use strict';

  const CFG = window.AI_OFFICE_CONFIG || {};
  const GIS_SRC = 'https://accounts.google.com/gsi/client';

  const KEYS = {
    session: 'aiOffice.session',
    mode: 'aiOffice.mode',
    turns: 'aiOffice.turns',
    target: 'aiOffice.target',
    hidden: 'aiOffice.hidden',
  };

  const FEED_POLL_MS = 28000;
  const FAST_POLL_MS = 4000;
  const FAST_WINDOW_MS = 60000;
  // 세션 만료가 이만큼 남으면 서버에 조용히 연장을 요청한다(30일 슬라이딩).
  const SESSION_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
  // 긴 답변 접기 기준
  const LONG_TEXT_CHARS = 350;
  const LONG_TEXT_LINES = 10;

  const SPEAKERS = {
    pickle: { key: 'pickle', label: '피클 AI', short: '피', typingLabel: '피클' },
    muse: { key: 'muse', label: '메타 뮤즈', short: '뮤', typingLabel: '뮤즈' },
    web: { key: 'muse', label: '메타 뮤즈', short: '뮤', typingLabel: '뮤즈' },
    'agent-room': { key: 'muse', label: '메타 뮤즈', short: '뮤', typingLabel: '뮤즈' },
    // 제미나이는 2026-12-14 제외됐다. 브라우저에 남은 옛 기록(localStorage)을
    // 엉뚱한 발언자로 바꾸지 않도록 표시용 이름만 남겨 둔다(새 항목은 생기지 않는다).
    gemini: { key: 'gemini', label: '제미나이', short: '제', typingLabel: '제미나이' },
  };

  const TARGET_HINTS = {
    web: '기획·카피·아이디어는 뮤즈가 답해요.',
    pickle: '브라우저·메일·실행은 피클이 직접 확인해 답해요.',
    both: '같은 질문을 뮤즈와 피클에게 함께 보내요. 답변은 각자 따로 와요.',
  };

  const TARGET_LABELS = {
    web: '메타 뮤즈',
    pickle: '피클 AI',
    both: '뮤즈·피클',
  };

  const TARGETS = ['web', 'pickle', 'both'];
  // 옛 화면이 저장해 둔 'all'(전체)·'gemini'는 둘 다·뮤즈로 읽는다.
  const normalizeTarget = (value) => (value === 'all' ? 'both' : value === 'gemini' ? 'web' : value);

  const MENTIONS = [
    { name: '뮤즈', target: 'web', label: '메타 뮤즈' },
    { name: '피클', target: 'pickle', label: '피클 AI' },
    { name: 'all', target: 'both', label: '모두에게' },
  ];

  // 이미지 첨부: 최대 4장 · 긴 변 1280px · JPEG 0.82 · 서버 상한(장당 base64 600KB)
  const MAX_IMAGES = 4;
  const IMAGE_MAX_SIDE = 1280;
  const IMAGE_QUALITY = 0.82;
  const MAX_IMAGE_B64_CHARS = 600 * 1024;
  const IMAGE_DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;
  // 압축 입력용: iPhone HEIC처럼 브라우저가 canvas로 JPEG 변환할 수 있는 다른 image/* 형식도 받아 둔다.
  const SOURCE_DATA_URL_RE = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i;
  const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  // 텍스트 없이 사진만 보낼 때 서버가 채워 주는 본문 — 말풍선에는 사진만 그리고 글은 감춘다.
  const IMAGE_PLACEHOLDER_RE = /^\(사진 \d+장\)$/;

  // 한글 자판 입력 중간 상태(ㅍ, ㅁ …)도 걸리도록 호환용 자모를 초성(ᄑ …)으로 바꿔 비교한다.
  const COMPAT_JAMO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  const CHOSEONG_JAMO = 'ᄀᄁᄂᄃᄄᄅᄆᄇᄈᄉᄊᄋᄌᄍᄎᄏᄐᄑᄒ';

  const timeFmt = new Intl.DateTimeFormat('ko-KR', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Seoul',
  });
  const dayFmt = new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
    timeZone: 'Asia/Seoul',
  });
  const dayKeyFmt = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Seoul',
  });

  // ── 멘션 · 텍스트 파싱 (순수 함수) ─────────────────────────────────────
  // @뮤즈 / @피클 / @all (뒤에 영문·숫자가 붙은 @allstar 같은 건 제외)
  const MENTION_RE = /@(뮤즈|피클|all)(?![A-Za-z0-9_])/g;

  function findMentions(text) {
    const found = new Set();
    const re = new RegExp(MENTION_RE.source, 'gi');
    let match;
    while ((match = re.exec(String(text || '')))) found.add(match[1].toLowerCase());
    return found;
  }

  // 1회 질문의 멘션 자동 라우팅:
  //   @all 또는 (@뮤즈 + @피클) → both / @피클만 → pickle / @뮤즈만 → web / 멘션 없음 → null
  function resolveMentionTarget(text) {
    const found = findMentions(text);
    if (!found.size) return null;
    if (found.has('all') || (found.has('뮤즈') && found.has('피클'))) return 'both';
    if (found.has('피클')) return 'pickle';
    if (found.has('뮤즈')) return 'web';
    return null;
  }

  // 자판 입력 중간(ㅍ → 피, ㅁ → 뮤)도 걸리도록 NFD(자모 분해) 기준으로 비교한다.
  function normalizeMentionQuery(token) {
    let q = String(token || '').trim().normalize('NFD').toLowerCase();
    if (q.length === 1) {
      const idx = COMPAT_JAMO.indexOf(q);
      if (idx >= 0) q = CHOSEONG_JAMO[idx];
    }
    return q;
  }

  function mentionMatches(mention, token) {
    const raw = String(token || '').trim();
    if (!raw) return true;
    const q = normalizeMentionQuery(raw);
    const name = String(mention.name).normalize('NFD').toLowerCase();
    const label = String(mention.label).normalize('NFD').toLowerCase();
    return name.startsWith(q) || label.startsWith(q);
  }

  function isLongText(text) {
    const value = String(text == null ? '' : text);
    return value.length >= LONG_TEXT_CHARS || value.split('\n').length >= LONG_TEXT_LINES;
  }

  // URL 끝에 붙은 문장부호(.,;:!? 나 짝 없는 괄호)는 링크 밖으로 뺀다.
  function splitTrailingUrl(raw) {
    let url = String(raw || '');
    let trail = '';
    while (url.length) {
      const ch = url[url.length - 1];
      if ('.,;:!?'.includes(ch)) {
        trail = ch + trail;
        url = url.slice(0, -1);
        continue;
      }
      if (ch === ')' && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
        trail = ch + trail;
        url = url.slice(0, -1);
        continue;
      }
      if (ch === ']' || ch === '}') {
        trail = ch + trail;
        url = url.slice(0, -1);
        continue;
      }
      break;
    }
    return { url, trail };
  }

  // ── 줄글 가독성 포매터 (순수 함수) ────────────────────────────────────
  // AI가 줄바꿈 없이 보낸 긴 줄글도 항목·문장 단위로 끊어 읽기 쉽게 만든다.
  // 모든 처리는 문자열만 다루고, 화면에는 textContent/createElement로만 넣는다(XSS 없음).
  const LONG_PARAGRAPH_CHARS = 110; // 줄바꿈 없는 문단이 이 길이 이상이면 2문장마다 나눈다
  const SENTENCE_BREAK_RE = /(?:다|요|니다|세요|죠)\.\s+|까\?\s+/g;
  const URL_SPAN_RE = /https?:\/\/[^\s<>"']+/g;
  const CIRCLED_RE = /[\u2460-\u2473\u2776-\u277F]/; // ①~⑳ · ❶~❿

  function urlSpans(text) {
    const spans = [];
    const re = new RegExp(URL_SPAN_RE.source, 'g');
    let match;
    while ((match = re.exec(text))) spans.push([match.index, match.index + match[0].length]);
    return spans;
  }

  // URL 구간은 건드리지 않고 나머지 글자만 변환한다(URL 안에 줄바꿈이 들어가 깨지지 않게).
  function mapOutsideUrls(text, transform) {
    const spans = urlSpans(text);
    let out = '';
    let cursor = 0;
    for (const [start, end] of spans) {
      if (start > cursor) out += transform(text.slice(cursor, start), out.length ? out[out.length - 1] : '\n');
      out += text.slice(start, end);
      cursor = end;
    }
    if (cursor < text.length) out += transform(text.slice(cursor), out.length ? out[out.length - 1] : '\n');
    return out;
  }

  // ① ② ③ · 1. 2. 3. · - · • · ↳ 같은 항목 구분 앞에 줄바꿈을 넣어 목록처럼 떨어지게 한다.
  function breakListMarkers(text) {
    return mapOutsideUrls(text, (part, previousChar) => {
      let out = '';
      let i = 0;
      const endsLine = () => (out.length ? out[out.length - 1] === '\n' : previousChar === '\n');
      const prevNonSpaceOf = (index) => {
        let j = index - 1;
        while (j >= 0 && (part[j] === ' ' || part[j] === '\t')) j -= 1;
        return j >= 0 ? { char: part[j], index: j } : { char: previousChar, index: -1 };
      };
      // 지금 줄이 이미 목록 항목으로 시작하면(예: "- 예산 확인 - 일정 확인") 뒤에 이은 '- '도 항목으로 본다.
      const lineStartsWithListMarker = () => {
        const lineText = out.slice(out.lastIndexOf('\n') + 1).trimStart();
        return /^(-|•|↳)[ \t]/.test(lineText) || CIRCLED_RE.test(lineText[0] || '') || /^\d{1,2}\.\s/.test(lineText);
      };
      while (i < part.length) {
        const ch = part[i];
        let markerLength = 0;
        if (CIRCLED_RE.test(ch) || ch === '•' || ch === '↳') {
          markerLength = 1;
        } else if (ch === '-' && part[i + 1] === ' ') {
          // 문장이 끝난 뒤에 이어붙인 " - 항목" 또는 이미 목록인 줄의 "- 항목"만 끊는다("A - B" 본문은 그대로).
          if (/[.!?:]/.test(prevNonSpaceOf(i).char) || lineStartsWithListMarker()) markerLength = 1;
        } else if (ch >= '0' && ch <= '9') {
          const m = /^(\d{1,2})\.\s+/.exec(part.slice(i));
          if (m) {
            const before = i > 0 ? part[i - 1] : previousChar;
            const prev = prevNonSpaceOf(i);
            const prevIsDateDot = prev.char === '.' && prev.index > 0 && /\d/.test(part[prev.index - 1]);
            const boundary = before === '\n' || /[\s.!?:;)\]}\u2026]/.test(before);
            // 소수(1.2)·날짜(2026. 12.)·수치 뒤가 아니라 문장·줄 경계의 번호 목록만 끊는다.
            if (boundary && !prevIsDateDot && !/[\d.]/.test(before)) markerLength = m[0].length;
          }
        }
        if (markerLength) {
          if (!endsLine()) {
            out = out.replace(/[ \t]+$/, '');
            out += '\n';
          }
          out += part.slice(i, i + markerLength);
          i += markerLength;
          continue;
        }
        out += ch;
        i += 1;
      }
      return out;
    });
  }

  // 줄바꿈 없는 110자 이상 통짜 줄 → 한국어 문장 종결(다. 요. 니다. 세요. 죠. 까?)마다
  // 2문장씩 묶어 문단(\n\n)으로 나눈다. URL 내부·소수점은 절대 자르지 않는다.
  function breakLongParagraphs(text) {
    return text
      .split(/\n{2,}/)
      .map((block) =>
        block
          .split('\n')
          .map((para) => {
            if (para.length < LONG_PARAGRAPH_CHARS || para.trim().length < LONG_PARAGRAPH_CHARS) return para;
            const spans = urlSpans(para);
            const cuts = [];
            const re = new RegExp(SENTENCE_BREAK_RE.source, 'g');
            let match;
            while ((match = re.exec(para))) {
              const start = match.index;
              const end = match.index + match[0].length;
              if (spans.some(([s, e]) => start < e && end > s)) continue;
              cuts.push({ start, end });
            }
            if (cuts.length < 2) return para;
            let out = '';
            let cursor = 0;
            let count = 0;
            for (const cut of cuts) {
              count += 1;
              if (count % 2 === 0) {
                out += para.slice(cursor, cut.start) + para.slice(cut.start, cut.end).trimEnd() + '\n\n';
                cursor = cut.end;
              }
            }
            out += para.slice(cursor);
            return out.replace(/\n{3,}/g, '\n\n').trim();
          })
          .join('\n'),
      )
      .join('\n\n');
  }

  // 원문 → 줄바꿈/문단이 정리된 글. 빈 줄(\n\n)은 문단, 한 줄(\n)은 줄바꿈.
  function prettifyText(rawText) {
    let text = String(rawText == null ? '' : rawText).replace(/\r\n?/g, '\n').trim();
    if (!text) return '';
    text = text.replace(/\n{3,}/g, '\n\n');
    text = breakListMarkers(text);
    text = breakLongParagraphs(text);
    return text.replace(/\n{3,}/g, '\n\n').trim();
  }

  // 안전한 DOM 조립(textContent/createElement만 사용, innerHTML 없음):
  //  **굵게** → <strong>, https://... → <a target="_blank" rel="noopener noreferrer">
  const RICH_RE = /\*\*([^*\n]+?)\*\*|https?:\/\/[^\s<>"']+/g;

  function appendInlineRich(container, rawText) {
    const value = String(rawText == null ? '' : rawText);
    let last = 0;
    let match;
    const re = new RegExp(RICH_RE.source, 'g');
    while ((match = re.exec(value))) {
      if (match.index > last) container.append(document.createTextNode(value.slice(last, match.index)));
      if (match[1] !== undefined) {
        const strong = document.createElement('strong');
        strong.textContent = match[1];
        container.append(strong);
      } else {
        const { url, trail } = splitTrailingUrl(match[0]);
        if (/^https?:\/\/\S+$/i.test(url)) {
          const link = document.createElement('a');
          link.className = 'auto-link';
          link.setAttribute('href', url);
          link.setAttribute('target', '_blank');
          link.setAttribute('rel', 'noopener noreferrer');
          link.textContent = url;
          container.append(link);
        } else {
          container.append(document.createTextNode(match[0]));
        }
        if (trail) container.append(document.createTextNode(trail));
      }
      last = match.index + match[0].length;
    }
    if (last < value.length) container.append(document.createTextNode(value.slice(last)));
  }

  // 문단(<p>)은 여백으로, 한 줄(\n)은 줄바꿈으로 분리해 조립한다.
  function appendRichText(container, rawText) {
    const formatted = prettifyText(rawText);
    if (!formatted) return;
    for (const paragraph of formatted.split(/\n{2,}/)) {
      const p = document.createElement('p');
      p.className = 'bubble-p';
      appendInlineRich(p, paragraph);
      container.append(p);
    }
  }

  function stripMeetingHeader(message) {
    if (!message) return '';
    const withoutHeader = String(message).replace(/^\[자동 회의 \d+\/\d+\]\s*/, '');
    const cut = withoutHeader.indexOf('\n\n이전 의견(');
    return (cut >= 0 ? withoutHeader.slice(0, cut) : withoutHeader).trim();
  }

  function sameQuestion(a, b) {
    if (!a || !b || a.meeting_id || b.meeting_id) return false;
    // 같은 질문을 같은 대상에게 두 번 보낸 경우까지 묶지 않도록 서로 다른 대상일 때만 공유로 본다.
    if (a.source === b.source) return false;
    if (stripMeetingHeader(a.message) !== stripMeetingHeader(b.message)) return false;
    const gap = Math.abs(new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime());
    return gap < 5000;
  }

  function sharedQuestionIds(items) {
    const shared = new Set();
    for (let index = 0; index < items.length; index += 1) {
      const next = items[index + 1];
      if (sameQuestion(items[index], next)) {
        shared.add(items[index].id);
        shared.add(next.id);
      }
    }
    return shared;
  }

  // 내가 보낸 지시(1회 질문 + 내가 시작한 회의의 첫 항목). AI가 직접 올린 글(author)은 제외.
  function isMineItem(item) {
    if (authorSpeaker(item)) return false;
    if (!item.meeting_id) return true;
    return Number(item.turn_index) === 1;
  }

  function matchesQuery(item, rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) return true;
    const speaker = speakerOf(item.source);
    const author = authorSpeaker(item);
    const hay = [item.message, item.reply, item.topic, speaker.label, author ? author.label : '']
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    return hay.includes(q);
  }

  function activeMeetingIds(items) {
    const set = new Set();
    for (const item of items) {
      if (item.meeting_id && item.status === 'pending') set.add(item.meeting_id);
    }
    return set;
  }

  // ── DOM ────────────────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);
  let el = {};

  function cacheElements() {
    el = {
      boot: $('boot'),
      loginView: $('login-view'),
      appView: $('app-view'),
      googleSlot: $('google-button'),
      loginHint: $('login-hint'),
      configWarning: $('config-warning'),
      userChip: $('user-chip'),
      drawerOpen: $('drawer-open'),
      drawerRoot: $('drawer'),
      drawerBackdrop: $('drawer-backdrop'),
      drawerClose: $('drawer-close'),
      drawerBody: document.querySelector('.drawer-body'),
      searchButton: $('search-button'),
      roomSearch: $('room-search'),
      filterChips: Array.from(document.querySelectorAll('.filter-chip')),
      filterBar: $('filter-bar'),
      filterSummary: $('filter-summary'),
      filterReset: $('filter-reset'),
      meetingNotice: $('meeting-notice'),
      meetingNoticeBtn: $('meeting-notice-btn'),
      meetingNoticeText: $('meeting-notice-text'),
      roomStatus: $('room-status'),
      roomPanel: $('room-panel'),
      roomMessages: $('room-messages'),
      roomEmpty: $('room-empty'),
      roomInput: $('room-input'),
      roomSend: $('room-send'),
      roomHint: $('room-hint'),
      roomClear: $('room-clear'),
      roomUndo: $('room-undo'),
      plusButton: $('plus-button'),
      attachPreview: $('attach-preview'),
      photoInput: $('photo-input'),
      cameraInput: $('camera-input'),
      photoPick: $('photo-pick'),
      cameraPick: $('camera-pick'),
      attachHint: $('attach-hint'),
      lightbox: $('lightbox'),
      lightboxClose: $('lightbox-close'),
      lightboxStage: $('lightbox-stage'),
      lightboxCaption: $('lightbox-caption'),
      sheetRoot: $('plus-sheet'),
      sheetBackdrop: $('plus-backdrop'),
      sheetClose: $('plus-close'),
      sheetDone: $('plus-done'),
      modeSingle: $('mode-single'),
      modeMeeting: $('mode-meeting'),
      turnSection: $('turn-section'),
      turnPills: $('turn-pills'),
      pills: Array.from(document.querySelectorAll('.pill')),
      targetSection: $('target-section'),
      roomTargetRow: $('room-target'),
      roomTargets: Array.from(document.querySelectorAll('.rtarget')),
      targetHint: $('target-hint'),
      meetingCard: $('meeting-card'),
      mentionPopup: $('mention-popup'),
      mentionButtons: Array.from(document.querySelectorAll('.mention-option')),
      logout: $('logout-button'),
      pushToggle: $('push-toggle'),
      pushIcon: $('push-icon'),
      pushLabel: $('push-label'),
      pushPanel: $('push-panel'),
      pushClose: $('push-close'),
      pushStateText: $('push-state'),
      pushHint: $('push-hint'),
      pushEnable: $('push-enable'),
      pushTest: $('push-test'),
      pushDisable: $('push-disable'),
      toast: $('toast'),
    };
  }

  // ── 상태 ───────────────────────────────────────────────────────────────
  const state = {
    session: null,
    target: 'web',
    mode: 'single',
    turns: 4,
    feed: [],
    attachments: [],
    attachBusy: 0,
    lightbox: { open: false, images: [], index: 0 },
    hidden: new Set(),
    expanded: new Set(),
    filter: 'all', // all | meeting | mine
    query: '',
    forceScroll: true,
    fastUntil: 0,
    lastSync: 0,
    mention: { open: false, items: [], index: 0, at: 0, end: 0 },
    gis: false,
    push: { supported: true, reason: '', permission: 'default', subscribed: false, endpoint: '', busy: false },
    busy: { room: false, feed: false, cancel: new Set() },
  };

  // ── 유틸 ───────────────────────────────────────────────────────────────
  class AppError extends Error {
    constructor(kind, options = {}) {
      super(options.message || kind);
      this.kind = kind;
      this.status = options.status || 0;
      this.detail = options.message || '';
      this.retryAfter = options.retryAfter || null;
    }
  }

  function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, value);
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  const speakerOf = (source) => SPEAKERS[source] || SPEAKERS.web;

  // 글쓴이(author) 판별 — source는 '답할 사람'이라 작성자와 다르다(사용자가 @피클에게 보낸 질문도 source=pickle).
  // · author 없음(또는 "user"·"me") → 대시보드 사용자가 쓴 글(오른쪽 내 말풍선)
  // · author "pickle" → 피클 AI가 직접 올린 글(왼쪽 '피클 AI' 말풍선)
  // · author "muse"·"agent-room"(옛 값 "web" 포함) → 메타 뮤즈가 직접 올린 글(왼쪽 '메타 뮤즈' 말풍선)
  // server: /api/muse-chat/send author="pickle"(v1.12.0) · /api/muse-chat/from-muse author="agent-room"(v1.9.0)
  const USER_AUTHORS = new Set(['user', 'me', 'mason']);
  function authorSpeaker(item) {
    const raw = item && item.author != null ? String(item.author).trim().toLowerCase() : '';
    if (!raw || USER_AUTHORS.has(raw)) return null;
    if (raw === 'pickle') return SPEAKERS.pickle;
    if (raw === 'muse' || raw === 'agent-room' || raw === 'web') return SPEAKERS.muse;
    return speakerOf(raw);
  }

  function fmtTime(iso) {
    const date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime())) return '';
    return timeFmt.format(date);
  }

  function fmtDayFull(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : dayFmt.format(date);
  }

  function dayKeyOf(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : dayKeyFmt.format(date);
  }

  // ── 이미지 첨부 (검증 · 캔버스 리사이즈/압축) ──────────────────────────
  function normalizeStoredImages(images) {
    if (!Array.isArray(images)) return [];
    const result = [];
    for (const raw of images) {
      if (result.length >= MAX_IMAGES) break;
      if (!raw || typeof raw !== 'object') continue;
      const dataUrl = typeof raw.data_url === 'string' ? raw.data_url.trim() : '';
      const match = IMAGE_DATA_URL_RE.exec(dataUrl);
      if (!match) continue;
      const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
      if (!IMAGE_MIMES.includes(mime)) continue;
      const cleanName =
        typeof raw.name === 'string' ? raw.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120) : '';
      const ext = mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1];
      result.push({
        name: cleanName || `photo-${result.length + 1}.${ext}`,
        mime_type: mime,
        data_url: dataUrl,
      });
    }
    return result;
  }

  // 긴 변이 maxSide를 넘으면 비율을 지켜 줄인다(작은 사진은 그대로).
  function targetDims(width, height, maxSide = IMAGE_MAX_SIDE) {
    const w = Math.max(1, Math.round(Number(width) || 0));
    const h = Math.max(1, Math.round(Number(height) || 0));
    const longest = Math.max(w, h);
    if (!longest || longest <= maxSide) return { width: w, height: h };
    const scale = maxSide / longest;
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
  }

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('파일을 읽지 못했어요.'));
      reader.readAsDataURL(file);
    });
  }

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('이미지를 불러오지 못했어요.'));
      img.src = src;
    });
  }

  function safeFileName(name, ext) {
    const base = String(name || '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .replace(/\.[A-Za-z0-9]+$/, '');
    return `${(base || 'photo').slice(0, 80)}.${ext}`;
  }

  // 고른 사진을 브라우저 <canvas>로 긴 변 1280px·JPEG quality 0.82로 줄여 보낸다.
  // 여전히 서버 상한(600KB)을 넘으면 품질을 낮추고 해상도도 줄여 다시 시도한다.
  // GIF(움직이는 사진)는 용량이 허용 범위면 원본 그대로 둔다(캔버스에 그리면 첫 장만 남음).
  async function compressImageFile(file) {
    const original = await readFileAsDataURL(file);
    const match = SOURCE_DATA_URL_RE.exec(original);
    if (!match) throw new Error('이미지 파일이 아니에요.');
    const originalMime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    const originalWithinLimit = original.length <= MAX_IMAGE_B64_CHARS && IMAGE_MIMES.includes(originalMime);
    if (originalMime === 'image/gif' && originalWithinLimit) {
      return { name: safeFileName(file && file.name, 'gif'), mime_type: 'image/gif', data_url: original };
    }
    try {
      const img = await loadImageElement(original);
      const naturalW = Number(img.naturalWidth || img.width || 0);
      const naturalH = Number(img.naturalHeight || img.height || 0);
      if (!naturalW || !naturalH) throw new Error('이미지 크기를 알 수 없어요.');
      let maxSide = IMAGE_MAX_SIDE;
      let quality = IMAGE_QUALITY;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const { width, height } = targetDims(naturalW, naturalH, maxSide);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext && canvas.getContext('2d');
        if (!ctx) throw new Error('캔버스를 쓸 수 없어요.');
        // 투명 PNG를 JPEG로 바꾸면 검게 변하므로 흰 바탕을 깐다.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const out = canvas.toDataURL('image/jpeg', quality);
        if (typeof out !== 'string' || !/^data:image\/jpeg;base64,/i.test(out) || out.length <= 23) {
          throw new Error('압축에 실패했어요.');
        }
        if (out.length <= MAX_IMAGE_B64_CHARS) {
          return { name: safeFileName(file && file.name, 'jpg'), mime_type: 'image/jpeg', data_url: out };
        }
        quality = Math.max(0.5, Number((quality - 0.12).toFixed(2)));
        maxSide = Math.max(640, Math.round(maxSide * 0.8));
      }
      throw new Error('용량을 줄여도 한 장 최대 크기(600KB)를 넘어요.');
    } catch (error) {
      // 브라우저가 이미지·캔버스를 다루지 못하면(테스트 환경 등) 원본이 허용 범위 안일 때만 그대로 보낸다.
      if (originalWithinLimit) {
        const ext = originalMime === 'image/jpeg' ? 'jpg' : originalMime.split('/')[1];
        return { name: safeFileName(file && file.name, ext), mime_type: originalMime, data_url: original };
      }
      throw error instanceof Error ? error : new Error('사진을 첨부하지 못했어요.');
    }
  }

  async function addPhotoFiles(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    const room = MAX_IMAGES - state.attachments.length;
    if (room <= 0) {
      toast(`사진은 최대 ${MAX_IMAGES}장까지 첨부할 수 있어요.`, 'error');
      return;
    }
    const accepted = files.filter(
      (file) => /^image\//i.test(String(file.type || '')) || /\.(jpe?g|png|webp|gif)$/i.test(String(file.name || '')),
    );
    if (!accepted.length) {
      toast('사진 파일만 첨부할 수 있어요.', 'error');
      return;
    }
    if (accepted.length > room) toast(`사진은 최대 ${MAX_IMAGES}장이라서 ${room}장만 첨부했어요.`);
    const picks = accepted.slice(0, room);
    const before = state.attachments.length;
    state.attachBusy += picks.length;
    updateAttachHint();
    for (const file of picks) {
      try {
        const image = await compressImageFile(file);
        if (state.attachments.length < MAX_IMAGES) {
          state.attachments.push(image);
          renderAttachments();
        }
      } catch (error) {
        toast(error && error.message ? error.message : '사진을 첨부하지 못했어요.', 'error');
      } finally {
        state.attachBusy = Math.max(0, state.attachBusy - 1);
        updateAttachHint();
      }
    }
    renderAttachments();
    if (state.attachments.length > before) closeSheet();
  }

  function removeAttachment(index) {
    state.attachments.splice(index, 1);
    renderAttachments();
    updateAttachHint();
  }

  function clearAttachments() {
    state.attachments = [];
    state.attachBusy = 0;
    if (el.attachPreview) {
      el.attachPreview.replaceChildren();
      el.attachPreview.hidden = true;
    }
    if (el.plusButton) {
      el.plusButton.classList.remove('has-attach');
      delete el.plusButton.dataset.count;
    }
    updateAttachHint();
  }

  function updateAttachHint() {
    if (!el.attachHint) return;
    if (state.attachBusy > 0) {
      el.attachHint.hidden = false;
      el.attachHint.textContent = `사진을 줄이는 중… (${state.attachBusy})`;
    } else if (state.attachments.length >= MAX_IMAGES) {
      el.attachHint.hidden = false;
      el.attachHint.textContent = `사진 ${MAX_IMAGES}장을 모두 첨부했어요.`;
    } else {
      el.attachHint.hidden = true;
      el.attachHint.textContent = '';
    }
  }

  function renderAttachments() {
    if (!el.attachPreview) return;
    el.attachPreview.replaceChildren();
    const list = state.attachments;
    el.attachPreview.hidden = list.length === 0;
    list.forEach((image, index) => {
      const thumb = h('img', {
        class: 'attach-thumb',
        src: image.data_url,
        alt: image.name || `첨부 사진 ${index + 1}`,
        draggable: 'false',
      });
      const remove = h(
        'button',
        { class: 'attach-remove', type: 'button', 'aria-label': `사진 ${index + 1} 빼기`, title: '사진 빼기' },
        '✕',
      );
      remove.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        removeAttachment(index);
      });
      el.attachPreview.append(h('div', { class: 'attach-item', dataset: { index: String(index) } }, thumb, remove));
    });
    if (el.plusButton) {
      el.plusButton.classList.toggle('has-attach', list.length > 0);
      if (list.length) el.plusButton.dataset.count = String(list.length);
      else delete el.plusButton.dataset.count;
    }
  }

  // ── 사진 라이트박스 ─────────────────────────────────────────────────
  function openLightbox(images, index = 0) {
    const list = normalizeStoredImages(images);
    if (!list.length || !el.lightbox) return;
    const safeIndex = Math.max(0, Math.min(list.length - 1, Number(index) || 0));
    state.lightbox = { open: true, images: list, index: safeIndex };
    el.lightbox.hidden = false;
    renderLightbox();
    document.body.classList.add('lightbox-open');
    if (el.lightboxClose && typeof el.lightboxClose.focus === 'function') {
      try {
        el.lightboxClose.focus({ preventScroll: true });
      } catch {
        /* 무시 */
      }
    }
  }

  function renderLightbox() {
    if (!el.lightbox || !state.lightbox.open) return;
    const { images, index } = state.lightbox;
    const current = images[index];
    if (!current) return;
    el.lightboxStage.replaceChildren(
      h('img', { class: 'lightbox-img', src: current.data_url, alt: current.name || `첨부 사진 ${index + 1}` }),
    );
    if (el.lightboxCaption) {
      el.lightboxCaption.textContent = images.length > 1 ? `${index + 1} / ${images.length}` : current.name || '';
    }
  }

  function closeLightbox() {
    if (!el.lightbox || el.lightbox.hidden) return;
    el.lightbox.hidden = true;
    state.lightbox = { open: false, images: [], index: 0 };
    if (el.lightboxStage) el.lightboxStage.replaceChildren();
    if (el.lightboxCaption) el.lightboxCaption.textContent = '';
    document.body.classList.remove('lightbox-open');
  }

  function readJSON(key, fallback) {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* 저장 공간이 막혀도 화면 동작은 계속 */
    }
  }

  // ── 세션 저장소 ────────────────────────────────────────────────────────
  // 세션 토큰만 localStorage에 둔다. 사파리·홈 화면 웹앱(PWA)을 완전히 닫았다
  // 열어도 남아 있어서 구글 로그인을 다시 하지 않는다(서버 토큰 유효기간 30일).
  let sessionStoreCache = null;

  function sessionStore() {
    if (sessionStoreCache) return sessionStoreCache;
    try {
      const probe = `${KEYS.session}.probe`;
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      sessionStoreCache = localStorage;
    } catch {
      sessionStoreCache = sessionStorage;
    }
    return sessionStoreCache;
  }

  function parseSession(store) {
    try {
      const saved = JSON.parse(store.getItem(KEYS.session) || 'null');
      return saved && saved.token ? saved : null;
    } catch {
      return null;
    }
  }

  function removeSession() {
    try {
      localStorage.removeItem(KEYS.session);
    } catch {
      /* 무시 */
    }
    try {
      sessionStorage.removeItem(KEYS.session);
    } catch {
      /* 무시 */
    }
  }

  function toast(message, kind = '') {
    el.toast.textContent = message;
    el.toast.className = `toast show ${kind}`.trim();
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      el.toast.className = 'toast';
    }, kind === 'error' ? 5200 : 3400);
  }

  function setBusy(button, busy) {
    if (!button) return;
    button.classList.toggle('is-busy', busy);
    button.disabled = busy;
    button.setAttribute('aria-busy', String(busy));
  }

  function configReady() {
    const id = String(CFG.GOOGLE_CLIENT_ID || '');
    const base = String(CFG.RELAY_BASE_URL || '');
    return (
      /\.apps\.googleusercontent\.com$/.test(id) &&
      /^https?:\/\//.test(base) &&
      !/YOUR|EXAMPLE/i.test(base)
    );
  }

  // ── API ────────────────────────────────────────────────────────────────
  async function api(path, { method = 'GET', body = null, auth = true } = {}) {
    if (!configReady()) throw new AppError('config', { message: '설정이 비어 있어요.' });
    const base = String(CFG.RELAY_BASE_URL).replace(/\/+$/, '');
    const headers = { Accept: 'application/json' };
    if (body !== null) headers['Content-Type'] = 'application/json';
    if (auth) {
      if (!state.session?.token) throw new AppError('unauthorized');
      headers.Authorization = `Bearer ${state.session.token}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    const slowTimer = setTimeout(() => {
      if (auth) toast('릴레이 서버를 깨우는 중이에요… 무료 플랜은 첫 요청이 느려요');
    }, 6000);

    let response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body === null ? undefined : JSON.stringify(body),
        signal: controller.signal,
        cache: 'no-store',
      });
    } catch (error) {
      throw new AppError(controller.signal.aborted ? 'timeout' : 'network', {
        message: controller.signal.aborted ? '응답이 60초 안에 오지 않았어요.' : '서버에 연결하지 못했어요.',
      });
    } finally {
      clearTimeout(timer);
      clearTimeout(slowTimer);
    }

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (response.status === 401 && auth) {
      logout('세션이 만료됐어요. 다시 로그인해 주세요.');
      throw new AppError('unauthorized');
    }

    if (!response.ok) {
      const detail =
        (data && typeof data.detail === 'string' && data.detail) ||
        (Array.isArray(data?.detail) ? '입력값을 확인해 주세요.' : '') ||
        `요청이 실패했어요 (${response.status})`;
      throw new AppError('http', {
        status: response.status,
        message: detail,
        retryAfter: response.headers.get('Retry-After'),
      });
    }
    return data || {};
  }

  function toastError(error) {
    if (!error || error.kind === 'unauthorized') return;
    console.warn('[api] 요청 실패', (error && error.stack) || error);
    if (error.kind === 'network') {
      toast('릴레이 서버에 연결하지 못했어요. Render 무료 플랜은 첫 요청이 느려요.', 'error');
    } else if (error.kind === 'timeout') {
      toast('응답이 60초 안에 오지 않았어요. 잠시 뒤 다시 시도해 주세요.', 'error');
    } else if (error.kind === 'config') {
      toast('config.js의 RELAY_BASE_URL과 GOOGLE_CLIENT_ID를 채워 주세요.', 'error');
    } else if (error.status === 429) {
      toast(`요청이 너무 잦아요. ${error.retryAfter || 60}초 뒤에 다시 시도해 주세요.`, 'error');
    } else if (error.status === 401) {
      toast('인증이 필요해요. 다시 로그인해 주세요.', 'error');
    } else {
      toast(error.detail || '요청을 처리하지 못했어요.', 'error');
    }
  }

  // ── 세션 ───────────────────────────────────────────────────────────────
  function loadSession() {
    let saved = parseSession(sessionStore());
    let fromLegacy = false;
    if (!saved) {
      // 예전 버전(sessionStorage 전용)이 남긴 세션도 한 번은 살린다.
      saved = parseSession(sessionStorage);
      fromLegacy = Boolean(saved);
    }
    if (!saved) return null;
    if (!saved.exp || saved.exp <= Date.now() + 5000) {
      removeSession();
      return null;
    }
    if (fromLegacy) saveSession(saved);
    return saved;
  }

  function saveSession(session) {
    state.session = session;
    const raw = JSON.stringify(session);
    const store = sessionStore();
    try {
      store.setItem(KEYS.session, raw);
      if (store !== sessionStorage) {
        try {
          sessionStorage.removeItem(KEYS.session);
        } catch {
          /* 무시 */
        }
      }
      return;
    } catch {
      /* localStorage가 가득 찼으면 탭 수명 저장으로 대체 */
    }
    try {
      sessionStorage.setItem(KEYS.session, raw);
    } catch {
      /* 저장 공간이 막혀도 화면 동작은 계속 */
    }
  }

  // 만료가 가까우면 서버에 같은 계정으로 토큰을 다시 발급받는다.
  async function refreshSessionIfNeeded() {
    const session = state.session;
    if (!session?.token || !session.exp) return;
    if (session.exp - Date.now() > SESSION_REFRESH_MS) return;
    try {
      const data = await api('/api/auth/refresh', { method: 'POST' });
      if (!data?.token) return;
      saveSession({
        token: data.token,
        email: data.email || session.email,
        name: data.name || session.name || '',
        exp: Date.now() + Number(data.expires_in || 0) * 1000,
      });
      el.userChip.textContent = state.session.email || '';
      el.userChip.title = state.session.email || '';
    } catch {
      /* 갱신에 실패해도 기존 세션으로 계속 쓴다(조용히 넘어간다). */
    }
  }

  function logout(message = '') {
    state.session = null;
    state.feed = [];
    state.hidden.clear();
    state.expanded.clear();
    state.busy.cancel.clear();
    state.fastUntil = 0;
    state.lastSync = 0;
    state.forceScroll = true;
    closeMention();
    closeSheet();
    closeDrawer();
    closePushPanel();
    closeLightbox();
    clearAttachments();
    document.body.classList.remove('in-app');
    removeSession();
    sessionStorage.removeItem(KEYS.hidden);
    if (window.google?.accounts?.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch {
        /* 무시 */
      }
    }
    el.appView.hidden = true;
    el.loginView.hidden = false;
    showLogin(message || '로그아웃했어요.');
  }

  // ── Google 로그인 ──────────────────────────────────────────────────────
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        existing.addEventListener('load', resolve, { once: true });
        existing.addEventListener('error', reject, { once: true });
        if (window.google?.accounts?.id) resolve();
        return;
      }
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.defer = true;
      script.onload = resolve;
      script.onerror = () => reject(new Error('script load failed'));
      document.head.append(script);
    });
  }

  async function initGoogle() {
    if (!configReady() || state.gis) return;
    el.loginHint.textContent = '';
    try {
      if (!window.google?.accounts?.id) await loadScript(GIS_SRC);
      window.google.accounts.id.initialize({
        client_id: CFG.GOOGLE_CLIENT_ID,
        callback: handleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        use_fedcm_for_prompt: false,
      });
      if (!el.googleSlot.childElementCount) {
        window.google.accounts.id.renderButton(el.googleSlot, {
          type: 'standard',
          theme: 'filled_black',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          logo_alignment: 'left',
          locale: 'ko',
          width: 300,
        });
      }
      state.gis = true;
    } catch {
      el.loginHint.textContent = 'Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인한 뒤 새로고침해 주세요.';
    }
  }

  async function handleCredential(response) {
    if (!response?.credential) return;
    el.loginHint.textContent = '로그인을 확인하는 중…';
    try {
      const data = await api('/api/auth/google', {
        method: 'POST',
        body: { credential: response.credential },
        auth: false,
      });
      saveSession({
        token: data.token,
        email: data.email,
        name: data.name || '',
        exp: Date.now() + Number(data.expires_in || 86400) * 1000,
      });
      enterApp();
      toast(`${data.email} 님, 어서 오세요`);
    } catch (error) {
      const message =
        error?.status === 403
          ? error.detail
          : error?.status === 401
            ? 'Google 계정을 확인하지 못했어요. 다시 시도해 주세요.'
            : error?.kind === 'network'
              ? '릴레이 서버에 연결하지 못했어요. Render 서버가 잠들어 있으면 잠시 뒤 다시 시도해 주세요.'
              : error?.detail || '로그인에 실패했어요.';
      el.loginHint.textContent = message;
    }
  }

  function showLogin(message = '') {
    el.appView.hidden = true;
    el.loginView.hidden = false;
    document.body.classList.remove('in-app');
    const ready = configReady();
    el.configWarning.hidden = ready;
    el.googleSlot.hidden = !ready;
    el.loginHint.textContent = message || (ready ? 'Google 계정으로 로그인하면 바로 시작해요.' : '');
    if (ready) initGoogle();
  }

  // ── 앱 진입 ────────────────────────────────────────────────────────────
  function enterApp() {
    el.loginView.hidden = true;
    el.appView.hidden = false;
    document.body.classList.add('in-app');
    el.userChip.textContent = state.session?.email || '';
    el.userChip.title = state.session?.email || '';
    closeDrawer();
    closeSheet();
    closeMention();
    closePushPanel();
    state.forceScroll = true;
    state.fastUntil = 0;
    state.lastSync = 0;
    renderRoom();
    autoResize();
    void syncRoom();
    startPolling();
    // 만료가 가까운 세션이면 뒤에서 조용히 연장한다(화면을 막지 않는다).
    void refreshSessionIfNeeded();
    // 알림 상태(권한·구독)를 맞추고, 서버가 잊은 구독은 조용히 다시 등록한다.
    void syncPush();
  }

  // ── 드로어(≡) · 시트(+) · 멘션 팝업 ─────────────────────────────────────
  function openDrawer({ focusSearch = false } = {}) {
    if (!el.drawerRoot) return;
    closeMention();
    closeSheet();
    closePushPanel();
    el.drawerRoot.hidden = false;
    el.drawerOpen.setAttribute('aria-expanded', 'true');
    if (focusSearch && el.roomSearch) {
      requestAnimationFrame(() => {
        el.roomSearch.focus();
        el.roomSearch.select();
      });
    } else if (el.drawerClose) {
      requestAnimationFrame(() => el.drawerClose.focus({ preventScroll: true }));
    }
  }

  function closeDrawer() {
    if (!el.drawerRoot || el.drawerRoot.hidden) return;
    el.drawerRoot.hidden = true;
    el.drawerOpen.setAttribute('aria-expanded', 'false');
  }

  function openSheet() {
    if (!el.sheetRoot) return;
    closeMention();
    closePushPanel();
    updateAttachHint();
    el.sheetRoot.hidden = false;
    el.plusButton.setAttribute('aria-expanded', 'true');
  }

  function closeSheet() {
    if (!el.sheetRoot || el.sheetRoot.hidden) return;
    el.sheetRoot.hidden = true;
    el.plusButton.setAttribute('aria-expanded', 'false');
  }

  function toggleSheet() {
    if (!el.sheetRoot) return;
    if (el.sheetRoot.hidden) openSheet();
    else closeSheet();
  }

  function updateMentionPopup() {
    const input = el.roomInput;
    if (!input || document.activeElement !== input) return closeMention();
    const caret = input.selectionStart ?? input.value.length;
    if (caret !== input.selectionEnd) return closeMention();
    const before = input.value.slice(0, caret);
    const at = before.lastIndexOf('@');
    if (at < 0) return closeMention();
    const token = before.slice(at + 1);
    if (token.includes('@') || /\s/.test(token) || token.length > 12) return closeMention();
    const items = MENTIONS.filter((mention) => mentionMatches(mention, token));
    if (!items.length) return closeMention();
    const prevName = state.mention.open ? state.mention.items[state.mention.index]?.name : null;
    const keep = prevName ? items.findIndex((mention) => mention.name === prevName) : -1;
    state.mention = { open: true, items, index: keep >= 0 ? keep : 0, at, end: caret };
    renderMentionPopup();
    return undefined;
  }

  function renderMentionPopup() {
    if (!el.mentionPopup) return;
    if (!state.mention.open) {
      el.mentionPopup.hidden = true;
      return;
    }
    const active = state.mention.items[state.mention.index];
    for (const button of el.mentionButtons) {
      const name = button.dataset.mention;
      const visible = state.mention.items.some((mention) => mention.name === name);
      button.hidden = !visible;
      const isActive = visible && active && active.name === name;
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-selected', String(isActive));
    }
    el.mentionPopup.hidden = false;
  }

  function closeMention() {
    if (!state.mention.open) {
      if (el.mentionPopup) el.mentionPopup.hidden = true;
      return;
    }
    state.mention = { open: false, items: [], index: 0, at: 0, end: 0 };
    if (el.mentionPopup) el.mentionPopup.hidden = true;
    for (const button of el.mentionButtons || []) {
      button.classList.remove('active');
      button.setAttribute('aria-selected', 'false');
    }
  }

  function insertMention(mention) {
    if (!mention || !state.mention.open) return;
    const { at, end } = state.mention;
    const value = el.roomInput.value;
    const after = value.slice(end);
    const tail = /^\s/.test(after) ? '' : ' ';
    const insertion = `@${mention.name}${tail}`;
    el.roomInput.value = value.slice(0, at) + insertion + after;
    const caret = at + insertion.length;
    try {
      el.roomInput.setSelectionRange(caret, caret);
    } catch {
      /* 선택 범위 지정을 못 해도 삽입은 된다 */
    }
    closeMention();
    autoResize();
    el.roomInput.focus();
  }

  function autoResize() {
    const input = el.roomInput;
    if (!input) return;
    const min = 40;
    const max = 132;
    input.style.height = 'auto';
    const raw = input.scrollHeight || 0;
    const next = Math.min(Math.max(raw, min), max);
    input.style.height = `${next}px`;
    input.style.overflowY = raw > max ? 'auto' : 'hidden';
  }

  // ── 검색 · 필터 ────────────────────────────────────────────────────────
  function setFilter(filter) {
    state.filter = ['all', 'meeting', 'mine'].includes(filter) ? filter : 'all';
    for (const chip of el.filterChips) {
      const active = chip.dataset.filter === state.filter;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
    state.forceScroll = true;
    renderRoom();
  }

  function resetFilters() {
    state.query = '';
    state.filter = 'all';
    if (el.roomSearch) el.roomSearch.value = '';
    for (const chip of el.filterChips) {
      const active = chip.dataset.filter === 'all';
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
    state.forceScroll = true;
    renderRoom();
  }

  function updateFilterBar(count) {
    const query = state.query.trim();
    const active = state.filter !== 'all' || Boolean(query);
    el.filterBar.hidden = !active;
    if (!active) return;
    const parts = [];
    if (query) parts.push(`“${query}”`);
    if (state.filter === 'meeting') parts.push('진행 중 회의');
    if (state.filter === 'mine') parts.push('내 지시');
    el.filterSummary.textContent = `${parts.join(' · ')} · ${count}건`;
  }

  function visibleFeed() {
    const base = state.feed.filter((item) => !state.hidden.has(item.id));
    const shared = sharedQuestionIds(base);
    const meetings = activeMeetingIds(base);
    const query = state.query.trim().toLowerCase();
    const items = base.filter((item) => {
      if (state.filter === 'meeting' && (!item.meeting_id || !meetings.has(item.meeting_id))) return false;
      if (state.filter === 'mine' && !isMineItem(item)) return false;
      if (query && !matchesQuery(item, query)) return false;
      return true;
    });
    return { items, shared, meetings };
  }

  // ── 채팅방 렌더링 ──────────────────────────────────────────────────────
  function updateEmptyText() {
    const textEl = $('room-empty-text');
    if (!textEl) return;
    const hasVisible = state.feed.some((item) => !state.hidden.has(item.id));
    if (state.feed.length && !hasVisible) {
      textEl.textContent = '화면을 정리했어요.\n메뉴(≡) 안의 되돌리기로 복구할 수 있어요.';
    } else if (state.filter !== 'all' || state.query.trim()) {
      textEl.textContent = '조건에 맞는 대화가 없어요.\n검색어나 필터를 바꿔 보세요.';
    } else {
      textEl.textContent = '아직 대화가 없어요.\n아래에 메시지를 보내거나 + 로 자동 회의를 시작해 보세요.';
    }
  }

  function updateUndo() {
    if (el.roomUndo) el.roomUndo.disabled = state.hidden.size === 0;
  }

  function renderRoom() {
    const { items, shared } = visibleFeed();
    const nearBottom =
      el.roomMessages.scrollHeight - el.roomMessages.scrollTop - el.roomMessages.clientHeight < 140;
    el.roomMessages.replaceChildren();
    const empty = items.length === 0;
    el.roomEmpty.hidden = !empty;
    el.roomMessages.hidden = empty;
    updateEmptyText();
    updateFilterBar(items.length);
    // 아직 상대가 읽지 않은(picked_at 없음) 내 말풍선 옆 카톡 '1'.
    const unreadFor = (entry) => (entry.status === 'pending' && !entry.picked_at ? 1 : 0);

    let lastDay = '';
    let lastBubbleKey = null;

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const dayKey = dayKeyOf(item.created_at);
      if (dayKey && dayKey !== lastDay) {
        el.roomMessages.append(h('div', { class: 'day-divider' }, fmtDayFull(item.created_at)));
        lastDay = dayKey;
        lastBubbleKey = null;
      }

      // 자동 회의 2턴 이후: 중계 배지 + 도착한 답변 말풍선
      if (item.meeting_id && Number(item.turn_index) >= 2) {
        el.roomMessages.append(relayBadge(item));
        lastBubbleKey = null;
        if (item.status === 'done' && item.reply) {
          const speaker = speakerOf(item.source);
          el.roomMessages.append(
            bubble(speaker.key, item.reply, item, speaker, {
              side: 'ai',
              timeIso: item.replied_at || item.created_at,
              foldKey: `${item.id}:r`,
              grouped: false,
            }),
          );
          lastBubbleKey = `ai:${speaker.key}`;
        }
        continue;
      }

      // 같은 질문을 둘 다에게 보낸 경우: 질문은 한 번만 그리고, 대상별 대기·답변을 아래에 붙인다.
      const prev = items[index - 1];
      const isShared = shared.has(item.id);
      const continuation = Boolean(isShared && prev && shared.has(prev.id) && sameQuestion(prev, item));
      // 둘 다에게 보낸 질문은 두 항목 중 아직 안 읽은 수(2 → 1 → 0)를 질문 말풍선 하나에 표시한다.
      let sharedUnread = 0;
      if (isShared && !continuation) {
        sharedUnread = items.reduce((total, other) => {
          if (!shared.has(other.id)) return total;
          if (other.id !== item.id && !sameQuestion(other, item)) return total;
          return total + unreadFor(other);
        }, 0);
      }
      if (!continuation) {
        // item.author가 있으면 그 AI가 직접 올린 글(예: 메타 뮤즈가 from-muse로 보낸 발제,
        // 피클 AI가 /send author="pickle"로 올린 안건)이다.
        // 사용자가 쓴 글이 아니므로 '나'가 아니라 그 발신자 이름·아바타로 그린다(server: v1.9.0 · v1.12.0).
        const author = authorSpeaker(item);
        const questionText = stripMeetingHeader(item.message);
        const meetingChip = item.meeting_id ? `회의 ${item.turn_index}/${item.max_turns}` : null;
        if (author) {
          const key = `ai:${author.key}`;
          el.roomMessages.append(
            bubble(author.key, questionText, item, author, {
              side: 'ai',
              timeIso: item.created_at,
              foldKey: `${item.id}:q`,
              grouped: lastBubbleKey === key,
              meetingChip,
              canceled: item.status === 'canceled' && !isShared,
              cancelable: !isShared && item.status === 'pending',
              images: item.images,
            }),
          );
          lastBubbleKey = key;
        } else {
          el.roomMessages.append(
            bubble('me', questionText, item, { key: 'me', label: '나', short: '나' }, {
              side: 'me',
              timeIso: item.created_at,
              foldKey: `${item.id}:q`,
              grouped: lastBubbleKey === 'me',
              meetingChip,
              canceled: item.status === 'canceled' && !isShared,
              cancelable: !isShared && item.status === 'pending',
              unread: isShared ? sharedUnread : unreadFor(item),
              images: item.images,
            }),
          );
          lastBubbleKey = 'me';
        }
      }

      if (isShared && item.status !== 'done') {
        el.roomMessages.append(targetPendingRow(item));
        lastBubbleKey = null;
      }
      if (item.status === 'done' && item.reply) {
        const speaker = speakerOf(item.source);
        const key = `ai:${speaker.key}`;
        el.roomMessages.append(
          bubble(speaker.key, item.reply, item, speaker, {
            side: 'ai',
            timeIso: item.replied_at || item.created_at,
            foldKey: `${item.id}:r`,
            grouped: lastBubbleKey === key,
          }),
        );
        lastBubbleKey = key;
      }
    }

    // 상대가 읽어간(picked_at) 대기 항목 → 채팅방 맨 아래에 '답장 중…' 타이핑 말풍선.
    const typingSpeakers = [];
    for (const item of items) {
      if (item.status !== 'pending' || !item.picked_at) continue;
      const speaker = speakerOf(item.source);
      if (typingSpeakers.some((entry) => entry.key === speaker.key)) continue;
      typingSpeakers.push(speaker);
    }
    for (const speaker of typingSpeakers) el.roomMessages.append(typingBubble(speaker));

    updateRoomStatus();
    updateMeetingCard();
    updateMeetingNotice();
    updateUndo();

    if (state.forceScroll || nearBottom) {
      state.forceScroll = false;
      requestAnimationFrame(() => {
        el.roomMessages.scrollTop = el.roomMessages.scrollHeight;
      });
    }
  }

  // 말풍선에 붙는 사진 썸네일 그리드: 1장은 큰 사진 하나, 2~4장은 깔끔한 정사각 그리드.
  function mediaGrid(images) {
    const grid = h('div', { class: `msg-media count-${Math.min(images.length, MAX_IMAGES)}` });
    images.forEach((image, index) => {
      const img = h('img', {
        class: 'msg-img',
        src: image.data_url,
        alt: image.name || `첨부 사진 ${index + 1}`,
        loading: 'lazy',
        decoding: 'async',
        draggable: 'false',
      });
      const button = h(
        'button',
        {
          class: 'msg-img-btn',
          type: 'button',
          'aria-label': `사진 ${index + 1} 크게 보기`,
          title: '크게 보기',
        },
        img,
      );
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openLightbox(images, index);
      });
      grid.append(button);
    });
    return grid;
  }

  function bubble(sideKey, text, item, speaker, opts = {}) {
    const side = opts.side === 'me' ? 'me' : 'ai';
    const keyClass = side === 'me' ? 'me' : speaker.key || 'ai';
    const rawText = text == null ? '' : String(text);
    const images = opts.images ? normalizeStoredImages(opts.images) : [];
    // 사진만 있고(text 없음 또는 서버가 채운 '(사진 N장)') 글 말풍선은 감춘다.
    const photoOnly = images.length > 0 && (!rawText.trim() || IMAGE_PLACEHOLDER_RE.test(rawText.trim()));
    const foldKey = opts.foldKey || `${item.id}:q`;
    const long = !photoOnly && isLongText(rawText);
    let expanded = state.expanded.has(foldKey);

    const msg = h('div', { class: `msg ${side} ${keyClass}${opts.grouped ? ' grouped' : ''}` });

    const wrap = h('div', { class: `bubble-wrap${long && !expanded ? ' clamped' : ''}` });
    if (images.length) wrap.append(mediaGrid(images));
    if (!photoOnly) {
      const bubbleEl = h('div', { class: `bubble${side === 'me' && images.length ? ' has-media' : ''}` });
      appendRichText(bubbleEl, rawText);
      wrap.append(bubbleEl);
    }
    const col = h('div', { class: 'msg-col' }, wrap);
    if (long) {
      const toggle = h(
        'button',
        { class: 'fold-toggle', type: 'button', 'aria-expanded': String(expanded) },
        expanded ? '접기 ▴' : '전체보기 ▾',
      );
      toggle.addEventListener('click', () => {
        if (state.expanded.has(foldKey)) state.expanded.delete(foldKey);
        else state.expanded.add(foldKey);
        expanded = state.expanded.has(foldKey);
        wrap.classList.toggle('clamped', !expanded);
        toggle.textContent = expanded ? '접기 ▴' : '전체보기 ▾';
        toggle.setAttribute('aria-expanded', String(expanded));
      });
      col.append(toggle);
    }

    const meta = h('div', { class: 'msg-side' });
    if (opts.meetingChip) meta.append(h('span', { class: 'turn-chip' }, opts.meetingChip));
    if (opts.canceled) meta.append(h('span', { class: 'turn-chip canceled' }, '🚫 취소됨'));
    if (opts.unread > 0) {
      meta.append(
        h(
          'span',
          { class: 'msg-unread', title: '아직 읽지 않았어요', 'aria-label': `안 읽음 ${opts.unread}` },
          String(opts.unread),
        ),
      );
    }
    const timeText = fmtTime(opts.timeIso);
    if (timeText) meta.append(h('time', { class: 'msg-time', datetime: opts.timeIso }, timeText));
    if (opts.cancelable) meta.append(cancelButton(item));

    const row = h('div', { class: 'msg-row' });
    if (side === 'me') {
      row.append(meta, col);
      msg.append(h('div', { class: 'msg-body' }, row));
    } else {
      msg.append(h('span', { class: `avatar ${keyClass}`, 'aria-hidden': 'true' }, speaker.short || 'AI'));
      const name = opts.grouped ? null : h('div', { class: 'msg-name' }, speaker.label || 'AI');
      row.append(col, meta);
      msg.append(h('div', { class: 'msg-body' }, name, row));
    }
    return msg;
  }

  // 상대가 질문을 읽고 답장을 쓰는 중: 왼쪽 아바타 + "뮤즈님/피클님 답장 중…" + 점 3개 말풍선
  function typingBubble(speaker) {
    const keyClass = speaker.key || 'ai';
    const dots = h('span', { class: 'typing-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
    return h(
      'div',
      { class: `msg ai ${keyClass} typing-row`, dataset: { typing: keyClass }, role: 'status', 'aria-live': 'polite' },
      h('span', { class: `avatar ${keyClass}`, 'aria-hidden': 'true' }, speaker.short || 'AI'),
      h(
        'div',
        { class: 'msg-body' },
        h('div', { class: 'msg-name typing-label' }, `${speaker.typingLabel || speaker.label}님이 답장 중…`),
        h(
          'div',
          { class: 'msg-row' },
          h('div', { class: 'msg-col' }, h('div', { class: 'bubble typing-bubble' }, dots)),
        ),
      ),
    );
  }

  function relayBadge(item) {
    const speaker = speakerOf(item.source);
    const canceled = item.status === 'canceled';
    const pending = item.status === 'pending';
    const label = canceled
      ? `🚫 회의 ${item.turn_index}/${item.max_turns} · 취소됨`
      : pending
        ? `🤝 회의 ${item.turn_index}/${item.max_turns} · ${
            item.picked_at ? `${speaker.label} 답장 중` : `${speaker.label}에게 전달 중`
          }`
        : `🤝 회의 ${item.turn_index}/${item.max_turns} · ${speaker.label} 답변 도착`;
    const badge = h(
      'div',
      { class: `relay-badge${canceled ? ' canceled' : pending ? '' : ' done'}` },
      label,
    );
    if (!pending) return badge;
    return h('div', { class: 'relay-row' }, badge, cancelButton(item));
  }

  function targetPendingRow(item) {
    const speaker = speakerOf(item.source);
    const canceled = item.status === 'canceled';
    const label = canceled
      ? `🚫 ${speaker.label} · 보내지 않았어요`
      : item.picked_at
        ? `✍️ ${speaker.label} 답장 중…`
        : `⏳ ${speaker.label} 답변 대기`;
    const badge = h('div', { class: `target-badge ${speaker.key}${canceled ? ' canceled' : ''}` }, label);
    if (canceled) return h('div', { class: 'target-row' }, badge);
    return h('div', { class: 'target-row' }, badge, cancelButton(item));
  }

  function updateRoomStatus() {
    const pending = state.feed.filter((item) => item.status === 'pending');
    if (pending.length) {
      const typing = pending.filter((item) => item.picked_at);
      const waiting = pending.filter((item) => !item.picked_at);
      const parts = [];
      if (typing.length) {
        const names = [...new Set(typing.map((item) => `${speakerOf(item.source).typingLabel}님`))];
        parts.push(`${names.join(', ')} 답장 중…`);
      }
      if (waiting.length) {
        const names = [...new Set(waiting.map((item) => speakerOf(item.source).label))];
        parts.push(`${names.join(', ')} 답변 대기`);
      }
      el.roomStatus.textContent = parts.join(' · ');
      el.roomStatus.className = 'room-status waiting';
    } else if (state.feed.some((item) => item.status === 'done')) {
      el.roomStatus.textContent = '모든 답변이 도착했어요';
      el.roomStatus.className = 'room-status done';
    } else if (state.feed.some((item) => item.status === 'canceled')) {
      el.roomStatus.textContent = '대기 중이던 메시지를 취소했어요';
      el.roomStatus.className = 'room-status canceled';
    } else if (state.feed.length) {
      el.roomStatus.textContent = '모든 답변이 도착했어요';
      el.roomStatus.className = 'room-status done';
    } else {
      el.roomStatus.textContent = '메시지를 보내면 대화가 시작돼요';
      el.roomStatus.className = 'room-status';
    }
  }

  function updateMeetingNotice() {
    if (!el.meetingNotice) return;
    const pendings = state.feed.filter((item) => item.meeting_id && item.status === 'pending');
    if (!pendings.length) {
      el.meetingNotice.hidden = true;
      return;
    }
    const pending = pendings[pendings.length - 1];
    const group = state.feed.filter((item) => item.meeting_id === pending.meeting_id);
    const topic = (group[0] && (group[0].topic || stripMeetingHeader(group[0].message))) || '';
    const speaker = speakerOf(pending.source);
    const maxTurns = pending.max_turns || (group[0] && group[0].max_turns) || pending.turn_index || 1;
    el.meetingNoticeText.textContent =
      `회의 ${pending.turn_index}/${maxTurns}턴 · ${speaker.label} ${pending.picked_at ? '답장 중' : '답변 대기'}` +
      (topic ? ` — ${topic}` : '');
    el.meetingNotice.hidden = false;
  }

  function updateMeetingCard() {
    if (!el.meetingCard) return;
    const meetings = state.feed.filter((item) => item.meeting_id);
    if (!meetings.length) {
      el.meetingCard.replaceChildren(h('p', { class: 'muted' }, '진행 중인 회의가 없어요'));
      return;
    }
    // 진행 중인 회의가 있으면 그것을, 없으면 가장 최근 회의를 보여 준다.
    const pendingItem = meetings.find((item) => item.status === 'pending');
    const latestId = pendingItem ? pendingItem.meeting_id : meetings[meetings.length - 1].meeting_id;
    const group = meetings.filter((item) => item.meeting_id === latestId);
    const pending = group.find((item) => item.status === 'pending');
    const canceled = group.some((item) => item.status === 'canceled');
    const maxTurns = Number(group[0].max_turns || group.length);
    const currentTurn = pending ? Number(pending.turn_index) : Number(group[group.length - 1].turn_index || maxTurns);
    const totalTurns = Number(group[0].max_turns || currentTurn);
    const topic = group[0].topic || stripMeetingHeader(group[0].message);
    const roster =
      Array.isArray(group[0].participants) && group[0].participants.length
        ? group[0].participants.map((source) => speakerOf(source).label).join(' → ')
        : '';

    const dots = h('div', { class: 'dots', 'aria-hidden': 'true' });
    for (let turn = 1; turn <= totalTurns; turn += 1) {
      const className =
        pending && turn === currentTurn ? 'current' : turn < currentTurn || (!pending && turn <= currentTurn) ? 'done' : '';
      dots.append(h('span', { class: className }));
    }

    const stateText = pending
      ? `${currentTurn}/${totalTurns}턴 · ${speakerOf(pending.source).label} ${pending.picked_at ? '답장 중' : '답변 대기'}`
      : canceled
        ? `${currentTurn}/${totalTurns}턴 · 취소되어 중단됨`
        : `${currentTurn}/${totalTurns}턴 · 회의 종료`;

    el.meetingCard.replaceChildren(
      h('p', { class: 'meeting-topic' }, topic),
      h('p', { class: `meeting-state${canceled && !pending ? ' canceled' : ''}` }, stateText),
      roster ? h('p', { class: 'meeting-roster' }, roster) : null,
      dots,
    );
  }

  // ── 동기화 · 스마트 폴링 ───────────────────────────────────────────────
  async function syncRoom() {
    if (!state.session || state.busy.feed) return;
    state.busy.feed = true;
    try {
      const data = await api('/api/agent-chat/feed?limit=200');
      state.feed = data.items || [];
      state.lastSync = Date.now();
      // 《응답 대기가 모두 끝났으면 빠른 확인을 멈추고 평상시 주기로 돌아간다.
      if (Date.now() < state.fastUntil && !state.feed.some((item) => item.status === 'pending')) {
        state.fastUntil = 0;
      }
      renderRoom();
      await ackVisible();
    } catch (error) {
      state.lastSync = Date.now();
      if (error.kind !== 'unauthorized') console.warn('[room] 동기화 실패', error.message);
    } finally {
      state.busy.feed = false;
    }
  }

  async function ackVisible() {
    const ids = state.feed
      .filter((item) => item.status === 'done' && !item.acked && !state.hidden.has(item.id))
      .map((item) => item.id);
    if (!ids.length) return;
    try {
      const data = await api('/api/muse-chat/ack', { method: 'POST', body: { ids } });
      const acked = new Set(data.acked || []);
      for (const item of state.feed) if (acked.has(item.id)) item.acked = true;
    } catch {
      /* 확인 처리는 다음 동기화에서 재시도된다 */
    }
  }

  function startFastPolling() {
    state.fastUntil = Date.now() + FAST_WINDOW_MS;
  }

  function pollTick() {
    if (!state.session || document.visibilityState !== 'visible') return;
    const now = Date.now();
    const fast = now < state.fastUntil;
    const interval = fast ? FAST_POLL_MS : FEED_POLL_MS;
    if (!state.lastSync || now - state.lastSync >= interval - 150) void syncRoom();
  }

  function startPolling() {
    if (startPolling.started) return;
    startPolling.started = true;
    setInterval(pollTick, 1000);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !state.session) return;
      state.lastSync = 0;
      void syncRoom();
    });
    window.addEventListener('focus', () => {
      if (!state.session) return;
      void syncRoom();
    });
    window.addEventListener('offline', () => toast('인터넷 연결이 끊겼어요.', 'error'));
  }

  // ── 전송 ───────────────────────────────────────────────────────────────
  function sendToast(meeting, target, mentionTarget) {
    if (meeting) return `${state.turns}턴 회의를 시작했어요 · 뮤즈 → 피클`;
    const prefix = mentionTarget ? '멘션 기준 · ' : '';
    if (target === 'both') return `${prefix}뮤즈·피클에게 함께 보냈어요`;
    return `${prefix}${TARGET_LABELS[target] || TARGET_LABELS.web}에게 전달했어요`;
  }

  async function sendMessage() {
    if (!state.session || state.busy.room) return;
    const message = el.roomInput.value.trim();
    const images = state.attachments.map((image) => ({
      name: image.name,
      mime_type: image.mime_type,
      data_url: image.data_url,
    }));
    // 텍스트 없이 사진만 있어도 보낼 수 있다.
    if (!message && !images.length) {
      el.roomInput.focus();
      toast(state.mode === 'meeting' ? '회의 주제를 입력해 주세요.' : '메시지를 입력해 주세요.', 'error');
      return;
    }
    const meeting = state.mode === 'meeting';
    // 1회 질문: 멘션이 있으면 멘션 대상으로 자동 라우팅, 없으면 + 시트의 기본 대상을 따른다.
    const mentionTarget = meeting ? null : resolveMentionTarget(message);
    const target = meeting ? null : mentionTarget || state.target;
    const body = {
      message,
      meeting_turns: meeting ? state.turns : 1,
      // 회의는 서버 규칙대로 뮤즈가 시작하고(마지막 턴도 뮤즈), 1회 질문은 고른 대상에게 보낸다.
      source: meeting ? 'agent-room' : target === 'pickle' ? 'pickle' : 'web',
    };
    if (!meeting) body.target = target;
    if (images.length) body.images = images;

    state.busy.room = true;
    setBusy(el.roomSend, true);
    try {
      const data = await api('/api/muse-chat/send', { method: 'POST', body });
      el.roomInput.value = '';
      autoResize();
      closeMention();
      clearAttachments();
      const created = Array.isArray(data.items) && data.items.length ? data.items : data.item ? [data.item] : [];
      for (const item of created) {
        if (!state.feed.some((existing) => existing.id === item.id)) state.feed.push(item);
      }
      state.forceScroll = true;
      renderRoom();
      toast(sendToast(meeting, target, mentionTarget));
      startFastPolling();
      await syncRoom();
      el.roomInput.focus();
    } catch (error) {
      toastError(error);
    } finally {
      state.busy.room = false;
      setBusy(el.roomSend, false);
    }
  }

  // ── 대기 취소 ──────────────────────────────────────────────────────────
  function cancelButton(item) {
    const meeting = Boolean(item.meeting_id);
    const button = h(
      'button',
      {
        class: 'cancel-btn',
        type: 'button',
        title: meeting ? '이 회의를 멈춥니다(남은 턴 취소)' : '대기 중인 메시지를 취소합니다',
        'aria-label': meeting ? '이 회의 취소' : '이 메시지 취소',
      },
      '취소',
    );
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      cancelPending(item, button);
    });
    return button;
  }

  function markCanceled(ids) {
    const target = new Set(ids);
    if (!target.size) return;
    const stamp = new Date().toISOString();
    for (const item of state.feed) {
      if (target.has(item.id)) {
        item.status = 'canceled';
        item.turns_left = 0;
        item.replied_at = item.replied_at || stamp;
      }
    }
    renderRoom();
  }

  async function cancelPending(item, button) {
    if (!state.session || state.busy.cancel.has(item.id)) return;
    state.busy.cancel.add(item.id);
    if (button) setBusy(button, true);
    try {
      const body = { id: item.id };
      if (item.meeting_id) body.meeting_id = item.meeting_id;
      const data = await api('/api/muse-chat/cancel', { method: 'POST', body });
      if (data.canceled) {
        markCanceled(data.canceled_ids && data.canceled_ids.length ? data.canceled_ids : [item.id]);
        toast(item.meeting_id ? '회의를 멈췄어요. 남은 턴은 진행되지 않아요.' : '대기 중인 메시지를 취소했어요');
      } else {
        toast(data.reason === 'not_pending' ? '이미 처리돼 취소할 항목이 없어요' : '취소할 항목이 없어요');
      }
      await syncRoom();
    } catch (error) {
      if (error.status === 404) {
        toast('이미 서버에서 정리된 항목이에요. 목록을 새로 고칠게요.');
        await syncRoom();
      } else {
        toastError(error);
      }
    } finally {
      state.busy.cancel.delete(item.id);
      if (button) setBusy(button, false);
    }
  }

  // ── 화면 정리 / 되돌리기 ───────────────────────────────────────────────
  function persistHidden() {
    writeJSON(KEYS.hidden, Array.from(state.hidden));
  }

  function clearRoom() {
    if (!state.feed.length) return;
    state.hidden = new Set(state.feed.map((item) => item.id));
    persistHidden();
    state.forceScroll = true;
    renderRoom();
    toast('화면에서만 정리했어요. 메뉴(≡) 안의 되돌리기로 복구할 수 있어요');
  }

  function undoClear() {
    state.hidden.clear();
    persistHidden();
    state.forceScroll = true;
    renderRoom();
    toast('정리하기 전으로 되돌렸어요');
  }

  // ── 모드 / 턴 수 / 기본 대상 ────────────────────────────────────────────
  function updateComposerPlaceholder() {
    if (!el.roomInput) return;
    if (state.mode === 'meeting') {
      el.roomInput.placeholder = `회의 주제 입력 (${state.turns}턴)`;
    } else {
      el.roomInput.placeholder = '메시지 입력 (@뮤즈 · @피클 · @all)';
    }
  }

  function updateRoomHint() {
    if (!el.roomHint) return;
    if (state.mode === 'meeting') {
      el.roomHint.textContent = `${state.turns}턴 · 약 ${Math.round(state.turns * 2.5)}분 걸려요. 뮤즈 → 피클 순서로 답하고 마지막 요약은 뮤즈가 맡아요.`;
    } else {
      el.roomHint.textContent = `멘션을 쓰면 그 대상에게 바로 가요 (@뮤즈 · @피클 · @all). 멘션이 없으면 기본 대상인 ${TARGET_LABELS[state.target]}에게 보내요.`;
    }
    updateComposerPlaceholder();
  }

  function setMode(mode) {
    state.mode = mode === 'meeting' ? 'meeting' : 'single';
    const meeting = state.mode === 'meeting';
    el.modeSingle.classList.toggle('active', !meeting);
    el.modeMeeting.classList.toggle('active', meeting);
    el.modeSingle.setAttribute('aria-pressed', String(!meeting));
    el.modeMeeting.setAttribute('aria-pressed', String(meeting));
    if (el.turnSection) el.turnSection.hidden = !meeting;
    if (el.turnPills) el.turnPills.hidden = !meeting;
    if (el.targetSection) el.targetSection.hidden = meeting;
    el.roomSend.textContent = meeting ? '회의 시작' : '전송';
    updateRoomHint();
    sessionStorage.setItem(KEYS.mode, state.mode);
  }

  function setTurns(turns) {
    const value = [4, 6, 8].includes(Number(turns)) ? Number(turns) : 4;
    state.turns = value;
    for (const pill of el.pills) {
      const active = Number(pill.dataset.turns) === value;
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-checked', String(active));
    }
    sessionStorage.setItem(KEYS.turns, String(value));
    updateRoomHint();
  }

  function setTarget(target) {
    const normalized = normalizeTarget(target);
    state.target = TARGETS.includes(normalized) ? normalized : 'web';
    for (const segment of el.roomTargets || []) {
      const active = segment.dataset.target === state.target;
      segment.classList.toggle('active', active);
      segment.setAttribute('aria-checked', String(active));
    }
    if (el.targetHint) el.targetHint.textContent = TARGET_HINTS[state.target];
    updateRoomHint();
    sessionStorage.setItem(KEYS.target, state.target);
  }

  // ── 알림(웹 푸시) ──────────────────────────────────────────────────────
  // 아이폰은 16.4+ 사파리에서 '홈 화면에 추가'한 앱으로 열었을 때만 웹 푸시를 받는다.
  // 서버(Render 무료)는 재시작하면 /tmp가 비어 구독을 잊으므로, 앱을 열 때마다
  // (권한이 이미 허용된 경우) 구독을 조용히 다시 등록해 스스로 복구한다.
  function pushSupport() {
    const secure = location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    const hasApi = 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone =
      window.navigator.standalone === true ||
      (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
    if (!secure) return { ok: false, reason: 'https로 열었을 때만 알림을 켤 수 있어요.' };
    if (ios && !standalone) {
      return {
        ok: false,
        reason: '아이폰은 홈 화면에 추가한 앱으로 열어야 알림을 켤 수 있어요. 사파리에서 공유 → 홈 화면에 추가 후, 그 아이콘으로 열어 주세요.',
      };
    }
    if (!hasApi) {
      return { ok: false, reason: '이 브라우저는 알림을 지원하지 않아요. iOS 16.4 이상 사파리의 홈 화면 앱에서 켜 주세요.' };
    }
    return { ok: true, reason: '' };
  }

  function urlBase64ToUint8Array(value) {
    const padding = '='.repeat((4 - (value.length % 4)) % 4);
    const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
    return bytes;
  }

  function sameKey(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
    return true;
  }

  function swReady(timeoutMs = 8000) {
    return Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error('service worker 준비 시간 초과')), timeoutMs)),
    ]);
  }

  async function pushRegistration() {
    if (!('serviceWorker' in navigator)) throw new Error('serviceWorker를 쓸 수 없어요');
    const existing = await navigator.serviceWorker.getRegistration();
    if (!existing) await navigator.serviceWorker.register('sw.js');
    return swReady();
  }

  async function currentSubscription() {
    try {
      const registration = await swReady(3500);
      return await registration.pushManager.getSubscription();
    } catch {
      return null;
    }
  }

  async function savePushSubscription(subscription) {
    const json = subscription && typeof subscription.toJSON === 'function' ? subscription.toJSON() : {};
    const endpoint = json.endpoint || (subscription && subscription.endpoint) || '';
    const keys = json.keys || {};
    const data = await api('/api/push/subscribe', {
      method: 'POST',
      body: {
        endpoint,
        keys: { p256dh: keys.p256dh || '', auth: keys.auth || '' },
        expiration_time: json.expirationTime == null ? null : json.expirationTime,
        user_agent: (navigator.userAgent || '').slice(0, 300),
      },
    });
    state.push.subscribed = true;
    state.push.endpoint = endpoint;
    return data;
  }

  function handlePushError(error) {
    const name = error && error.name;
    if (name === 'NotAllowedError') {
      toast('알림 권한이 허용되지 않았어요. 아이폰 설정 > 알림 > Mason Talk에서 허용해 주세요.', 'error');
    } else if (name === 'AbortError') {
      toast('알림 등록이 중단됐어요. 잠시 뒤 다시 시도해 주세요.', 'error');
    } else if (name === 'InvalidStateError') {
      toast('알림이 이미 등록돼 있어요. 알림을 껐다 다시 켜 주세요.', 'error');
    } else if (error && error.kind) {
      toastError(error);
    } else {
      toast('알림을 켜지 못했어요. 앱을 완전히 닫았다 다시 열어 시도해 주세요.', 'error');
    }
    console.warn('[push] 실패', error);
  }

  async function enablePush() {
    const support = pushSupport();
    if (!support.ok) {
      toast(support.reason, 'error');
      updatePushUI();
      return;
    }
    if (state.push.busy) return;
    state.push.busy = true;
    updatePushUI();
    try {
      // 권한 요청은 탭 처리 흐름에서 기다리지 않고 바로 보낸다(iOS는 await 뒤에 요청하면 거절될 수 있다).
      const permission = await Notification.requestPermission();
      state.push.permission = permission;
      if (permission !== 'granted') {
        toast(
          permission === 'denied'
            ? '알림이 꺼져 있어요. 아이폰 설정 > 알림 > Mason Talk에서 허용해 주세요.'
            : '알림을 받으려면 권한을 허용해 주세요.',
          'error',
        );
        return;
      }
      const keyData = await api('/api/push/vapid-public-key', { auth: false });
      if (!keyData.configured || !keyData.public_key) {
        toast('서버에 알림 키가 아직 준비되지 않았어요. 잠시 뒤 다시 시도해 주세요.', 'error');
        return;
      }
      const registration = await pushRegistration();
      const applicationServerKey = urlBase64ToUint8Array(keyData.public_key);
      let subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        // 서버 키가 바뀌었으면 기존 구독을 버리고 새로 만든다.
        const existingKey = subscription.options && subscription.options.applicationServerKey;
        if (existingKey && !sameKey(new Uint8Array(existingKey), applicationServerKey)) {
          await subscription.unsubscribe().catch(() => {});
          subscription = null;
        }
      }
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      }
      await savePushSubscription(subscription);
      toast('알림을 켰어요. 테스트 알림을 보내 볼게요');
      updatePushUI();
      await sendTestPush({ quiet: true });
    } catch (error) {
      handlePushError(error);
    } finally {
      state.push.busy = false;
      updatePushUI();
    }
  }

  async function disablePush() {
    if (state.push.busy) return;
    state.push.busy = true;
    updatePushUI();
    try {
      const subscription = await currentSubscription();
      if (subscription) {
        const endpoint = subscription.endpoint;
        await subscription.unsubscribe().catch(() => {});
        if (state.session) {
          await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint } }).catch(() => {});
        }
      }
      state.push.subscribed = false;
      state.push.endpoint = '';
      toast('알림을 껐어요. 언제든 다시 켤 수 있어요');
    } catch (error) {
      handlePushError(error);
    } finally {
      state.push.busy = false;
      updatePushUI();
    }
  }

  async function sendTestPush({ quiet = false } = {}) {
    try {
      const data = await api('/api/push/test', { method: 'POST', body: {} });
      if (data.ok) {
        toast(quiet ? '테스트 알림을 보냈어요. 잠금 화면에서 확인해 보세요' : '테스트 알림을 보냈어요. 몇 초 안에 도착해요');
      } else {
        toast('테스트 알림이 도착하지 않았어요. 알림을 껐다 다시 켜 보세요.', 'error');
      }
    } catch (error) {
      if (error && error.status === 404) {
        // 서버가 재시작 등으로 구독을 잊은 경우: 이 기기 구독을 다시 등록하고 한 번 더 시도한다.
        const subscription = await currentSubscription();
        if (subscription) {
          try {
            await savePushSubscription(subscription);
            const retry = await api('/api/push/test', { method: 'POST', body: {} });
            if (retry.ok) {
              toast('이 기기 알림을 다시 등록하고 테스트 알림을 보냈어요');
              updatePushUI();
              return;
            }
          } catch {
            /* 아래 안내로 넘어간다 */
          }
        }
        toast('이 기기 알림이 서버에 없어요. 알림을 껐다 다시 켜 주세요.', 'error');
        return;
      }
      toastError(error);
    }
  }

  // 앱을 열 때마다 알림 상태를 맞춘다(서버가 잊은 구독은 조용히 다시 등록).
  async function syncPush() {
    const support = pushSupport();
    state.push.supported = support.ok;
    state.push.reason = support.reason;
    state.push.permission = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
    if (!support.ok) {
      updatePushUI();
      return;
    }
    const subscription = await currentSubscription();
    if (subscription && state.push.permission === 'granted') {
      state.push.subscribed = true;
      state.push.endpoint = subscription.endpoint;
      updatePushUI();
      if (state.session) {
        try {
          await savePushSubscription(subscription);
        } catch (error) {
          console.warn('[push] 구독 재등록 실패', error && error.message);
        }
      }
    } else {
      state.push.subscribed = false;
      state.push.endpoint = subscription ? subscription.endpoint : '';
    }
    updatePushUI();
  }

  function updatePushUI() {
    const on = state.push.supported && state.push.permission === 'granted' && state.push.subscribed;
    const busy = state.push.busy;
    if (el.pushIcon) el.pushIcon.textContent = on ? '🔔' : '🔕';
    if (el.pushLabel) el.pushLabel.textContent = on ? '알림 켜짐' : '알림 켜기';
    if (el.pushToggle) {
      el.pushToggle.classList.toggle('on', on);
      el.pushToggle.classList.toggle('is-busy', busy);
      el.pushToggle.setAttribute('aria-label', on ? '알림 켜짐 · 설정 열기' : '답변 알림 켜기');
      // 꺼져 있을 땐 누르면 바로 권한을 묻고, 켜져 있을 땐 설정 패널이 열린다.
      el.pushToggle.setAttribute('aria-haspopup', on ? 'dialog' : 'false');
      el.pushToggle.title = on ? '알림 설정 열기 · 테스트 알림 보내기' : '한 번만 누르면 답변 알림을 켜요';
    }
    if (!el.pushPanel) return;

    let text = '';
    let hint = '';
    if (!state.push.supported) {
      text = '이 화면에서는 알림을 켤 수 없어요.';
      hint = state.push.reason || '';
    } else if (state.push.permission === 'denied') {
      text = '알림이 꺼져 있어요.';
      hint = '아이폰 설정 > 알림 > Mason Talk에서 허용으로 바꾼 뒤 앱을 다시 열어 주세요.';
    } else if (on) {
      text = '이 기기에서 답변 알림을 받고 있어요.';
      hint = '앱을 열지 않아도 잠금 화면에 답변 도착을 알려드려요.';
    } else {
      text = '답변이 도착하면 알림으로 알려드릴까요?';
      hint = '알림을 켜면 앱을 열지 않아도 답변이 온 걸 바로 알 수 있어요.';
    }
    el.pushStateText.textContent = text;
    el.pushHint.textContent = hint;
    el.pushHint.hidden = !hint;

    if (el.pushEnable) {
      el.pushEnable.hidden = !(state.push.supported && state.push.permission !== 'denied' && !on);
      el.pushEnable.disabled = busy;
    }
    if (el.pushTest) {
      el.pushTest.hidden = !on;
      el.pushTest.disabled = busy;
    }
    if (el.pushDisable) {
      el.pushDisable.hidden = !on;
      el.pushDisable.disabled = busy;
    }
  }

  // 패널을 방금 연 탭이 바깥 클릭으로 오인돼 바로 닫히지 않도록 여는 시각을 기억한다.
  let pushPanelOpenedAt = 0;

  function pushIsOn() {
    return Boolean(state.push.supported && state.push.permission === 'granted' && state.push.subscribed);
  }

  // 패널을 헤더의 알림 버튼 바로 아래에 붙인다(기기별 노치·상태바 높이와 무관하게).
  function placePushPanel() {
    if (!el.pushPanel || !el.pushToggle) return;
    const toggleRect = el.pushToggle.getBoundingClientRect();
    const header = document.querySelector('.app-header');
    const headerRect = header ? header.getBoundingClientRect() : null;
    const anchorBottom = Math.max(toggleRect.bottom, headerRect ? headerRect.bottom : 0);
    const viewport = window.innerHeight || 0;
    const top = Math.max(8, Math.min(anchorBottom + 8, Math.max(8, viewport - 132)));
    el.pushPanel.style.top = `${Math.round(top)}px`;
  }

  function openPushPanel() {
    if (!el.pushPanel) return;
    updatePushUI();
    placePushPanel();
    el.pushPanel.hidden = false;
    pushPanelOpenedAt = Date.now();
    el.pushToggle.setAttribute('aria-expanded', 'true');
  }

  function closePushPanel() {
    if (!el.pushPanel || el.pushPanel.hidden) return;
    el.pushPanel.hidden = true;
    el.pushToggle.setAttribute('aria-expanded', 'false');
  }

  function togglePushPanel() {
    if (!el.pushPanel) return;
    if (el.pushPanel.hidden) openPushPanel();
    else closePushPanel();
  }

  // 헤더의 알림 버튼 한 번으로 끝내기:
  //  · 아직 꺼져 있으면 곧바로 권한 요청 → 구독 등록까지 진행한다.
  //  · 이미 켜져 있으면 설정 패널을 열어 테스트 알림·끄기를 고를 수 있게 한다.
  function onPushToggleTap() {
    if (state.push.busy) return;
    if (pushIsOn()) {
      togglePushPanel();
      return;
    }
    closePushPanel();
    void enablePush();
  }

  // ── 이벤트 ─────────────────────────────────────────────────────────────
  function bindEvents() {
    // 드로어(≡)
    el.drawerOpen.addEventListener('click', () => openDrawer());
    el.drawerClose.addEventListener('click', closeDrawer);
    el.drawerBackdrop.addEventListener('click', closeDrawer);
    el.meetingNoticeBtn.addEventListener('click', () => openDrawer());
    el.searchButton.addEventListener('click', () => openDrawer({ focusSearch: true }));

    // 검색 · 필터
    el.roomSearch.addEventListener('input', () => {
      state.query = el.roomSearch.value;
      state.forceScroll = true;
      renderRoom();
    });
    for (const chip of el.filterChips) {
      chip.addEventListener('click', () => setFilter(chip.dataset.filter));
    }
    el.filterReset.addEventListener('click', resetFilters);

    // + 시트
    el.plusButton.addEventListener('click', toggleSheet);
    el.sheetClose.addEventListener('click', closeSheet);
    el.sheetBackdrop.addEventListener('click', closeSheet);
    el.sheetDone.addEventListener('click', () => {
      closeSheet();
      el.roomInput.focus();
    });

    // 사진 첨부: 사진 선택(다중) · 카메라 촬영
    if (el.photoPick) el.photoPick.addEventListener('click', () => el.photoInput && el.photoInput.click());
    if (el.cameraPick) el.cameraPick.addEventListener('click', () => el.cameraInput && el.cameraInput.click());
    const handlePhotoInput = async (input) => {
      if (!input || !input.files || !input.files.length) return;
      const files = Array.from(input.files);
      try {
        input.value = '';
      } catch {
        /* 무시 */
      }
      await addPhotoFiles(files);
    };
    if (el.photoInput) el.photoInput.addEventListener('change', () => void handlePhotoInput(el.photoInput));
    if (el.cameraInput) el.cameraInput.addEventListener('change', () => void handlePhotoInput(el.cameraInput));

    // 라이트박스: ✕ 버튼·배경 탭으로 닫기
    if (el.lightboxClose) el.lightboxClose.addEventListener('click', closeLightbox);
    if (el.lightbox) {
      el.lightbox.addEventListener('click', (event) => {
        if (event.target === el.lightbox || event.target === el.lightboxStage) closeLightbox();
      });
    }

    // 모드 · 턴 수 · 기본 대상
    el.modeSingle.addEventListener('click', () => setMode('single'));
    el.modeMeeting.addEventListener('click', () => setMode('meeting'));
    for (const pill of el.pills) {
      pill.addEventListener('click', () => setTurns(Number(pill.dataset.turns)));
    }
    for (const segment of el.roomTargets || []) {
      segment.addEventListener('click', () => setTarget(segment.dataset.target));
    }

    // 멘션 팝업: 탭으로 삽입 (mousedown 기본동작을 막아 textarea 포커스를 유지)
    for (const button of el.mentionButtons) {
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => {
        const mention = MENTIONS.find((entry) => entry.name === button.dataset.mention);
        if (mention) insertMention(mention);
      });
    }

    // 입력창: 자동 높이 + 멘션 자동완성 + Enter 전송
    el.roomInput.addEventListener('input', () => {
      autoResize();
      updateMentionPopup();
    });
    el.roomInput.addEventListener('click', updateMentionPopup);
    el.roomInput.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== el.roomInput) closeMention();
      }, 140);
    });
    el.roomInput.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (state.mention.open) {
        const items = state.mention.items;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          state.mention.index = (state.mention.index + 1) % items.length;
          renderMentionPopup();
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          state.mention.index = (state.mention.index - 1 + items.length) % items.length;
          renderMentionPopup();
          return;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault();
          insertMention(items[state.mention.index]);
          return;
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          closeMention();
          return;
        }
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        void sendMessage();
      }
    });

    el.roomSend.addEventListener('click', () => void sendMessage());
    el.roomClear.addEventListener('click', clearRoom);
    el.roomUndo.addEventListener('click', undoClear);
    el.logout.addEventListener('click', () => logout('로그아웃했어요.'));

    // 알림: 꺼져 있으면 탭 한 번에 바로 권한을 요청하고, 켜져 있으면 설정 패널을 연다.
    if (el.pushToggle) {
      el.pushToggle.addEventListener('click', (event) => {
        event.stopPropagation();
        onPushToggleTap();
      });
    }
    if (el.pushClose) el.pushClose.addEventListener('click', closePushPanel);
    if (el.pushEnable) el.pushEnable.addEventListener('click', enablePush);
    if (el.pushTest) el.pushTest.addEventListener('click', () => sendTestPush());
    if (el.pushDisable) el.pushDisable.addEventListener('click', disablePush);
    document.addEventListener('click', (event) => {
      if (!el.pushPanel || el.pushPanel.hidden) return;
      if (Date.now() - pushPanelOpenedAt < 350) return;
      if (el.pushPanel.contains(event.target) || (el.pushToggle && el.pushToggle.contains(event.target))) return;
      closePushPanel();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (el.lightbox && !el.lightbox.hidden) {
        closeLightbox();
      } else if (state.mention.open) {
        closeMention();
      } else if (el.sheetRoot && !el.sheetRoot.hidden) {
        closeSheet();
      } else if (el.drawerRoot && !el.drawerRoot.hidden) {
        closeDrawer();
      } else {
        closePushPanel();
      }
    });
    window.addEventListener('resize', () => {
      if (el.pushPanel && !el.pushPanel.hidden) placePushPanel();
      autoResize();
    });
  }

  // ── 부트 ───────────────────────────────────────────────────────────────
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const secure = location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    if (!secure) return;
    navigator.serviceWorker.register('sw.js').catch(() => {
      /* 등록에 실패해도 대시보드는 그대로 동작한다. */
    });
    // 알림을 탭해 앱이 열리면 화면을 즉시 새로 고침하고, 구독이 만료됐다는 신호가 오면 다시 등록한다.
    navigator.serviceWorker.addEventListener('message', (event) => {
      const type = event.data && event.data.type;
      if (type === 'push-click' && state.session) {
        void syncRoom();
      } else if (type === 'push-resubscribe' && state.session) {
        void syncPush();
      }
    });
  }

  function restorePrefs() {
    const mode = sessionStorage.getItem(KEYS.mode);
    state.mode = mode === 'meeting' ? 'meeting' : 'single';
    const turns = Number(sessionStorage.getItem(KEYS.turns));
    state.turns = [4, 6, 8].includes(turns) ? turns : 4;
    const target = normalizeTarget(sessionStorage.getItem(KEYS.target));
    state.target = TARGETS.includes(target) ? target : 'web';
    const hidden = readJSON(KEYS.hidden, []);
    state.hidden = new Set(Array.isArray(hidden) ? hidden : []);
  }

  function boot() {
    cacheElements();
    bindEvents();
    restorePrefs();
    registerServiceWorker();
    setMode(state.mode);
    setTurns(state.turns);
    setTarget(state.target);
    renderRoom();
    updateUndo();
    updatePushUI();

    const session = configReady() ? loadSession() : null;
    setTimeout(() => el.boot.classList.add('done'), 120);

    if (!configReady()) {
      showLogin();
      return;
    }
    if (!session) {
      showLogin();
      return;
    }
    state.session = session;
    enterApp();
  }

  // 테스트용(순수 함수만 공개) — 화면 동작에는 쓰지 않는다.
  if (typeof window !== 'undefined') {
    window.__AIOfficeTest = Object.freeze({
      findMentions,
      resolveMentionTarget,
      mentionMatches,
      isLongText,
      splitTrailingUrl,
      prettifyText,
      breakListMarkers,
      breakLongParagraphs,
      appendRichText,
      stripMeetingHeader,
      sameQuestion,
      sharedQuestionIds,
      isMineItem,
      matchesQuery,
      authorSpeaker,
      fmtTime,
      fmtDayFull,
      dayKeyOf,
      normalizeStoredImages,
      targetDims,
      compressImageFile,
      MAX_IMAGES,
      IMAGE_MAX_SIDE,
      IMAGE_QUALITY,
      SPEAKERS,
      MENTIONS,
      getState: () => ({
        feed: state.feed.length,
        hidden: state.hidden.size,
        expanded: state.expanded.size,
        filter: state.filter,
        query: state.query,
        mode: state.mode,
        turns: state.turns,
        target: state.target,
        attachmentCount: state.attachments.length,
        lightboxOpen: state.lightbox.open,
        mention: { ...state.mention, items: state.mention.items.map((m) => m.name) },
        fastUntil: state.fastUntil,
        lastSync: state.lastSync,
      }),
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
