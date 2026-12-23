const fs = require('fs');
const path = require('path');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'safenet-media';

function isSupabaseStorageConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_KEY);
}

/**
 * Ensures the target URL is returned safely whether stored in Supabase Storage
 * (full https:// URL) or on local disk (relative path).
 */
function resolveMediaUrl(storedPath, fallbackPrefix = '/') {
  if (!storedPath) return '';
  if (/^https?:\/\//i.test(storedPath)) return storedPath;
  const cleaned = storedPath.replace(/^\/+/, '');
  if (fallbackPrefix === '/uploads/audio/') {
    return `/uploads/audio/${path.basename(cleaned)}`;
  }
  return `/${cleaned}`;
}

/**
 * Persists a Multer-uploaded file to Supabase Storage when configured.
 * If SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set (e.g., local dev),
 * gracefully falls back to the local disk path under uploads/.
 *
 * Returns the URL/path string to store in PostgreSQL.
 */
async function persistUploadedFile(file, folder) {
  const localRelativePath = path
    .relative(path.join(__dirname, '../../'), file.path)
    .replace(/\\/g, '/');

  if (!isSupabaseStorageConfigured()) {
    return {
      storedValue: localRelativePath,
      publicUrl: `/${localRelativePath}`,
      storage: 'local',
    };
  }

  const objectKey = `${folder}/${file.filename}`;
  const uploadEndpoint = `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${objectKey}`;
  const fileBuffer = fs.readFileSync(file.path);

  const response = await fetch(uploadEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${SUPABASE_KEY}`,
      apikey: SUPABASE_KEY,
      'Content-Type': file.mimetype || 'application/octet-stream',
      'x-upsert': 'true',
    },
    body: fileBuffer,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Supabase Storage upload failed (${response.status}): ${errText}`);
  }

  // Clean up temporary file from Render's ephemeral disk after successful cloud upload
  try { fs.unlinkSync(file.path); } catch (_) {}

  const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${objectKey}`;
  return {
    storedValue: publicUrl,
    publicUrl,
    storage: 'supabase',
  };
}

module.exports = {
  isSupabaseStorageConfigured,
  persistUploadedFile,
  resolveMediaUrl,
};
