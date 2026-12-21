'use strict';

// 소개 페이지의 테마, 데모 화면 캡처와 미리보기 탭을 동기화한다.
const landingMsg = globalThis.YgoI18n?.text ?? String.raw;
const themeButton = document.querySelector('#theme-theme-toggle-btn');
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
let previewRegion = '';
const screenVersions = {
  desktop: { direct: 4, move: 4, discard: 4, dashboard: 3 },
  mobile: { direct: 4, dashboard: 3 },
};
let overridden = false;
function setTheme(dark) {
  document.documentElement.classList.toggle('dark-mode', dark);
  const theme = dark ? 'dark' : 'light';
  const screen = (kind, device) => {
    const version = screenVersions[device][kind] ?? 2;
    return `/landing/screens/${kind}-${device}-${theme}.png?v=${version}`;
  };
  document.querySelectorAll('.hero-device image').forEach(image => {
    const device = image.dataset.device;
    const suffix = previewRegion || (device === 'phone' ? '-ko' : '');
    image.setAttribute('href', `/landing/screens/hero-${device}${suffix}-${theme}.png`);
  });
  document.querySelectorAll('picture[data-screen]').forEach(picture => {
    picture.querySelector('source').srcset = screen(picture.dataset.mobileScreen || picture.dataset.screen, 'mobile');
    picture.querySelector('img').src = screen(picture.dataset.screen, 'desktop');
  });
  themeButton.setAttribute('aria-pressed', String(dark));
  themeButton.setAttribute('aria-label', dark ? landingMsg`라이트 모드로 전환` : landingMsg`다크 모드로 전환`);
  themeButton.querySelector('.material-icons').textContent = dark ? 'light_mode' : 'dark_mode';
}
globalThis.YgoI18n?.standalone?.then(region => {
  previewRegion = region === 'ko' ? '' : '-' + region;
  setTheme(document.documentElement.classList.contains('dark-mode'));
});
themeButton.addEventListener('click', () => { overridden = true; setTheme(!document.documentElement.classList.contains('dark-mode')); });
systemTheme.addEventListener('change', event => { if (!overridden) setTheme(event.matches); });
setTheme(systemTheme.matches);

const hero = document.querySelector('.hero');
const devices = [...hero.querySelectorAll('.hero-device')];
const tiltEnabled = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
let tiltFrame = 0;
let pointerX, pointerY;

function updateTilt() {
  tiltFrame = 0;
  const bounds = devices.map(device => device.getBoundingClientRect());
  devices.forEach((device, i) => {
    const { left, top, width, height } = bounds[i];
    const dx = pointerX - (left + width / 2);
    const dy = pointerY - (top + height / 2);
    // 기기 중심에서 멀어질수록 회전량이 완만하게 한계에 가까워진다.
    const distance = Math.hypot(dx, dy, height * 0.55);
    device.style.setProperty('--tilt-y', `${5 * dx / distance}deg`);
    device.style.setProperty('--tilt-x', `${-3 * dy / distance}deg`);
  });
}

function resetTilt() {
  cancelAnimationFrame(tiltFrame);
  tiltFrame = 0;
  for (const device of devices) {
    device.style.removeProperty('--tilt-x');
    device.style.removeProperty('--tilt-y');
  }
}

hero.addEventListener('pointermove', event => {
  if (!tiltEnabled.matches || event.pointerType !== 'mouse') return;
  pointerX = event.clientX;
  pointerY = event.clientY;
  if (!tiltFrame) tiltFrame = requestAnimationFrame(updateTilt);
});
hero.addEventListener('pointerleave', resetTilt);
hero.addEventListener('pointercancel', resetTilt);
window.addEventListener('blur', resetTilt);
tiltEnabled.addEventListener('change', resetTilt);

const destinations = { add: ['등록', '#add'], move: ['이동', '#move'], discard: ['제거', '#discard'], location: ['위치', '#location'] };
const radios = [...document.querySelectorAll('#preview-manage-top-segment input')];
const panels = [...document.querySelectorAll('[data-manage-panel]')];
const openMode = document.querySelector('.landing-open-mode');
radios.forEach(radio => {
  radio.setAttribute('aria-controls', `preview-${radio.value}-panel`);
  radio.addEventListener('change', () => {
    panels.forEach(panel => { panel.hidden = panel.dataset.managePanel !== radio.value; });
    const [label, hash] = destinations[radio.value];
    openMode.href = `https://ygo-synapse.web.app/${hash}`;
    openMode.firstChild.textContent = landingMsg`${globalThis.YgoI18n?.label?.(label) ?? label} 화면 열기` + ' ';
  });
});

const inventoryTabs = document.querySelectorAll('input[name="inventory-mode"]');
const inventoryLink = document.querySelector('.inventory-link');
function showInventory(mode) {
  inventoryTabs.forEach(tab => {
    document.getElementById(tab.value).hidden = tab.value !== mode;
  });
  inventoryLink.hash = 'inventory/' + mode;
}
inventoryTabs.forEach(tab => {
  tab.setAttribute('aria-controls', tab.value);
  tab.addEventListener('change', () => showInventory(tab.value));
  if (tab.checked) showInventory(tab.value);
});
