'use strict';
/* 비서 캐릭터 그림 (직접 그린 것). app.js 보다 먼저 불러옵니다. */
const INK = '#3b2f2a';
const CHAR_SVG = {
  // 클로드: 주황 스카프를 맨 하얀 토끼
  클로드: `<svg viewBox="0 0 100 100" aria-hidden="true">
    <g class="ear ear-l"><ellipse cx="38" cy="24" rx="8" ry="21" fill="#fffaf5" stroke="${INK}" stroke-width="2.5"/><ellipse cx="38" cy="26" rx="3.5" ry="14" fill="#ffc9b8"/></g>
    <g class="ear ear-r"><ellipse cx="62" cy="24" rx="8" ry="21" fill="#fffaf5" stroke="${INK}" stroke-width="2.5"/><ellipse cx="62" cy="26" rx="3.5" ry="14" fill="#ffc9b8"/></g>
    <ellipse cx="50" cy="64" rx="30" ry="26" fill="#fffaf5" stroke="${INK}" stroke-width="2.5"/>
    <path d="M27 76 Q50 88 73 76 L71 82 Q50 93 29 82 Z" fill="#e8763a"/>
    <circle cx="40" cy="60" r="3.2" fill="${INK}"/><circle cx="60" cy="60" r="3.2" fill="${INK}"/>
    <circle cx="41" cy="59" r="1" fill="#fff"/><circle cx="61" cy="59" r="1" fill="#fff"/>
    <ellipse cx="32" cy="68" rx="5" ry="3" fill="#ffb3a7" opacity=".85"/><ellipse cx="68" cy="68" rx="5" ry="3" fill="#ffb3a7" opacity=".85"/>
    <path d="M46 67 Q50 71 54 67" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/>
  </svg>`,
  // 뮤즈: 보라색 게
  뮤즈: `<svg viewBox="0 0 100 100" aria-hidden="true">
    <g class="claw claw-l"><path d="M22 58 L14 44" stroke="${INK}" stroke-width="2.5"/><path d="M14 30 a11 11 0 1 0 10 14 l-8 -4 z" fill="#b59cf9" stroke="${INK}" stroke-width="2.5" stroke-linejoin="round"/></g>
    <g class="claw claw-r"><path d="M78 58 L86 44" stroke="${INK}" stroke-width="2.5"/><path d="M86 30 a11 11 0 1 1 -10 14 l8 -4 z" fill="#b59cf9" stroke="${INK}" stroke-width="2.5" stroke-linejoin="round"/></g>
    <path d="M30 84 l-6 8 M40 87 l-3 8 M60 87 l3 8 M70 84 l6 8" stroke="${INK}" stroke-width="2.5" stroke-linecap="round"/>
    <path d="M42 46 L40 34 M58 46 L60 34" stroke="${INK}" stroke-width="2.5"/>
    <ellipse cx="50" cy="66" rx="32" ry="22" fill="#b59cf9" stroke="${INK}" stroke-width="2.5"/>
    <circle cx="40" cy="30" r="6" fill="#fff" stroke="${INK}" stroke-width="2.5"/><circle cx="60" cy="30" r="6" fill="#fff" stroke="${INK}" stroke-width="2.5"/>
    <circle class="pupil" cx="41" cy="31" r="2.6" fill="${INK}"/><circle class="pupil" cx="61" cy="31" r="2.6" fill="${INK}"/>
    <ellipse cx="34" cy="70" rx="5" ry="3" fill="#ffb3c7" opacity=".8"/><ellipse cx="66" cy="70" rx="5" ry="3" fill="#ffb3c7" opacity=".8"/>
    <path d="M45 68 Q50 72 55 68" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/>
  </svg>`,
  // 피클: 오돌토돌 초록 오이피클
  피클: `<svg viewBox="0 0 100 100" aria-hidden="true">
    <rect x="28" y="18" width="44" height="72" rx="22" fill="#8fd07a" stroke="${INK}" stroke-width="2.5"/>
    <circle cx="36" cy="32" r="2.2" fill="#5fa84f"/><circle cx="62" cy="28" r="2.2" fill="#5fa84f"/><circle cx="66" cy="78" r="2.2" fill="#5fa84f"/>
    <circle cx="34" cy="80" r="2.2" fill="#5fa84f"/><circle cx="50" cy="24" r="2" fill="#5fa84f"/>
    <g class="arm arm-l"><path d="M29 62 Q20 66 19 74" fill="none" stroke="${INK}" stroke-width="2.5" stroke-linecap="round"/></g>
    <g class="arm arm-r"><path d="M71 62 Q80 66 81 74" fill="none" stroke="${INK}" stroke-width="2.5" stroke-linecap="round"/></g>
    <circle cx="42" cy="50" r="3.2" fill="${INK}"/><circle cx="58" cy="50" r="3.2" fill="${INK}"/>
    <circle cx="43" cy="49" r="1" fill="#fff"/><circle cx="59" cy="49" r="1" fill="#fff"/>
    <ellipse cx="35" cy="58" rx="4.5" ry="2.6" fill="#ffb3a7" opacity=".8"/><ellipse cx="65" cy="58" rx="4.5" ry="2.6" fill="#ffb3a7" opacity=".8"/>
    <path d="M46 57 Q50 61 54 57" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/>
  </svg>`,
};
const LAPTOP = `<svg class="prop" viewBox="0 0 60 30" aria-hidden="true"><rect x="10" y="2" width="40" height="22" rx="3" fill="#cfd3dc" stroke="${INK}" stroke-width="2"/><rect x="15" y="6" width="30" height="14" rx="1.5" fill="#9fd3ff"/><path d="M4 26 h52 l-4 4 h-44 z" fill="#aeb4c0" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/></svg>`;
