/**
 * NivasOS Interactive Google Maps & Nearby Landmarks Helper
 * ---------------------------------------------------------------------------
 * Builds interactive embedded Google Maps views from exact latitude/longitude
 * plus direct shortcuts to explore nearby Hospitals, Schools, Malls, Main Roads,
 * Railway Stations, Airport, Gardens, and Function Halls on Google Maps.
 */
import { esc, ICONS } from '../icons.js';

export function googleMapsEmbedUrl(lat, lng) {
  const la = Number(lat || 12.9716).toFixed(6);
  const ln = Number(lng || 77.5946).toFixed(6);
  return `https://maps.google.com/maps?q=${la},${ln}&z=16&output=embed`;
}

export function googleMapsPinUrl(lat, lng) {
  const la = Number(lat || 12.9716).toFixed(6);
  const ln = Number(lng || 77.5946).toFixed(6);
  return `https://www.google.com/maps/search/?api=1&query=${la},${ln}`;
}

export function googleMapsDirectionsUrl(lat, lng) {
  const la = Number(lat || 12.9716).toFixed(6);
  const ln = Number(lng || 77.5946).toFixed(6);
  return `https://www.google.com/maps/dir/?api=1&destination=${la},${ln}`;
}

export function googleMapsNearbySearchUrl(placeKeyword, lat, lng) {
  const la = Number(lat || 12.9716).toFixed(6);
  const ln = Number(lng || 77.5946).toFixed(6);
  return `https://www.google.com/maps/search/${encodeURIComponent(placeKeyword)}/@${la},${ln},15z`;
}

const NEARBY_CATALOG = [
  ['main_road', '🛣️', 'Main Road', 'main road'],
  ['hospital', '🏥', 'Hospital', 'hospitals'],
  ['school', '🏫', 'School', 'schools'],
  ['mall', '🛍️', 'Mall', 'shopping mall'],
  ['garden', '🌳', 'Garden', 'park garden'],
  ['function_hall', '🏛️', 'Function Hall', 'function hall'],
  ['railway', '🚆', 'Railway', 'railway station'],
  ['airport', '✈️', 'Airport', 'airport']
];

/** Renders visual distance badges for Hospitals, Schools, Malls, Main Road, etc. */
export function renderNearbyDistancePills(nearby = {}, lat = 12.9716, lng = 77.5946) {
  return `
    <div class="distance-grid">
      ${NEARBY_CATALOG.map(([key, emoji, label, query]) => {
        const item = nearby?.[key];
        const distText = item?.distance_km !== undefined ? `${item.distance_km} km` : 'Nearby';
        const subName = item?.name ? esc(item.name) : label;
        return `
          <a class="dist-pill" href="${esc(googleMapsNearbySearchUrl(query, lat, lng))}" target="_blank" rel="noopener noreferrer" title="View ${label} on Google Maps">
            <span class="dist-emoji">${emoji}</span>
            <span style="min-width:0">
              <strong style="display:block;font-size:12px">${label} • ${distText}</strong>
              <span style="font-size:11px;color:var(--text-muted);display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${subName}</span>
            </span>
          </a>
        `;
      }).join('')}
    </div>
  `;
}

/** Renders interactive Google Maps frame + direct Google Maps tools. */
export function renderGoogleMapCard({ title, address, latitude, longitude, nearby = {} }) {
  const lat = Number(latitude || 12.9716);
  const lng = Number(longitude || 77.5946);
  return `
    <div class="card">
      <div class="section-header" style="margin-bottom:10px">
        <div>
          <h4 class="section-title" style="display:flex;align-items:center;gap:6px">${ICONS.mapPin} ${esc(title || 'Property Location')}</h4>
          <div style="font-size:12px;color:var(--text-muted)">${esc(address || '')} • <code>${lat.toFixed(4)}, ${lng.toFixed(4)}</code></div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <a class="btn btn-primary btn-sm" href="${esc(googleMapsPinUrl(lat, lng))}" target="_blank" rel="noopener noreferrer">${ICONS.mapPin} Google Map</a>
          <a class="btn btn-secondary btn-sm" href="${esc(googleMapsDirectionsUrl(lat, lng))}" target="_blank" rel="noopener noreferrer">${ICONS.compass} Directions</a>
        </div>
      </div>

      <div class="map-frame-wrap">
        <iframe
          class="map-frame"
          loading="lazy"
          referrerpolicy="no-referrer-when-downgrade"
          src="${esc(googleMapsEmbedUrl(lat, lng))}"
          title="Google Map Location"
        ></iframe>
      </div>

      <div style="margin-top:12px">
        <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:8px">Nearby Facilities (Click any card to open on Google Maps)</div>
        ${renderNearbyDistancePills(nearby, lat, lng)}
      </div>
    </div>
  `;
}
