/**
 * Zero-dependency PDF 1.4 generator for NivasOS Dual Rent Receipts and Watermarked KYC Snapshots.
 * Builds exact byte-offset xref tables using Helvetica & Helvetica-Bold standard PDF Type1 fonts.
 */

function escapePdfText(text) {
  return String(text ?? '')
    .replace(/₹/g, 'Rs. ')
    .replace(/•/g, '|')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function formatInrAscii(amount) {
  const num = Number(amount || 0);
  return `Rs. ${num.toLocaleString('en-IN')}`;
}

/**
 * Renders structured drawing instructions onto a single A4 page (595 x 842 pt) and outputs a valid PDF Buffer.
 */
function buildPdfDocument(contentStream) {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'latin1')} >>\nstream\n${contentStream}\nendstream\nendobj\n`
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];

  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

function drawText(ops, x, y, text, { bold = false, size = 10, color = '0.06 0.09 0.16' } = {}) {
  const font = bold ? '/F2' : '/F1';
  ops.push(`BT ${font} ${size} Tf ${color} rg 1 0 0 1 ${x} ${y} Tm (${escapePdfText(text)}) Tj ET`);
}

function drawLine(ops, x1, y1, x2, y2, { width = 0.75, color = '0.82 0.85 0.90' } = {}) {
  ops.push(`q ${width} w ${color} RG ${x1} ${y1} m ${x2} ${y2} l S Q`);
}

function drawRectFill(ops, x, y, w, h, color = '0.96 0.97 0.99') {
  ops.push(`q ${color} rg ${x} ${y} ${w} ${h} re f Q`);
}

function drawReceiptCopy(ops, receipt, copyLabel, topY) {
  const left = 42;
  const right = 553;
  const width = right - left;

  // Header band
  drawRectFill(ops, left, topY - 46, width, 46, '0.95 0.96 0.99');
  drawText(ops, left + 12, topY - 18, `NIVASOS VERIFIED RECEIPT | ${copyLabel}`, {
    bold: true,
    size: 9,
    color: '0.31 0.27 0.90'
  });
  drawText(ops, left + 12, topY - 35, receipt.building_name || 'NivasOS Property', {
    bold: true,
    size: 13
  });
  drawText(ops, right - 175, topY - 18, `Receipt: ${receipt.receipt_number}`, { bold: true, size: 9.5 });
  drawText(ops, right - 175, topY - 34, `Cycle: ${receipt.billing_month}`, { size: 9, color: '0.30 0.35 0.45' });

  // Resident & Payment metadata
  let y = topY - 66;
  drawText(ops, left + 12, y, `Resident: ${receipt.resident_name} (Room ${receipt.room_number})`, { bold: true, size: 10 });
  drawText(ops, right - 210, y, `Issued: ${String(receipt.issued_at || '').slice(0, 19).replace('T', ' ')} UTC`, {
    size: 9,
    color: '0.30 0.35 0.45'
  });
  y -= 16;
  drawText(ops, left + 12, y, `Payment Mode: ${String(receipt.payment_mode || 'UPI').toUpperCase()}`, { size: 9.5 });
  drawText(ops, right - 210, y, `Gateway Ref: ${receipt.gateway_ref || 'N/A'}`, { size: 9.5 });

  y -= 12;
  drawLine(ops, left, y, right, y);

  // Breakdown rows
  const b = receipt.breakdown || {};
  const isMetered = b.electricity_mode === 'not_included' || b.electricity_mode === 'metered';
  const rows = [
    ['Base Monthly Rent', formatInrAscii(b.base_rent ?? receipt.total_paid)],
    [
      isMetered
        ? `Separate Electricity (${b.meter_number ? `${b.meter_number} | ` : ''}${b.units_consumed ?? 0} kWh x Rs. ${b.per_unit_rate ?? 0})`
        : 'Electricity (Included in Rent)',
      formatInrAscii(b.electricity_charge ?? 0)
    ],
    ['Monthly Maintenance', formatInrAscii(b.monthly_maintenance ?? 0)],
    ['Watchman / Security Fee', formatInrAscii(b.watchman_charge ?? 0)],
    ['Water Tanker Equal Split (All Flats)', formatInrAscii(b.water_tanker_share ?? 0)],
    ['Pest Control & Extra Charges', formatInrAscii((b.pest_control_charge ?? 0) + (b.extra_charges_total ?? 0))]
  ];

  y -= 14;
  for (const [label, val] of rows) {
    drawText(ops, left + 12, y, label, { size: 9, color: '0.24 0.29 0.38' });
    drawText(ops, right - 105, y, val, { size: 9 });
    y -= 14;
  }

  // Total Paid highlight bar
  drawRectFill(ops, left, y - 10, width, 26, '0.92 0.99 0.95');
  drawText(ops, left + 12, y - 1, 'TOTAL AMOUNT PAID (LOCKED IMMUTABLE)', {
    bold: true,
    size: 10,
    color: '0.02 0.47 0.34'
  });
  drawText(ops, right - 105, y - 1, formatInrAscii(receipt.total_paid), {
    bold: true,
    size: 11,
    color: '0.02 0.47 0.34'
  });

  // SHA-256 Proof
  y -= 26;
  drawText(ops, left + 12, y, `SHA-256 Integrity Proof: ${receipt.payload_sha256 || ''}`, {
    size: 7.5,
    color: '0.38 0.44 0.54'
  });
}

/**
 * Generates an A4 dual-copy PDF rent receipt (Owner Copy + Resident Copy).
 * @param {object} receipt
 * @returns {Buffer}
 */
export function generateDualReceiptPdf(receipt) {
  const ops = [];
  drawReceiptCopy(ops, receipt, 'OWNER COPY', 800);

  // Tear / separator line between dual copies
  drawLine(ops, 42, 430, 553, 430, { width: 1, color: '0.60 0.65 0.74' });
  drawText(ops, 232, 435, '--- DUAL RECEIPT SEPARATOR ---', { size: 8, color: '0.45 0.50 0.60' });

  drawReceiptCopy(ops, receipt, 'RESIDENT COPY', 410);
  return buildPdfDocument(ops.join('\n'));
}

/**
 * Generates a single-page watermarked KYC verification snapshot PDF for 60s signed owner access.
 */
export function generateWatermarkedKycPdf(doc, decryptedNumber, watermark) {
  const ops = [];
  drawRectFill(ops, 42, 730, 511, 64, '0.99 0.96 0.90');
  drawText(ops, 56, 772, 'NIVASOS DPDP KYC VAULT | CONFIDENTIAL OWNER VIEW (60s EXPIRY)', {
    bold: true,
    size: 10.5,
    color: '0.70 0.33 0.04'
  });
  drawText(ops, 56, 750, watermark, { size: 8.5, color: '0.45 0.25 0.05' });

  drawText(ops, 56, 690, `Holder Name: ${doc.member_name}`, { bold: true, size: 12 });
  drawText(ops, 56, 668, `Document Type: ${String(doc.doc_type || '').toUpperCase()}`, { size: 11 });
  drawText(ops, 56, 646, `Decrypted ID Number: ${decryptedNumber}`, { bold: true, size: 12, color: '0.06 0.30 0.60' });
  drawText(ops, 56, 624, `Masked Reference: ${doc.doc_number_masked}`, { size: 10, color: '0.35 0.40 0.50' });
  drawText(ops, 56, 602, `Consent Timestamp: ${doc.consent_accepted_at || 'N/A'}`, { size: 10 });
  drawText(ops, 56, 580, `Scheduled Auto-Purge Date: ${doc.purge_after_date || 'N/A'}`, { size: 10 });
  drawText(ops, 56, 540, `Vault Object Key: ${doc.s3_object_key || 'local-vault'}`, { size: 9, color: '0.40 0.45 0.55' });

  drawLine(ops, 42, 515, 553, 515);
  drawText(ops, 56, 495, 'WATERMARK: DO NOT REDISTRIBUTE. ACCESS LOGGED TO IMMUTABLE OWNER AUDIT TRAIL.', {
    bold: true,
    size: 8.5,
    color: '0.75 0.15 0.20'
  });

  return buildPdfDocument(ops.join('\n'));
}
