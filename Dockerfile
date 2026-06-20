# Etapa 1: imagen base con Node.js LTS
FROM node:22-slim

# Dependencias del sistema para ffmpeg
RUN apt-get update && apt-get install -y \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# Directorio de trabajo dentro del contenedor
WORKDIR /app

# Copiar manifiestos e instalar dependencias primero (caché de capas)
COPY package*.json ./
RUN npm ci --omit=dev

# Copiar el resto del código fuente
COPY . .

# Crear carpeta de uploads (necesaria en runtime)
RUN mkdir -p uploads storage/hot

# Hugging Face Spaces exige que la app escuche en el puerto 7860
ENV PORT=7860

# Exponer el puerto
EXPOSE 7860

# Arrancar la aplicación
CMD ["node", "./bin/www"]
