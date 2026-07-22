const { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand, HeadObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const fs = require('fs');
const path = require('path');

const BUCKET_NAME = process.env.R2_BUCKET;
const isR2Configured = !!(
  process.env.R2_ENDPOINT && 
  process.env.R2_ACCESS_KEY && 
  process.env.R2_SECRET_KEY && 
  BUCKET_NAME
);

let r2Client = null;
const HOT_STORAGE_DIR = path.join(__dirname, '../storage/hot');

if (isR2Configured) {
  r2Client = new S3Client({
    region: "auto",
    endpoint: process.env.R2_ENDPOINT,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY,
      secretAccessKey: process.env.R2_SECRET_KEY,
    },
  });
  console.log('☁️ R2 Caching Service initialized in PRODUCTION CLOUD MODE. Bucket:', BUCKET_NAME);
} else {
  // Asegurar la existencia del directorio local para simulación de caché en caliente
  if (!fs.existsSync(HOT_STORAGE_DIR)) {
    fs.mkdirSync(HOT_STORAGE_DIR, { recursive: true });
  }
  console.log('⚡ R2 Caching Service initialized in LOCAL MOCK MODE. Storage at:', HOT_STORAGE_DIR);
}

/**
 * Genera una URL firmada de solo lectura para un vídeo en R2 (o local en modo desarrollo)
 */
async function generateR2SignedUrl(key) {
  if (!isR2Configured) {
    // 📂 Modo de desarrollo local: Retornar URL base de la api
    const baseUrl = process.env.BACKEND_URL || 'http://localhost:3001';
    return `${baseUrl}/hot-cache/${key}`;
  }

  const command = new GetObjectCommand({
    Bucket: BUCKET_NAME,
    Key: key,
  });
  // Expira en 10 minutos (600s)
  return getSignedUrl(r2Client, command, { expiresIn: 600 });
}

/**
 * Genera una URL firmada para subir datos a R2 (usado internamente si es necesario)
 */
async function generateR2UploadUrl(key) {
  if (!isR2Configured) {
    const baseUrl = process.env.BACKEND_URL || 'http://localhost:3001';
    return `${baseUrl}/hot-cache/${key}`;
  }

  const command = new PutObjectCommand({
    Bucket: BUCKET_NAME,
    Key: key,
  });
  return getSignedUrl(r2Client, command, { expiresIn: 600 });
}

/**
 * Elimina un objeto de R2 (o de la carpeta local en desarrollo)
 */
async function deleteFromR2(key) {
  if (!isR2Configured) {
    const filePath = path.join(HOT_STORAGE_DIR, key);
    if (fs.existsSync(filePath)) {
      await fs.promises.unlink(filePath);
      console.log(`[Local Mode] Deleted from hot cache storage: ${filePath}`);
    }
    return;
  }

  const command = new DeleteObjectCommand({
    Bucket: BUCKET_NAME,
    Key: key,
  });
  await r2Client.send(command);
}

/**
 * Verifica si un archivo existe en R2 o localmente y devuelve su tamaño
 */
async function getR2ObjectSize(key) {
  if (!isR2Configured) {
    const filePath = path.join(HOT_STORAGE_DIR, key);
    if (fs.existsSync(filePath)) {
      const stats = fs.statSync(filePath);
      return stats.size;
    }
    return null;
  }

  try {
    const command = new HeadObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
    });
    const response = await r2Client.send(command);
    return response.ContentLength;
  } catch (error) {
    if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

module.exports = {
  r2Client,
  isR2Configured,
  HOT_STORAGE_DIR,
  generateR2SignedUrl,
  generateR2UploadUrl,
  deleteFromR2,
  getR2ObjectSize,
};
