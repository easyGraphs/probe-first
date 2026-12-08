# syntax=docker/dockerfile:1
#
# Probe First: the built web app, a small Node server, and the two
# compilers that turn sketches into firmware (arduino-cli + AVR for the
# ATmega328P, Espressif's RISC-V GCC for the ESP32-C3).
#
#   docker build -t probe-first .
#   docker run --rm -p 127.0.0.1:8080:8080 probe-first
#
# Each release is published ready-built for amd64 and arm64 (.github/workflows/release.yml).
#
# For a cluster with a different CPU than the build machine:
#   docker buildx build --platform linux/amd64 -t <registry>/probe-first:<tag> --push .

ARG NODE_VERSION=24

# ---------------------------------------------------------------- web app
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# -------------------------------------------------------------- compilers
FROM debian:bookworm-slim AS toolchains
ARG TARGETARCH
ARG ARDUINO_CLI_VERSION=1.5.1
ARG AVR_CORE_VERSION=1.8.8
ARG ESP_GCC_VERSION=14.2.0_20241119
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils && rm -rf /var/lib/apt/lists/*

ENV ARDUINO_DIRECTORIES_DATA=/opt/arduino/data \
    ARDUINO_DIRECTORIES_USER=/opt/arduino/user \
    ARDUINO_DIRECTORIES_DOWNLOADS=/tmp/arduino-downloads
RUN case "$TARGETARCH" in amd64) arch=64bit ;; arm64) arch=ARM64 ;; *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; esac \
 && curl -fsSL "https://downloads.arduino.cc/arduino-cli/arduino-cli_${ARDUINO_CLI_VERSION}_Linux_${arch}.tar.gz" | tar -xz -C /usr/local/bin arduino-cli \
 && arduino-cli core update-index \
 && arduino-cli core install "arduino:avr@${AVR_CORE_VERSION}" \
 && mkdir -p "$ARDUINO_DIRECTORIES_USER" \
 && rm -rf /tmp/arduino-downloads

# Sketches are built bare-metal against this project's own runtime, so the C
# libraries shipped with the compiler (most of its 2 GB) are not needed.
RUN case "$TARGETARCH" in amd64) arch=x86_64 ;; arm64) arch=aarch64 ;; esac \
 && curl -fsSL "https://github.com/espressif/crosstool-NG/releases/download/esp-${ESP_GCC_VERSION}/riscv32-esp-elf-${ESP_GCC_VERSION}-${arch}-linux-gnu.tar.xz" | tar -xJ -C /opt \
 && cd /opt/riscv32-esp-elf \
 && rm -rf riscv32-esp-elf/lib riscv32-esp-elf/include picolibc share \
 && find bin -type f ! -name 'riscv32-esp-elf-g++' ! -name 'riscv32-esp-elf-gcc' ! -name 'riscv32-esp-elf-objcopy' -delete

# ---------------------------------------------------------------- runtime
FROM node:${NODE_VERSION}-bookworm-slim
ENV NODE_ENV=production \
    PORT=8080 \
    HOME=/tmp \
    ARDUINO_DIRECTORIES_DATA=/opt/arduino/data \
    ARDUINO_DIRECTORIES_USER=/opt/arduino/user \
    ARDUINO_DIRECTORIES_DOWNLOADS=/tmp/arduino-downloads \
    ESP_RISCV_TOOLCHAIN=/opt/riscv32-esp-elf/bin
COPY --from=toolchains /usr/local/bin/arduino-cli /usr/local/bin/arduino-cli
COPY --from=toolchains /opt/arduino /opt/arduino
COPY --from=toolchains /opt/riscv32-esp-elf /opt/riscv32-esp-elf
WORKDIR /app
COPY server ./server
COPY --from=web /app/dist ./dist
# The simulator for the agent endpoint (/mcp). A container cannot tell its own machine by address, so
# the endpoint goes by the name it is called under: publish the port on the machine only
# (-p 127.0.0.1:8080:8080). AGENT_ENDPOINT=off switches it off, as a server others reach must.
COPY --from=web /app/dist-server ./dist-server
ENV AGENT_ENDPOINT=container
# The image is handed to other people, so the terms it comes under travel with it.
COPY LICENSE THIRD-PARTY-NOTICES.md ./

# Nothing is written outside /tmp, so the root filesystem can be mounted read-only.
USER node
EXPOSE 8080
CMD ["node", "server/serve.mjs"]
