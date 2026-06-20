---
title: VOD Backend API
emoji: 🎬
colorFrom: purple
colorTo: pink
sdk: docker
app_port: 7860
pinned: false
---

# VOD Platform — Backend API

API REST para la plataforma VOD construida con Node.js + Express.

## Tecnologías
- Node.js 20 + Express
- PostgreSQL (Supabase)
- Telegram Bot API (almacenamiento de vídeos)
- Cloudflare R2 (caché hot)
- FFmpeg (transcodificación)

## Variables de entorno necesarias

Configúralas en **Settings → Variables and Secrets** de este Space:

| Variable | Descripción |
|---|---|
| `DATABASE_URL` | Cadena de conexión PostgreSQL de Supabase |
| `SUPABASE_URL` | URL del proyecto Supabase |
| `SUPABASE_ANON_KEY` | Clave pública anon de Supabase |
| `TELEGRAM_BOT_TOKEN` | Token del bot de Telegram |
| `TELEGRAM_CHAT_ID` | ID del canal privado de Telegram |
| `TELEGRAM_API_ID` | API ID de Telegram |
| `TELEGRAM_API_HASH` | API Hash de Telegram |
| `R2_ACCESS_KEY` | Access Key de Cloudflare R2 |
| `R2_SECRET_KEY` | Secret Key de Cloudflare R2 |
| `R2_BUCKET` | Nombre del bucket R2 |
| `R2_ENDPOINT` | Endpoint S3-compatible de R2 |
| `R2_MAX_CACHE_GB` | Límite de caché en GB (ej: `20`) |
| `FRONTEND_URL` | URL del frontend en Vercel |
