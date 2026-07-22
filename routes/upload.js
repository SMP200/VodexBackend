const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const ffmpegService = require('../services/ffmpeg');
const { uploadToTelegram } = require('../services/telegram');
const { requireAuth } = require('../middleware/auth');

// Configuración de Multer para guardar temporalmente los archivos subidos en el servidor
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(__dirname, '../uploads');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    cb(null, uuidv4() + path.extname(file.originalname));
  }
});
const upload = multer({ 
  storage: storage,
  fileFilter: (req, file, cb) => {
    if (file.fieldname === 'thumbnail') {
        if (file.mimetype.startsWith('image/')) cb(null, true);
        else cb(new Error('La miniatura debe ser una imagen'), false);
    } else if (file.fieldname === 'video') {
        if (file.mimetype.startsWith('video/') || file.mimetype.startsWith('audio/')) {
            cb(null, true);
        } else {
            cb(new Error('Solo se permiten archivos de vídeo o audio'), false);
        }
    } else {
        cb(new Error('Campo no reconocido'), false);
    }
  }
});

// Límite de Telegram: 2GB por archivo
const TELEGRAM_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
const MAX_PART_BYTES = 1.9 * 1024 * 1024 * 1024; // 1.9 GB

async function processVideoInBackground(videoId, videoFile, title, privacy) {
  try {
    const inputPath = videoFile.path;
    const uploadsDir = path.join(__dirname, '../uploads');
    const shouldSplit = videoFile.size >= TELEGRAM_MAX_BYTES;
    const totalSizeMb = Math.round(videoFile.size / (1024 * 1024)) || 1;
    
    let mainFileId = null;
    let mainMessageId = null;
    const partsInfo = [];

    if (shouldSplit) {
      console.log(`✂️ [Upload BG] Video exceeds 2GB (${totalSizeMb}MB). Splitting with -c copy...`);
      const parts = await ffmpegService.splitBySize(inputPath, uploadsDir, MAX_PART_BYTES);

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        console.log(`☁️ [Upload BG] Uploading part ${part.partNumber}/${parts.length} to Telegram...`);
        const uploadName = `${title.replace(/[^a-zA-Z0-9]/g, '_')}_Part${part.partNumber}.mp4`;
        const { file_id, message_id } = await uploadToTelegram(part.path, uploadName);

        partsInfo.push({
          part_number: part.partNumber,
          telegram_file_id: file_id,
          telegram_message_id: message_id,
          duration_sec: part.durationSec,
          size_mb: part.sizeMb
        });

        if (i === 0) {
          mainFileId = file_id;
          mainMessageId = message_id;
        }

        try {
          if (fs.existsSync(part.path)) fs.unlinkSync(part.path);
        } catch (err) {
          console.error(`⚠️ [Upload BG] Error deleting temp part file ${part.path}:`, err);
        }
      }
    } else {
      console.log(`☁️ [Upload BG] Video is under 2GB. Uploading directly to Telegram...`);
      const uploadName = `${title.replace(/[^a-zA-Z0-9]/g, '_')}.mp4`;
      const { file_id, message_id } = await uploadToTelegram(inputPath, uploadName);
      mainFileId = file_id;
      mainMessageId = message_id;
    }

    console.log(`💾 [Upload BG] Updating video status to READY...`);
    await db.query(
      `UPDATE videos 
       SET telegram_file_id = $1, telegram_message_id = $2 
       WHERE id = $3`,
      [mainFileId, mainMessageId, videoId]
    );

    if (shouldSplit && partsInfo.length > 0) {
      for (const part of partsInfo) {
        await db.query(
          `INSERT INTO video_parts (
            video_id, part_number, telegram_file_id, telegram_message_id, duration_sec, size_mb
          ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [videoId, part.part_number, part.telegram_file_id, part.telegram_message_id, part.duration_sec, part.size_mb]
        );
      }
    }

    await db.query(
      `INSERT INTO video_cache (video_id, cache_status) VALUES ($1, $2)`,
      [videoId, 'not_cached']
    );

    try {
      if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
      console.log('🧹 [Upload BG] Original temp video cleaned up successfully.');
    } catch (cleanupErr) {}

    console.log(`✨ [Upload BG] Video successfully processed and published! ID: ${videoId}`);

  } catch (error) {
    console.error(`❌ [Upload BG] Critical error processing video ${videoId}:`, error);
    try {
      if (videoFile && fs.existsSync(videoFile.path)) fs.unlinkSync(videoFile.path);
    } catch (_) {}
    
    // Marcar como fallido para que el frontend lo sepa
    try {
      await db.query(`UPDATE videos SET telegram_file_id = 'error' WHERE id = $1`, [videoId]);
    } catch (_) {}
  }
}

/**
 * POST /api/upload
 */
router.post('/', requireAuth, upload.fields([
  { name: 'video', maxCount: 1 },
  { name: 'thumbnail', maxCount: 1 }
]), async (req, res) => {
  try {
    const videoFile = req.files?.['video']?.[0];
    const customThumbFile = req.files?.['thumbnail']?.[0];

    if (!videoFile) {
      return res.status(400).json({ error: 'No video file provided' });
    }

    const category = req.body.category || 'other';
    const title = req.body.title || 'Untitled';
    const description = req.body.description || '';
    const privacy = req.body.privacy || 'public';
    
    const ownerId = req.user.id;
    const author = req.body.author || req.user.user_metadata?.username
      || req.user.user_metadata?.full_name
      || req.user.email?.split('@')[0]
      || 'Creador';

    const inputPath = videoFile.path;
    const uploadsDir = path.join(__dirname, '../uploads');
    
    // 1. Extraer duración real rápido
    console.log(`⏱️ [Upload HTTP] Extracting real video duration...`);
    const durationSec = await ffmpegService.getVideoDuration(inputPath);
    
    // 2. Extraer miniatura como Base64
    let thumbnailBase64 = null;
    if (customThumbFile) {
      try {
        const imageBuffer = fs.readFileSync(customThumbFile.path);
        // Podríamos comprimir, pero asumimos que las subidas personalizadas son pequeñas (JPG/PNG web)
        const mime = customThumbFile.mimetype || 'image/jpeg';
        thumbnailBase64 = `data:${mime};base64,${imageBuffer.toString('base64')}`;
        fs.unlinkSync(customThumbFile.path);
        console.log(`✅ [Upload HTTP] Custom thumbnail encoded to base64.`);
      } catch (err) {
        console.error('⚠️ [Upload HTTP] Error con miniatura personalizada:', err);
      }
    } else {
      try {
        const tempThumbName = `thumb_${uuidv4()}.jpg`;
        thumbnailBase64 = await ffmpegService.extractThumbnail(inputPath, uploadsDir, tempThumbName);
        console.log(`✅ [Upload HTTP] Auto thumbnail extracted as base64.`);
      } catch (err) {
        console.error('⚠️ [Upload HTTP] Error extrayendo auto miniatura:', err);
      }
    }

    const totalSizeMb = Math.round(videoFile.size / (1024 * 1024)) || 1;

    // 3. Registrar el video en la Base de Datos como 'uploading'
    console.log(`💾 [Upload HTTP] Inserting pending video into database...`);
    const { rows } = await db.query(
      `INSERT INTO videos (
        title, description, author, category_type, privacy, 
        telegram_file_id, telegram_message_id, thumbnail_key, 
        size_mb, owner_id, duration_sec
      ) 
      VALUES ($1, $2, $3, $4, $5, 'uploading', 0, $6, $7, $8, $9) 
      RETURNING id`,
      [title, description, author, category, privacy, thumbnailBase64, totalSizeMb, ownerId, durationSec]
    );
    const newVideoId = rows[0].id;

    // 4. Responder al cliente de inmediato
    res.status(202).json({ 
      message: 'Video upload started in background', 
      videoId: newVideoId 
    });

    // 5. Lanzar el proceso asíncrono pesado (no bloquea el response)
    processVideoInBackground(newVideoId, videoFile, title, privacy);

  } catch (err) {
    console.error('❌ [Upload HTTP] Error en petición POST:', err);
    res.status(500).json({ error: 'Internal server error processing upload request' });
    try {
      const vFile = req.files?.['video']?.[0];
      if (vFile && fs.existsSync(vFile.path)) fs.unlinkSync(vFile.path);
      const tFile = req.files?.['thumbnail']?.[0];
      if (tFile && fs.existsSync(tFile.path)) fs.unlinkSync(tFile.path);
    } catch (_) {}
  }
});

module.exports = router;
