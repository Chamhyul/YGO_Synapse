'use strict';
// 로컬 5005는 Functions 서비스 폴더를 읽기 전용으로 연결한다.
const mounted = require('node:fs').existsSync(__dirname+'/admin-services/artworkIntakeReview.js');
module.exports = mounted ? require('./admin-services/artworkIntakeReview') : require('../../functions/services/artworkIntakeReview');
