/** 인증된 공지 문서의 최초 목록과 편집용 데이터를 안전하게 함께 직렬화한다. */
const BOOTSTRAP_ID = 'notice-bootstrap';
const unavailable = () => ({ version: 1, unavailable: true });
function noticeDocumentState(value) {
  if (!value || value.version !== 1) return null;
  if (value.unavailable === true) return unavailable();
  const data = value.data;
  if (!data || typeof data.revision !== 'string' || !/^\d+$/.test(data.revision)
      || !['local', 'production'].includes(data.environment) || !Array.isArray(data.notices)
      || data.notices.some(n => !n || typeof n.id !== 'string' || typeof n.date !== 'string'
        || typeof n.title !== 'string' || typeof n.content !== 'string' || !Number.isFinite(n.isPinned))) return null;
  return { version: 1, data: { revision: data.revision, environment: data.environment,
    notices: data.notices.map(({ id, date, title, content, isPinned }) => ({ id, date, title, content, isPinned })) } };
}
function renderNoticeDocument($, value) {
  const state = noticeDocumentState(value);
  if (!state || !$('#admin-content').length) return;
  $('#' + BOOTSTRAP_ID).remove();
  // script의 raw-text 문맥을 닫거나 HTML/JS로 탈출할 수 없게 한다.
  const encoded = JSON.stringify(state).replace(/[<>&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  $('<script>').attr({ id: BOOTSTRAP_ID, type: 'application/json' }).text(encoded).appendTo('#admin-content');
  $('#notice-list').empty().attr('aria-busy', 'false');
  if (state.unavailable) {
    $('#notice-environment').text('공지 데이터를 불러오지 못했습니다.');
    $('#notice-status').text('공지 목록을 불러오지 못했습니다. 새로고침으로 다시 조회해 주세요.');
    $('#notice-empty').attr('hidden', '');
    return;
  }
  $('#notice-environment').text(state.data.environment === 'local'
    ? '로컬 테스트 · Storage 에뮬레이터에만 저장하며 운영 공지는 변경하지 않습니다.'
    : '운영 공지 · 로컬에서 접속해도 저장·삭제하면 실제 서비스에 반영됩니다.');
  $('#notice-status').text('공지 목록을 불러왔습니다.');
  state.data.notices.forEach((notice, index) => {
    const button = $('<button>').attr({ type: 'button', class: 'ui-button color-type004 shape-rounded003 admin-home-record-link', 'aria-pressed': 'false', disabled: '' });
    $('<span>').attr('class', 'admin-home-error-rank').text(String(index + 1).padStart(2, '0')).appendTo(button);
    const detail = $('<span>').appendTo(button);
    $('<span>').text(notice.title).appendTo(detail);
    $('<span>').text(`${notice.date} ${notice.id.slice(11)}${notice.isPinned > 0 ? ' · 고정 ' + notice.isPinned : ''}`).appendTo(detail);
    $('<li>').append(button).appendTo('#notice-list');
  });
  $('#notice-empty').text('등록된 공지가 없습니다. 새 공지를 작성해 주세요.');
  if (!state.data.notices.length) $('#notice-empty').removeAttr('hidden');
  else $('#notice-empty').attr('hidden', '');
}
function readNoticeDocument($) {
  const nodes = $('#' + BOOTSTRAP_ID);
  if (nodes.length !== 1 || nodes.attr('type') !== 'application/json' || !nodes.parents('#admin-content').length) return null;
  try { return noticeDocumentState(JSON.parse(nodes.text())); } catch { return null; }
}
module.exports = { noticeDocumentState, renderNoticeDocument, readNoticeDocument, unavailable };
