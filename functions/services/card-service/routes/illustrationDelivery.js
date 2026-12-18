// SPDX-License-Identifier: AGPL-3.0-only
'use strict';
const { onRequest } = require('firebase-functions/v2/https');
const { downloadProductionFile } = require('../config/firebase');
const { isLocal } = require('../services/publicReadTransport');
const { createHandler, createProductionIllustrationHandler } = require('../services/illustrationDelivery');
const { createImageAccess } = require('../services/illustrationAccess');
const { defineSecret } = require('firebase-functions/params');
const signingKey = defineSecret('ARTWORK_SIGNING_KEY');
const edgeToken = defineSecret('ARTWORK_EDGE_TOKEN');

exports.getIllustration = onRequest({ invoker: 'public', memory: '256MiB',
  secrets: isLocal() ? [] : [signingKey, edgeToken],
  timeoutSeconds: 15, maxInstances: 5, concurrency: 20 },
(req, res) => (isLocal() ? localHandler : productionHandler)(req, res));
const localHandler = createProductionIllustrationHandler();
let access;
const productionHandler = createHandler({ download: downloadProductionFile, checkAccess(req) {
  access ||= createImageAccess({ secret:signingKey.value(), edgeToken:edgeToken.value() });
  return access.check(req, req.path, new URL(req.url,'https://localhost').search);
} });
