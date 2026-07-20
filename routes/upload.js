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
const upload = multer({ storage: storage });

// Límite de Telegram: 2GB por archivo
const TELEGRAM_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
// Tamaño máximo por parte al dividir (dejamos margen de seguridad)
const MAX_PART_BYTES = 1.9 * 1024 * 1024 * 1024; // 1.9 GB

async function processVideoInBackground(reqFiles, reqBody, reqUser) {
  try {
    const videoFile = reqFiles?.['video']?.[0];
    const customThumbFile = reqFiles?.['thumbnail']?.[0];

    const category = reqBody.category || 'other';
    const title = reqBody.title || 'Untitled';
    const description = reqBody.description || '';
    
    // Obtener información del usuario autenticado y autor personalizado
    const ownerId = reqUser.id;
    const author = reqBody.author || reqUser.user_metadata?.username
      || reqUser.user_metadata?.full_name
      || reqUser.email?.split('@')[0]
      || 'Creador';

    const inputPath = videoFile.path;
    const uploadsDir = path.join(__dirname, '../uploads');
    
    // 1. Extraer duración real del vídeo original usando ffprobe
    console.log(`⏱️ [Upload] Extracting real video duration...`);
    const durationSec = await ffmpegService.getVideoDuration(inputPath);
    console.log(`✅ [Upload] Real video duration: ${durationSec} seconds`);

    // 2. Procesar miniatura
    console.log(`📸 [Upload] Processing thumbnail...`);
    let thumbnailKey = null;

    if (customThumbFile) {
      const ext = path.extname(customThumbFile.originalname) || '.jpg';
      const thumbnailFilename = `thumb_${uuidv4()}${ext}`;
      const destPath = path.join(uploadsDir, thumbnailFilename);
      fs.renameSync(customThumbFile.path, destPath);
      thumbnailKey = thumbnailFilename;
      console.log(`✅ [Upload] Custom thumbnail successfully saved: ${thumbnailFilename}`);
    } else {
      const thumbnailFilename = `thumb_${uuidv4()}.jpg`;
      try {
        await ffmpegService.extractThumbnail(inputPath, uploadsDir, thumbnailFilename);
        thumbnailKey = thumbnailFilename;
        console.log(`✅ [Upload] Automatic thumbnail successfully extracted: ${thumbnailFilename}`);
      } catch (thumbError) {
        console.error('⚠️ [Upload] Non-blocking error extracting thumbnail:', thumbError.message);
      }
    }

    // 3. Determinar división
    const shouldSplit = videoFile.size >= TELEGRAM_MAX_BYTES;
    
    let mainFileId = null;
    let mainMessageId = null;
    let totalSizeMb = Math.round(videoFile.size / (1024 * 1024)) || 1;
    const partsInfo = [];

    if (shouldSplit) {
      console.log(`✂️ [Upload] Video exceeds 2GB (${totalSizeMb}MB). Splitting with -c copy (zero CPU)...`);
      
      const parts = await ffmpegService.splitBySize(inputPath, uploadsDir, MAX_PART_BYTES);

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        console.log(`☁️ [Upload] Uploading part ${part.partNumber}/${parts.length} to Telegram (${part.sizeMb}MB)...`);
        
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
          console.error(`⚠️ [Upload] Error deleting temp part file ${part.path}:`, err);
        }
      }
    } else {
      console.log(`☁️ [Upload] Video is under 2GB (${totalSizeMb}MB). Uploading directly to Telegram (no processing)...`);
      
      const uploadName = `${title.replace(/[^a-zA-Z0-9]/g, '_')}.mp4`;
      const { file_id, message_id } = await uploadToTelegram(inputPath, uploadName);
      
      mainFileId = file_id;
      mainMessageId = message_id;
    }

    const privacy = reqBody.privacy || 'public';

    // 4. Guardar metadatos
    console.log(`💾 [Upload] Registering metadata in database...`);
    const { rows } = await db.query(
      `INSERT INTO videos (
        title, 
        description, 
        author, 
        category_type, 
        privacy, 
        telegram_file_id, 
        telegram_message_id, 
        thumbnail_key, 
        size_mb, 
        owner_id,
        duration_sec
      ) 
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) 
      RETURNING id`,
      [
        title, 
        description, 
        author, 
        category, 
        privacy, 
        mainFileId, 
        mainMessageId, 
        thumbnailKey, 
        totalSizeMb, 
        ownerId,
        durationSec
      ]
    );
    const newVideoId = rows[0].id;

    if (shouldSplit && partsInfo.length > 0) {
      console.log(`💾 [Upload] Storing ${partsInfo.length} video parts...`);
      for (const part of partsInfo) {
        await db.query(
          `INSERT INTO video_parts (
            video_id, 
            part_number, 
            telegram_file_id, 
            telegram_message_id, 
            duration_sec, 
            size_mb
          ) 
          VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            newVideoId,
            part.part_number,
            part.telegram_file_id,
            part.telegram_message_id,
            part.duration_sec,
            part.size_mb
          ]
        );
      }
    }

    await db.query(
      `INSERT INTO video_cache (video_id, cache_status) VALUES ($1, $2)`,
      [newVideoId, 'not_cached']
    );

    // Limpieza
    try {
      if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
      console.log('🧹 [Upload] Temporary upload files cleaned up successfully.');
    } catch (cleanupErr) {
      console.error('⚠️ [Upload] Error cleaning up temporary files:', cleanupErr);
    }

    console.log(`✨ [Upload] Video successfully published in background! ID: ${newVideoId}`);

  } catch (error) {
    console.error('❌ [Upload] Critical error in background upload process:', error);
    
    // Asegurar limpieza
    try {
      const vFile = reqFiles?.['video']?.[0];
      if (vFile && fs.existsSync(vFile.path)) fs.unlinkSync(vFile.path);
      const tFile = reqFiles?.['thumbnail']?.[0];
      if (tFile && fs.existsSync(tFile.path)) fs.unlinkSync(tFile.path);
    } catch (_) {}
  }
}

/**
 * POST /api/upload
 * Recibe archivo, extrae miniatura, sube a Telegram y guarda en base de datos.
 * AHORA EN SEGUNDO PLANO (Fire and Forget).
 */
router.post('/', requireAuth, upload.fields([
  { name: 'video', maxCount: 1 },
  { name: 'thumbnail', maxCount: 1 }
]), (req, res) => {
  const videoFile = req.files?.['video']?.[0];

  if (!videoFile) {
    return res.status(400).json({ error: 'No video file provided' });
  }

  // Responder Inmediatamente
  res.status(202).json({ 
    message: 'Video upload started in background. You can leave this page.', 
    videoId: 'processing' // Para que el frontend no rompa si espera un ID
  });

  // Lanzar el proceso asíncrono sin bloquear
  processVideoInBackground(req.files, req.body, req.user);
});

module.exports = router;
