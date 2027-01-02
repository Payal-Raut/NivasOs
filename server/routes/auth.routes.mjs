/**
 * NivasOS Authentication Routes
 * ---------------------------------------------------------------------------
 * Handles Password/PIN/Join-Code login, Owner signup, personal PIN updates,
 * Step-Up Owner MPIN verification, workspace switching, logout, and optional
 * OTP dispatch/verify. Supports roles: operator, owner, resident, watchman.
 */
import crypto from 'node:crypto';
import {
  encryptField,
  hashSecret,
  hmacBlindIndex,
  maskPhone,
  signJwt,
  verifySecret
} from '../crypto.mjs';
import {
  provisionNewOwnerDb,
  readCentralDb,
  saveCentralDb
} from '../db-router.mjs';
import { dispatchNotification } from '../providers.mjs';
import { formatAssignmentSummary } from '../dashboards.mjs';
import {
  checkAttemptLockout,
  checkMpinLockout,
  clearAttemptFailures,
  clearMpinFailures,
  deriveDeviceLabel,
  getAuthSession,
  isProductionMode,
  loginRateMap,
  otpRateMap,
  readBody,
  recordAttemptFailure,
  recordMpinFailure,
  sendJson
} from '../http-utils.mjs';

function matchesSelectedRole(assignmentRole, selectedRole) {
  if (!selectedRole) return true;
  if (selectedRole === 'watchman') return assignmentRole === 'watchman' || assignmentRole === 'cleaner';
  return assignmentRole === selectedRole;
}

/** Issues a signed JWT and updates device trust tracking in central SQLite DB. */
function issueWorkspaceSession({ req, user, selectedRole, deviceLabel, verifiedWithSecret = false }) {
  const freshCentral = readCentralDb();
  const allAssignments = freshCentral.user_assignments
    .filter((a) => a.user_id === user.id && a.status !== 'revoked')
    .map((a) => formatAssignmentSummary(freshCentral, a));

  if (allAssignments.length === 0) {
    return { ok: false, status: 403, error: 'No active property workspace assigned to this number.' };
  }

  const assignments = allAssignments.filter((a) => matchesSelectedRole(a.role, selectedRole));
  if (assignments.length === 0) {
    return {
      ok: false,
      status: 403,
      error: `This mobile number is not registered as a ${selectedRole}. Please select your assigned role.`
    };
  }

  const label = deriveDeviceLabel(req, deviceLabel);
  const nowIso = new Date().toISOString();
  let device = freshCentral.trusted_devices.find(
    (d) => d.user_id === user.id && d.device_label === label && !d.revoked_at
  );
  if (device) {
    device.last_seen_at = nowIso;
  } else {
    device = {
      id: `dev_${crypto.randomBytes(4).toString('hex')}`,
      user_id: user.id,
      device_label: label,
      is_trusted: true,
      last_seen_at: nowIso,
      revoked_at: null
    };
    freshCentral.trusted_devices.push(device);
  }
  saveCentralDb(freshCentral);

  const active = assignments[0];
  const requiresMpin = !verifiedWithSecret && active.role === 'owner' && Boolean(user.mpin_hash);
  const token = signJwt({
    user_id: user.id,
    display_name: user.display_name,
    phone_masked: user.phone_masked,
    owner_id: active.owner_id,
    role: active.role,
    building_id: active.building_id,
    room_id: active.room_id,
    device_id: device.id,
    mpin_verified: verifiedWithSecret || !requiresMpin
  });

  return {
    ok: true,
    status: 200,
    payload: {
      token,
      requires_mpin: requiresMpin,
      device_id: device.id,
      user: {
        id: user.id,
        display_name: user.display_name,
        phone_masked: user.phone_masked,
        has_mpin: Boolean(user.mpin_hash),
        has_password: Boolean(user.password_hash)
      },
      active_workspace: active,
      workspaces: assignments
    }
  };
}

