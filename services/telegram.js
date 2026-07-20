const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { CustomFile } = require('telegram/client/uploads');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const API_ID = parseInt(process.env.TELEGRAM_API_ID || '0');
const API_HASH = process.env.TELEGRAM_API_HASH;

// Determinar si estamos en modo desarrollo local
const isLocalMode = !BOT_TOKEN || !CHAT_ID || !API_ID || !API_HASH;

// Crear directorios locales si estamos en modo desarrollo
const COLD_STORAGE_DIR = path.join(__dirname, '../storage/cold');
if (isLocalMode) {
  if (!fs.existsSync(COLD_STORAGE_DIR)) {
    fs.mkdirSync(COLD_STORAGE_DIR, { recursive: true });
  }
  console.log('⚡ Telegram Service initialized in LOCAL MOCK MODE. Storage at:', COLD_STORAGE_DIR);
} else {
  console.log('☁️ Telegram Service initialized in PRODUCTION MODE (MTProto). Chat ID:', CHAT_ID);
}

// Instancia global del cliente de Telegram
let tgClient = null;
let clientInitPromise = null;

async function getTelegramClient() {
  if (isLocalMode) return null;
  if (tgClient) return tgClient;
  if (clientInitPromise) return clientInitPromise;

  clientInitPromise = (async () => {
    try {
      console.log('🔄 [MTProto] Conectando cliente de Telegram...');
      const client = new TelegramClient(new StringSession(''), API_ID, API_HASH, {
        connectionRetries: 5,
        useWSS: false, // Opcional, WSS a veces es necesario en algunos entornos, pero TCP suele ser más rápido
      });

      await client.start({
        botAuthToken: BOT_TOKEN,
      });

      console.log('🚀 [MTProto] ¡Bot conectado a Telegram exitosamente con GramJS!');
      tgClient = client;
      return client;
    } catch (err) {
      console.error('❌ [MTProto] Error al conectar a Telegram:', err);
      clientInitPromise = null;
      throw err;
    }
  })();

  return clientInitPromise;
}

/**
 * Sube un archivo a Telegram usando MTProto (soporta hasta 2 GB)
 * @param {string} filePath Ruta del archivo local en el servidor
 * @param {string} filename Nombre que se le dará al archivo
 * @returns {Promise<{file_id: string, message_id: number}>}
 */
async function uploadToTelegram(filePath, filename) {
  if (isLocalMode) {
    const fileId = `local-mock-${uuidv4()}`;
    const destinationPath = path.join(COLD_STORAGE_DIR, `${fileId}.mp4`);
    await fs.promises.copyFile(filePath, destinationPath);
    console.log(`[Local Mode] Video copied to cold storage: ${destinationPath}`);
    return {
      file_id: fileId,
      message_id: Math.floor(Math.random() * 1000000)
    };
  }

  try {
    const client = await getTelegramClient();
    const stat = await fs.promises.stat(filePath);
    
    // CustomFile es necesario para subir archivos locales desde Node usando GramJS
    const toUpload = new CustomFile(filename, stat.size, filePath);
    
    console.log(`☁️ [MTProto] Subiendo archivo ${filename} (${Math.round(stat.size/1024/1024)}MB) a Telegram...`);
    
    // client.sendFile maneja internamente uploadFile y envía el mensaje
    const result = await client.sendFile(CHAT_ID, {
      file: toUpload,
      caption: filename,
      parseMode: "", // Desactiva el parseo de Markdown que causa ENTITY_BOUNDS_INVALID con nombres de archivo
      workers: 2, // Aumentado a 2 para mayor velocidad (4 provocaba cuelgues y errores en la conexión)
    });

    console.log(`✅ [MTProto] Subida completada. Message ID: ${result.id}`);
    
    return {
      // GramJS genera file_id de MTProto complicados, usaremos un prefijo nuestro
      // y dependeremos más del message_id
      file_id: `mtproto_${result.id}`,
      message_id: result.id
    };

  } catch (error) {
    console.error('Error uploading to Telegram via MTProto:', error);
    throw error;
  }
}

/**
 * Iterador asíncrono para descargar/streamear el vídeo
 */
async function getTelegramFileStream(fileId, reqRange = null) {
  if (fileId.startsWith('local-mock-')) {
    const filePath = path.join(COLD_STORAGE_DIR, `${fileId}.mp4`);
    if (!fs.existsSync(filePath)) {
      throw new Error('Local mock file not found: ' + filePath);
    }
    // Return path to be handled by classic fs streaming
    return { type: 'local', path: filePath };
  }

  // MTProto Stream
  const client = await getTelegramClient();
  const messageId = parseInt(fileId.replace('mtproto_', ''), 10);
  
  if (isNaN(messageId)) {
    throw new Error('Invalid MTProto file ID');
  }

  // Buscar el mensaje en el canal/grupo
  const messages = await client.getMessages(CHAT_ID, { ids: [messageId] });
  if (!messages || messages.length === 0) {
    throw new Error('Message not found in Telegram group');
  }
  
  const message = messages[0];
  if (!message.media) {
    throw new Error('Message does not contain media');
  }

  // Extraer tamaño total del archivo si es posible
  let fileSize = 0;
  if (message.media.document) {
    fileSize = message.media.document.size;
  }

  return {
    type: 'mtproto',
    client: client,
    message: message,
    fileSize: fileSize
  };
}

/**
 * Elimina un vídeo
 */
async function deleteFromTelegram(fileId) {
  if (fileId.startsWith('local-mock-')) {
    const filePath = path.join(COLD_STORAGE_DIR, `${fileId}.mp4`);
    if (fs.existsSync(filePath)) {
      await fs.promises.unlink(filePath);
      console.log(`[Local Mode] Deleted from cold storage: ${filePath}`);
    }
  } else {
    try {
      const client = await getTelegramClient();
      const messageId = parseInt(fileId.replace('mtproto_', ''), 10);
      if (!isNaN(messageId)) {
        await client.deleteMessages(CHAT_ID, [messageId], { revoke: true });
        console.log(`✅ [MTProto] Deleted message ${messageId} from Telegram`);
      }
    } catch (err) {
      console.error('Error deleting from Telegram:', err);
    }
  }
}

module.exports = {
  uploadToTelegram,
  getTelegramFileStream,
  deleteFromTelegram
};
