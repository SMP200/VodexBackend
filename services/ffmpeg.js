const ffmpeg = require('fluent-ffmpeg');
const ffmpegStatic = require('ffmpeg-static');
const ffprobeStatic = require('ffprobe-static');
const path = require('path');
const fs = require('fs');

ffmpeg.setFfmpegPath(ffmpegStatic);
ffmpeg.setFfprobePath(ffprobeStatic.path);

const PROFILES = {
  'podcast': { crf: 30, preset: 'ultrafast', audioBitrate: '128k' },
  'just_chatting': { crf: 28, preset: 'ultrafast', audioBitrate: '128k' },
  'gaming': { crf: 23, preset: 'ultrafast', audioBitrate: '192k' },
  'clips': { crf: 26, preset: 'ultrafast', audioBitrate: '128k' },
  'other': { crf: 26, preset: 'ultrafast', audioBitrate: '128k' }
};

/**
 * Resuelve el perfil óptimo (mejor calidad, menor CRF) en caso de múltiples categorías
 */
function getOptimalProfile(categoryTypeString) {
  if (!categoryTypeString) return PROFILES['other'];
  const categories = categoryTypeString.split(',').map(c => c.trim().toLowerCase());
  
  let optimalProfile = null;
  let minCrf = 999;
  
  categories.forEach(cat => {
    const p = PROFILES[cat];
    if (p && p.crf < minCrf) {
      minCrf = p.crf;
      optimalProfile = p;
    }
  });
  
  return optimalProfile || PROFILES['other'];
}

/**
 * Obtiene la duración real de un vídeo en segundos de manera asíncrona
 */
function getVideoDuration(inputPath) {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(inputPath, (err, metadata) => {
      if (err) {
        console.error('⚠️ [FFprobe] Error extrayendo duración real:', err.message);
        return resolve(120); // Fallback seguro (2 min)
      }
      const duration = Math.round(metadata?.format?.duration);
      resolve(duration || 120);
    });
  });
}

/**
 * Comprime un vídeo según el perfil dinámico basado en la categoría
 */
function processVideo(inputPath, outputPath, categoryType = 'other') {
  return new Promise((resolve, reject) => {
    const profile = getOptimalProfile(categoryType);
    
    // Detectar si estamos en simulación local (sin credenciales reales de nube configuradas)
    const isLocalSimulation = !process.env.TELEGRAM_BOT_TOKEN || !process.env.R2_ACCESS_KEY;
    
    const outputOptions = [
      '-c:v libx264',
      `-crf ${profile.crf}`,
      `-preset ${profile.preset}`,
      '-threads 2', // Limitar a 2 hilos para no congelar la CPU del PC
      '-movflags +faststart', // OBLIGATORIO para streaming progresivo
      '-c:a aac',
      `-b:a ${profile.audioBitrate}`
    ];

    // En simulación local, reescalamos a 360p de forma automática.
    // Esto acelera un 900% la velocidad de codificación de archivos gigantes para desarrollo
    if (isLocalSimulation) {
      outputOptions.push('-vf scale=-2:360');
      console.log('⚡ [FFmpeg] Modo simulación local activo: Reescalando a 360p para velocidad instantánea.');
    }

    ffmpeg(inputPath)
      .outputOptions(outputOptions)
      .save(outputPath)
      .on('end', () => {
        resolve(outputPath);
      })
      .on('error', (err) => {
        console.error('Error FFmpeg:', err);
        reject(err);
      });
  });
}

/**
 * Extrae un thumbnail (miniatura) del vídeo
 */
function extractThumbnail(inputPath, outputDir, filename) {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .screenshots({
        timestamps: ['00:00:02.000'], // Captura a los 2 segundos
        filename: filename,
        folder: outputDir,
        size: '320x180'
      })
      .on('end', () => {
        resolve(path.join(outputDir, filename));
      })
      .on('error', (err) => {
        reject(err);
      });
  });
}

/**
 * Corta un fragmento de vídeo por tiempo sin recodificar (instantáneo con -c copy)
 */
function sliceVideo(inputPath, outputPath, startTime, durationSec) {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .seekInput(startTime)
      .duration(durationSec)
      .outputOptions([
        '-c copy',
        '-avoid_negative_ts make_zero'
      ])
      .save(outputPath)
      .on('end', () => {
        resolve(outputPath);
      })
      .on('error', (err) => {
        console.error('Error FFmpeg slicing:', err);
        reject(err);
      });
  });
}

module.exports = {
  processVideo,
  extractThumbnail,
  getVideoDuration,
  getOptimalProfile,
  sliceVideo
};
