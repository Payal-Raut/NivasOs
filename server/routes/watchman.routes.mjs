/**
 * NivasOS Watchman & Building Security Routes
 * ---------------------------------------------------------------------------
 * Strictly focused on property upkeep & building security (gate check,
 * corridor cleaning, overhead water tank/filter maintenance, tanker arrival,
 * and AI-assisted room meter reading capture).
 */
import crypto from 'node:crypto';
import { readOwnerDb, saveOwnerDb } from '../db-router.mjs';
import { buildWatchmanDashboard } from '../dashboards.mjs';
import { getCurrentBillingMonth, readBody, sendJson } from '../http-utils.mjs';

export async function handleWatchmanRoutes(req, res, urlPath, session) {
  if (!urlPath.startsWith('/api/watchman/')) return false;
  if (!['watchman', 'cleaner'].includes(session.role)) {
    return sendJson(res, 403, { error: 'Watchman/staff role required.' });
  }

  if (req.method === 'GET' && urlPath === '/api/watchman/dashboard') {
    return sendJson(res, 200, buildWatchmanDashboard(session));
  }

  if (req.method === 'POST' && urlPath === '/api/watchman/log') {
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const items = Array.isArray(body.batch) ? body.batch : [body];
    const building = db.buildings.find((b) => b.id === session.building_id) || db.buildings[0];

    for (const item of items) {
      const log = {
        id: `wl_${crypto.randomBytes(4).toString('hex')}`,
        building_id: building.id,
        staff_user_id: session.user_id,
        staff_name: session.display_name,
        log_type: item.log_type || 'gate_check',
        notes: String(item.notes || '').trim(),
        tanker_cost: Number(item.tanker_cost || 0),
        qr_checkpoint_code: String(item.qr_checkpoint_code || 'QR-GATE-01'),
        captured_offline_at: item.captured_offline_at || new Date().toISOString(),
        synced_at: new Date().toISOString()
      };
      db.watchman_daily_logs.unshift(log);
      if (log.log_type === 'water_tank_clean') building.last_tank_clean_date = log.captured_offline_at.slice(0, 10);
      if (log.log_type === 'water_filter_service') building.last_filter_service_date = log.captured_offline_at.slice(0, 10);
    }

    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 201, { ok: true, synced_count: items.length, dashboard: buildWatchmanDashboard(session) });
  }

  if (req.method === 'POST' && urlPath === '/api/watchman/meter-reading') {
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const room = db.rooms.find((r) => r.id === body.room_id);
    const tenancy = db.tenancies.find((t) => t.room_id === body.room_id && t.status !== 'moved_out');
    if (!room || !tenancy) return sendJson(res, 404, { error: 'Active room tenancy not found.' });

    const readings = db.meter_readings.filter((m) => m.tenancy_id === tenancy.id).sort((a, b) => a.captured_at.localeCompare(b.captured_at));
    const previousUnits = readings.length ? readings[readings.length - 1].current_units : 0;
    const currentUnits = Number(body.current_units);
    if (Number.isNaN(currentUnits) || currentUnits < previousUnits) {
      return sendJson(res, 400, { error: `Meter reading cannot be lower than ${previousUnits} kWh.` });
    }

    const reading = {
      id: `mr_${crypto.randomBytes(4).toString('hex')}`,
      tenancy_id: tenancy.id,
      room_id: room.id,
      billing_month: body.billing_month || getCurrentBillingMonth(),
      reading_type: 'monthly_cycle',
      previous_units: previousUnits,
      current_units: currentUnits,
      photo_label: `Staff Camera • Room ${room.room_number} • ${currentUnits} kWh${body.ai_extracted ? ' (AI Extracted)' : ''}`,
      photo_key: body.photo_key || null,
      ai_extracted: Boolean(body.ai_extracted),
      captured_by_user_id: session.user_id,
      captured_at: new Date().toISOString()
    };
    db.meter_readings.push(reading);
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 201, { ok: true, reading, dashboard: buildWatchmanDashboard(session) });
  }

  return sendJson(res, 404, { error: 'Watchman API route not found.' });
}
