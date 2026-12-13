FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    VOSK_MODEL_DIR=/opt/models/vosk-model-small-ja-0.22 \
    PIPER_MODEL=/opt/models/ja_JP-hi_fi_captain-medium.onnx \
    PIPER_SPEAKER=0

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip python3-venv ffmpeg curl unzip ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:${PATH}"
RUN pip install --upgrade pip && pip install "vosk==0.3.45" "piper-tts[ja]==1.7.0"

# Japanese Vosk small model (~48 MB)
RUN mkdir -p /opt/models && \
    curl -fsSL https://alphacephei.com/vosk/models/vosk-model-small-ja-0.22.zip -o /tmp/vosk.zip && \
    unzip -q /tmp/vosk.zip -d /opt/models && rm /tmp/vosk.zip

# Japanese Piper Hi-Fi Captain model and matching config
RUN mkdir -p /opt/models && \
    curl -fL "https://huggingface.co/rhasspy/piper-voices/resolve/main/ja/ja_JP/hi_fi_captain/medium/ja_JP-hi_fi_captain-medium.onnx" -o /opt/models/ja_JP-hi_fi_captain-medium.onnx && \
    curl -fL "https://huggingface.co/rhasspy/piper-voices/resolve/main/ja/ja_JP/hi_fi_captain/medium/ja_JP-hi_fi_captain-medium.onnx.json" -o /opt/models/ja_JP-hi_fi_captain-medium.onnx.json

COPY src ./src
COPY engine ./engine
COPY README.md ./
COPY render.yaml ./

ENV NODE_ENV=production NODE_OPTIONS=--max-old-space-size=160
CMD ["npm", "start"]