/** Handles `/api/auth/*` endpoints; returns `true` if handled. */
export async function handleAuthRoutes(req, res, urlPath) {
  if (!urlPath.startsWith('/api/auth/')) return false;

  if (req.method === 'POST' && urlPath === '/api/auth/login') {
    const body = await readBody(req);
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    const secret = String(body.secret || body.password || body.pin || '').trim();
    const selectedRole = body.role ? String(body.role).trim().toLowerCase() : null;
    if (phone.length !== 10) return sendJson(res, 400, { error: 'Enter a valid 10-digit mobile number.' });
    if (secret.length < 4) return sendJson(res, 400, { error: 'Enter your Password, PIN, or 4-digit Join Code.' });

    const lock = checkAttemptLockout(loginRateMap, phone);
    if (lock.locked) {
      return sendJson(res, 429, { error: `Too many failed login attempts. Try again in ${lock.retryAfterSeconds}s.` });
    }

    const central = readCentralDb();
    const phoneHmac = hmacBlindIndex(phone);
    const user = central.users.find((u) => u.phone_hmac === phoneHmac);
    if (!user) {
      recordAttemptFailure(loginRateMap, phone);
      return sendJson(res, 401, { error: 'Account not found. Contact Operator or create an Owner account.' });
    }

    const userAssignments = central.user_assignments.filter((a) => a.user_id === user.id && a.status !== 'revoked');
    const matchingAssignments = userAssignments.filter((a) => matchesSelectedRole(a.role, selectedRole));
    if (matchingAssignments.length === 0) {
      return sendJson(res, 403, { error: `This mobile number is not registered as a ${selectedRole || 'user'}.` });
    }

    const verifiedPassword = Boolean(user.password_hash && verifySecret(secret, user.password_hash));
    const verifiedMpin = Boolean(user.mpin_hash && verifySecret(secret, user.mpin_hash));
    const matchedJoinAsg = matchingAssignments.find((a) => a.invite_code_hash && verifySecret(secret, a.invite_code_hash));

    if (!verifiedPassword && !verifiedMpin && !matchedJoinAsg) {
      recordAttemptFailure(loginRateMap, phone);
      return sendJson(res, 401, { error: 'Incorrect Password, PIN, or Join Code.' });
    }

    clearAttemptFailures(loginRateMap, phone);
    if (matchedJoinAsg && body.new_pin && String(body.new_pin).trim().length >= 4) {
      user.password_hash = hashSecret(String(body.new_pin).trim());
      saveCentralDb(central);
    }

    const issued = issueWorkspaceSession({
      req,
      user,
      selectedRole,
      deviceLabel: body.device_label,
      verifiedWithSecret: true
    });
    return sendJson(res, issued.status, issued.ok ? issued.payload : { error: issued.error });
  }

  if (req.method === 'POST' && urlPath === '/api/auth/signup-owner') {
    const body = await readBody(req);
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    const displayName = String(body.display_name || '').trim();
    const businessName = String(body.business_name || '').trim();
    const secret = String(body.password || body.pin || body.mpin || '').trim();

    if (phone.length !== 10) return sendJson(res, 400, { error: 'Enter a valid 10-digit Indian mobile number.' });
    if (!displayName) return sendJson(res, 400, { error: 'Your full name is required.' });
    if (secret.length < 4) return sendJson(res, 400, { error: 'Create a Password or PIN (at least 4 characters).' });

    const central = readCentralDb();
    const phoneHmac = hmacBlindIndex(phone);
    if (central.users.some((u) => u.phone_hmac === phoneHmac)) {
      return sendJson(res, 409, { error: 'This mobile number is already registered. Please Sign In instead.' });
    }

    const user = {
      id: `usr_${crypto.randomBytes(4).toString('hex')}`,
      phone_hmac: phoneHmac,
      phone_encrypted: encryptField(phone),
      phone_masked: maskPhone(phone),
      display_name: displayName,
      password_hash: hashSecret(secret),
      mpin_hash: /^\d{6}$/.test(secret) ? hashSecret(secret) : null,
      status: 'active'
    };
    central.users.push(user);
    saveCentralDb(central);

    provisionNewOwnerDb({ userId: user.id, businessName: businessName || `${displayName}'s Properties` });
    const issued = issueWorkspaceSession({
      req,
      user,
      selectedRole: 'owner',
      deviceLabel: body.device_label,
      verifiedWithSecret: true
    });
    return sendJson(res, issued.ok ? 201 : issued.status, issued.ok ? issued.payload : { error: issued.error });
  }

  if (req.method === 'POST' && urlPath === '/api/auth/request-otp') {
    const body = await readBody(req);
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    if (phone.length !== 10) return sendJson(res, 400, { error: 'Enter a valid 10-digit Indian mobile number.' });

    const now = Date.now();
    const rate = otpRateMap.get(phone) || { count: 0, resetAt: now + 15 * 60 * 1000 };
    if (now > rate.resetAt) {
      rate.count = 0;
      rate.resetAt = now + 15 * 60 * 1000;
    }
    if (rate.count >= 15) return sendJson(res, 429, { error: 'OTP rate limit reached. Try again in 15 minutes.' });
    rate.count += 1;
    otpRateMap.set(phone, rate);

    const central = readCentralDb();
    const prod = isProductionMode();
    const otpCode = prod ? String(crypto.randomInt(100000, 999999)) : '482910';
    const phoneHmac = hmacBlindIndex(phone);
    const channel = body.channel === 'sms' ? 'sms' : 'whatsapp';

    central.otp_challenges = central.otp_challenges.filter((c) => c.phone_hmac !== phoneHmac);
    central.otp_challenges.push({
      id: crypto.randomUUID(),
      phone_hmac: phoneHmac,
      otp_hash: hashSecret(otpCode),
      channel,
      attempts: 0,
      expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      consumed_at: null
    });
    saveCentralDb(central);

    const dispatchResult = await dispatchNotification({
      channel,
      phone,
      template: 'LOGIN_OTP',
      message: `Your NivasOS verification OTP is ${otpCode}. Valid for 5 minutes.`
    });

    const response = {
      ok: true,
      phone_masked: maskPhone(phone),
      channel,
      delivery_provider: dispatchResult.provider
    };
    if (!prod) response.demo_otp_hint = otpCode;
    return sendJson(res, 200, response);
  }

  if (req.method === 'POST' && urlPath === '/api/auth/verify-otp') {
    const body = await readBody(req);
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    const otp = String(body.otp || '').trim();
    const central = readCentralDb();
    const phoneHmac = hmacBlindIndex(phone);

    const challenge = central.otp_challenges.find((c) => c.phone_hmac === phoneHmac && !c.consumed_at);
    if (!challenge || new Date(challenge.expires_at).getTime() < Date.now()) {
      return sendJson(res, 401, { error: 'OTP expired or invalid. Request a new code.' });
    }
    if (challenge.attempts >= 3) return sendJson(res, 429, { error: 'Maximum OTP attempts exceeded.' });

    if (!verifySecret(otp, challenge.otp_hash)) {
      challenge.attempts += 1;
      saveCentralDb(central);
      return sendJson(res, 401, { error: 'Incorrect OTP code.' });
    }
    challenge.consumed_at = new Date().toISOString();

    const selectedRole = body.selected_role ? String(body.selected_role).trim().toLowerCase() : null;
    let user = central.users.find((u) => u.phone_hmac === phoneHmac);
    if (!user) {
      if (selectedRole === 'resident') {
        return sendJson(res, 403, { error: 'No flat linked to this number yet. Contact our Property Operator first.' });
      }
      if (['watchman', 'cleaner', 'operator'].includes(selectedRole)) {
        return sendJson(res, 403, { error: 'Staff and Operator accounts must be provisioned first.' });
      }
      user = {
        id: `usr_${crypto.randomBytes(4).toString('hex')}`,
        phone_hmac: phoneHmac,
        phone_encrypted: encryptField(phone),
        phone_masked: maskPhone(phone),
        display_name: body.display_name || 'New Property Owner',
        mpin_hash: null,
        status: 'active'
      };
      central.users.push(user);
      saveCentralDb(central);
      provisionNewOwnerDb({ userId: user.id, businessName: body.business_name || `${user.display_name}'s Properties` });
    } else {
      saveCentralDb(central);
    }

    const issued = issueWorkspaceSession({
      req,
      user,
      selectedRole,
      deviceLabel: body.device_label,
      verifiedWithSecret: false
    });
    return sendJson(res, issued.status, issued.ok ? issued.payload : { error: issued.error });
  }

  if (req.method === 'POST' && urlPath === '/api/auth/verify-mpin') {
    const session = getAuthSession(req);
    if (!session) return sendJson(res, 401, { error: 'Unauthorized' });

    const lock = checkMpinLockout(session.user_id);
    if (lock.locked) return sendJson(res, 429, { error: `Too many failed MPIN attempts. Try again in ${lock.retryAfterSeconds}s.` });

    const body = await readBody(req);
    const central = readCentralDb();
    const user = central.users.find((u) => u.id === session.user_id);
    if (!user || !user.mpin_hash) return sendJson(res, 400, { error: 'MPIN not configured for user.' });

    if (!verifySecret(String(body.mpin || ''), user.mpin_hash)) {
      recordMpinFailure(session.user_id);
      return sendJson(res, 401, { error: 'Invalid 6-digit security MPIN.' });
    }
    clearMpinFailures(session.user_id);
    const token = signJwt({ ...session, mpin_verified: true });
    return sendJson(res, 200, { ok: true, token });
  }

  if (req.method === 'POST' && urlPath === '/api/auth/set-mpin') {
    const session = getAuthSession(req);
    if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
    const body = await readBody(req);
    const newMpin = String(body.mpin || '').trim();
    if (!/^\d{6}$/.test(newMpin)) return sendJson(res, 400, { error: 'MPIN must be exactly 6 numeric digits.' });

    const central = readCentralDb();
    const user = central.users.find((u) => u.id === session.user_id);
    if (!user) return sendJson(res, 404, { error: 'User not found.' });
    if (user.mpin_hash && !verifySecret(String(body.current_mpin || ''), user.mpin_hash)) {
      return sendJson(res, 401, { error: 'Current MPIN is required to change existing MPIN.' });
    }
    user.mpin_hash = hashSecret(newMpin);
    saveCentralDb(central);
    const token = signJwt({ ...session, mpin_verified: true });
    return sendJson(res, 200, { ok: true, token });
  }

  if (req.method === 'POST' && urlPath === '/api/auth/set-pin') {
    const session = getAuthSession(req);
    if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
    const body = await readBody(req);
    const newPin = String(body.new_pin || body.password || '').trim();
    if (newPin.length < 4) return sendJson(res, 400, { error: 'New Password or PIN must be at least 4 characters.' });

    const central = readCentralDb();
    const user = central.users.find((u) => u.id === session.user_id);
    if (!user) return sendJson(res, 404, { error: 'User not found.' });
    if (user.password_hash && body.current_pin && !verifySecret(String(body.current_pin), user.password_hash)) {
      return sendJson(res, 401, { error: 'Current Password / PIN does not match.' });
    }
    user.password_hash = hashSecret(newPin);
    if (/^\d{6}$/.test(newPin) && session.role === 'owner' && !user.mpin_hash) {
      user.mpin_hash = hashSecret(newPin);
    }
    saveCentralDb(central);
    return sendJson(res, 200, { ok: true, has_password: true });
  }

  if (req.method === 'POST' && urlPath === '/api/auth/logout') {
    const session = getAuthSession(req);
    if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
    if (session.device_id) {
      const central = readCentralDb();
      const dev = central.trusted_devices.find((d) => d.id === session.device_id && d.user_id === session.user_id);
      if (dev && !dev.revoked_at) {
        dev.revoked_at = new Date().toISOString();
        saveCentralDb(central);
      }
    }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && urlPath === '/api/auth/switch-workspace') {
    const session = getAuthSession(req);
    if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
    const body = await readBody(req);
    const central = readCentralDb();
    const assignment = central.user_assignments.find(
      (a) => a.id === body.assignment_id && a.user_id === session.user_id && a.status !== 'revoked'
    );
    if (!assignment) return sendJson(res, 403, { error: 'Workspace assignment not permitted.' });

    const user = central.users.find((u) => u.id === session.user_id);
    const summary = formatAssignmentSummary(central, assignment);
    const token = signJwt({
      user_id: user.id,
      display_name: user.display_name,
      phone_masked: user.phone_masked,
      owner_id: summary.owner_id,
      role: summary.role,
      building_id: summary.building_id,
      room_id: summary.room_id,
      device_id: session.device_id || null,
      mpin_verified: session.mpin_verified || summary.role !== 'owner'
    });
    return sendJson(res, 200, { token, active_workspace: summary });
  }

  return false;
}
