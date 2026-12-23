# An assistant's computer: Debian with a desktop, Chrome (Chromium on arm64) and common tools. The computer service
# makes one container of this image for each assistant. Built by `docker compose up --build` as yana-computer:local.
FROM debian:13-slim
ARG TARGETARCH
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8
RUN apt-get update && apt-get install -y --no-install-recommends \
      sudo tini ca-certificates tzdata locales acl gnupg \
      curl wget git gh jq ripgrep fd-find tree file zip unzip xz-utils rsync less nano htop tmux openssh-client iputils-ping \
      sqlite3 procps \
      python3 python3-pip python3-venv python3-docx python3-openpyxl python3-pypdf \
      nodejs npm \
      pandoc poppler-utils imagemagick \
      tigervnc-standalone-server tigervnc-tools openbox xterm pcmanfm mousepad xdotool scrot xclip dbus-x11 \
      fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd \
    && rm -rf /var/lib/apt/lists/*
# Chrome where Google builds it (amd64); Chromium elsewhere. Both answer to `yana-browser`.
RUN if [ "$TARGETARCH" = "amd64" ] || [ "$(dpkg --print-architecture)" = "amd64" ]; then \
      curl -fsSL https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -o /tmp/chrome.deb \
      && apt-get update && apt-get install -y --no-install-recommends /tmp/chrome.deb && rm /tmp/chrome.deb \
      && ln -s /usr/bin/google-chrome-stable /usr/local/bin/yana-browser; \
    else \
      apt-get update && apt-get install -y --no-install-recommends chromium \
      && ln -s /usr/bin/chromium /usr/local/bin/yana-browser; \
    fi && rm -rf /var/lib/apt/lists/*
RUN pip install --break-system-packages --no-cache-dir uv==0.14.0 \
    && npm install -g agent-browser@0.45.1 && npm cache clean --force
RUN groupadd -g 1000 yana && useradd -m -u 1000 -g 1000 -s /bin/bash yana \
    && echo 'yana ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/yana && chmod 440 /etc/sudoers.d/yana \
    && mkdir -p /shared /etc/opt/chrome/policies/managed /etc/chromium/policies/managed
COPY chrome-policy.json /etc/opt/chrome/policies/managed/yana.json
COPY chrome-policy.json /etc/chromium/policies/managed/yana.json
COPY start.sh /usr/local/bin/yana-start
COPY run.sh /usr/local/bin/yana-run
COPY run-stop.sh /usr/local/bin/yana-run-stop
COPY job.sh /usr/local/bin/yana-job
COPY file.py /usr/local/bin/yana-file
COPY screen.py /usr/local/bin/yana-screen
COPY browser-start.sh /usr/local/bin/yana-browser-start
COPY page.py /usr/local/bin/yana-page
COPY pipe.js /usr/local/lib/yana/pipe.js
RUN chmod 755 /usr/local/bin/yana-start /usr/local/bin/yana-run /usr/local/bin/yana-run-stop /usr/local/bin/yana-job \
  /usr/local/bin/yana-file \
  /usr/local/bin/yana-screen /usr/local/bin/yana-browser-start /usr/local/bin/yana-page
WORKDIR /home/yana
# tini signals only the start script, which closes the browser before the desktop.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/yana-start"]
