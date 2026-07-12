const multer = require('multer');
const path = require('path');
const fs = require('fs');

// Ensure upload directories exist
const ID_DIR    = path.join(__dirname, '../../uploads/id_cards');
const AUDIO_DIR = path.join(__dirname, '../../uploads/audio');
[ID_DIR, AUDIO_DIR].forEach(dir => { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); });

// --- ID Card Upload ---
const idCardStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, ID_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `id_${Date.now()}${ext}`);
  },
});

const idCardFilter = (_req, file, cb) => {
  const allowed = /jpeg|jpg|png|pdf/;
  if (allowed.test(path.extname(file.originalname).toLowerCase()) &&
      allowed.test(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only JPEG, PNG, or PDF files are allowed for ID cards'));
  }
};

const uploadIdCard = multer({
  storage: idCardStorage,
  fileFilter: idCardFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
}).single('id_card');

// --- Audio Chunk Upload ---
const audioStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, AUDIO_DIR),
  filename: (_req, file, cb) => {
    cb(null, `chunk_${Date.now()}_${file.originalname}`);
  },
});

const uploadAudioChunk = multer({
  storage: audioStorage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB per chunk
}).single('audio_chunk');

module.exports = { uploadIdCard, uploadAudioChunk };
