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

/**
 * POST /api/upload
 * Recibe archivo, comprime con FFmpeg, extrae miniatura, sube a Telegram y guarda en base de datos.
 * Requiere autenticación JWT de Supabase.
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
    
    // Obtener información del usuario autenticado y autor personalizado
    const ownerId = req.user.id;
    const author = req.body.author || req.user.user_metadata?.username
      || req.user.user_metadata?.full_name
      || req.user.email?.split('@')[0]
      || 'Creador';

    const inputPath = videoFile.path;
    const uploadsDir = path.join(__dirname, '../uploads');
    
    const compressedFilename = `compressed_${videoFile.filename}`;
    const outputPath = path.join(uploadsDir, compressedFilename);

    // 1. Comprimir con FFmpeg usando el perfil dinámico de la categoría
    console.log(`🎬 [Upload] Starting video compression for categories: ${category}`);
    await ffmpegService.processVideo(inputPath, outputPath, category);

    // 2. Procesar miniatura (thumbnail) del vídeo comprimido
    console.log(`📸 [Upload] Processing thumbnail...`);
    let thumbnailKey = null;

    if (customThumbFile) {
      // Usar miniatura personalizada subida por el usuario
      const ext = path.extname(customThumbFile.originalname) || '.jpg';
      const thumbnailFilename = `thumb_${uuidv4()}${ext}`;
      const destPath = path.join(uploadsDir, thumbnailFilename);
      fs.renameSync(customThumbFile.path, destPath);
      thumbnailKey = thumbnailFilename;
      console.log(`✅ [Upload] Custom thumbnail successfully saved: ${thumbnailFilename}`);
    } else {
      // Generar miniatura automáticamente con FFmpeg
      const thumbnailFilename = `thumb_${uuidv4()}.jpg`;
      try {
        await ffmpegService.extractThumbnail(outputPath, uploadsDir, thumbnailFilename);
        thumbnailKey = thumbnailFilename;
        console.log(`✅ [Upload] Automatic thumbnail successfully extracted: ${thumbnailFilename}`);
      } catch (thumbError) {
        console.error('⚠️ [Upload] Non-blocking error extracting thumbnail:', thumbError.message);
      }
    }

    // 3. Extraer duración real del vídeo comprimido usando ffprobe
    console.log(`⏱️ [Upload] Extracting real video duration...`);
    const durationSec = await ffmpegService.getVideoDuration(outputPath);
    console.log(`✅ [Upload] Real video duration: ${durationSec} seconds`);

    // 4. Subir el archivo comprimido a Telegram (o guardarlo en local/cold storage en modo desarrollo)
    console.log(`☁️ [Upload] Transferring video to Telegram cold storage...`);
    const { file_id, message_id } = await uploadToTelegram(outputPath, `${title.replace(/[^a-zA-Z0-9]/g, '_')}.mp4`);
    
    // Calcular tamaño final del archivo comprimido
    const stat = fs.statSync(outputPath);
    const sizeMb = Math.round(stat.size / (1024 * 1024)) || 1;

    const privacy = req.body.privacy || 'public';

    // 5. Guardar metadatos en la base de datos de Supabase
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
        file_id, 
        message_id, 
        thumbnailKey, 
        sizeMb, 
        ownerId,
        durationSec
      ]
    );
    const newVideoId = rows[0].id;

    // 6. Inicializar el estado en el registro de caché
    await db.query(
      `INSERT INTO video_cache (video_id, cache_status) VALUES ($1, $2)`,
      [newVideoId, 'not_cached']
    );

    // 7. Limpieza de archivos temporales de vídeo locales en el servidor
    try {
      if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      console.log('🧹 [Upload] Temporary upload files cleaned up successfully.');
    } catch (cleanupErr) {
      console.error('⚠️ [Upload] Error cleaning up temporary files:', cleanupErr);
    }

    console.log(`✨ [Upload] Video successfully published! ID: ${newVideoId}`);
    res.json({ 
      message: 'Upload and publication successful!', 
      videoId: newVideoId 
    });

  } catch (error) {
    console.error('❌ [Upload] Critical error in upload process:', error);
    
    // Asegurar limpieza en caso de error
    try {
      const vFile = req.files?.['video']?.[0];
      if (vFile && fs.existsSync(vFile.path)) fs.unlinkSync(vFile.path);
      const tFile = req.files?.['thumbnail']?.[0];
      if (tFile && fs.existsSync(tFile.path)) fs.unlinkSync(tFile.path);
    } catch (_) {}

    res.status(500).json({ error: 'Internal server error during video upload and processing' });
  }
});

module.exports = router;
