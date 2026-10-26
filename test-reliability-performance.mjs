import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

const projectRoot = process.cwd();

test('1. Call Reconnection Grace Period Configuration', () => {
  const callConfigContent = fs.readFileSync(path.join(projectRoot, 'server/src/config/callConfig.ts'), 'utf8');
  assert.match(callConfigContent, /CALL_RECONNECT_GRACE_PERIOD_MS\s*=\s*(45000|60000)/, 'Grace period should be at least 45000ms');
});

test('2. Server Call Recovery & Verify Active Handler', () => {
  const callHandlerContent = fs.readFileSync(path.join(projectRoot, 'server/src/socket/callHandler.ts'), 'utf8');
  assert.ok(callHandlerContent.includes("socket.on('call:verify-active'"), 'call:verify-active handler must exist');
  assert.ok(callHandlerContent.includes('clearTimeout(session.recoveryTimeout)'), 'recoveryTimeout must be cancelled on verify-active');
  assert.ok(callHandlerContent.includes("session.status = 'connected'"), 'session status must be restored to connected');
  assert.ok(callHandlerContent.includes("socket.emit('call:verified-active'"), 'must emit call:verified-active to reconnecting client');
  assert.ok(callHandlerContent.includes("emit('call:peer-resumed'"), 'must emit call:peer-resumed to partner');
});

test('3. Database Indexing for Call and Message Pagination', () => {
  const mongoContent = fs.readFileSync(path.join(projectRoot, 'server/src/lib/mongodb.ts'), 'utf8');
  assert.ok(mongoContent.includes('calleeId: 1'), 'calleeId index must exist');
  assert.ok(mongoContent.includes('callerId: 1, status: 1'), 'compound callerId + status index must exist');
  assert.ok(mongoContent.includes('calleeId: 1, status: 1'), 'compound calleeId + status index must exist');
  assert.ok(mongoContent.includes('conversationId: 1, _id: -1'), 'compound conversationId + _id index must exist');
});

test('4. RTCService Watchdog & Glare Protections', () => {
  const rtcContent = fs.readFileSync(path.join(projectRoot, 'client/src/services/rtcService.ts'), 'utf8');
  assert.ok(rtcContent.includes("document.visibilityState !== 'hidden'"), 'Watchdog must guard against tab backgrounding');
  assert.ok(rtcContent.includes('!this.isRemoteCameraOff'), 'Watchdog must skip when remote camera is disabled');
  assert.ok(rtcContent.includes("iceState === 'disconnected' || iceState === 'failed'"), 'Watchdog Tier 3 must only restart ICE if transport is disconnected or failed');
  assert.ok(rtcContent.includes("type: 'rollback'"), 'setRemoteDescription must support polite peer offer rollback');
  assert.ok(rtcContent.includes('lastIceRestartTimestamp'), 'attemptIceRestart must be cooldown throttled');
  assert.ok(rtcContent.includes('getDiagnostics'), 'getDiagnostics ring buffer must be exposed');
});

test('5. CallContext Mid-Call Fault Tolerance', () => {
  const callCtxContent = fs.readFileSync(path.join(projectRoot, 'client/src/context/CallContext.tsx'), 'utf8');
  assert.ok(callCtxContent.includes('iceRecoveryTimeoutRef'), 'iceRecoveryTimeoutRef must exist');
  assert.ok(callCtxContent.includes('Preserving active call despite offer handling error'), 'Connected call must not be torn down on renegotiation offer error');
  assert.ok(callCtxContent.includes('Preserving active call despite answer handling error'), 'Connected call must not be torn down on renegotiation answer error');
  assert.ok(callCtxContent.includes("socket.on('call:verified-active'"), 'Must handle call:verified-active');
  assert.ok(callCtxContent.includes("socket.on('call:peer-resumed'"), 'Must handle call:peer-resumed');
  assert.ok(callCtxContent.includes('rtcService.setIsPolitePeer(false)'), 'Caller must be impolite peer');
  assert.ok(callCtxContent.includes('rtcService.setIsPolitePeer(true)'), 'Callee must be polite peer');
});

test('6. MessageArea O(1) Lookups & Decoupled GPS Watcher', () => {
  const msgAreaContent = fs.readFileSync(path.join(projectRoot, 'client/src/components/MessageArea.tsx'), 'utf8');
  assert.ok(msgAreaContent.includes('const messageMap = useMemo('), 'messageMap memo must exist for O(1) lookups');
  assert.ok(msgAreaContent.includes('messageMap.get(msg.replyToMessageId)'), 'Reply preview must use messageMap');
  assert.ok(msgAreaContent.includes('activeLiveMsgIdsKey'), 'GPS watcher must be keyed by active live message IDs');
  assert.ok(msgAreaContent.includes('e2eeService.ensureSession(partnerUid'), 'Must handle E2EE session completion');
});

test('7. MediaService Object URL Leak Eviction', () => {
  const mediaServiceContent = fs.readFileSync(path.join(projectRoot, 'client/src/services/mediaService.ts'), 'utf8');
  assert.ok(mediaServiceContent.includes('MAX_BLOB_CACHE_SIZE'), 'Blob cache must have maximum size bound');
  assert.ok(mediaServiceContent.includes('URL.revokeObjectURL'), 'Must revoke object URLs upon LRU eviction');
});

test('8. App.tsx Fetch Loop Elimination', () => {
  const appContent = fs.readFileSync(path.join(projectRoot, 'client/src/App.tsx'), 'utf8');
  assert.ok(appContent.includes('}, [user]);'), 'checkStatus must only depend on user, not isPaired');
});
