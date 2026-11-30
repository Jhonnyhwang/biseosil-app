'use strict';
/* 비서 캐릭터 그림: 치이카와 인형 사진 (assets/ 폴더). app.js 보다 먼저 불러옵니다. */
const CHAR_IMG = {
  클로드: 'assets/claude-usagi.svg',
  뮤즈: 'assets/muse-kani.svg',
  피클: 'assets/pickle-chiikawa.svg',
};
/* 무대·아바타에서 얼굴이 잘리지 않게 크롭 중심 (object-position) */
const CHAR_POS = {
  클로드: '50% 42%',
  뮤즈: '50% 45%',
  피클: '46% 55%',
};
const INK = '#3b2f2a';
const LAPTOP = `<svg class="prop" viewBox="0 0 60 30" aria-hidden="true"><rect x="10" y="2" width="40" height="22" rx="3" fill="#cfd3dc" stroke="${INK}" stroke-width="2"/><rect x="15" y="6" width="30" height="14" rx="1.5" fill="#9fd3ff"/><path d="M4 26 h52 l-4 4 h-44 z" fill="#aeb4c0" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/></svg>`;
