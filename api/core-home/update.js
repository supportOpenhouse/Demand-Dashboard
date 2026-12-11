// POST /api/core-home/update
// Proxies the external PATCH /update-home/ (partial update). The browser POSTs a
// camelCase body ({ homeId, listingStatus: 'CS', ...only the fields to change });
// we forward it as a PATCH with the server-held key. Publishing always moves the
// home to Coming Soon (listingStatus = 'CS') and the backend auto-adds a Coming
// Soon photo. Admin + manager only.
//
// REFUSED for homes that are not for sale: Dead or Sold here, an active Exit
// Initiated in TMD, or a core listing of Exit Initiated / Dead / Forfeit /
// Cancelled Post AMA / Sold. Publishing forces Coming Soon, so one click on such a
// home would put it back on the app, the website and the live inventory sheet.
const { requireAuth, canEdit, setCors } = require('../_auth');
const { coreFetch } = require('../_core');
const { pool, tmdPool } = require('../_db');
const { hasActiveExit, updateHomeBlockReason } = require('../_exits');

// Everything we know about whether this core home may be re-listed. The dashboard
// row is found by core_home_id (newest row wins if two are linked to one home).
async function listingGuard(homeId) {
  const id = Number(homeId);
  let availability = null, uid = null;
  if (Number.isFinite(id)) {
    const { rows } = await pool.query(
      `SELECT x.uid, COALESCE(dd.availability_status, 'Available') AS availability_status
         FROM (
           SELECT uid, updated_at FROM properties WHERE core_home_id = $1
           UNION ALL
           SELECT uid, updated_at FROM legacy_properties WHERE core_home_id = $1
         ) x
         LEFT JOIN demand_details dd ON dd.uid = x.uid
        ORDER BY x.updated_at DESC NULLS LAST
        LIMIT 1`, [id]);
    if (rows[0]) { uid = rows[0].uid; availability = rows[0].availability_status; }
  }
  const exitActive = uid ? await hasActiveExit(tmdPool, uid) : false;

  // Core's own view. get-home-details answers 404 only for homes it hides
  // (Exit Initiated / Dead / Forfeit / CPA) or ids that do not exist; either way
  // there is nothing to publish. Any other failure (5xx, network) does not block —
  // the dashboard value above already covers Dead and Sold.
  let coreStatus = null, coreHidden = false;
  const det = await coreFetch('/get-home-details/', { query: { id: homeId } });
  if (det.ok) {
    const h = det.data && typeof det.data.home === 'object' && det.data.home ? det.data.home : det.data;
    coreStatus = h && (h.listingStatus || h.listing_status || null);
  } else if (det.status === 404) {
    coreHidden = true;
  } else {
    console.warn('[/api/core-home/update] status check skipped: get-home-details', det.status);
  }
  return updateHomeBlockReason({ availability, exitActive, coreStatus, coreHidden });
}

module.exports = async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  // Accept POST (our app convention) and forward upstream as PATCH.
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

  const user = await requireAuth(req, res);
  if (!user) return;
  if (!canEdit(user)) return res.status(403).json({ success: false, error: 'Viewer access is read-only' });

  const body = req.body || {};
  if (body.homeId == null && body.home_id == null) {
    return res.status(400).json({ success: false, error: 'homeId is required' });
  }
  // Enforce the Coming Soon contract up front so a mistaken caller can't send a
  // different status. The upstream also rejects anything but 'CS'.
  if (body.listingStatus == null && body.listing_status == null) {
    body.listingStatus = 'CS';
  }

  // Fails closed: if we cannot tell whether the home is for sale, do not re-list it.
  let blocked;
  try {
    blocked = await listingGuard(body.homeId != null ? body.homeId : body.home_id);
  } catch (err) {
    console.error('[/api/core-home/update] status check failed:', err.message);
    return res.status(503).json({ success: false, error: 'Could not check whether this home is for sale — try again.' });
  }
  if (blocked) return res.status(409).json({ success: false, blocked: true, error: blocked });

  let { ok, status, data } = await coreFetch('/update-home/', { method: 'PATCH', body });

  // Salvage: upstream 500s on `furnishing_data` whenever an item's name is
  // duplicated in the Furnishing master table — its upsert does a get-by-name
  // and hits MultipleObjectsReturned. Confirmed on "Almirahs" and "Modular
  // Kitchen"; names that exist once, or not at all, save fine.
  //
  // One bad name otherwise costs the entire publish, so retry once without the
  // furnishings and report them as skipped. Safe to retry: update-home is a
  // partial update and is not atomic, so the first attempt already applied
  // whatever it could before failing.
  let skippedFurnishing = null;
  if (!ok && Array.isArray(body.furnishingData) && body.furnishingData.length) {
    const { furnishingData, ...withoutFurnishing } = body;
    const retry = await coreFetch('/update-home/', { method: 'PATCH', body: withoutFurnishing });
    if (retry.ok) {
      ok = true; status = retry.status; data = retry.data;
      skippedFurnishing = furnishingData.map(f => f && f.name).filter(Boolean);
      console.warn('[/api/core-home/update] published without furnishings for home',
        body.homeId, '- upstream rejected:', skippedFurnishing.join(', '));
    }
  }

  if (!ok) {
    // Upstream answers a failed apply with a single generic string
    // ("Failed to update home.") and no field name, so log what we actually
    // sent — otherwise a 500 is unattributable. Values are logged for the
    // small, non-sensitive fields; the rest are logged by key only.
    const shape = {};
    for (const [k, v] of Object.entries(body)) {
      shape[k] = (v && typeof v === 'object')
        ? (Array.isArray(v) ? `array(${v.length})` : `object{${Object.keys(v).join(',')}}`)
        : (k === 'floorPlanUrl' ? String(v) : typeof v === 'string' ? `"${v}"` : v);
    }
    console.error('[/api/core-home/update] upstream', status, data.error || '', 'payload:', JSON.stringify(shape));
    return res.status(status).json({
      success: false,
      error: data.error || `Upstream ${status}`,
      // Field list only — lets the operator report which fields were in play
      // without exposing values in the browser.
      sentFields: Object.keys(body),
    });
  }
  return res.status(200).json({
    success: true,
    message: data.message || 'Home updated successfully',
    homeId: data.homeId != null ? data.homeId : (body.homeId != null ? body.homeId : body.home_id),
    home: data.home || null,
    skippedFurnishing,
  });
};
