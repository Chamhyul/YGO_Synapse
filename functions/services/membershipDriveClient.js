'use strict';
const { createHash } = require('node:crypto');
const { MAX_BYTES } = require('./membershipCsvService');
const FOLDER = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,mimeType,size,modifiedTime,version,md5Checksum,parents,trashed';
const fail = code => Object.assign(new Error(code), { code });
const hash = value => createHash('sha256').update(value).digest('hex');
function fileValue(file, folderId) {
  const modifiedAt = Date.parse(file?.modifiedTime), size = Number(file?.size);
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(file?.id || '') || typeof file.name !== 'string' || !/\.csv$/i.test(file.name)
      || typeof file.mimeType !== 'string' || file.mimeType.startsWith('application/vnd.google-apps.')
      || file.trashed !== false || !Array.isArray(file.parents) || !file.parents.includes(folderId)
      || !Number.isSafeInteger(modifiedAt) || modifiedAt < 0 || !/^\d+$/.test(file.size || '')
      || !Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES || !/^[1-9]\d*$/.test(file.version || '')
      || !/^[a-f0-9]{32}$/.test(file.md5Checksum || '')) throw fail('MEMBERSHIP_DRIVE_FILE_INVALID');
  return { id: file.id, modifiedAt, size, md5: file.md5Checksum,
    signature: hash(JSON.stringify([file.id, file.name, file.mimeType, file.size, file.modifiedTime, file.version, file.md5Checksum])) };
}
function createMembershipDriveClient({ folderId, auth, fetchImpl = fetch, timeoutMs = 15000 }) {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(folderId || '')) throw fail('MEMBERSHIP_DRIVE_CONFIG_INVALID');
  const deadline = Date.now() + 90000;
  async function request(path, query, limit, json = true) {
    const remaining = Math.min(timeoutMs, deadline - Date.now());
    if (remaining <= 0) throw fail('MEMBERSHIP_DRIVE_TIMEOUT');
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => {
      controller.abort(); reject(fail('MEMBERSHIP_DRIVE_TIMEOUT'));
    }, remaining); });
    try {
      return await Promise.race([timeout, (async () => {
        const token = await auth.getAccessToken();
        if (controller.signal.aborted) throw fail('MEMBERSHIP_DRIVE_TIMEOUT');
        if (typeof token?.token !== 'string' || !token.token) throw fail('MEMBERSHIP_DRIVE_AUTH_FAILED');
        const url = new URL(`https://www.googleapis.com/drive/v3/${path}`);
        for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
        const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token.token}` },
          redirect: 'error', signal: controller.signal });
        if (!response.ok) { controller.abort(); throw fail('MEMBERSHIP_DRIVE_READ_FAILED'); }
        if (!response.body) throw fail('MEMBERSHIP_DRIVE_READ_FAILED');
        const chunks = []; let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > limit) { controller.abort(); throw fail('MEMBERSHIP_DRIVE_SIZE_LIMIT'); }
          chunks.push(Buffer.from(chunk));
        }
        const bytes = Buffer.concat(chunks);
        if (!json) return bytes;
        try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
        catch (_) { throw fail('MEMBERSHIP_DRIVE_RESPONSE_INVALID'); }
      })()]);
    } finally { clearTimeout(timer); }
  }
  const metadata = id => request(`files/${encodeURIComponent(id)}`, { fields: FIELDS, supportsAllDrives: 'true' }, 16384);
  async function latest() {
    const folder = await metadata(folderId);
    if (folder.id !== folderId || folder.mimeType !== FOLDER || folder.trashed !== false) throw fail('MEMBERSHIP_DRIVE_FOLDER_INVALID');
    const candidates = []; let pageToken;
    for (let page = 0; page < 10; page++) {
      const result = await request('files', { q: `'${folderId}' in parents and trashed = false`,
        orderBy: 'modifiedTime desc', pageSize: '100', fields: `nextPageToken,incompleteSearch,files(${FIELDS})`,
        supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {}) }, 256 * 1024);
      if (result.incompleteSearch === true || !Array.isArray(result.files)) throw fail('MEMBERSHIP_DRIVE_RESPONSE_INVALID');
      for (const file of result.files) {
        if (typeof file.name !== 'string' || !/\.csv$/i.test(file.name) || file.mimeType?.startsWith('application/vnd.google-apps.')) continue;
        candidates.push(fileValue(file, folderId));
        if (candidates.length === 2) break;
      }
      if (candidates.length === 2 || !result.nextPageToken) {
        if (candidates[1] && candidates[0].modifiedAt <= candidates[1].modifiedAt) throw fail('MEMBERSHIP_DRIVE_LATEST_AMBIGUOUS');
        return candidates[0] || null;
      }
      if (typeof result.nextPageToken !== 'string') throw fail('MEMBERSHIP_DRIVE_RESPONSE_INVALID');
      pageToken = result.nextPageToken;
    }
    throw fail('MEMBERSHIP_DRIVE_LIST_LIMIT');
  }
  async function download(file) {
    if (fileValue(await metadata(file.id), folderId).signature !== file.signature) throw fail('MEMBERSHIP_DRIVE_SOURCE_CHANGED');
    const bytes = await request(`files/${encodeURIComponent(file.id)}`, { alt: 'media', supportsAllDrives: 'true' }, MAX_BYTES, false);
    if (bytes.length !== file.size || createHash('md5').update(bytes).digest('hex') !== file.md5
        || fileValue(await metadata(file.id), folderId).signature !== file.signature) throw fail('MEMBERSHIP_DRIVE_SOURCE_CHANGED');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (_) { throw fail('MEMBERSHIP_DRIVE_ENCODING_INVALID'); }
  }
  return { latest, download };
}
function createManagedMembershipDriveClient(config) {
  const { Compute, Impersonated } = require('google-auth-library');
  // DB writer와 별도의 Drive 읽기 계정을 사용한다. 키 파일·사용자 ADC를 탐색하지 않는다.
  const auth = new Impersonated({ sourceClient: new Compute({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }),
    targetPrincipal: config.readerAccount, targetScopes: ['https://www.googleapis.com/auth/drive.readonly'], lifetime: 600 });
  return createMembershipDriveClient({ folderId: config.folderId, auth });
}
module.exports = { createMembershipDriveClient, createManagedMembershipDriveClient, fileValue };
