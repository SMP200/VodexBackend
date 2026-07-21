const ffmpeg = require('fluent-ffmpeg');
const ffmpegStatic = require('ffmpeg-static');
const ffprobeStatic = require('ffprobe-static');
const path = require('path');
const fs = require('fs');

ffmpeg.setFfmpegPath(ffmpegStatic);
ffmpeg.setFfprobePath(ffprobeStatic.path);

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
 * Extrae un thumbnail (miniatura) del vídeo al 50% de la duración,
 * lo lee como Base64 y elimina el archivo temporal.
 */
function extractThumbnail(inputPath, outputDir, filename) {
  return new Promise((resolve, reject) => {
    const outputPath = path.join(outputDir, filename);
    ffmpeg(inputPath)
      .screenshots({
        timestamps: ['50%'], // Captura a la mitad del vídeo
        filename: filename,
        folder: outputDir,
        size: '480x270' // Resolución ligera y buena
      })
      .on('end', () => {
        try {
          // Leer la imagen generada
          const imageBuffer = fs.readFileSync(outputPath);
          const base64Image = `data:image/jpeg;base64,${imageBuffer.toString('base64')}`;
          
          // Eliminar archivo temporal
          fs.unlinkSync(outputPath);
          
          resolve(base64Image);
        } catch (err) {
          console.error('⚠️ [FFmpeg] Error leyendo miniatura generada:', err);
          reject(err);
        }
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

/**
 * Divide un vídeo en partes de tamaño máximo usando -c copy (0% CPU).
 * Calcula la duración proporcional de cada parte basándose en el tamaño del archivo.
 * 
 * @param {string} inputPath Ruta del vídeo original
 * @param {string} outputDir Directorio donde guardar las partes
 * @param {number} maxPartBytes Tamaño máximo por parte en bytes (default: ~1.9GB)
 * @returns {Promise<Array<{path: string, partNumber: number, durationSec: number}>>}
 */
async function splitBySize(inputPath, outputDir, maxPartBytes = 1.9 * 1024 * 1024 * 1024) {
  const stat = fs.statSync(inputPath);
  const totalSize = stat.size;
  const totalDuration = await getVideoDuration(inputPath);

  // Calcular número de partes necesarias
  const numParts = Math.ceil(totalSize / maxPartBytes);
  // Estimar duración por parte proporcionalmente
  const estimatedPartDuration = Math.floor(totalDuration / numParts);

  console.log(`✂️ [FFmpeg Split] Archivo: ${Math.round(totalSize / (1024 * 1024))}MB, Duración: ${totalDuration}s, Partes estimadas: ${numParts}, Duración/parte: ${estimatedPartDuration}s`);

  const parts = [];

  for (let i = 0; i < numParts; i++) {
    const startTime = i * estimatedPartDuration;
    // La última parte toma todo lo que queda
    const partDuration = (i === numParts - 1)
      ? (totalDuration - startTime)
      : estimatedPartDuration;

    const ext = path.extname(inputPath) || '.mp4';
    const partFilename = `split_part${i + 1}_${path.basename(inputPath, ext)}${ext}`;
    const partPath = path.join(outputDir, partFilename);

    console.log(`🎬 [FFmpeg Split] Cortando parte ${i + 1}/${numParts} (Start: ${startTime}s, Duration: ${partDuration}s)...`);
    await sliceVideo(inputPath, partPath, startTime, partDuration);

    // Verificar tamaño real de la parte generada
    const partStat = fs.statSync(partPath);
    console.log(`✅ [FFmpeg Split] Parte ${i + 1} generada: ${Math.round(partStat.size / (1024 * 1024))}MB`);

    // Obtener duración real de la parte generada
    const realPartDuration = await getVideoDuration(partPath);

    parts.push({
      path: partPath,
      partNumber: i + 1,
      durationSec: realPartDuration,
      sizeMb: Math.round(partStat.size / (1024 * 1024)) || 1
    });
  }

  return parts;
}

module.exports = {
  extractThumbnail,
  getVideoDuration,
  sliceVideo,
  splitBySize
};
